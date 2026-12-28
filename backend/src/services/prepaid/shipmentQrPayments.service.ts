import { currentWalletFlags, operatorPaymentsActive } from "../operatorPaymentPolicy.service.js";
import mongoose from "mongoose";
import { claimQrReference, releaseQrReference } from "./qrPaymentReference.service.js";
import { BranchPaymentQr, type BranchPaymentQrSlot } from "../../models/branchPaymentQr.model.js";
import { DpdShipment } from "../../models/dpdShipment.model.js";
import { ShipmentAmendment } from "../../models/shipmentAmendment.model.js";
import { PublicShipmentBooking } from "../../models/publicShipmentBooking.model.js";
import { ShipmentCharge } from "../../models/shipmentCharge.model.js";
import { ShipmentDraft } from "../../models/shipmentDraft.model.js";
import { ShipmentFunding } from "../../models/shipmentFunding.model.js";
import { WalletRecovery } from "../../models/walletRecovery.model.js";
import { WalletReservation } from "../../models/walletReservation.model.js";
import { ShipmentInvoice } from "../../models/shipmentInvoice.model.js";
import {
  ShipmentQrPayment,
  normalizeQrPaymentReference,
  type ShipmentQrPaymentAudience,
  type ShipmentQrPaymentPurpose
} from "../../models/shipmentQrPayment.model.js";
import { recordAudit } from "../audit/recordAudit.js";
import { enqueueEmails } from "../email/enqueue.js";
import { notifyBusinessShipmentMembers, notifyBranchOperationsStaff } from "../portalNotification.service.js";
import { getObjectBuffer } from "../storage/storage.service.js";
import { StorageObjectNotFoundError } from "../storage/types.js";
import { getTenantContext, getTenantIdForWrite } from "../tenantScope.service.js";
import { createQrPaymentRecovery, markShipmentPaymentReviewRequiredForRecovery } from "./walletRecovery.service.js";
import { settleWalletReservation } from "./wallet.service.js";

export class ShipmentQrPaymentError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "QR_PAYMENT_INVALID"
  ) {
    super(message);
    this.name = "ShipmentQrPaymentError";
  }
}

export function isShipmentQrPaymentReferenceDuplicate(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const duplicateError = error as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
    message?: string;
  };
  return duplicateError.code === 11000 && (
    Boolean(duplicateError.keyPattern && "normalizedReference" in duplicateError.keyPattern)
    || Boolean(duplicateError.message?.includes("tenant_qr_payment_reference_unique"))
  );
}

export function isLegacyShipmentQrPaymentIndexDuplicate(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const duplicateError = error as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
  };
  const keyPattern = duplicateError.keyPattern;
  if (duplicateError.code !== 11000 || !keyPattern) return false;
  return "shipmentDraftId" in keyPattern
    && ("isActive" in keyPattern || "attemptNumber" in keyPattern)
    && !("targetKey" in keyPattern);
}

function minor(amountMinor: number) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new ShipmentQrPaymentError("Payment amount must be a positive rupee amount.", 400, "QR_PAYMENT_AMOUNT_INVALID");
  }
}

function serializeImage(image: InstanceType<typeof BranchPaymentQr>["image"] | null | undefined, base64: string | null) {
  if (!image?.storageKey || !base64) return null;
  return {
    fileName: image.fileName,
    mimeType: image.mimeType,
    uploadedAt: image.uploadedAt,
    dataUrl: `data:${image.mimeType};base64,${base64}`
  };
}

async function imageBase64(image: InstanceType<typeof BranchPaymentQr>["image"] | null | undefined) {
  if (!image?.storageKey) return null;
  try {
    return (await getObjectBuffer(image.storageKey)).toString("base64");
  } catch (error) {
    if (error instanceof StorageObjectNotFoundError) return null;
    throw error;
  }
}

/**
 * Primary must always be offered first; a plain `sort({ slot: 1 })` is wrong
 * because "BACKUP" sorts before "PRIMARY" alphabetically.
 */
const branchPaymentQrSlotRank: Record<BranchPaymentQrSlot, number> = { PRIMARY: 0, BACKUP: 1 };
function sortBranchPaymentQrsBySlot<T extends { slot: BranchPaymentQrSlot }>(rows: T[]) {
  return rows.sort((left, right) => (branchPaymentQrSlotRank[left.slot] ?? 99) - (branchPaymentQrSlotRank[right.slot] ?? 99));
}

export async function listBranchPaymentQrs(branchId: mongoose.Types.ObjectId, includeImages = false) {
  const rows = sortBranchPaymentQrsBySlot(await BranchPaymentQr.find({ branchId }).exec());
  return Promise.all(rows.map(async (row) => {
    const base64 = includeImages ? await imageBase64(row.image) : null;
    return {
      id: String(row._id),
      branchId: String(row.branchId),
      slot: row.slot,
      isActive: row.isActive,
      payeeName: row.payeeName,
      upiId: row.upiId,
      instructions: row.instructions,
      image: serializeImage(row.image, base64),
      updatedAt: row.updatedAt
    };
  }));
}

/** The active collection accounts a customer may see for this branch, primary first. */
export async function getBranchPaymentQrOptions(branchId: mongoose.Types.ObjectId) {
  const rows = sortBranchPaymentQrsBySlot(await BranchPaymentQr.find({ branchId, isActive: true }).exec());
  const options = await Promise.all(rows.map(async (row) => ({
    id: String(row._id),
    slot: row.slot,
    payeeName: row.payeeName,
    upiId: row.upiId,
    instructions: row.instructions,
    ...(getTenantContext()?.kind === "OPERATOR" ? { version: row.version } : {}),
    image: serializeImage(row.image, await imageBase64(row.image))
  })));
  return operatorPaymentsActive() ? options.filter((option) => Boolean(option.image)) : options;
}

