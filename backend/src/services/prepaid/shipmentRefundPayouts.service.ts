import mongoose from "mongoose";
import { walletRefundSplit } from "./wallet.service.js";
import { isHistoricalWalletBooking, assertHistoricalRefundNotStarted } from "./walletCutover.service.js";
import { BusinessAccount } from "../../models/businessAccount.model.js";
import type { CounterPaymentMethod } from "../../models/counterPayment.model.js";
import { ShipmentAmendment } from "../../models/shipmentAmendment.model.js";
import { ShipmentCancellation } from "../../models/shipmentCancellation.model.js";
import { DpdShipment } from "../../models/dpdShipment.model.js";
import { ShipmentDraft } from "../../models/shipmentDraft.model.js";
import {
  ShipmentRefundPayout,
  type IShipmentRefundPayout,
  type ShipmentRefundPayoutPurpose
} from "../../models/shipmentRefundPayout.model.js";
import { recordAudit } from "../audit/recordAudit.js";
import { getTenantIdForWrite } from "../tenantScope.service.js";

export class ShipmentRefundPayoutError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = "REFUND_PAYOUT_INVALID") {
    super(message);
    this.name = "ShipmentRefundPayoutError";
  }
}

export function serializeShipmentRefundPayout(payout: IShipmentRefundPayout) {
  return {
    id: String(payout._id),
    purpose: payout.purpose,
    targetKey: payout.targetKey,
    shipmentDraftId: String(payout.shipmentDraftId),
    cancellationId: payout.cancellationId ? String(payout.cancellationId) : null,
    amendmentId: payout.amendmentId ? String(payout.amendmentId) : null,
    branchId: String(payout.branchId),
    amountMinor: payout.amountMinor,
    currency: payout.currency,
    method: payout.method,
    reference: payout.reference,
    note: payout.note,
    status: payout.status,
    recordedBy: String(payout.recordedBy),
    recordedAt: payout.recordedAt,
    verifiedBy: payout.verifiedBy ? String(payout.verifiedBy) : null,
    verifiedAt: payout.verifiedAt ?? null,
    rejectedBy: payout.rejectedBy ? String(payout.rejectedBy) : null,
    rejectedAt: payout.rejectedAt ?? null,
    rejectionReason: payout.rejectionReason
  };
}