export async function upsertBranchPaymentQr(input: {
  branchId: mongoose.Types.ObjectId;
  slot: BranchPaymentQrSlot;
  isActive: boolean;
  payeeName: string;
  upiId: string;
  instructions: string;
  userId: mongoose.Types.ObjectId;
}) {
  const tenantId = await getTenantIdForWrite();
  const row = await BranchPaymentQr.findOneAndUpdate(
    { branchId: input.branchId, slot: input.slot },
    {
      $set: {
        isActive: input.isActive,
        payeeName: input.payeeName,
        upiId: input.upiId,
        instructions: input.instructions,
        updatedBy: input.userId
      },
      $setOnInsert: {
        branchId: input.branchId,
        slot: input.slot,
        createdBy: input.userId,
        ...(getTenantContext()?.kind === "OPERATOR" ? {} : { version: 0 }),
        tenantId
      },
      ...(getTenantContext()?.kind === "OPERATOR" ? { $inc: { version: 1 } } : {}),
    },
    { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }
  ).exec();
  if (!row) throw new ShipmentQrPaymentError("The branch payment QR could not be saved.", 500);
  await recordAudit({
    action: "BRANCH_PAYMENT_QR_UPDATED",
    entityType: "BRANCH_PAYMENT_QR",
    entityId: row._id as mongoose.Types.ObjectId,
    performedBy: input.userId,
    metadata: { branchId: input.branchId, slot: input.slot, isActive: input.isActive }
  });
  return row;
}

export async function setBranchPaymentQrImage(input: {
  branchId: mongoose.Types.ObjectId;
  slot: BranchPaymentQrSlot;
  image: { storageKey: string; fileName: string; mimeType: string };
  userId: mongoose.Types.ObjectId;
}) {
  const tenantId = await getTenantIdForWrite();
  const row = await BranchPaymentQr.findOneAndUpdate(
    { branchId: input.branchId, slot: input.slot },
    {
      $set: {
        image: { ...input.image, uploadedAt: new Date() },
        updatedBy: input.userId
      },
      $setOnInsert: {
        branchId: input.branchId,
        slot: input.slot,
        createdBy: input.userId,
        ...(getTenantContext()?.kind === "OPERATOR" ? {} : { version: 0 }),
        tenantId
      },
      ...(getTenantContext()?.kind === "OPERATOR" ? { $inc: { version: 1 } } : {}),
    },
    { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }
  ).exec();
  if (!row) throw new ShipmentQrPaymentError("The branch payment QR image could not be saved.", 500);
  await recordAudit({
    action: "BRANCH_PAYMENT_QR_UPDATED",
    entityType: "BRANCH_PAYMENT_QR",
    entityId: row._id as mongoose.Types.ObjectId,
    performedBy: input.userId,
    metadata: { branchId: input.branchId, slot: input.slot, imageReplaced: true }
  });
  return row;
}

export function shipmentQrPaymentTargetKey(
  shipmentDraftId: mongoose.Types.ObjectId,
  amendmentId?: mongoose.Types.ObjectId | null
) {
  return amendmentId
    ? `AMENDMENT:${String(amendmentId)}`
    : `BOOKING:${String(shipmentDraftId)}`;
}

function paymentTargetFilter(targetKey: string, shipmentDraftId: mongoose.Types.ObjectId) {
  // Before the migration backfills targetKey, booking rows only have a draft
  // id. Keep those rows visible while still isolating amendment attempts.
  return targetKey.startsWith("BOOKING:")
    ? { shipmentDraftId, $or: [{ targetKey }, { targetKey: { $exists: false } }] }
    : { targetKey };
}

async function nextAttemptNumber(
  targetKey: string,
  shipmentDraftId: mongoose.Types.ObjectId,
  session: mongoose.ClientSession
) {
  const latest = await ShipmentQrPayment.findOne(paymentTargetFilter(targetKey, shipmentDraftId))
    .select("attemptNumber")
    .sort({ attemptNumber: -1 })
    .session(session)
    .lean()
    .exec();
  return (latest?.attemptNumber ?? 0) + 1;
}

type ShipmentQrPaymentSubmissionInput = {
  qrAccountId?: mongoose.Types.ObjectId;
  qrVersion?: number;
  audience: ShipmentQrPaymentAudience;
  shipmentDraftId: mongoose.Types.ObjectId;
  amendmentId?: mongoose.Types.ObjectId | null;
  branchId: mongoose.Types.ObjectId;
  businessAccountId?: mongoose.Types.ObjectId | null;
  publicBookingId?: mongoose.Types.ObjectId | null;
  publicReference?: string;
  customerName?: string;
  customerEmail?: string;
  amountMinor: number;
  amountPaidMinor: number;
  walletAmountMinor?: number;
  shipmentTotalMinor?: number;
  pricingHash: string;
  pricingRevision?: number;
  utr: string;
  idempotencyKey: string;
  submittedBy?: mongoose.Types.ObjectId | null;
};

/**
 * Records a customer's QR reference. Booking is deliberately a separate step:
 * if shipment creation fails, the submitted reference remains available to
 * retry, and Operations can still verify the money independently.
 */
async function createShipmentQrPaymentSubmissionInTransaction(
  input: ShipmentQrPaymentSubmissionInput,
  session: mongoose.ClientSession
): Promise<{ payment: InstanceType<typeof ShipmentQrPayment>; created: boolean }> {
  minor(input.amountMinor);
  minor(input.amountPaidMinor);
  if (operatorPaymentsActive() && input.amountPaidMinor !== input.amountMinor) {
    throw new ShipmentQrPaymentError("Pay the exact amount shown for this booking or amendment.", 409, "QR_PAYMENT_AMOUNT_MISMATCH");
  }
  const walletAmountMinor = input.walletAmountMinor ?? 0;
  const shipmentTotalMinor = input.shipmentTotalMinor ?? input.amountMinor;
  if (!Number.isSafeInteger(walletAmountMinor) || walletAmountMinor < 0 || !Number.isSafeInteger(shipmentTotalMinor) || shipmentTotalMinor <= 0) {
    throw new ShipmentQrPaymentError("The wallet and QR payment amounts are invalid.", 400, "QR_PAYMENT_AMOUNT_INVALID");
  }
  if (walletAmountMinor > 0 && (walletAmountMinor + input.amountMinor !== shipmentTotalMinor || input.amountPaidMinor !== input.amountMinor)) {
    throw new ShipmentQrPaymentError("The QR amount must exactly cover the remaining shipment balance after wallet funds.", 409, "QR_PAYMENT_AMOUNT_MISMATCH");
  }
  const paymentPurpose: ShipmentQrPaymentPurpose = input.amendmentId ? "SHIPMENT_AMENDMENT" : "SHIPMENT_BOOKING";
  const targetKey = shipmentQrPaymentTargetKey(input.shipmentDraftId, input.amendmentId);
  const normalizedReference = normalizeQrPaymentReference(input.utr);
  if (normalizedReference.length < 4) {
    throw new ShipmentQrPaymentError("Enter the bank reference or UTR shown by your payment app.", 400, "QR_PAYMENT_REFERENCE_REQUIRED");
  }

  const existingIdempotent = await ShipmentQrPayment.findOne({ idempotencyKey: input.idempotencyKey }).session(session).exec();
  if (existingIdempotent) {
    if (existingIdempotent.targetKey !== targetKey
      || existingIdempotent.normalizedReference !== normalizedReference) {
      throw new ShipmentQrPaymentError("This payment reference was already submitted for another attempt.", 409, "QR_PAYMENT_IDEMPOTENCY_MISMATCH");
    }
    return { payment: existingIdempotent, created: false };
  }

  const amendment = input.amendmentId
    ? await ShipmentAmendment.findOne({
        _id: input.amendmentId,
        shipmentDraftId: input.shipmentDraftId,
        branchId: input.branchId
      }).session(session).exec()
    : null;
  if (input.amendmentId && !amendment) {
    throw new ShipmentQrPaymentError("Amendment not found.", 404, "QR_PAYMENT_AMENDMENT_NOT_FOUND");
  }
  if (amendment) {
    if (amendment.status !== "AWAITING_PAYMENT" || amendment.paymentAmountMinor !== input.amountMinor) {
      throw new ShipmentQrPaymentError("This amendment is not awaiting the submitted payment amount.", 409, "QR_PAYMENT_AMENDMENT_STATE_INVALID");
    }
    if (!["AWAITING_PAYMENT", "PENDING_VERIFICATION"].includes(amendment.paymentStatus)) {
      throw new ShipmentQrPaymentError("This amendment payment is already secured.", 409, "QR_PAYMENT_ALREADY_PAID");
    }
    if (amendment.paymentSource && amendment.paymentSource !== "STATIC_QR") {
      throw new ShipmentQrPaymentError("A different payment method is already attached to this amendment.", 409, "QR_PAYMENT_FUNDING_CONFLICT");
    }
  }

  const funding = amendment ? null : await ShipmentFunding.findOne({ shipmentDraftId: input.shipmentDraftId }).session(session).exec();
  if (funding?.status === "COMPLETED") {
    throw new ShipmentQrPaymentError("This shipment is already paid.", 409, "QR_PAYMENT_ALREADY_PAID");
  }
  if (funding && funding.source !== "STATIC_QR" && funding.status !== "RELEASED") {
    throw new ShipmentQrPaymentError("A different payment method is already attached to this shipment.", 409, "QR_PAYMENT_FUNDING_CONFLICT");
  }

  const active = await ShipmentQrPayment.findOne({
    ...paymentTargetFilter(targetKey, input.shipmentDraftId),
    isActive: true
  }).session(session).exec();
  if (active?.status === "APPROVED") {
    throw new ShipmentQrPaymentError("This payment is already verified.", 409, "QR_PAYMENT_ALREADY_PAID");
  }
  if (active?.status === "SUBMITTED") {
    if (active.normalizedReference === normalizedReference) {
      if (active.amountMinor !== input.amountMinor || active.walletAmountMinor !== walletAmountMinor || (active.shipmentTotalMinor || active.amountMinor) !== shipmentTotalMinor) {
        throw new ShipmentQrPaymentError("An active QR request already exists for a different payment split. Use the displayed request or contact Swiftline.", 409, "QR_PAYMENT_SPLIT_MISMATCH");
      }
      return { payment: active, created: false };
    }
    throw new ShipmentQrPaymentError("A payment reference is already awaiting verification for this payment.", 409, "QR_PAYMENT_ALREADY_SUBMITTED");
  }

  const tenantId = await getTenantIdForWrite();
  const attemptNumber = await nextAttemptNumber(targetKey, input.shipmentDraftId, session);
  const selectedQr = operatorPaymentsActive()
    ? await BranchPaymentQr.findOne({ _id: input.qrAccountId, branchId: input.branchId, version: input.qrVersion, isActive: true }).session(session).lean().exec()
    : null;
  if (operatorPaymentsActive() && (!selectedQr?.payeeName || !selectedQr.upiId || !selectedQr.image?.storageKey)) {
    throw new ShipmentQrPaymentError("The receiving QR account changed or is unavailable. Refresh the payment details.", 409, "QR_ACCOUNT_CHANGED");
  }
  let payment: InstanceType<typeof ShipmentQrPayment> | undefined;
  [payment] = await ShipmentQrPayment.create([{
      tenantId,
      audience: input.audience,
      paymentPurpose,
      targetKey,
      businessAccountId: input.businessAccountId ?? null,
      branchId: input.branchId,
      shipmentDraftId: input.shipmentDraftId,
      amendmentId: input.amendmentId ?? null,
      publicBookingId: input.publicBookingId ?? null,
      publicReference: input.publicReference ?? "",
      customerName: input.customerName ?? "",
      customerEmail: input.customerEmail ?? "",
      amountMinor: input.amountMinor,
      amountPaidMinor: input.amountPaidMinor,
      walletAmountMinor,
      shipmentTotalMinor,
      currency: "INR",
      pricingHash: input.pricingHash,
      pricingRevision: input.pricingRevision ?? 0,
      ...(selectedQr ? {
        qrAccountId: selectedQr._id,
        payeeSnapshot: { payeeName: selectedQr.payeeName, upiId: selectedQr.upiId, slot: selectedQr.slot, version: selectedQr.version },
      } : {}),
      utr: input.utr.trim(),
      normalizedReference,
      status: "SUBMITTED",
      attemptNumber,
      isActive: true,
      idempotencyKey: input.idempotencyKey,
      submittedBy: input.submittedBy ?? null,
      submittedAt: new Date()
    }], { session });
  if (!payment) throw new ShipmentQrPaymentError("The payment reference could not be saved.", 500);
  if (currentWalletFlags().referenceRegistryReady) await claimQrReference(payment.utr, `SHIPMENT_QR:${payment._id}`, session);

  if (amendment) {
    const previousReferenceId = amendment.paymentReferenceId;
    const previousAttempts = Array.isArray(amendment.paymentMetadata?.previousAttempts)
      ? amendment.paymentMetadata.previousAttempts
      : [];
    const update = await ShipmentAmendment.updateOne(
      { _id: amendment._id, status: "AWAITING_PAYMENT" },
      {
        $set: {
          paymentSource: "STATIC_QR",
          paymentStatus: "PENDING_VERIFICATION",
          paymentReferenceId: payment._id,
          paymentMetadata: {
            previousAttempts: previousReferenceId
              ? [...previousAttempts, { qrPaymentId: previousReferenceId, replacedAt: new Date() }]
              : previousAttempts
          }
        }
      },
      { runValidators: true, session }
    ).exec();
    if (update.matchedCount !== 1) {
      throw new ShipmentQrPaymentError("This amendment is no longer awaiting payment.", 409, "QR_PAYMENT_AMENDMENT_STATE_INVALID");
    }
  }

  // A retry after rejection keeps the booking's funding row, but points it at
  // the new attempt. The old reference remains in previousAttempts for audit.
  if (funding && funding.source === "STATIC_QR" && funding.status !== "RELEASED") {
    const update = await ShipmentFunding.updateOne(
      { _id: funding._id },
      {
        $set: { sourceReferenceId: payment._id, releaseReason: "" },
        $inc: { version: 1 },
        $push: {
          previousAttempts: {
            bookingAttemptId: funding.bookingAttemptId,
            source: funding.source,
            sourceReferenceId: funding.sourceReferenceId ?? null,
            amountMinor: funding.amountMinor,
            pricingHash: funding.pricingHash,
            securedAt: funding.securedAt,
            releasedAt: new Date(),
            releaseReason: "Payment reference replaced by a new QR submission."
          }
        }
      },
      { session }
    ).exec();
    if (update.matchedCount !== 1) {
      throw new ShipmentQrPaymentError("The shipment funding record changed. Refresh its payment status and retry.", 409, "QR_PAYMENT_FUNDING_CONFLICT");
    }
    const chargeUpdate = await ShipmentCharge.updateOne(
      { shipmentDraftId: input.shipmentDraftId },
      { $set: { paymentSource: "STATIC_QR", customerChargeStatus: "PENDING_VERIFICATION" } },
      { session }
    ).exec();
    if (chargeUpdate.matchedCount !== 1) {
      throw new ShipmentQrPaymentError("The shipment charge record could not be updated. Refresh its payment status and retry.", 409, "QR_PAYMENT_FUNDING_CONFLICT");
    }
  }

  return { payment, created: true };
}