export async function recordShipmentRefundPayout(input: {
  purpose: ShipmentRefundPayoutPurpose;
  cancellationId?: mongoose.Types.ObjectId;
  amendmentId?: mongoose.Types.ObjectId;
  amountMinor: number;
  method: CounterPaymentMethod;
  reference?: string;
  note?: string;
  recordedBy: mongoose.Types.ObjectId;
  idempotencyKey: string;
  pendingAction?: "APPROVE" | "REJECT";
  reviewNote?: string;
  session?: mongoose.ClientSession;
}) {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new ShipmentRefundPayoutError("Refund amount must be a positive amount.", 400, "REFUND_AMOUNT_INVALID");
  }
  if (input.method !== "CASH" && !input.reference?.trim()) {
    throw new ShipmentRefundPayoutError("Enter the bank, UPI, card, or cheque reference for this refund.", 400, "REFUND_REFERENCE_REQUIRED");
  }
  const reference = input.reference?.trim() ?? "";
  const existing = await ShipmentRefundPayout.findOne({ idempotencyKey: input.idempotencyKey }).exec();
  let idempotencyKey = input.idempotencyKey;
  if (existing && existing.status !== "REJECTED") {
    if (existing.amountMinor !== input.amountMinor || existing.method !== input.method || existing.reference !== reference) {
      throw new ShipmentRefundPayoutError("This idempotency key was used for a different refund.", 409, "REFUND_IDEMPOTENCY_MISMATCH");
    }
    return existing;
  }
  if (existing) idempotencyKey = `${input.idempotencyKey}:retry:${new mongoose.Types.ObjectId().toString()}`;

  const [cancellation, amendment] = await Promise.all([
    input.cancellationId ? ShipmentCancellation.findById(input.cancellationId).session(input.session ?? null).exec() : null,
    input.amendmentId ? ShipmentAmendment.findById(input.amendmentId).session(input.session ?? null).exec() : null
  ]);
  if (input.purpose === "CANCELLATION") {
    if (!cancellation || !["REQUESTED", "AWAITING_REFUND_VERIFICATION"].includes(cancellation.status)) {
      throw new ShipmentRefundPayoutError("This cancellation cannot accept a refund payout.", 409, "REFUND_TARGET_STATE_INVALID");
    }
    const split = await walletRefundSplit(cancellation.shipmentDraftId, cancellation.refundableAmountMinor ?? 0, input.session);
    if (split.externalMinor !== input.amountMinor) {
      throw new ShipmentRefundPayoutError("The refund amount no longer matches the reviewed cancellation.", 409, "REFUND_AMOUNT_CHANGED");
    }
  } else {
    if (!amendment || !["REQUESTED", "PAYMENT_SECURED"].includes(amendment.status)) {
      throw new ShipmentRefundPayoutError("This amendment cannot accept a refund payout.", 409, "REFUND_TARGET_STATE_INVALID");
    }
    const delta = (amendment.fundingPreview as { deltaAmountMinor?: unknown } | null)?.deltaAmountMinor;
    const split = typeof delta === "number" && delta < 0 ? await walletRefundSplit(amendment.shipmentDraftId, -delta, input.session) : null;
    if (!split || split.externalMinor !== input.amountMinor) {
      throw new ShipmentRefundPayoutError("The refund amount no longer matches the amendment reduction.", 409, "REFUND_AMOUNT_CHANGED");
    }
  }
  const target = input.purpose === "CANCELLATION" ? cancellation : amendment;
  if (!target) throw new ShipmentRefundPayoutError("Refund target not found.", 404, "REFUND_TARGET_NOT_FOUND");
  if (await isHistoricalWalletBooking(target.shipmentDraftId, input.session)) {
    await assertHistoricalRefundNotStarted(target.shipmentDraftId, input.session);
  }

  const tenantId = await getTenantIdForWrite();
  const targetKey = `${input.purpose}:${String(target._id)}`;
  const active = await ShipmentRefundPayout.findOne({
    targetKey,
    status: { $in: ["PENDING_VERIFICATION", "VERIFIED"] }
  }).session(input.session ?? null).exec();
  if (active) {
    if (active.amountMinor === input.amountMinor && active.method === input.method && active.reference === reference) {
      return active;
    }
    throw new ShipmentRefundPayoutError("A refund payout is already pending or verified for this target.", 409, "REFUND_PAYOUT_ALREADY_ACTIVE");
  }

  let payout: InstanceType<typeof ShipmentRefundPayout> | undefined;
  try {
    [payout] = await ShipmentRefundPayout.create([{
      tenantId,
      purpose: input.purpose,
      targetKey,
      shipmentDraftId: target.shipmentDraftId,
      cancellationId: input.cancellationId ?? null,
      amendmentId: input.amendmentId ?? null,
      businessAccountId: target.businessAccountId,
      branchId: target.branchId,
      amountMinor: input.amountMinor,
      currency: "INR",
      method: input.method,
      reference,
      note: input.note?.trim() ?? "",
      status: "PENDING_VERIFICATION",
      recordedBy: input.recordedBy,
      recordedAt: new Date(),
      idempotencyKey,
      version: 0
    }], { session: input.session });
  } catch (error) {
    if ((error as { code?: unknown }).code === 11000) {
      throw new ShipmentRefundPayoutError("A refund payout is already pending or verified for this target.", 409, "REFUND_PAYOUT_ALREADY_ACTIVE");
    }
    throw error;
  }
  if (!payout) throw new ShipmentRefundPayoutError("Refund payout could not be recorded.", 500);

  if (cancellation) {
    await ShipmentCancellation.updateOne(
      { _id: cancellation._id },
      {
        $set: {
          status: "AWAITING_REFUND_VERIFICATION",
          paymentRefundStatus: "PENDING_VERIFICATION",
          paymentRefundAmountMinor: input.amountMinor,
          paymentRefundReference: input.reference?.trim() ?? "",
          refundPayoutId: payout._id
        }
      },
      { runValidators: true, session: input.session }
    ).exec();
  } else if (amendment) {
    await ShipmentAmendment.updateOne(
      { _id: amendment._id },
      {
        $set: {
          refundStatus: "PENDING_VERIFICATION",
          refundPayoutId: payout._id,
          refundRequestedAt: new Date(),
          refundMetadata: {
            pendingAction: input.pendingAction ?? "APPROVE",
            reviewNote: input.reviewNote?.trim() ?? ""
          }
        }
      },
      { runValidators: true, session: input.session }
    ).exec();
  }
  await recordAudit({
    action: "SHIPMENT_REFUND_PAYOUT_RECORDED",
    entityType: "SHIPMENT_REFUND_PAYOUT",
    entityId: payout._id as mongoose.Types.ObjectId,
    businessAccountId: payout.businessAccountId,
    performedBy: input.recordedBy,
    metadata: {
      purpose: payout.purpose,
      cancellationId: payout.cancellationId,
      amendmentId: payout.amendmentId,
      amountMinor: payout.amountMinor,
      method: payout.method,
      reference: payout.reference
    },
    session: input.session
  });
  return payout;
}