async function resolveDuplicateShipmentQrPaymentSubmission(
  error: unknown,
  input: ShipmentQrPaymentSubmissionInput
): Promise<{ payment: InstanceType<typeof ShipmentQrPayment>; created: boolean }> {
  if (!error || typeof error !== "object") throw error;
  const duplicateError = error as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
    message?: string;
  };
  if (duplicateError.code !== 11000) throw error;
  const keyPattern = duplicateError.keyPattern ?? {};
  const indexMessage = duplicateError.message ?? "";
  const targetKey = shipmentQrPaymentTargetKey(input.shipmentDraftId, input.amendmentId);
  const normalizedReference = normalizeQrPaymentReference(input.utr);

  if (isShipmentQrPaymentReferenceDuplicate(error)) {
    throw new ShipmentQrPaymentError(
      "That bank reference has already been used. Check the UTR and try again.",
      409,
      "QR_PAYMENT_REFERENCE_DUPLICATE"
    );
  }
  if (isLegacyShipmentQrPaymentIndexDuplicate(error)) {
    throw new ShipmentQrPaymentError(
      "QR payment database indexes are out of date. Ask an administrator to audit and migrate the offline payment indexes before retrying.",
      503,
      "QR_PAYMENT_INDEX_MIGRATION_REQUIRED"
    );
  }

  const idempotencyConflict = "idempotencyKey" in keyPattern
    || indexMessage.includes("tenant_qr_payment_idempotency");
  if (idempotencyConflict) {
    const duplicateIdempotent = await ShipmentQrPayment.findOne({ idempotencyKey: input.idempotencyKey }).exec();
    if (duplicateIdempotent?.targetKey === targetKey
      && duplicateIdempotent.normalizedReference === normalizedReference) {
      return { payment: duplicateIdempotent, created: false };
    }
    throw new ShipmentQrPaymentError(
      "This payment submission key was already used. Refresh the amendment and submit the payment again.",
      409,
      "QR_PAYMENT_IDEMPOTENCY_MISMATCH"
    );
  }

  const targetAttemptConflict = "targetKey" in keyPattern
    || indexMessage.includes("tenant_qr_payment_one_active_target_attempt")
    || indexMessage.includes("tenant_qr_payment_target_attempt_number");
  if (targetAttemptConflict) {
    const activeAfterConflict = await ShipmentQrPayment.findOne({
      ...paymentTargetFilter(targetKey, input.shipmentDraftId),
      isActive: true
    }).exec();
    if (activeAfterConflict?.status === "APPROVED") {
      throw new ShipmentQrPaymentError("This payment is already verified.", 409, "QR_PAYMENT_ALREADY_PAID");
    }
    if (activeAfterConflict?.status === "SUBMITTED") {
      if (activeAfterConflict.normalizedReference === normalizedReference) {
        return { payment: activeAfterConflict, created: false };
      }
      throw new ShipmentQrPaymentError(
        "Another payment reference is already awaiting verification for this amendment. Refresh its payment status before trying again.",
        409,
        "QR_PAYMENT_ALREADY_SUBMITTED"
      );
    }
  }

  console.error("QR payment submission hit an unrecognized duplicate-key index.", {
    keyPattern: duplicateError.keyPattern ?? null
  });
  throw new ShipmentQrPaymentError(
    "The payment submission conflicted with another attempt. Refresh the amendment and check its payment status before retrying.",
    409,
    "QR_PAYMENT_SUBMISSION_CONFLICT"
  );
}

export async function createShipmentQrPaymentSubmission(input: ShipmentQrPaymentSubmissionInput) {
  const session = await mongoose.startSession();
  let result: { payment: InstanceType<typeof ShipmentQrPayment>; created: boolean } | undefined;
  let transactionFailed = false;
  let transactionError: unknown;
  try {
    await session.withTransaction(async () => {
      result = await createShipmentQrPaymentSubmissionInTransaction(input, session);
    }, {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
      readPreference: "primary"
    });
  } catch (error) {
    transactionFailed = true;
    transactionError = error;
  } finally {
    await session.endSession();
  }

  if (transactionFailed) return (await resolveDuplicateShipmentQrPaymentSubmission(transactionError, input)).payment;
  if (!result) throw new ShipmentQrPaymentError("The payment reference could not be saved.", 500);

  const { payment, created } = result;
  if (!created) return payment;
  const paymentPurpose: ShipmentQrPaymentPurpose = input.amendmentId ? "SHIPMENT_AMENDMENT" : "SHIPMENT_BOOKING";
  const href = `/dashboard/payments/qr-verification?paymentId=${String(payment._id)}`;
  await notifyBranchOperationsStaff(input.branchId, {
    type: "STATIC_QR_PAYMENT_SUBMITTED",
    title: "Static QR payment submitted",
    message: `${input.publicReference || input.shipmentDraftId} submitted UTR ${payment.utr} for verification.`,
    href,
    idempotencyKey: `STATIC_QR_SUBMITTED:${String(payment._id)}`,
    metadata: {
      qrPaymentId: payment._id,
      shipmentDraftId: input.shipmentDraftId,
      amendmentId: input.amendmentId ?? null,
      paymentPurpose,
      amountMinor: payment.amountMinor
    }
  }).catch((error) => console.error("QR payment submission notification failed.", error));

  return payment;
}