function queueFilter(input: { status?: string; branchIds?: string[] | null }) {
  const filter: Record<string, unknown> = {};
  if (input.status && input.status !== "ALL") filter.status = input.status;
  if (input.branchIds) filter.branchId = { $in: input.branchIds.filter((id) => mongoose.Types.ObjectId.isValid(id)) };
  return filter;
}

export async function listShipmentRefundPayouts(input: { status?: string; branchIds?: string[] | null; limit?: number; page?: number }) {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 250);
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const rows = await ShipmentRefundPayout.find(queueFilter(input))
    .sort({ recordedAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .exec();
  const accountIds = [...new Set(rows.map((payout) => String(payout.businessAccountId)))];
  const shipmentDraftIds = [...new Set(rows.map((payout) => String(payout.shipmentDraftId)))];
  const [accounts, drafts, shipments] = await Promise.all([
    accountIds.length
      ? BusinessAccount.find({ _id: { $in: accountIds } })
      .select("_id accountKind company.companyName")
      .lean()
      .exec()
      : Promise.resolve([]),
    ShipmentDraft.find({ _id: { $in: shipmentDraftIds } })
      .select("_id allocatedTrackingNumber")
      .lean()
      .exec(),
    DpdShipment.find({ shipmentDraftId: { $in: shipmentDraftIds } })
      .select("shipmentDraftId swiftlineTrackingNumber")
      .lean()
      .exec()
  ]);
  const accountNameById = new Map(accounts.map((account) => [
    String(account._id),
    account.accountKind === "INDIVIDUAL_SENTINEL"
      ? "Individual customer"
      : account.company?.companyName?.trim() || "Business account"
  ]));
  const draftNumberById = new Map(drafts.map((draft) => [String(draft._id), draft.allocatedTrackingNumber]));
  const shipmentNumberByDraftId = new Map(shipments.map((shipment) => [
    String(shipment.shipmentDraftId),
    shipment.swiftlineTrackingNumber
  ]));
  return rows.map((payout) => ({
    ...serializeShipmentRefundPayout(payout),
    businessAccountName: accountNameById.get(String(payout.businessAccountId)) ?? "Business account unavailable",
    shipmentNumber: shipmentNumberByDraftId.get(String(payout.shipmentDraftId))
      || draftNumberById.get(String(payout.shipmentDraftId))
      || ""
  }));
}

export async function countShipmentRefundPayouts(input: { status?: string; branchIds?: string[] | null }) {
  return ShipmentRefundPayout.countDocuments(queueFilter(input)).exec();
}

async function loadPayoutForReview(id: mongoose.Types.ObjectId, branchIds?: string[] | null) {
  const filter: Record<string, unknown> = { _id: id };
  if (branchIds) filter.branchId = { $in: branchIds.filter((branchId) => mongoose.Types.ObjectId.isValid(branchId)) };
  const payout = await ShipmentRefundPayout.findOne(filter).exec();
  if (!payout) throw new ShipmentRefundPayoutError("Refund payout not found or is outside your branch access.", 404, "REFUND_PAYOUT_NOT_FOUND");
  return payout;
}

export async function verifyShipmentRefundPayout(input: {
  payoutId: mongoose.Types.ObjectId;
  verifiedBy: mongoose.Types.ObjectId;
  branchIds?: string[] | null;
}) {
  const payout = await loadPayoutForReview(input.payoutId, input.branchIds);
  if (payout.status === "VERIFIED") return payout;
  if (payout.status !== "PENDING_VERIFICATION") {
    throw new ShipmentRefundPayoutError("Only a pending refund payout can be verified.", 409, "REFUND_PAYOUT_NOT_PENDING");
  }
  if (await isHistoricalWalletBooking(payout.shipmentDraftId)) {
    await assertHistoricalRefundNotStarted(payout.shipmentDraftId);
  }
  const now = new Date();
  const updated = await ShipmentRefundPayout.findOneAndUpdate(
    { _id: payout._id, status: "PENDING_VERIFICATION", version: payout.version },
    {
      $set: { status: "VERIFIED", verifiedBy: input.verifiedBy, verifiedAt: now, rejectionReason: "" },
      $inc: { version: 1 }
    },
    { returnDocument: "after", runValidators: true }
  ).exec();
  if (!updated) throw new ShipmentRefundPayoutError("The refund payout changed during verification.", 409, "REFUND_PAYOUT_REVIEW_CONFLICT");
  if (updated.amendmentId) {
    await ShipmentAmendment.updateOne(
      { _id: updated.amendmentId, refundPayoutId: updated._id },
      { $set: { refundStatus: "REFUND_VERIFIED", refundCompletedAt: now } },
      { runValidators: true }
    ).exec();
  }
  await recordAudit({
    action: "SHIPMENT_REFUND_PAYOUT_VERIFIED",
    entityType: "SHIPMENT_REFUND_PAYOUT",
    entityId: updated._id as mongoose.Types.ObjectId,
    businessAccountId: updated.businessAccountId,
    performedBy: input.verifiedBy,
    metadata: { purpose: updated.purpose, amountMinor: updated.amountMinor, method: updated.method, reference: updated.reference }
  });
  return updated;
}

export async function rejectShipmentRefundPayout(input: {
  payoutId: mongoose.Types.ObjectId;
  rejectedBy: mongoose.Types.ObjectId;
  rejectionReason: string;
  branchIds?: string[] | null;
}) {
  const reason = input.rejectionReason.trim();
  if (reason.length < 3) throw new ShipmentRefundPayoutError("Enter a reason for rejecting this refund payout.", 400, "REFUND_REJECTION_REASON_REQUIRED");
  const payout = await loadPayoutForReview(input.payoutId, input.branchIds);
  if (payout.status !== "PENDING_VERIFICATION") {
    throw new ShipmentRefundPayoutError("Only a pending refund payout can be rejected.", 409, "REFUND_PAYOUT_NOT_PENDING");
  }
  const updated = await ShipmentRefundPayout.findOneAndUpdate(
    { _id: payout._id, status: "PENDING_VERIFICATION", version: payout.version },
    {
      $set: { status: "REJECTED", rejectedBy: input.rejectedBy, rejectedAt: new Date(), rejectionReason: reason },
      $inc: { version: 1 }
    },
    { returnDocument: "after", runValidators: true }
  ).exec();
  if (!updated) throw new ShipmentRefundPayoutError("The refund payout changed during review.", 409, "REFUND_PAYOUT_REVIEW_CONFLICT");
  if (updated.cancellationId) {
    await ShipmentCancellation.updateOne(
      { _id: updated.cancellationId, refundPayoutId: updated._id },
      { $set: { paymentRefundStatus: "REJECTED", refundPayoutId: null } },
      { runValidators: true }
    ).exec();
  } else if (updated.amendmentId) {
    await ShipmentAmendment.updateOne(
      { _id: updated.amendmentId, refundPayoutId: updated._id },
      { $set: { refundStatus: "REFUND_PENDING", refundPayoutId: null } },
      { runValidators: true }
    ).exec();
  }
  await recordAudit({
    action: "SHIPMENT_REFUND_PAYOUT_REJECTED",
    entityType: "SHIPMENT_REFUND_PAYOUT",
    entityId: updated._id as mongoose.Types.ObjectId,
    businessAccountId: updated.businessAccountId,
    performedBy: input.rejectedBy,
    metadata: { purpose: updated.purpose, rejectionReason: reason }
  });
  return updated;
}