export async function reviewShipmentQrPayment(input: {
  paymentId: mongoose.Types.ObjectId;
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
  internalNotes?: string;
  userId: mongoose.Types.ObjectId;
  allowedBranchIds?: string[] | null;
}) {
  if (input.allowedBranchIds && input.allowedBranchIds.length === 0) {
    throw new ShipmentQrPaymentError("This payment is outside your branch access.", 403, "QR_PAYMENT_BRANCH_FORBIDDEN");
  }
  const branchFilter = input.allowedBranchIds
    ? { branchId: { $in: input.allowedBranchIds.filter((id) => mongoose.Types.ObjectId.isValid(id)) } }
    : {};
  const session = await mongoose.startSession();
  try {
    let updated: InstanceType<typeof ShipmentQrPayment> | null = null;
    await session.withTransaction(async () => {
      const payment = await ShipmentQrPayment.findOne({ _id: input.paymentId, status: "SUBMITTED", ...branchFilter }).session(session).exec();
      if (!payment) throw new ShipmentQrPaymentError("This payment is no longer awaiting verification.", 409, "QR_PAYMENT_NOT_PENDING");
      // Also protect approvals of submissions created before the registry was activated.
      if (currentWalletFlags().referenceRegistryReady && input.decision === "APPROVE") {
        await claimQrReference(payment.utr, `SHIPMENT_QR:${payment._id}`, session);
      }

      const reason = (input.rejectionReason ?? "").trim();
      if (input.decision === "REJECT" && reason.length < 3) {
        throw new ShipmentQrPaymentError("Enter a reason so the customer can correct this payment.", 400, "QR_PAYMENT_REJECTION_REASON_REQUIRED");
      }
      if (payment.paymentPurpose === "SHIPMENT_AMENDMENT") {
        if (!payment.amendmentId) {
          throw new ShipmentQrPaymentError("The amendment payment target is missing.", 409, "QR_PAYMENT_AMENDMENT_NOT_FOUND");
        }
        const amendment = await ShipmentAmendment.findOne({
          _id: payment.amendmentId,
          shipmentDraftId: payment.shipmentDraftId,
          paymentReferenceId: payment._id
        }).session(session).exec();
        if (!amendment || amendment.paymentAmountMinor !== payment.amountMinor) {
          throw new ShipmentQrPaymentError("The amendment no longer references this payment.", 409, "QR_PAYMENT_FUNDING_MISSING");
        }
        if (input.decision === "APPROVE") {
          if (payment.amountPaidMinor !== payment.amountMinor) {
            throw new ShipmentQrPaymentError(
              "The amount received does not match the amendment total. Reject it and ask the customer to pay the balance.",
              409,
              "QR_PAYMENT_AMOUNT_MISMATCH"
            );
          }
          const secured = await ShipmentAmendment.updateOne(
            { _id: amendment._id, status: "AWAITING_PAYMENT", paymentStatus: "PENDING_VERIFICATION" },
            {
              $set: {
                status: "PAYMENT_SECURED",
                paymentStatus: "SECURED",
                paymentSource: "STATIC_QR",
                paymentSecuredAt: new Date()
              }
            },
            { session, runValidators: true }
          ).exec();
          if (secured.modifiedCount !== 1) {
            throw new ShipmentQrPaymentError("The amendment payment state changed during review.", 409, "QR_PAYMENT_REVIEW_CONFLICT");
          }
        } else {
          await ShipmentAmendment.updateOne(
            { _id: amendment._id, status: "AWAITING_PAYMENT", paymentStatus: "PENDING_VERIFICATION" },
            {
              $set: {
                paymentStatus: "AWAITING_PAYMENT",
                paymentReferenceId: null,
                "paymentMetadata.lastRejectionReason": reason
              }
            },
            { session, runValidators: true }
          ).exec();
        }
      } else if (input.decision === "APPROVE") {
        if (payment.amountPaidMinor !== payment.amountMinor) {
          throw new ShipmentQrPaymentError(
            "The amount received does not match the shipment total. Reject it and ask the customer to pay the balance.",
            409,
            "QR_PAYMENT_AMOUNT_MISMATCH"
          );
        }
        const funding = await ShipmentFunding.findOne({
          shipmentDraftId: payment.shipmentDraftId,
          $or: [
            { source: "STATIC_QR", sourceReferenceId: payment._id },
            { qrPaymentId: payment._id },
          ]
        }).session(session).exec();
        if (!funding) {
          throw new ShipmentQrPaymentError("The shipment funding does not reference this payment.", 409, "QR_PAYMENT_FUNDING_MISSING");
        }
        const mixedWalletQr = Boolean(funding.qrPaymentId);
        if (mixedWalletQr) {
          if (
            funding.source !== "BUSINESS_WALLET" ||
            !payment.businessAccountId ||
            payment.walletAmountMinor <= 0 ||
            payment.amountMinor + payment.walletAmountMinor !== funding.amountMinor ||
            funding.qrAmountMinor !== payment.amountMinor ||
            funding.walletAmountMinor !== payment.walletAmountMinor
          ) {
            throw new ShipmentQrPaymentError("The mixed wallet and QR amounts do not match the secured shipment total.", 409, "QR_PAYMENT_FUNDING_MISMATCH");
          }
          const reservation = await WalletReservation.findOne({
            _id: funding.sourceReferenceId,
            shipmentDraftId: payment.shipmentDraftId,
            businessAccountId: payment.businessAccountId,
            branchId: payment.branchId,
            amountMinor: payment.walletAmountMinor,
            status: { $in: ["HELD", "COMPLETED"] },
          }).session(session).exec();
          if (!reservation) throw new ShipmentQrPaymentError("The wallet portion is not fully secured for this shipment.", 409, "QR_PAYMENT_WALLET_FUNDING_MISSING");
          // Older mixed bookings may have skipped the common booking-completion
          // dispatcher. The exact funding link and payment amounts above make it
          // safe to finalize that already-held wallet portion during review.
          if (reservation.status === "HELD") {
            await settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "COMPLETE", input.userId, session);
          }
        } else if (funding.source !== "STATIC_QR" || String(funding.sourceReferenceId) !== String(payment._id)) {
          throw new ShipmentQrPaymentError("The shipment funding does not reference this payment.", 409, "QR_PAYMENT_FUNDING_MISSING");
        }
        if (funding.status === "COMPLETED") {
          throw new ShipmentQrPaymentError("This shipment is already marked paid.", 409, "QR_PAYMENT_ALREADY_PAID");
        }
        const openRecovery = mixedWalletQr
          ? await WalletRecovery.exists({ shipmentDraftId: payment.shipmentDraftId, status: { $ne: "RESOLVED" } }).session(session)
          : null;
        if (openRecovery) {
          await markShipmentPaymentReviewRequiredForRecovery({ shipmentDraftId: payment.shipmentDraftId, session });
        } else {
          const completed = await ShipmentFunding.updateOne(
            { _id: funding._id, status: { $in: ["PENDING_VERIFICATION", "REVIEW_REQUIRED"] }, version: funding.version },
            { $set: { status: "COMPLETED", completedAt: new Date(), releaseReason: "" }, $inc: { version: 1 } },
            { session, runValidators: true }
          ).exec();
          if (completed.modifiedCount !== 1) throw new ShipmentQrPaymentError("The shipment funding state changed during verification.", 409, "QR_PAYMENT_REVIEW_CONFLICT");
          await ShipmentCharge.updateOne(
            { shipmentDraftId: payment.shipmentDraftId },
            { $set: { customerChargeStatus: "COMPLETED" } },
            { session, runValidators: true }
          ).exec();
          await ShipmentInvoice.updateOne(
            { shipmentDraftId: payment.shipmentDraftId, paymentStatus: "PENDING_VERIFICATION" },
            { $set: { paymentStatus: "PAID" } },
            { session, runValidators: true }
          ).exec();
        }
      } else {
        const mixedFunding = await ShipmentFunding.findOne({ shipmentDraftId: payment.shipmentDraftId, qrPaymentId: payment._id }).session(session).exec();
        if (mixedFunding) {
          if (
            mixedFunding.source !== "BUSINESS_WALLET" ||
            !payment.businessAccountId ||
            payment.walletAmountMinor <= 0 ||
            payment.amountMinor + payment.walletAmountMinor !== mixedFunding.amountMinor ||
            mixedFunding.qrAmountMinor !== payment.amountMinor ||
            mixedFunding.walletAmountMinor !== payment.walletAmountMinor
          ) {
            throw new ShipmentQrPaymentError("The rejected QR payment does not match its wallet-funded shipment.", 409, "QR_PAYMENT_FUNDING_MISMATCH");
          }
          const reservation = await WalletReservation.findOne({
            _id: mixedFunding.sourceReferenceId,
            shipmentDraftId: payment.shipmentDraftId,
            businessAccountId: payment.businessAccountId,
            branchId: payment.branchId,
            amountMinor: payment.walletAmountMinor,
            status: { $in: ["HELD", "COMPLETED"] },
          }).session(session).exec();
          if (!reservation) throw new ShipmentQrPaymentError("The wallet portion is not fully secured for this shipment.", 409, "QR_PAYMENT_WALLET_FUNDING_MISSING");
          if (reservation.status === "HELD") {
            await settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "COMPLETE", input.userId, session);
          }
          await createQrPaymentRecovery({
            businessAccountId: payment.businessAccountId,
            branchId: payment.branchId,
            shipmentDraftId: payment.shipmentDraftId,
            paymentId: payment._id as mongoose.Types.ObjectId,
            amountMinor: payment.amountMinor,
            actor: input.userId,
            session,
          });
        } else {
          const directFunding = operatorPaymentsActive() ? await ShipmentFunding.findOne({
            shipmentDraftId: payment.shipmentDraftId, source: "STATIC_QR", sourceReferenceId: payment._id,
          }).session(session).exec() : null;
          if (directFunding && payment.businessAccountId && await DpdShipment.exists({ shipmentDraftId: payment.shipmentDraftId }).session(session)) {
            await createQrPaymentRecovery({ businessAccountId: payment.businessAccountId, branchId: payment.branchId,
              shipmentDraftId: payment.shipmentDraftId, paymentId: payment._id as mongoose.Types.ObjectId,
              amountMinor: payment.amountMinor, actor: input.userId, session });
          }
          await ShipmentFunding.updateOne(
            { shipmentDraftId: payment.shipmentDraftId, source: "STATIC_QR", sourceReferenceId: payment._id },
            { $set: { releaseReason: `QR payment rejected: ${reason}` }, $inc: { version: 1 } },
            { session, runValidators: true }
          ).exec();
        }
      }

      updated = await ShipmentQrPayment.findOneAndUpdate(
        { _id: payment._id, status: "SUBMITTED" },
        {
          $set: {
            status: input.decision === "APPROVE" ? "APPROVED" : "REJECTED",
            isActive: input.decision === "APPROVE",
            reviewedBy: input.userId,
            reviewedAt: new Date(),
            rejectionReason: input.decision === "REJECT" ? (input.rejectionReason ?? "").trim() : "",
            internalNotes: (input.internalNotes ?? "").trim()
          }
        },
        { returnDocument: "after", runValidators: true, session }
      ).exec();
      if (!updated) throw new ShipmentQrPaymentError("This payment changed while it was being reviewed.", 409, "QR_PAYMENT_REVIEW_CONFLICT");
      if (currentWalletFlags().referenceRegistryReady && input.decision === "REJECT") await releaseQrReference(payment.utr, `SHIPMENT_QR:${payment._id}`, session);
      await PublicShipmentBooking.updateOne(
        { qrPaymentId: payment._id },
        {
          $set: {
            paymentVerificationStatus: input.decision === "APPROVE" ? "APPROVED" : "REJECTED",
            paymentRejectionReason: input.decision === "REJECT" ? (input.rejectionReason ?? "").trim() : ""
          }
        },
        { session }
      ).exec();
    });
    if (!updated) throw new ShipmentQrPaymentError("The payment could not be reviewed.", 500);
    const result = updated as InstanceType<typeof ShipmentQrPayment>;

    await recordAudit({
      action: input.decision === "APPROVE" ? "SHIPMENT_QR_PAYMENT_APPROVED" : "SHIPMENT_QR_PAYMENT_REJECTED",
      entityType: "SHIPMENT_QR_PAYMENT",
      entityId: result._id as mongoose.Types.ObjectId,
      performedBy: input.userId,
      businessAccountId: result.businessAccountId ?? null,
      metadata: {
        shipmentDraftId: result.shipmentDraftId,
        amendmentId: result.amendmentId ?? null,
        paymentPurpose: result.paymentPurpose,
        amountMinor: result.amountMinor,
        rejectionReason: result.rejectionReason
      }
    });

    const href = `/dashboard/shipments/${String(result.shipmentDraftId)}`;
    const notificationType = input.decision === "APPROVE" ? "STATIC_QR_PAYMENT_APPROVED" : "STATIC_QR_PAYMENT_REJECTED";
    const title = input.decision === "APPROVE" ? "QR payment verified" : "QR payment needs attention";
    const message = input.decision === "APPROVE"
      ? result.paymentPurpose === "SHIPMENT_AMENDMENT"
        ? `Amendment payment ${result.utr} was verified and is ready for staff review.`
        : `Payment ${result.utr} was verified and the shipment is fully paid.`
      : `Payment ${result.utr} was rejected. ${result.rejectionReason}`;
    if (result.businessAccountId) {
      await notifyBusinessShipmentMembers(result.businessAccountId, {
        type: notificationType,
        title,
        message,
        href,
        idempotencyKey: `STATIC_QR_REVIEWED:${String(result._id)}`,
        metadata: { qrPaymentId: result._id, shipmentDraftId: result.shipmentDraftId }
      }).catch((error) => console.error("QR payment review notification failed.", error));
    }
    if (result.paymentPurpose === "SHIPMENT_AMENDMENT" && input.decision === "APPROVE" && result.amendmentId) {
      await notifyBranchOperationsStaff(result.branchId, {
        type: "SHIPMENT_AMENDMENT_REQUESTED",
        title: "Amendment payment verified",
        message: `Payment ${result.utr} was verified. The shipment amendment is ready for staff review.`,
        href: `/dashboard/amendments#amendment-${String(result.amendmentId)}`,
        idempotencyKey: `STATIC_QR_AMENDMENT_READY:${String(result._id)}`,
        metadata: {
          qrPaymentId: result._id,
          amendmentId: result.amendmentId,
          shipmentDraftId: result.shipmentDraftId,
          paymentPurpose: result.paymentPurpose
        }
      }).catch((error) => console.error("Verified amendment notification failed.", error));
    }
    // Public customers have no portal account, so the notification audience
    // above cannot reach them. Email the address captured on the booking.
    if (!result.businessAccountId && result.customerEmail) {
      await enqueueEmails({
        notificationType,
        idempotencyKey: `STATIC_QR_REVIEW_CUSTOMER:${String(result._id)}`,
        recipients: [{ email: result.customerEmail, name: result.customerName }],
        subject: title,
        templateKey: notificationType,
        payload: {
          title,
          message,
          href,
          qrPaymentId: result._id,
          shipmentDraftId: result.shipmentDraftId,
          utr: result.utr,
          rejectionReason: result.rejectionReason
        }
      }).catch((error) => console.error("QR payment customer email could not be queued.", error));
    }
    return result;
  } finally {
    await session.endSession();
  }
}

export async function bulkReviewShipmentQrPayments(input: {
  paymentIds: mongoose.Types.ObjectId[];
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
  internalNotes?: string;
  userId: mongoose.Types.ObjectId;
  allowedBranchIds?: string[] | null;
}) {
  if (!input.paymentIds.length) {
    throw new ShipmentQrPaymentError("Select at least one payment to review.", 400, "QR_BULK_REVIEW_EMPTY");
  }
  const succeeded: string[] = [];
  const failed: Array<{ id: string; message: string }> = [];
  for (const paymentId of input.paymentIds) {
    try {
      const payment = await reviewShipmentQrPayment({
        paymentId,
        decision: input.decision,
        rejectionReason: input.rejectionReason,
        internalNotes: input.internalNotes,
        userId: input.userId,
        allowedBranchIds: input.allowedBranchIds
      });
      succeeded.push(String(payment._id));
    } catch (error) {
      failed.push({
        id: String(paymentId),
        message: error instanceof Error ? error.message : "The payment could not be reviewed."
      });
    }
  }
  return { succeeded, failed };
}

function qrPaymentFilter(input: { status?: string; branchIds?: string[] | null }) {
  const filter: Record<string, unknown> = {};
  if (input.status && input.status !== "ALL") filter.status = input.status;
  if (input.branchIds) filter.branchId = { $in: input.branchIds.filter((id) => mongoose.Types.ObjectId.isValid(id)) };
  return filter;
}

export async function countShipmentQrPayments(input: { status?: string; branchIds?: string[] | null }) {
  return ShipmentQrPayment.countDocuments(qrPaymentFilter(input)).exec();
}

export async function listShipmentQrPayments(input: {
  status?: string;
  branchIds?: string[] | null;
  limit?: number;
  page?: number;
}) {
  const filter = qrPaymentFilter(input);
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 250);
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const rows = await ShipmentQrPayment.find(filter)
    .sort({ submittedAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean()
    .exec();
  const draftIds = [...new Set(rows.map((row) => String(row.shipmentDraftId)))];
  const [drafts, shipments] = draftIds.length ? await Promise.all([
    ShipmentDraft.find({ _id: { $in: draftIds } })
      .select("_id customerType allocatedTrackingNumber consigneeEnteredAddress.companyName consigneeEnteredAddress.contactName consigneeEnteredAddress.townOrCity consigneeEnteredAddress.countryCode")
      .lean()
      .exec(),
    DpdShipment.find({ shipmentDraftId: { $in: draftIds } })
      .select("shipmentDraftId swiftlineTrackingNumber paymentSource")
      .lean()
      .exec()
  ]) : [[], []];
  const draftById = new Map(drafts.map((draft) => [String(draft._id), draft]));
  const shipmentByDraft = new Map(shipments.map((shipment) => [String(shipment.shipmentDraftId), shipment]));
  return rows.map((row) => {
    const draft = draftById.get(String(row.shipmentDraftId));
    const shipment = shipmentByDraft.get(String(row.shipmentDraftId));
    return {
      id: String(row._id),
      audience: row.audience,
      paymentPurpose: row.paymentPurpose ?? "SHIPMENT_BOOKING",
      amendmentId: row.amendmentId ? String(row.amendmentId) : null,
      publicReference: row.publicReference,
      customerName: row.customerName,
      customerEmail: row.customerEmail,
      branchId: String(row.branchId),
      shipmentDraftId: String(row.shipmentDraftId),
      trackingNumber: shipment?.swiftlineTrackingNumber || draft?.allocatedTrackingNumber || "",
      consigneeName: draft?.consigneeEnteredAddress?.contactName
        || draft?.consigneeEnteredAddress?.companyName
        || "",
      destination: draft?.consigneeEnteredAddress?.townOrCity || "",
      amountMinor: row.amountMinor,
      amountPaidMinor: row.amountPaidMinor,
      currency: row.currency,
      utr: row.utr,
      status: row.status,
      attemptNumber: row.attemptNumber,
      submittedAt: row.submittedAt,
      reviewedAt: row.reviewedAt,
      rejectionReason: row.rejectionReason
    };
  });
}

/** True while a shipment is booked but its static QR reference is unverified. */
export async function isShipmentQrPaymentPending(shipmentDraftId: mongoose.Types.ObjectId) {
  const funding = await ShipmentFunding.findOne({ shipmentDraftId, source: "STATIC_QR" })
    .select("status")
    .lean()
    .exec();
  return funding?.status === "PENDING_VERIFICATION";
}
