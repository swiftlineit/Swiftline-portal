import crypto from "crypto";
import mongoose from "mongoose";
import { secureMixedWalletQrShipmentFunding, secureWalletShipmentFunding } from "./prepaid/shipmentFunding.service.js";
import { env } from "../config/env.js";
import { AuditLog } from "../models/auditLog.model.js";
import { Branch } from "../models/branch.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { DpdShipment, IDpdShipment } from "../models/dpdShipment.model.js";
import { OperationsManifest } from "../models/operationsManifest.model.js";
import { OperationsManifestConsignment } from "../models/operationsManifestConsignment.model.js";
import {
  LabelDocument,
  type LabelFormat,
  type LabelSize,
  type LabelType
} from "../models/labelDocument.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { Tenant } from "../models/tenant.model.js";
import type { PaymentSource } from "../models/financialTypes.js";
import { normalizeCsbType } from "./csbType.service.js";
import { validateShipmentDraftFields } from "./shipmentValidation.service.js";
import { getParcelDescriptionLimitMessage } from "./parcelItems.service.js";
import {
  buildShipmentPayload,
  OPERATOR_INTERNAL_SERVICE_CODE,
  sanitizeShipmentRequestSnapshot,
  validateShipmentPayload
} from "./shipmentPayload.service.js";
import { saveLabelBuffer } from "./labelStorage.service.js";
import {
  buildPricingInputFromDraft,
  calculateShipmentPricingEstimate,
  publicBookingGstRate,
  publicBookingRateCardBand,
} from "./shipmentPricing.service.js";
import { assertPriceLockUnchanged } from "./shipmentCostEstimate.service.js";
import {
  renderSwiftlineLabelSetPdf,
  type ShipmentLabelData
} from "./shipmentLabelPdf.service.js";
import {
  AlsRequestError,
  AlsUncertainError,
  createAlsDocket,
  isAlsEnabled,
} from "./als/alsClient.service.js";
import { resolveDpdLabelDestination } from "./als/alsPayload.service.js";
import { isAlsDpdShippingLabelFormat } from "./als/alsLabelClassification.js";
import { ensureShipmentInvoiceForDraft } from "./shipmentInvoice.service.js";
import { notifyShipmentBooked } from "./shipmentBookedNotification.service.js";
import {
  allocateSwiftlineTrackingNumber,
  resolveStationCode
} from "./swiftlineTracking.service.js";
import {
  bookingSnapshotToLabelData,
  buildShipmentBookingSnapshot,
  readShipmentBookingSnapshot
} from "./shipmentBookingSnapshot.service.js";
import {
  completeShipmentBookingCharge,
  markShipmentBookingChargeConsuming,
  markShipmentBookingChargeReviewRequired,
  releaseShipmentBookingCharge,
  reserveShipmentBookingCharge,
  securePaidShipmentBookingCharge
} from "./shipmentBookingBilling.service.js";
import {
  beginShipmentDraftBooking,
  transitionShipmentDraftBooking
} from "./shipmentDraftPolicy.service.js";
import { isBookingPaused } from "./bookingPause.service.js";
import { runWithConcurrency } from "../utils/runWithConcurrency.js";
import { getTenantContext } from "./tenantScope.service.js";
import { getOperatorShipmentEligibilityError } from "./operatorShipmentPolicy.service.js";
import { refundCapturedShipmentDirectPayment } from "./prepaid/shipmentDirectPayments.service.js";
import { finalizeCashReceiptForBooking } from "./prepaid/cashReceipts.service.js";
import {
  allocateOperatorShipmentTrackingNumber,
  getOperatorCompanyTrackingPrefix
} from "./operatorTrackingNumber.service.js";
import { loadOperatorBrandLogo } from "./operatorBranding.service.js";
import { bookingRequiresShipperDeclarationAcceptance } from "./shipperDeclaration.service.js";

// Keeps multi-parcel PDF/S3 work moving without opening an unbounded number of
// uploads or holding too many generated label buffers in memory.
const LABEL_STORAGE_CONCURRENCY = 4;

type ShipmentBookingTimings = {
  initialReadMs: number;
  preparationMs: number;
  billingMs: number;
  carrierMs: number;
  bookingWriteMs: number;
  labelMs: number;
  invoiceMs: number;
  notificationMs: number;
};

function emptyShipmentBookingTimings(): ShipmentBookingTimings {
  return {
    initialReadMs: 0,
    preparationMs: 0,
    billingMs: 0,
    carrierMs: 0,
    bookingWriteMs: 0,
    labelMs: 0,
    invoiceMs: 0,
    notificationMs: 0
  };
}

function roundedDuration(startedAt: number) {
  return Math.round((performance.now() - startedAt) * 10) / 10;
}

function roundedTimings(timings: ShipmentBookingTimings) {
  return Object.fromEntries(
    Object.entries(timings).map(([stage, duration]) => [stage, Math.round(duration * 10) / 10])
  ) as ShipmentBookingTimings;
}

async function measureShipmentBookingStage<TResult>(
  timings: ShipmentBookingTimings,
  stage: keyof ShipmentBookingTimings,
  operation: () => Promise<TResult>
) {
  const startedAt = performance.now();
  try {
    return await operation();
  } finally {
    timings[stage] += roundedDuration(startedAt);
  }
}

export class DpdShipmentServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 400,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export function normalizeAlsCarrierReferences(input: {
  carrierAwbNumber: string;
  carrierForwardingNumber: string;
}) {
  const carrierAwbNumber = input.carrierAwbNumber.trim();
  const carrierForwardingNumber = input.carrierForwardingNumber.trim().toUpperCase();
  if (!/^\d{6,20}$/.test(carrierAwbNumber)) {
    throw new DpdShipmentServiceError("Enter the confirmed numeric ALS AWB.", 400);
  }
  if (
    !carrierForwardingNumber
    || carrierForwardingNumber.length > 120
    || /[\u0000-\u001F\u007F]/.test(carrierForwardingNumber)
  ) {
    throw new DpdShipmentServiceError("Enter a valid ALS forwarding number.", 400);
  }
  return { carrierAwbNumber, carrierForwardingNumber };
}

/**
 * The DPD label could not be created, and nothing was booked.
 *
 * Carries its own code so the booking form can offer to continue without the
 * carrier label instead of showing a dead end. Only ever raised when the
 * shipment has been fully rolled back.
 */
export class DpdLabelUnavailableError extends Error {
  readonly code = "DPD_LABEL_FAILED";

  constructor(
    message: string,
    public readonly statusCode = 409,
    /** The carrier's own wording. Shown to staff, never to a customer. */
    public readonly carrierErrors: string[] = []
  ) {
    super(message);
    this.name = "DpdLabelUnavailableError";
  }
}

function createIdempotencyKey(shipmentDraftId: mongoose.Types.ObjectId, bookingAttemptId: string) {
  return `SHIPMENT_BOOKING:${shipmentDraftId.toString()}:${bookingAttemptId}`;
}

/**
 * The price the booker was shown and accepted, from the cost estimate endpoint.
 *
 * Carried on both arms of the union so a client and an admin booking are held to
 * the same check. Optional because counter sales and seed scripts book drafts
 * that were never quoted, and there is no accepted price for those to differ from.
 */
type AcceptedPricing = { acceptedPricingHash?: string };
type FundingReference = { fundingReferenceId?: string };

/**
 * Set when the booker has been shown a DPD failure and chosen to go ahead with
 * Swiftline labels alone. Never inferred: a United Kingdom shipment silently
 * losing its carrier label is exactly the outcome this flag exists to prevent.
 */
type DpdLabelChoice = { skipDpdLabel?: boolean };

type LabelPaymentContext =
  | ({
      // Staff booking requires a captured gateway payment or receipted cash.
      // TEST is an internal fixture source and cannot run in production.
      actor: "admin";
      paymentSource?: Extract<PaymentSource, "BUSINESS_WALLET" | "BUSINESS_WALLET_QR" | "DIRECT_RAZORPAY" | "CASH_RECEIPT" | "STATIC_QR" | "TEST">;
    } & AcceptedPricing & DpdLabelChoice & FundingReference)
  | ({
      actor: "client";
      paymentSource: Extract<PaymentSource, "BUSINESS_WALLET" | "BUSINESS_WALLET_QR" | "DIRECT_RAZORPAY" | "STATIC_QR">;
    } & AcceptedPricing & DpdLabelChoice & FundingReference)
  | ({
      actor: "operator";
      paymentSource: Extract<PaymentSource, "BUSINESS_ACCOUNT" | "ADMIN_DIRECT">;
      acceptedPricingHash: string;
      skipDpdLabel: true;
    } & AcceptedPricing & DpdLabelChoice & FundingReference)
  | ({
      actor: "public";
      paymentSource: Extract<PaymentSource, "PUBLIC_RAZORPAY" | "STATIC_QR">;
      acceptedPricingHash: string;
      skipDpdLabel: true;
    } & AcceptedPricing & DpdLabelChoice & FundingReference);

function normalizePaymentContext(context?: LabelPaymentContext): LabelPaymentContext {
  return context ?? { actor: "admin", paymentSource: "DIRECT_RAZORPAY" };
}

/** One label per parcel, always: they are rendered locally from the snapshot. */
export function isCompleteLabelSet(input: { parcelCount: number; labelCount: number }) {
  return input.labelCount === input.parcelCount;
}

export function hasCompleteSwiftlineLabelSet(input: {
  parcelCount: number;
  labels: readonly { labelType?: string }[];
}) {
  return isCompleteLabelSet({
    parcelCount: input.parcelCount,
    labelCount: input.labels.filter((label) => label.labelType === "SWIFTLINE").length
  });
}

export function hasCompleteInternalLabelSet(input: {
  parcelCount: number;
  labels: readonly { labelType?: string }[];
  labelType: "SWIFTLINE" | "INTERNAL";
}) {
  return isCompleteLabelSet({
    parcelCount: input.parcelCount,
    labelCount: input.labels.filter((label) => label.labelType === input.labelType).length
  });
}

function toPaymentError(error: unknown) {
  if (!(error instanceof Error)) return null;

  if (
    error.message.startsWith("Payment verification is pending")
    || error.message.includes("finalized cash receipt")
    || error.message.includes("verified payment reference")
  ) {
    return new DpdShipmentServiceError(error.message, 402, { code: "PAYMENT_REQUIRED" });
  }

  if (error.message === "BOOKING_RATE_NOT_FOUND") {
    return new DpdShipmentServiceError(
      "Rates are not available for the selected destination, service, or box weight. Please contact your assigned branch.",
      409
    );
  }

  if (error.message === "INSUFFICIENT_BOOKING_CAPACITY") {
    return new DpdShipmentServiceError(
      "Available Customer Advance and credit are not sufficient to book this shipment. Contact your assigned branch.",
      402
    );
  }

  if (error.message === "OVERDUE_BOOKING_BLOCKED") {
    return new DpdShipmentServiceError(
      "Bookings are blocked because the maximum overdue period has been exceeded. Contact your assigned branch.",
      409
    );
  }

  if (error.message === "OVERDUE_CREDIT_USAGE_BLOCKED") {
    return new DpdShipmentServiceError(
      "Credit usage is blocked because a billing statement is overdue. Pay the overdue statement or add enough Customer Advance to book this shipment.",
      409
    );
  }

  if (error.message === "BOOKING_AMOUNT_INVALID") {
    return new DpdShipmentServiceError("The shipment charge could not be calculated. Check the shipment rate and parcel details.", 409);
  }

  return null;
}

/**
 * A booking attempt is recorded against the draft until the carrier answers,
 * because a rejected attempt never creates a booking record to hang it off.
 * Once a record exists the trail continues against that instead.
 */
async function writeDpdAuditLog(
  action: "DPD_REQUEST_INITIATED" | "DPD_REQUEST_SUCCEEDED" | "DPD_REQUEST_FAILED",
  entityId: mongoose.Types.ObjectId,
  entityType: "DPD_SHIPMENT" | "SHIPMENT_DRAFT",
  userId: mongoose.Types.ObjectId,
  metadata: Record<string, unknown>
) {
  await AuditLog.create({
    action,
    entityType,
    entityId,
    performedBy: userId,
    performedAt: new Date(),
    metadata
  });
}

async function writeOperatorShipmentAuditLog(
  action: "OPERATOR_SHIPMENT_BOOKING_STARTED" | "OPERATOR_SHIPMENT_BOOKING_COMPLETED" | "OPERATOR_SHIPMENT_BOOKING_REVIEW_REQUIRED" | "OPERATOR_SHIPMENT_BOOKING_FAILED" | "OPERATOR_SHIPMENT_DOCUMENTS_RECONCILED",
  entityId: mongoose.Types.ObjectId,
  userId: mongoose.Types.ObjectId,
  metadata: Record<string, unknown>
) {
  await AuditLog.create({
    action,
    entityType: "SHIPMENT",
    entityId,
    performedBy: userId,
    performedAt: new Date(),
    metadata
  });
}

async function getReusableShipment(
  existingShipment: IDpdShipment | null,
  expectedParcelCount: number,
  internalLabelType: "SWIFTLINE" | "INTERNAL"
) {
  if (!existingShipment) return null;

  if (existingShipment.status === "LABEL_RECEIVED") {
    const labels = await LabelDocument.find({ dpdShipmentId: existingShipment._id }).lean().exec();
    // The completeness invariant is per parcel, so it counts Swiftline labels
    // only - a DPD label is one document covering the whole shipment.
    if (!hasCompleteInternalLabelSet({
      parcelCount: expectedParcelCount,
      labels,
      labelType: internalLabelType
    })) {
      throw new DpdShipmentServiceError(
        internalLabelType === "INTERNAL"
          ? "This operator booking exists, but its internal label set is incomplete. Contact your operator administrator; do not book it again."
          : "This booking exists, but its label set is incomplete. Contact Swiftline Operations; do not book it again.",
        409
      );
    }
    return {
      dpdShipment: existingShipment,
      labels,
      reused: true
    };
  }

  if (existingShipment.status === "DPD_CREATING") {
    throw new DpdShipmentServiceError("A booking is already processing for this shipment.", 409);
  }

  if (existingShipment.status === "DPD_STATUS_UNKNOWN") {
    throw new DpdShipmentServiceError("The result of this request is uncertain. Do not submit it again.", 409);
  }

  if (existingShipment.status === "DPD_CREATED") {
    throw new DpdShipmentServiceError(
      internalLabelType === "INTERNAL"
        ? "This operator shipment is booked, but its documents need reconciliation. Contact your operator administrator; do not book it again."
        : "This shipment is booked, but its documents require reconciliation. Contact Swiftline Operations; do not book it again.",
      409
    );
  }

  return null;
}

// Exported so the demo seeder can produce labels through the same storage path
// as a real booking- same checksum, storage layout and version numbering.
export async function storeGeneratedLabel(input: {
  dpdShipmentId: mongoose.Types.ObjectId;
  /** Avoids resolving the booking again when the caller already loaded it. */
  shipmentDraftId?: mongoose.Types.ObjectId | string;
  parcelNumber: string;
  /** Defaults to the Swiftline label, which every parcel carries. */
  labelType?: LabelType;
  buffer: Buffer;
  format?: LabelFormat;
  labelSize?: LabelSize;
  /** Exact snapshot revision; avoids a label-version lookup on known writes. */
  labelVersion?: number;
  /** Reuses one stored PDF for every parcel record in a multi-label sheet. */
  storedLabel?: { storageKey: string; fileChecksum: string };
}) {
  const labelType = input.labelType ?? "SWIFTLINE";
  const format = input.format ?? "PDF";
  const labelSize = input.labelSize ?? "A6";
  const existingPromise = input.labelVersion === undefined
    ? LabelDocument.findOne({
        dpdShipmentId: input.dpdShipmentId,
        labelType,
        parcelNumber: input.parcelNumber
      }).select("labelVersion").lean().exec()
    : Promise.resolve(null);

  // Labels are stored under the draft, not the booking, so everything belonging
  // to one shipment shares a prefix. Normal booking flows pass the draft id they
  // already loaded; scripts and older callers retain the safe lookup fallback.
  const bookingPromise = input.shipmentDraftId === undefined
    ? DpdShipment.findById(input.dpdShipmentId).select("shipmentDraftId").lean().exec()
    : Promise.resolve(null);
  const [existing, booking] = await Promise.all([existingPromise, bookingPromise]);
  const shipmentDraftId = input.shipmentDraftId ?? booking?.shipmentDraftId;
  if (!shipmentDraftId) {
    throw new DpdShipmentServiceError("The booking this label belongs to no longer exists.", 404);
  }

  const stored = input.storedLabel ?? await saveLabelBuffer({
    shipmentDraftId: shipmentDraftId.toString(),
    parcelNumber: input.parcelNumber,
    buffer: input.buffer,
    format,
    labelSize,
    labelType
  });

  return LabelDocument.findOneAndUpdate(
    {
      dpdShipmentId: input.dpdShipmentId,
      labelType,
      parcelNumber: input.parcelNumber
    },
    {
      dpdShipmentId: input.dpdShipmentId,
      parcelNumber: input.parcelNumber,
      labelType,
      format,
      labelSize,
      storageKey: stored.storageKey,
      fileChecksum: stored.fileChecksum,
      generatedAt: new Date(),
      labelVersion: input.labelVersion ?? (existing?.labelVersion ?? 0) + 1
    },
    { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
  ).exec();
}

type GeneratedLabelJob = Omit<Parameters<typeof storeGeneratedLabel>[0], "buffer" | "storedLabel"> & {
  buffer: Buffer | (() => Promise<Buffer>);
};

async function storeGeneratedLabels(jobs: readonly GeneratedLabelJob[]) {
  return runWithConcurrency(jobs, LABEL_STORAGE_CONCURRENCY, async (job) => {
    const { buffer: bufferSource, ...input } = job;
    const buffer = typeof bufferSource === "function"
      ? await bufferSource()
      : bufferSource;
    return storeGeneratedLabel({ ...input, buffer });
  });
}

type SwiftlineLabelJob = Omit<GeneratedLabelJob, "buffer" | "format" | "labelSize" | "labelType">;

/**
 * Stores one printable PDF for the shipment while retaining a parcel record for
 * every barcode. Manifest completeness, scans and audit history remain parcel
 * based; downloads and email attachments can treat the shared object as one set.
 */
async function storeGeneratedSwiftlineLabels(
  jobs: readonly SwiftlineLabelJob[],
  labelData: readonly ShipmentLabelData[],
  labelType: "SWIFTLINE" | "INTERNAL" = "SWIFTLINE"
) {
  if (!jobs.length) return [];
  if (jobs.length !== labelData.length) {
    throw new DpdShipmentServiceError("The parcel label set is incomplete.", 409);
  }

  const firstJob = jobs[0];
  const firstLabel = labelData[0];
  if (!firstJob?.shipmentDraftId || !firstLabel) {
    throw new DpdShipmentServiceError("The parcel label set could not be stored.", 409);
  }

  let renderData = labelData;
  const tenantContext = getTenantContext();
  if (labelType === "INTERNAL" && tenantContext?.kind === "OPERATOR") {
    try {
      const tenant = await Tenant.findOne({
        _id: tenantContext.tenantId,
        kind: "OPERATOR",
        status: "ACTIVE"
      }).select("branding.logo.storageKey").lean().exec();
      const storageKey = tenant?.branding?.logo?.storageKey;
      const logoBuffer = storageKey
        ? await loadOperatorBrandLogo(String(tenantContext.tenantId), storageKey)
        : undefined;
      if (logoBuffer) renderData = labelData.map((label) => ({ ...label, logoBuffer }));
    } catch {
      // Optional branding must not prevent an otherwise valid shipment booking.
    }
  }

  const buffer = await renderSwiftlineLabelSetPdf(renderData);
  const labelSize = labelData.length > 1 ? "A4" : "SQUARE";
  const storedLabel = await saveLabelBuffer({
    shipmentDraftId: firstJob.shipmentDraftId.toString(),
    parcelNumber: firstLabel.parcelNumber,
    buffer,
    format: "PDF",
    labelSize,
    labelType
  });

  return runWithConcurrency(jobs, LABEL_STORAGE_CONCURRENCY, (job) => storeGeneratedLabel({
    ...job,
    buffer,
    format: "PDF",
    labelSize,
    labelType,
    storedLabel
  }));
}

export async function createLabelForShipmentDraft(
  shipmentDraftId: string,
  userId: mongoose.Types.ObjectId,
  paymentContextInput?: LabelPaymentContext
) {
  const operationStartedAt = performance.now();
  const timings = emptyShipmentBookingTimings();
  const paymentContext = normalizePaymentContext(paymentContextInput);
  let outcome = "failed";

  try {
    const result = await createLabelForShipmentDraftInternal(
      shipmentDraftId,
      userId,
      paymentContext,
      timings
    );
    outcome = result.reused ? "reused" : "succeeded";
    return result;
  } catch (error) {
    outcome = error instanceof DpdLabelUnavailableError
      ? "carrier_rejected"
      : error instanceof DpdShipmentServiceError && error.statusCode < 500
        ? "rejected"
        : "failed";
    throw error;
  } finally {
    console.info("[performance] shipment booking", {
      outcome,
      shipmentDraftId,
      actor: paymentContext.actor,
      paymentSource: paymentContext.paymentSource ?? "DIRECT_RAZORPAY",
      ...roundedTimings(timings),
      totalMs: roundedDuration(operationStartedAt)
    });
  }
}

async function createLabelForShipmentDraftInternal(
  shipmentDraftId: string,
  userId: mongoose.Types.ObjectId,
  paymentContext: LabelPaymentContext,
  timings: ShipmentBookingTimings
) {
  if (paymentContext.paymentSource === "TEST" && env.NODE_ENV === "production") {
    throw new DpdShipmentServiceError("Test funding cannot authorize a production shipment.", 403);
  }
  const tenantContext = getTenantContext();
  const operatorBooking = paymentContext.actor === "operator";
  const usesLegacyBusinessBilling = operatorBooking && paymentContext.paymentSource === "BUSINESS_ACCOUNT";
  const usesManagedFunding = !operatorBooking && paymentContext.paymentSource !== "TEST";
  if (operatorBooking !== (tenantContext?.kind === "OPERATOR")) {
    throw new DpdShipmentServiceError("Shipment booking must use the authenticated tenant workflow.", 403);
  }
  const tenantFilter = operatorBooking && tenantContext
    ? { tenantId: tenantContext.tenantId }
    : {};
  const [draft, existingByDraft] = await measureShipmentBookingStage(
    timings,
    "initialReadMs",
    () => Promise.all([
      ShipmentDraft.findOne({ _id: shipmentDraftId, ...tenantFilter }).exec(),
      DpdShipment.findOne({ shipmentDraftId, ...tenantFilter }).exec()
    ])
  );
  if (!draft) throw new DpdShipmentServiceError("Shipment draft not found", 404);

  const operatorTenant = operatorBooking && tenantContext
    ? await Tenant.findOne({ _id: tenantContext.tenantId, kind: "OPERATOR", status: "ACTIVE" }).lean().exec()
    : null;
  if (operatorBooking && !operatorTenant) {
    throw new DpdShipmentServiceError("The operator account is not active for shipment booking.", 403);
  }

  const reusable = await measureShipmentBookingStage(
    timings,
    "initialReadMs",
    () => getReusableShipment(
      existingByDraft,
      draft.parcelList.length,
      operatorBooking ? "INTERNAL" : "SWIFTLINE"
    )
  );

  if (reusable) {
    draft.bookingState = "BOOKED";
    draft.lockedAt = draft.lockedAt ?? reusable.dpdShipment.createdAt;
    await draft.save();

    try {
      const shipmentInvoice = await measureShipmentBookingStage(
        timings,
        "invoiceMs",
        () => ensureShipmentInvoiceForDraft({
          shipmentDraftId: draft._id as mongoose.Types.ObjectId,
          dpdShipmentId: reusable.dpdShipment._id as mongoose.Types.ObjectId,
          userId
        })
      );
      return { ...reusable, shipmentInvoice };
    } catch (error) {
      draft.bookingState = "REVIEW_REQUIRED";
      await draft.save();
      console.error("Unable to reconcile the shipment invoice for an existing booking.", error);
      throw new DpdShipmentServiceError(
        operatorBooking
          ? "This operator shipment is booked, but its invoice requires reconciliation. Contact your operator administrator; do not book it again."
          : "This shipment is booked, but its invoice requires reconciliation. Contact Swiftline Operations; do not book it again.",
        409
      );
    }
  }

  // Staff and client bookings must carry the server-recorded acceptance before
  // any new booking validation, billing, tracking allocation, or carrier work.
  // Existing bookings remain safely reusable through the idempotent path above.
  if (bookingRequiresShipperDeclarationAcceptance(paymentContext.actor, draft)) {
    throw new DpdShipmentServiceError(
      "Accept the shipper declaration before booking this shipment.",
      400,
      { code: "SHIPPER_DECLARATION_REQUIRED" }
    );
  }

  // CSB-IV has a 240-character description cap per parcel. Draft autosave keeps
  // allowing longer entries for review; no financial or carrier side-effect
  // starts until each parcel fits. CSB-V has no corresponding description cap.
  const descriptionLimitMessage = normalizeCsbType(draft.csbType) === "CSB_IV"
    ? getParcelDescriptionLimitMessage(draft.parcelList)
    : "";
  if (descriptionLimitMessage) {
    throw new DpdShipmentServiceError(descriptionLimitMessage, 400, {
      validationIssues: [descriptionLimitMessage]
    });
  }

  const validationIssues = validateShipmentDraftFields(draft, {
    requireValidatedAddress: true,
    requireConsigneeStateMatch: true
  });
  if (validationIssues.length) {
    draft.validationIssues = validationIssues;
    draft.status = "VALIDATION_FAILED";
    await draft.save();

    throw new DpdShipmentServiceError("Some shipment information must be corrected before creating the shipment.", 400, {
      validationIssues
    });
  }

  // Booking pauses - must be checked before any financial or carrier side-effects.
  // Blocks every audience (client/admin) and INDIVIDUAL walk-ins alike.
  const destinationCode =
    draft.consigneeEnteredAddress?.countryCode ||
    (draft.consigneeSelectedAddress as { countryCode?: string } | null)?.countryCode ||
    (draft.consigneeValidatedAddress as { countryCode?: string } | null)?.countryCode ||
    "";
  if (destinationCode) {
    const pauseCheck = await measureShipmentBookingStage(
      timings,
      "preparationMs",
      () => isBookingPaused(destinationCode)
    );
    if (pauseCheck.paused && pauseCheck.pause) {
      const pause = pauseCheck.pause;
      const fmt = (d: Date) => new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
      const labels = (pause.countries ?? []).join(", ");
      throw new DpdShipmentServiceError(
        `Bookings to ${destinationCode.trim().toUpperCase()} are temporarily paused from ${fmt(pause.startAt)} to ${fmt(pause.endAt)} - ${pause.reason}`,
        423,
        {
          code: "BOOKING_PAUSED",
          reason: pause.reason,
          countries: pause.countries,
          countryLabels: (pause as unknown as { countryLabels?: string[] }).countryLabels ?? pause.countries,
          startAt: pause.startAt,
          endAt: pause.endAt,
          pauseId: String(pause._id)
        }
      );
    }
  }

  const [branch, businessAccount] = await measureShipmentBookingStage(
    timings,
    "preparationMs",
    () => Promise.all([
      Branch.findOne({ _id: draft.branchId, ...tenantFilter }).exec(),
      BusinessAccount.findOne({ _id: draft.businessAccountId, ...tenantFilter }).exec()
    ])
  );
  if (!branch) throw new DpdShipmentServiceError("The shipment branch could not be found.", 409);
  if (!businessAccount) throw new DpdShipmentServiceError("The business account could not be found.", 409);
  // Recheck immediately before the carrier booking. Existing drafts and
  // previously issued UI permissions cannot authorize a suspended account.
  if (businessAccount.status === "suspended") {
    throw new DpdShipmentServiceError("Business account bookings are paused while the account is suspended.", 423);
  }
  if (operatorBooking) {
    const individualShipment = draft.customerType === "INDIVIDUAL";
    const individualAccount = businessAccount.accountKind === "INDIVIDUAL_SENTINEL";
    if (individualShipment !== individualAccount
      || (individualShipment && paymentContext.paymentSource !== "ADMIN_DIRECT")
      || (!individualShipment && paymentContext.paymentSource === "ADMIN_DIRECT")) {
      throw new DpdShipmentServiceError("The shipment booking type and payment source do not match.", 403);
    }
  }
  if (operatorBooking) {
    const eligibilityError = getOperatorShipmentEligibilityError({
      branchStatus: branch.status,
      accountStatus: businessAccount.status,
      accountKind: businessAccount.accountKind,
      assignedBranchId: businessAccount.assignedBranch,
      shipmentBranchId: branch._id
    });
    if (eligibilityError) throw new DpdShipmentServiceError(eligibilityError, 409);
  }

  let stationCode: string;
  try {
    stationCode = resolveStationCode(branch.labelCode, branch.code);
  } catch {
    throw new DpdShipmentServiceError(
      operatorBooking
        ? "The assigned operator branch needs a valid three-letter tracking code before shipments can be booked."
        : "The assigned branch needs a valid three-letter station code before shipments can be booked.",
      409
    );
  }

  const bookingAttemptId = crypto.randomUUID();
  const lockedDraft = await measureShipmentBookingStage(
    timings,
    "preparationMs",
    () => beginShipmentDraftBooking({ draft, bookingAttemptId })
  );
  const idempotencyKey = createIdempotencyKey(
    lockedDraft._id as mongoose.Types.ObjectId,
    bookingAttemptId
  );
  const payload = buildShipmentPayload(
    lockedDraft,
    operatorBooking ? OPERATOR_INTERNAL_SERVICE_CODE : undefined
  );
  const payloadIssues = validateShipmentPayload(payload);
  if (payloadIssues.length) {
    lockedDraft.validationIssues = payloadIssues;
    lockedDraft.status = "VALIDATION_FAILED";
    await lockedDraft.save();
    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });

    throw new DpdShipmentServiceError("Some shipment information must be corrected before booking this shipment.", 400, {
      validationIssues: payloadIssues
    });
  }

  // The destination is decided once, from the entered address, because that is
  // what the booker selected and what pricing used. A validated address may add
  // postal detail, but it must agree with the entered country: a stale validated
  // address would otherwise send a non-UK shipment to the carrier, or book a UK
  // parcel without the carrier label it needs. This runs before any money is
  // reserved, so a stale draft is stopped while it is still cleanly editable.
  const dpdDestination = resolveDpdLabelDestination({
    enteredCountryCode: lockedDraft.consigneeEnteredAddress?.countryCode,
    validatedCountryCode: lockedDraft.consigneeValidatedAddress?.countryCode
  });
  if (dpdDestination.validatedCountryMismatch) {
    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });
    throw new DpdShipmentServiceError(
      "The delivery address country changed after it was validated. Re-validate the address before booking this shipment.",
      409,
      { code: "ADDRESS_COUNTRY_MISMATCH" }
    );
  }

  // Every United Kingdom shipment is expected to carry a DPD label, because it
  // is what the parcel travels on. Whether ALS can actually produce one is a
  // separate question the carrier client answers: a switched-off or
  // misconfigured integration is reported as a failure, never skipped quietly.
  // Booking a UK shipment without the carrier label is possible only by
  // declining it explicitly after being shown why.
  const wantsDpdLabel = !operatorBooking
    && !paymentContext.skipDpdLabel
    && dpdDestination.requestsDpdLabel;

  const pricing = await measureShipmentBookingStage(
    timings,
    "preparationMs",
    () => calculateShipmentPricingEstimate(
      paymentContext.actor === "public"
        ? {
            ...buildPricingInputFromDraft(lockedDraft),
            businessAccountId: undefined,
            rateCardBand: publicBookingRateCardBand,
            gstRate: publicBookingGstRate,
            insuranceOptIn: false
          }
        : buildPricingInputFromDraft(lockedDraft)
    )
  );
  if (pricing.missingRate) {
    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });
    throw new DpdShipmentServiceError(
      `Rates are not available for ${lockedDraft.consigneeEnteredAddress.countryName || lockedDraft.consigneeEnteredAddress.countryCode} with ${lockedDraft.serviceType === "CARGO" ? "Cargo" : "Courier"} service. Please contact ${branch.name} to arrange this shipment.`,
      409
    );
  }

  // The per-box weight ceiling comes from the matched rate card, so it varies by
  // destination and service. Over-limit boxes used to price with a warning; they
  // are now refused, because the network cannot carry them.
  const overweightParcels = pricing.parcels.filter((parcel) => parcel.exceedsMaxBoxKg);
  if (overweightParcels.length) {
    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });
    throw new DpdShipmentServiceError(
      "Some boxes are over the maximum weight for this destination.",
      409,
      {
        // Names the weight that actually breached the limit. A large light box is
        // refused on its volumetric weight, and blaming "box weight" there sends
        // someone to re-weigh a parcel that was never the problem.
        validationIssues: overweightParcels.map((parcel) => (
          parcel.volumetricWeightKg > parcel.actualWeightKg
            ? `Box ${parcel.sequence}: volumetric weight ${parcel.volumetricWeightKg.toFixed(2)} kg is over the ${parcel.maxBoxKg} kg maximum box weight. Reduce the dimensions.`
            : `Box ${parcel.sequence}: actual weight ${parcel.actualWeightKg.toFixed(2)} kg is over the ${parcel.maxBoxKg} kg maximum box weight.`
        ))
      }
    );
  }

  if (operatorBooking && pricing.gstRate > 0 && !branch.gstin?.trim()) {
    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });
    throw new DpdShipmentServiceError(
      "Add the operator branch GSTIN before booking taxable shipments.",
      409,
      { code: "OPERATOR_INVOICE_CONFIGURATION_REQUIRED" }
    );
  }

  // Checked before anything is reserved or sent to the carrier, so a shipment
  // whose price moved is stopped while it is still cleanly abandonable. The draft
  // is returned to EDITABLE and the booker is shown what changed.
  try {
    assertPriceLockUnchanged({
      acceptedPricingHash: paymentContext.acceptedPricingHash,
      currentPricing: pricing,
       requireAcceptedPricing: operatorBooking || usesManagedFunding
    });
  } catch (error) {
    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });
    if (
      paymentContext.paymentSource === "DIRECT_RAZORPAY"
      && paymentContext.fundingReferenceId
      && mongoose.Types.ObjectId.isValid(paymentContext.fundingReferenceId)
    ) {
      await refundCapturedShipmentDirectPayment({
        paymentIntentId: new mongoose.Types.ObjectId(paymentContext.fundingReferenceId),
        reason: "The shipment price changed after payment and before booking."
      });
    }
    throw error;
  }

  let advanceAmountMinor = 0;
  let creditAmountMinor = Math.round(pricing.totalAmount * 100);
  try {
    if (usesLegacyBusinessBilling) {
      const reservationResult = await measureShipmentBookingStage(
        timings,
        "billingMs",
        () => reserveShipmentBookingCharge({
          draft: lockedDraft,
          createdBy: userId,
          bookingAttemptId,
          pricing
        })
      );
      if ("funding" in reservationResult) {
        advanceAmountMinor = Math.round(pricing.totalAmount * 100);
        creditAmountMinor = 0;
      } else {
        advanceAmountMinor = reservationResult.reservation?.advanceAmountMinor ?? 0;
        creditAmountMinor = reservationResult.reservation?.creditAmountMinor ?? creditAmountMinor;
      }
    } else if (paymentContext.paymentSource === "BUSINESS_WALLET") {
      await secureWalletShipmentFunding({ draft: lockedDraft, createdBy: userId, bookingAttemptId,
        pricing, pricingHash: paymentContext.acceptedPricingHash ?? "" });
      advanceAmountMinor = Math.round(pricing.totalAmount * 100);
      creditAmountMinor = 0;
    } else if (paymentContext.paymentSource === "BUSINESS_WALLET_QR") {
      if (!paymentContext.fundingReferenceId || !mongoose.Types.ObjectId.isValid(paymentContext.fundingReferenceId)) {
        throw new DpdShipmentServiceError("A QR payment reference is required before booking this shipment.", 402);
      }
      await secureMixedWalletQrShipmentFunding({
        draft: lockedDraft,
        createdBy: userId,
        bookingAttemptId,
        pricing,
        pricingHash: paymentContext.acceptedPricingHash ?? "",
        qrPaymentId: new mongoose.Types.ObjectId(paymentContext.fundingReferenceId),
      });
      advanceAmountMinor = Math.round(pricing.totalAmount * 100);
      creditAmountMinor = 0;
    } else if (["DIRECT_RAZORPAY", "CASH_RECEIPT", "STATIC_QR", "PUBLIC_RAZORPAY"].includes(paymentContext.paymentSource ?? "")) {
      if (!paymentContext.fundingReferenceId || !mongoose.Types.ObjectId.isValid(paymentContext.fundingReferenceId)) {
        throw new DpdShipmentServiceError("A payment reference is required before booking this shipment.", 402);
      }
      const source = paymentContext.paymentSource as "DIRECT_RAZORPAY" | "CASH_RECEIPT" | "STATIC_QR" | "PUBLIC_RAZORPAY";
      if (source === "CASH_RECEIPT") {
        await finalizeCashReceiptForBooking({
          cashReceiptId: new mongoose.Types.ObjectId(paymentContext.fundingReferenceId),
          shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
          staffUserId: userId,
          acceptedPricingHash: paymentContext.acceptedPricingHash ?? ""
        });
      }
      await measureShipmentBookingStage(
        timings,
        "billingMs",
        () => securePaidShipmentBookingCharge({
          draft: lockedDraft,
          createdBy: userId,
          bookingAttemptId,
          pricing,
          pricingHash: paymentContext.acceptedPricingHash ?? "",
          source,
          sourceReferenceId: new mongoose.Types.ObjectId(paymentContext.fundingReferenceId)
        })
      );
      advanceAmountMinor = Math.round(pricing.totalAmount * 100);
      creditAmountMinor = 0;
    }
  } catch (error) {
    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });
    const paymentError = toPaymentError(error);
    if (paymentError) throw paymentError;
    throw error;
  }

  const requestSnapshot = sanitizeShipmentRequestSnapshot(payload);
  // Nothing durable is written until the booking record below is created. A
  // failure before that point therefore leaves no booking record, no labels, no
  // invoice and no burnt AWB behind- only the audit trail and an editable draft.
  let dpdShipment: IDpdShipment | null = null;
  let bookingRecorded = false;

  const recordBookingOutcome = async (input: {
    status: IDpdShipment["status"];
    trackingNumber: string;
    /** Present only on a United Kingdom shipment that DPD accepted. */
    docket?: Awaited<ReturnType<typeof createAlsDocket>> | null;
    responseSnapshot?: Record<string, unknown>;
  }) => {
    const booking = await DpdShipment.findOneAndUpdate(
      { shipmentDraftId: lockedDraft._id },
      {
        shipmentDraftId: lockedDraft._id,
        idempotencyKey,
        serviceCode: payload.serviceCode,
        requestSnapshot,
        responseSnapshot: input.responseSnapshot ?? {},
        dpdShipmentId: input.docket?.awbNumber ?? "",
        dpdTransactionId: input.docket?.docketId ?? "",
        forwardingNumber: input.docket?.forwardingNumber ?? "",
        entryNumber: input.docket?.entryNumber ?? "",
        parcelNumbers: input.docket?.parcelNumbers ?? [],
        swiftlineTrackingNumber: input.trackingNumber,
        paymentSource: paymentContext.paymentSource ?? "BUSINESS_ACCOUNT",
        ...(usesManagedFunding ? { labelPaymentPolicy: "PAYMENT_REQUIRED" as const } : {}),
        status: input.status
      },
      { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).exec();
    if (!booking) throw new Error("SHIPMENT_BOOKING_RECORD_NOT_CREATED");
    return booking;
  };

  // Reused across retries of the same draft so a rejected attempt does not
  // consume a fresh number from the tenant and branch daily sequence.
  const generatedAt = new Date();
  let trackingNumber = lockedDraft.allocatedTrackingNumber ?? "";
  const operatorTrackingPrefix = operatorTenant
    ? `${getOperatorCompanyTrackingPrefix(operatorTenant.companyName)}${stationCode}`
    : "";
  if (operatorBooking && operatorTenant && !trackingNumber.startsWith(operatorTrackingPrefix)) {
    trackingNumber = "";
  }
  if (!trackingNumber) {
    try {
      trackingNumber = await measureShipmentBookingStage(
        timings,
        "preparationMs",
        () => operatorBooking && operatorTenant
          ? allocateOperatorShipmentTrackingNumber({
              tenantId: operatorTenant._id as mongoose.Types.ObjectId,
              companyName: operatorTenant.companyName,
              branchId: branch._id as mongoose.Types.ObjectId,
              stationCode,
              date: generatedAt
            })
          : allocateSwiftlineTrackingNumber({ stationCode, date: generatedAt })
      );
      lockedDraft.allocatedTrackingNumber = trackingNumber;
      await lockedDraft.save();
    } catch (error) {
      if (usesLegacyBusinessBilling || usesManagedFunding) {
        await releaseShipmentBookingCharge({
          shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
          createdBy: userId
        });
      }
      await transitionShipmentDraftBooking({
        shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
        bookingAttemptId,
        bookingState: "EDITABLE"
      });
      throw error;
    }
  }

  try {
    if (operatorBooking) {
      await writeOperatorShipmentAuditLog(
        "OPERATOR_SHIPMENT_BOOKING_STARTED",
        lockedDraft._id as mongoose.Types.ObjectId,
        userId,
        { idempotencyKey, shipmentDraftId: lockedDraft._id, swiftlineTrackingNumber: trackingNumber }
      );
    } else {
      await writeDpdAuditLog(
        "DPD_REQUEST_INITIATED",
        lockedDraft._id as mongoose.Types.ObjectId,
        "SHIPMENT_DRAFT",
        userId,
        {
          idempotencyKey,
          shipmentDraftId: lockedDraft._id,
          swiftlineTrackingNumber: trackingNumber,
          bookingType: wantsDpdLabel ? "DPD" : "SWIFTLINE"
        }
      );
    }

    // A definite carrier refusal still leaves the draft cleanly retryable. An
    // uncertain carrier result is different: complete the Swiftline booking and
    // invoice once, then hold only the DPD side for manual reconciliation.
    let dpdDocket: Awaited<ReturnType<typeof createAlsDocket>> | null = null;
    let carrierUncertainError: AlsUncertainError | null = null;
    if (usesLegacyBusinessBilling || usesManagedFunding) {
      await measureShipmentBookingStage(
        timings,
        "billingMs",
        () => markShipmentBookingChargeConsuming(lockedDraft._id as mongoose.Types.ObjectId, bookingAttemptId)
      );
    }

    if (wantsDpdLabel) {
      try {
        dpdDocket = await measureShipmentBookingStage(
          timings,
          "carrierMs",
          () => createAlsDocket({
            draft: lockedDraft,
            trackingNumber,
            bookedAt: generatedAt
          })
        );
      } catch (error) {
        // An uncertain result may have created a booking at the carrier, so it
        // is never offered as a retry - the shipment is held for review with
        // the money still reserved against it.
        if (error instanceof AlsUncertainError) {
          carrierUncertainError = error;
        } else {
          if (!(error instanceof AlsRequestError)) throw error;

          await writeDpdAuditLog(
            "DPD_REQUEST_FAILED",
            lockedDraft._id as mongoose.Types.ObjectId,
            "SHIPMENT_DRAFT",
            userId,
            {
              stage: "DPD_LABEL",
              message: error.message,
              carrierErrors: error.carrierErrors,
              swiftlineTrackingNumber: trackingNumber,
              bookingType: "DPD"
            }
          );

          if (usesLegacyBusinessBilling || usesManagedFunding) {
            await releaseShipmentBookingCharge({
              shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
              createdBy: userId
            });
          }
          await transitionShipmentDraftBooking({
            shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
            bookingAttemptId,
            bookingState: "EDITABLE"
          });

          throw new DpdLabelUnavailableError(error.message, error.statusCode, error.carrierErrors);
        }
      }
    }

    // The booking becomes durable here, before any of the work below can fail,
    // so a shipment that has consumed an AWB and a customer's money always has a
    // record to reconcile against. The carrier's own reply is captured with it:
    // losing an accepted DPD booking's AWB is what makes one unreconcilable.
    const booking = await measureShipmentBookingStage(
      timings,
      "bookingWriteMs",
      () => recordBookingOutcome({
        status: carrierUncertainError ? "DPD_STATUS_UNKNOWN" : "DPD_CREATED",
        trackingNumber,
        docket: dpdDocket,
        responseSnapshot: carrierUncertainError
          ? {
              provider: "ALS",
              outcome: "UNKNOWN",
              stage: "DPD_LABEL_ONLY",
              carrierLabelStatus: "NOT_PROVIDED",
              message: carrierUncertainError.message
            }
          : dpdDocket
            ? dpdDocket.responseSnapshot
        : operatorBooking
          ? { provider: "OPERATOR", outcome: "INTERNAL_LABELS_ONLY" }
          : { provider: "SWIFTLINE", outcome: "INTERNAL_LABEL_ONLY" }
      })
    );
    dpdShipment = booking;
    bookingRecorded = true;

    const bookingSnapshot = buildShipmentBookingSnapshot({
      draft: lockedDraft,
      account: businessAccount,
      branch,
      pricing,
      serviceCode: payload.serviceCode,
      bookedAt: generatedAt,
      swiftlineTrackingNumber: trackingNumber,
      carrierShipmentId: "",
      carrierTransactionId: "",
      carrierParcelNumbers: [],
      advanceAmountMinor,
      creditAmountMinor,
      ...(operatorTenant ? {
        labelBrand: {
          companyName: operatorTenant.companyName,
          serviceName: "INTERNAL SHIPMENT"
        }
      } : {})
    });

    booking.bookingSnapshot = bookingSnapshot;
    booking.currentShipmentSnapshot = bookingSnapshot;
    // DPD/ALS may return no per-piece carrier numbers. The portal's physical
    // scan workflow must always retain its own Swiftline parcel labels.
    booking.parcelNumbers = bookingSnapshot.parcels.map((parcel) => parcel.swiftlineParcelNumber);
    booking.snapshotRevision = 1;
    await measureShipmentBookingStage(timings, "bookingWriteMs", () => booking.save());

    const swiftlineLabelData = payload.parcels.map((_, index) => (
      bookingSnapshotToLabelData(bookingSnapshot, index)
    ));
    const swiftlineLabelJobs: SwiftlineLabelJob[] = swiftlineLabelData.map((labelData) => ({
        dpdShipmentId: booking._id as mongoose.Types.ObjectId,
        shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
        parcelNumber: labelData.parcelNumber,
        labelVersion: booking.snapshotRevision
      }));

    // DPD supplies one printable document for the whole booking. It is safe to
    // store beside the combined Swiftline parcel-label document after the
    // carrier identifiers and locked snapshot are durable.
    const dpdLabelJobs: GeneratedLabelJob[] = (dpdDocket?.labels ?? []).map((dpdLabel, index) => ({
      dpdShipmentId: booking._id as mongoose.Types.ObjectId,
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      parcelNumber: dpdDocket?.awbNumber
        ? `${dpdDocket.awbNumber}${index > 0 ? `-${index + 1}` : ""}`
        : trackingNumber,
      labelType: "DPD",
      format: dpdLabel.format,
      labelVersion: booking.snapshotRevision,
      buffer: dpdLabel.content
    }));

    const internalLabelType = operatorBooking ? "INTERNAL" : "SWIFTLINE";
    const storedLabels = await measureShipmentBookingStage(
      timings,
      "labelMs",
      async () => {
        const [swiftlineLabels, dpdLabels] = await Promise.all([
          storeGeneratedSwiftlineLabels(swiftlineLabelJobs, swiftlineLabelData, internalLabelType),
          storeGeneratedLabels(dpdLabelJobs)
        ]);
        return [...swiftlineLabels, ...dpdLabels];
      }
    );
    const labels = storedLabels.filter((label): label is NonNullable<typeof label> => Boolean(label));
    if (!hasCompleteInternalLabelSet({
      parcelCount: payload.parcels.length,
      labels,
      labelType: internalLabelType
    })) {
      throw new Error("SHIPMENT_LABEL_SET_INCOMPLETE");
    }

    const hasDpdShippingLabel = dpdLabelJobs.some((job) => isAlsDpdShippingLabelFormat(job.format ?? ""));
    booking.status = carrierUncertainError
      ? "DPD_STATUS_UNKNOWN"
      : wantsDpdLabel && !hasDpdShippingLabel
        ? "DPD_CREATED"
        : "LABEL_RECEIVED";
    await measureShipmentBookingStage(timings, "bookingWriteMs", () => booking.save());

    const bookingAuditMetadata = {
      bookingType: wantsDpdLabel ? "DPD" : "SWIFTLINE",
      swiftlineTrackingNumber: trackingNumber,
      parcelNumbers: bookingSnapshot.parcels.map((parcel) => parcel.swiftlineParcelNumber),
      labelCount: labels.length,
      dpdAwbNumber: dpdDocket?.awbNumber ?? "",
      dpdLabelCount: dpdDocket?.labels.length ?? 0,
      ...(carrierUncertainError ? {
        status: "DPD_STATUS_UNKNOWN",
        stage: "DPD_LABEL_ONLY",
        message: carrierUncertainError.message
      } : wantsDpdLabel && !hasDpdShippingLabel ? {
        status: "DPD_CREATED",
        stage: "DPD_LABEL_ONLY",
        message: "ALS accepted the booking but did not return a DPD shipping label."
      } : {})
    };
    if (operatorBooking) {
      await writeOperatorShipmentAuditLog(
        "OPERATOR_SHIPMENT_BOOKING_COMPLETED",
        booking._id as mongoose.Types.ObjectId,
        userId,
        bookingAuditMetadata
      );
    } else {
      await writeDpdAuditLog(
        carrierUncertainError || (wantsDpdLabel && !hasDpdShippingLabel)
          ? "DPD_REQUEST_FAILED"
          : "DPD_REQUEST_SUCCEEDED",
        booking._id as mongoose.Types.ObjectId,
        "DPD_SHIPMENT",
        userId,
        bookingAuditMetadata
      );
    }

    if (usesLegacyBusinessBilling || usesManagedFunding) {
      await measureShipmentBookingStage(
        timings,
        "billingMs",
        () => completeShipmentBookingCharge({
          shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
          dpdShipmentId: booking._id as mongoose.Types.ObjectId,
          createdBy: userId
        })
      );
    }

    const shipmentInvoice = await measureShipmentBookingStage(
      timings,
      "invoiceMs",
      () => ensureShipmentInvoiceForDraft({
        shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
        dpdShipmentId: booking._id as mongoose.Types.ObjectId,
        userId
      })
    );
    if (!shipmentInvoice) throw new Error("SHIPMENT_INVOICE_NOT_CREATED");

    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "BOOKED"
    });

    // Queues the client and operations emails with the invoice and labels
    // attached. Swallows its own errors: the booking is complete and must not be
    // undone or retried because a notification could not be raised.
    if (!operatorBooking) {
      await measureShipmentBookingStage(
        timings,
        "notificationMs",
        () => notifyShipmentBooked({
          draft: lockedDraft,
          dpdShipment: booking,
          shipmentInvoice,
          bookedBy: userId
        })
      );
    }

    return {
      dpdShipment: booking,
      labels,
      shipmentInvoice,
      reused: false
    };
  } catch (error) {
    // Already fully rolled back where it was raised: no booking, no invoice, no
    // consumed credit. Rethrown untouched so the booker is offered the choice to
    // continue without the carrier label, and so nothing is released twice.
    if (error instanceof DpdLabelUnavailableError) throw error;

    // The request reached DPD but its outcome is unknown, so a booking may exist
    // at the carrier. The money stays reserved and the shipment is held for
    // review rather than released and offered as a retry- resubmitting could
    // book the same parcel twice.
    if (error instanceof AlsUncertainError) {
      const booking = dpdShipment ?? await recordBookingOutcome({
        status: "DPD_STATUS_UNKNOWN",
        trackingNumber,
        responseSnapshot: { stage: "DPD_LABEL", message: error.message }
      });

      await writeDpdAuditLog(
        "DPD_REQUEST_FAILED",
        booking._id as mongoose.Types.ObjectId,
        "DPD_SHIPMENT",
        userId,
        {
          status: "DPD_STATUS_UNKNOWN",
          stage: "DPD_LABEL",
          message: error.message,
          bookingType: wantsDpdLabel ? "DPD" : "SWIFTLINE"
        }
      );

      if (usesLegacyBusinessBilling || usesManagedFunding) {
        await markShipmentBookingChargeReviewRequired({
          shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
          dpdShipmentId: booking._id as mongoose.Types.ObjectId,
          createdBy: userId
        });
      }
      await transitionShipmentDraftBooking({
        shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
        bookingAttemptId,
        bookingState: "REVIEW_REQUIRED"
      });

      throw new DpdShipmentServiceError(error.message, 409);
    }

    // The booking record exists but something after it failed. The shipment is
    // real and has consumed its AWB, so the record is kept for reconciliation and
    // the funds stay reserved rather than being silently released.
    if (bookingRecorded && dpdShipment) {
      const booking = dpdShipment;
      const message = operatorBooking
        ? "The shipment was booked, but its invoice or labels need reconciliation. Do not submit it again; contact your operator administrator."
        : "The shipment was created, but its invoice or labels could not be finalized. Do not submit it again; contact Swiftline Operations.";
      const outcomeStillUnknown = booking.status === "DPD_STATUS_UNKNOWN";
      booking.status = outcomeStillUnknown ? "DPD_STATUS_UNKNOWN" : "DPD_CREATED";
      booking.responseSnapshot = {
        ...booking.responseSnapshot,
        localLabelError: error instanceof Error ? error.message : "Unknown label error"
      };
      await booking.save();

      if (operatorBooking) {
        await writeOperatorShipmentAuditLog(
          "OPERATOR_SHIPMENT_BOOKING_REVIEW_REQUIRED",
          booking._id as mongoose.Types.ObjectId,
          userId,
          { status: booking.status, message }
        );
      } else {
        await writeDpdAuditLog(
          "DPD_REQUEST_FAILED",
          booking._id as mongoose.Types.ObjectId,
          "DPD_SHIPMENT",
          userId,
          {
            status: booking.status,
            message,
            bookingType: wantsDpdLabel ? "DPD" : "SWIFTLINE"
          }
        );
      }

      if (usesLegacyBusinessBilling || usesManagedFunding) {
        await markShipmentBookingChargeReviewRequired({
          shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
          dpdShipmentId: booking._id as mongoose.Types.ObjectId,
          createdBy: userId
        });
      }

      await transitionShipmentDraftBooking({
        shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
        bookingAttemptId,
        bookingState: "REVIEW_REQUIRED"
      });

      throw new DpdShipmentServiceError(message, 409);
    }

    // The booking failed before any record was created, so it leaves no booking
    // record, no invoice and no labels behind- only this audit row against the
    // draft, which returns to being editable.
    const message = "The shipment could not be created.";

    const failureMetadata = {
      status: "DPD_REJECTED",
      message,
      reason: error instanceof Error ? error.message : String(error),
      swiftlineTrackingNumber: trackingNumber,
      bookingType: wantsDpdLabel ? "DPD" : "SWIFTLINE"
    };
    if (operatorBooking) {
      await writeOperatorShipmentAuditLog(
        "OPERATOR_SHIPMENT_BOOKING_FAILED",
        lockedDraft._id as mongoose.Types.ObjectId,
        userId,
        failureMetadata
      );
    } else {
      await writeDpdAuditLog(
        "DPD_REQUEST_FAILED",
        lockedDraft._id as mongoose.Types.ObjectId,
        "SHIPMENT_DRAFT",
        userId,
        failureMetadata
      );
    }

    if (usesLegacyBusinessBilling || usesManagedFunding) {
      await releaseShipmentBookingCharge({
        shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
        createdBy: userId
      });
    }

    await transitionShipmentDraftBooking({
      shipmentDraftId: lockedDraft._id as mongoose.Types.ObjectId,
      bookingAttemptId,
      bookingState: "EDITABLE"
    });

    throw new DpdShipmentServiceError(message, 502);
  }
}

export async function reconcileShipmentDocuments(
  dpdShipmentId: string,
  userId: mongoose.Types.ObjectId
) {
  if (!mongoose.Types.ObjectId.isValid(dpdShipmentId)) {
    throw new DpdShipmentServiceError("Shipment booking not found.", 404);
  }

  const tenantContext = getTenantContext();
  const operatorBooking = tenantContext?.kind === "OPERATOR";
  const tenantFilter = operatorBooking && tenantContext ? { tenantId: tenantContext.tenantId } : {};
  const internalLabelType = operatorBooking ? "INTERNAL" : "SWIFTLINE";
  const dpdShipment = await DpdShipment.findOne({ _id: dpdShipmentId, ...tenantFilter }).exec();
  if (!dpdShipment) throw new DpdShipmentServiceError("Shipment booking not found.", 404);
  if (dpdShipment.status === "LABEL_RECEIVED") {
    const labels = await LabelDocument.find({ dpdShipmentId: dpdShipment._id, ...tenantFilter }).exec();
    await completeShipmentBookingCharge({
      shipmentDraftId: dpdShipment.shipmentDraftId,
      dpdShipmentId: dpdShipment._id as mongoose.Types.ObjectId,
      createdBy: userId
    });
    const shipmentInvoice = await ensureShipmentInvoiceForDraft({
      shipmentDraftId: dpdShipment.shipmentDraftId,
      dpdShipmentId: dpdShipment._id as mongoose.Types.ObjectId,
      userId
    });
    await ShipmentDraft.updateOne(
      { _id: dpdShipment.shipmentDraftId, ...tenantFilter, bookingState: { $in: ["REVIEW_REQUIRED", "BOOKING"] } },
      { $set: { bookingState: "BOOKED", lockedAt: new Date() } },
      { runValidators: true }
    ).exec();
    return { dpdShipment, labels, shipmentInvoice, reused: true };
  }
  if (dpdShipment.status !== "DPD_CREATED") {
    throw new DpdShipmentServiceError(
      "This booking cannot be finalized until its outcome is confirmed.",
      409
    );
  }

  // A carrier reference means ALS already accepted a label-only request. It is
  // not safe to turn that into LABEL_RECEIVED while the carrier document is
  // missing locally, because that would hide an operational document failure.
  if (!operatorBooking && dpdShipment.dpdShipmentId?.trim()) {
    const carrierLabels = await LabelDocument.countDocuments({
      dpdShipmentId: dpdShipment._id,
      ...tenantFilter,
      labelType: "DPD",
      format: "HTML",
      voidedAt: null
    }).exec();
    if (!carrierLabels) {
      throw new DpdShipmentServiceError(
        "The carrier booking already exists, but its DPD label is not stored. Do not submit it again; contact Swiftline Operations.",
        409
      );
    }
  }

  const snapshot = readShipmentBookingSnapshot(dpdShipment.currentShipmentSnapshot)
    ?? readShipmentBookingSnapshot(dpdShipment.bookingSnapshot);
  if (!snapshot) {
    throw new DpdShipmentServiceError(
      "This booking is missing its locked shipment snapshot. Contact technical support before taking further action.",
      409
    );
  }

  // Internal labels are rendered from the frozen booking snapshot. Operator
  // bookings use their own label type; Swiftline's DPD label remains carrier
  // supplied and is never regenerated locally.
  const existingLabels = await LabelDocument.find({
    dpdShipmentId: dpdShipment._id,
    ...tenantFilter,
    labelType: internalLabelType
  }).exec();
  const expectedLabelVersion = dpdShipment.snapshotRevision || 1;

  const needsLabelRepair = snapshot.parcels.some((parcel) => !existingLabels.some((label) => (
    label.parcelNumber === parcel.swiftlineParcelNumber
    && label.labelVersion === expectedLabelVersion
  )));
  const repairedLabelData: ShipmentLabelData[] = [];
  const repairedLabelJobs: SwiftlineLabelJob[] = [];
  for (let index = 0; index < snapshot.parcels.length; index += 1) {
    if (needsLabelRepair) {
      const labelData = bookingSnapshotToLabelData(snapshot, index);
      repairedLabelData.push(labelData);
      repairedLabelJobs.push({
        dpdShipmentId: dpdShipment._id as mongoose.Types.ObjectId,
        shipmentDraftId: dpdShipment.shipmentDraftId,
        parcelNumber: labelData.parcelNumber,
        labelVersion: expectedLabelVersion
      });
    }
  }
  await storeGeneratedSwiftlineLabels(repairedLabelJobs, repairedLabelData, internalLabelType);

  const labels = await LabelDocument.find({
    dpdShipmentId: dpdShipment._id,
    ...tenantFilter,
    labelType: internalLabelType,
    labelVersion: expectedLabelVersion
  }).exec();
  if (!hasCompleteInternalLabelSet({ parcelCount: snapshot.parcels.length, labels, labelType: internalLabelType })) {
    throw new DpdShipmentServiceError("The complete parcel label set could not be finalized.", 409);
  }

  await completeShipmentBookingCharge({
    shipmentDraftId: dpdShipment.shipmentDraftId,
    dpdShipmentId: dpdShipment._id as mongoose.Types.ObjectId,
    createdBy: userId
  });
  const shipmentInvoice = await ensureShipmentInvoiceForDraft({
    shipmentDraftId: dpdShipment.shipmentDraftId,
    dpdShipmentId: dpdShipment._id as mongoose.Types.ObjectId,
    userId
  });

  dpdShipment.status = "LABEL_RECEIVED";
  await dpdShipment.save();
  await ShipmentDraft.updateOne(
    { _id: dpdShipment.shipmentDraftId, ...tenantFilter, bookingState: { $in: ["REVIEW_REQUIRED", "BOOKING"] } },
    { $set: { bookingState: "BOOKED", lockedAt: new Date() } },
    { runValidators: true }
  ).exec();

  if (operatorBooking) {
    await writeOperatorShipmentAuditLog(
      "OPERATOR_SHIPMENT_DOCUMENTS_RECONCILED",
      dpdShipment._id as mongoose.Types.ObjectId,
      userId,
      { status: dpdShipment.status, labelCount: labels.length }
    );
  }
  await writeDpdAuditLog(
    "DPD_REQUEST_SUCCEEDED",
    dpdShipment._id as mongoose.Types.ObjectId,
    "DPD_SHIPMENT",
    userId,
    { bookingType: "DPD", reconciled: true, labelCount: labels.length }
  );

  return { dpdShipment, labels, shipmentInvoice, reused: false };
}

/**
 * Records a manually rebooked ALS shipment against an existing portal booking.
 * The original uncertain ALS attempt and the replacement booking must both be
 * explicitly verified. Reference-only reconciliation leaves the label and
 * financial state untouched. An optional verified label upload can complete
 * the existing booking without creating another shipment or manifest entry.
 */
export async function reconcileAlsCarrierBooking(input: {
  shipmentDraftId: string;
  manifestId?: string;
  carrierAwbNumber: string;
  carrierForwardingNumber: string;
  swiftlineTrackingNumber: string;
  originalAlsAttemptVoided: boolean;
  replacementBookingVerified: boolean;
  confirmationNote: string;
  labelHtml?: Buffer;
  userId: mongoose.Types.ObjectId;
}) {
  if (input.originalAlsAttemptVoided !== true || input.replacementBookingVerified !== true) {
    throw new DpdShipmentServiceError(
      "Confirm that the original ALS attempt was voided and the replacement booking was verified.",
      400
    );
  }
  if (!mongoose.Types.ObjectId.isValid(input.shipmentDraftId)
    || (input.manifestId && !mongoose.Types.ObjectId.isValid(input.manifestId))) {
    throw new DpdShipmentServiceError("Shipment or manifest not found.", 404);
  }

  const shipmentDraftId = new mongoose.Types.ObjectId(input.shipmentDraftId);
  const manifestId = input.manifestId ? new mongoose.Types.ObjectId(input.manifestId) : null;
  const { carrierAwbNumber, carrierForwardingNumber } = normalizeAlsCarrierReferences(input);
  const confirmedTrackingNumber = input.swiftlineTrackingNumber.trim().toUpperCase();
  const confirmationNote = input.confirmationNote.trim();
  if (input.labelHtml) {
    const html = input.labelHtml.toString("utf8");
    if (!html.trim() || /\u0000/.test(html) || !/<(?:!doctype\s+html|html|body)\b/i.test(html)) {
      throw new DpdShipmentServiceError("Upload the complete HTML label page downloaded from ALS.", 400);
    }
    if (!html.includes(carrierAwbNumber) && !html.toUpperCase().includes(carrierForwardingNumber)) {
      throw new DpdShipmentServiceError("The uploaded label does not contain the confirmed ALS AWB or forwarding number.", 400);
    }
  }
  const session = await mongoose.startSession();
  const transactionResult: { dpdShipment?: IDpdShipment; reused: boolean } = { reused: false };

  try {
    await session.withTransaction(async () => {
      const draft = await ShipmentDraft.findOne({ _id: shipmentDraftId, deletedAt: null }).session(session).exec();
      const shipment = await DpdShipment.findOne({ shipmentDraftId }).session(session).exec();
      const manifest = manifestId
        ? await OperationsManifest.findById(manifestId).session(session).exec()
        : null;
      const consignment = manifestId
        ? await OperationsManifestConsignment.findOne({ manifestId, shipmentDraftId }).session(session).exec()
        : null;

      if (!draft || !shipment || (manifestId && (!manifest || !consignment))) {
        throw new DpdShipmentServiceError("The shipment is not linked to the specified manifest.", 404);
      }

      const alreadyReconciled = shipment.status === "DPD_CREATED"
        && shipment.dpdShipmentId?.trim() === carrierAwbNumber
        && shipment.forwardingNumber?.trim().toUpperCase() === carrierForwardingNumber
        && shipment.responseSnapshot?.manuallyReconciled === true
        && shipment.responseSnapshot?.originalAlsAttemptVoided === true
        && shipment.responseSnapshot?.replacementBookingVerified === true
        && String(shipment.responseSnapshot?.awbNumber ?? "").trim() === carrierAwbNumber
        && String(shipment.responseSnapshot?.forwardingNumber ?? "").trim().toUpperCase() === carrierForwardingNumber
        && (!input.manifestId || String(shipment.responseSnapshot?.manifestId ?? "") === input.manifestId);
      if (alreadyReconciled) {
        transactionResult.dpdShipment = shipment;
        transactionResult.reused = true;
        return;
      }

      if (!["BOOKED", "REVIEW_REQUIRED"].includes(draft.bookingState)) {
        throw new DpdShipmentServiceError("Only an already-booked shipment can be reconciled.", 409);
      }
      if (manifest && (!["PACKING", "READY_TO_SEAL", "SEALED"].includes(manifest.status)
        || String(manifest.branchId) !== String(draft.branchId))) {
        throw new DpdShipmentServiceError("The shipment must belong to this branch's active or sealed manifest.", 409);
      }
      const carrierStage = String(shipment.responseSnapshot?.stage ?? "");
      const isLabelOnlyFailure = ["DPD_LABEL_ONLY", "DPD_LABEL"].includes(carrierStage);
      const isLocalLabelStorageFailure = carrierStage === "DPD_BOOKING"
        && Boolean(shipment.responseSnapshot?.localLabelError)
        && shipment.dpdShipmentId?.trim() === carrierAwbNumber;
      if (!["DPD_STATUS_UNKNOWN", "DPD_CREATED"].includes(shipment.status)
        || (!isLabelOnlyFailure && !isLocalLabelStorageFailure)) {
        throw new DpdShipmentServiceError(
          "This shipment is not in the expected uncertain label-only state. Do not change its carrier reference.",
          409
        );
      }
      const snapshot = readShipmentBookingSnapshot(shipment.currentShipmentSnapshot)
        ?? readShipmentBookingSnapshot(shipment.bookingSnapshot);
      if (!snapshot || !shipment.swiftlineTrackingNumber?.trim()) {
        throw new DpdShipmentServiceError("The locked shipment snapshot or Swiftline tracking number is missing.", 409);
      }

      const trackingNumber = shipment.swiftlineTrackingNumber.trim();
      const snapshotTrackingNumber = snapshot.tracking.swiftlineTrackingNumber.trim().toUpperCase();
      if (trackingNumber.toUpperCase() !== confirmedTrackingNumber
        || snapshotTrackingNumber !== trackingNumber.toUpperCase()
        || (consignment && consignment.consignmentNumber.trim().toUpperCase() !== trackingNumber.toUpperCase())) {
        throw new DpdShipmentServiceError(
          "The confirmed Swiftline tracking number does not match the shipment on this manifest.",
          409
        );
      }

      const expectedParcelNumbers = snapshot.parcels
        .map((parcel) => parcel.swiftlineParcelNumber.trim().toUpperCase())
        .sort();
      const manifestParcelNumbers = [...(consignment?.expectedParcelNumbers ?? expectedParcelNumbers)]
        .map((parcelNumber) => parcelNumber.trim().toUpperCase())
        .sort();
      const scannedParcelNumbers = [...(consignment?.scannedParcelNumbers ?? expectedParcelNumbers)]
        .map((parcelNumber) => parcelNumber.trim().toUpperCase())
        .sort();
      if ((consignment && consignment.dpdShipmentId.toString() !== shipment._id.toString())
        || (consignment && consignment.status !== "COMPLETE")
        || expectedParcelNumbers.length === 0
        || new Set(expectedParcelNumbers).size !== expectedParcelNumbers.length
        || new Set(manifestParcelNumbers).size !== manifestParcelNumbers.length
        || new Set(scannedParcelNumbers).size !== scannedParcelNumbers.length
        || expectedParcelNumbers.join("|") !== manifestParcelNumbers.join("|")
        || expectedParcelNumbers.join("|") !== scannedParcelNumbers.join("|")) {
        throw new DpdShipmentServiceError(
          "The manifest consignment is incomplete or its parcel set does not match the booked shipment.",
          409
        );
      }

      const swiftlineLabels = await LabelDocument.find({
        dpdShipmentId: shipment._id,
        labelType: "SWIFTLINE",
        labelVersion: shipment.snapshotRevision || 1,
        voidedAt: null
      }).session(session).lean().exec();
      const activeDpdLabelCount = await LabelDocument.countDocuments({
        dpdShipmentId: shipment._id,
        labelType: "DPD",
        voidedAt: null
      }).session(session).exec();
      const carrierReferenceOwner = await DpdShipment.findOne({
        _id: { $ne: shipment._id },
        $or: [
          { dpdShipmentId: carrierAwbNumber },
          { forwardingNumber: carrierForwardingNumber },
          {
            $expr: {
              $eq: [
                { $trim: { input: { $ifNull: ["$dpdShipmentId", ""] } } },
                carrierAwbNumber
              ]
            }
          },
          {
            $expr: {
              $eq: [
                { $toUpper: { $trim: { input: { $ifNull: ["$forwardingNumber", ""] } } } },
                carrierForwardingNumber
              ]
            }
          }
        ]
      })
        .collation({ locale: "en", strength: 2 })
        .session(session).select("_id").lean().exec();
      const hasEverySwiftlineLabel = hasCompleteSwiftlineLabelSet({
        parcelCount: snapshot.parcels.length,
        labels: swiftlineLabels
      }) && expectedParcelNumbers.every((parcelNumber) => swiftlineLabels.some(
        (label) => label.parcelNumber.trim().toUpperCase() === parcelNumber
      ));
      if (!hasEverySwiftlineLabel) {
        throw new DpdShipmentServiceError("The shipment's Swiftline parcel labels are incomplete.", 409);
      }
      if (activeDpdLabelCount > 0) {
        throw new DpdShipmentServiceError(
          "A carrier label is already stored. Use the normal document-reconciliation workflow instead.",
          409
        );
      }
      if (carrierReferenceOwner) {
        throw new DpdShipmentServiceError("This ALS AWB or forwarding number is already linked to another shipment.", 409);
      }

      const now = new Date();
      const previousCarrierAwbNumber = shipment.dpdShipmentId?.trim() ?? "";
      const previousResponse = shipment.responseSnapshot && typeof shipment.responseSnapshot === "object"
        ? shipment.responseSnapshot as Record<string, unknown>
        : {};
      const updatedShipment = await DpdShipment.findOneAndUpdate(
        {
          _id: shipment._id,
          status: shipment.status,
          dpdShipmentId: shipment.dpdShipmentId,
          forwardingNumber: shipment.forwardingNumber
        },
        {
          $set: {
            dpdShipmentId: carrierAwbNumber,
            forwardingNumber: carrierForwardingNumber,
            status: "DPD_CREATED",
            responseSnapshot: {
              ...previousResponse,
              provider: "ALS",
              outcome: "MANUAL_ALS_REBOOK_RECONCILED",
              stage: "DPD_LABEL_ONLY",
              awbNumber: carrierAwbNumber,
              forwardingNumber: carrierForwardingNumber,
              labelCount: 0,
              carrierLabelStatus: input.labelHtml ? "PENDING_UPLOAD" : "AVAILABLE_IN_ALS_NOT_STORED_IN_PORTAL",
              manuallyReconciled: true,
              originalAlsAttemptVoided: true,
              replacementBookingVerified: true,
              reconciliationSource: input.manifestId ? "OPERATIONS_MANIFEST" : "SHIPMENT_DETAILS",
              ...(input.manifestId ? { manifestId: input.manifestId } : {}),
              previousCarrierAwbNumber,
              previousForwardingNumber: shipment.forwardingNumber ?? "",
              reconciledAt: now.toISOString()
            }
          }
        },
        { new: true, runValidators: true, session }
      ).exec();
      if (!updatedShipment) {
        throw new DpdShipmentServiceError("The shipment changed during reconciliation. Refresh and verify its status.", 409);
      }

      await AuditLog.create([{
        action: "DPD_CARRIER_BOOKING_RECONCILED",
        entityType: "DPD_SHIPMENT",
        entityId: shipment._id,
        performedBy: input.userId,
        performedAt: now,
        metadata: {
          shipmentDraftId,
          manifestId,
          swiftlineTrackingNumber: trackingNumber,
          carrierAwbNumber,
          carrierForwardingNumber,
          previousCarrierAwbNumber,
          previousForwardingNumber: shipment.forwardingNumber ?? "",
          previousStatus: shipment.status,
          newStatus: "DPD_CREATED",
          carrierLabelStatus: input.labelHtml ? "PENDING_UPLOAD" : "AVAILABLE_IN_ALS_NOT_STORED_IN_PORTAL",
          evidenceSource: "ALS_MANUAL_REBOOK_CONFIRMED_BY_OPERATIONS",
          originalAlsAttemptVoided: true,
          replacementBookingVerified: true,
          reconciliationSource: input.manifestId ? "OPERATIONS_MANIFEST" : "SHIPMENT_DETAILS",
          confirmationNote
        }
      }], { session });

      transactionResult.dpdShipment = updatedShipment;
    });
  } catch (error) {
    if (
      error instanceof mongoose.mongo.MongoServerError
      && error.code === 11000
      && (error.keyPattern?.dpdShipmentId || error.keyPattern?.forwardingNumber)
    ) {
      throw new DpdShipmentServiceError("This ALS AWB or forwarding number is already linked to another shipment.", 409);
    }
    throw error;
  } finally {
    await session.endSession();
  }

  if (!transactionResult.dpdShipment) {
    throw new DpdShipmentServiceError("The carrier booking could not be reconciled.", 409);
  }

  if (input.labelHtml) {
    const shipment = transactionResult.dpdShipment;
    const existingDpdLabel = await LabelDocument.findOne({
      dpdShipmentId: shipment._id,
      labelType: "DPD",
      voidedAt: null
    }).exec();
    if (!existingDpdLabel) {
      await storeGeneratedLabel({
        dpdShipmentId: shipment._id as mongoose.Types.ObjectId,
        shipmentDraftId: shipment.shipmentDraftId,
        parcelNumber: carrierAwbNumber,
        labelType: "DPD",
        buffer: input.labelHtml,
        format: "HTML",
        labelSize: "A4",
        labelVersion: shipment.snapshotRevision || 1
      });
    }
    const updatedShipment = await DpdShipment.findByIdAndUpdate(
      shipment._id,
      {
        $set: {
          status: "LABEL_RECEIVED",
          "responseSnapshot.carrierLabelStatus": "UPLOADED",
          "responseSnapshot.labelCount": 1,
          "responseSnapshot.labelFormat": "HTML"
        }
      },
      { new: true, runValidators: true }
    ).exec();
    if (!updatedShipment) {
      throw new DpdShipmentServiceError("The ALS references were saved, but the uploaded label needs review.", 409);
    }
    transactionResult.dpdShipment = updatedShipment;
    await writeDpdAuditLog(
      "DPD_REQUEST_SUCCEEDED",
      updatedShipment._id as mongoose.Types.ObjectId,
      "DPD_SHIPMENT",
      input.userId,
      {
        bookingType: "DPD",
        stage: "MANUAL_RECONCILIATION",
        carrierAwbNumber,
        carrierForwardingNumber,
        labelFormat: "HTML"
      }
    );
  }

  if (!input.labelHtml) {
    return { dpdShipment: transactionResult.dpdShipment, reused: transactionResult.reused };
  }

  try {
    await completeShipmentBookingCharge({
      shipmentDraftId: transactionResult.dpdShipment.shipmentDraftId,
      dpdShipmentId: transactionResult.dpdShipment._id as mongoose.Types.ObjectId,
      createdBy: input.userId
    });
    await ensureShipmentInvoiceForDraft({
      shipmentDraftId: transactionResult.dpdShipment.shipmentDraftId,
      dpdShipmentId: transactionResult.dpdShipment._id as mongoose.Types.ObjectId,
      userId: input.userId
    });
    await ShipmentDraft.updateOne(
      { _id: transactionResult.dpdShipment.shipmentDraftId, bookingState: { $in: ["REVIEW_REQUIRED", "BOOKING"] } },
      { $set: { bookingState: "BOOKED", lockedAt: new Date() } },
      { runValidators: true }
    ).exec();
  } catch {
    throw new DpdShipmentServiceError(
      "Carrier references were reconciled, but the invoice or charge still needs review. Do not submit the shipment again.",
      409
    );
  }

  return { dpdShipment: transactionResult.dpdShipment, reused: transactionResult.reused };
}

/**
 * Requests the carrier label for a booking that was deliberately created on
 * Swiftline labels only.
 *
 * This is deliberately separate from createLabelForShipmentDraft: the shipment
 * and its invoice already exist, so this action must never allocate another
 * Swiftline AWB, create another DpdShipment, reserve money, or create another
 * invoice. The status claim also makes two staff clicks safe against each other.
 */
export async function generateDpdLabelForExistingShipment(
  dpdShipmentId: string,
  userId: mongoose.Types.ObjectId
) {
  if (!mongoose.Types.ObjectId.isValid(dpdShipmentId)) {
    throw new DpdShipmentServiceError("Shipment booking not found.", 404);
  }

  const shipmentId = new mongoose.Types.ObjectId(dpdShipmentId);
  const initialShipment = await DpdShipment.findById(shipmentId).exec();
  if (!initialShipment) throw new DpdShipmentServiceError("Shipment booking not found.", 404);

  const existingLabels = await LabelDocument.find({ dpdShipmentId: shipmentId }).exec();
  const hasDpdLabel = existingLabels.some((label) => label.labelType === "DPD"
    && isAlsDpdShippingLabelFormat(label.format) && !label.voidedAt);
  if (initialShipment.dpdShipmentId?.trim() && !hasDpdLabel) {
    throw new DpdShipmentServiceError(
      "The carrier booking already has an AWB, but its DPD shipping label needs reconciliation. Do not submit it again; contact Swiftline Operations.",
      409
    );
  }
  const isInternalLabelOnly = !initialShipment.dpdShipmentId?.trim() && !hasDpdLabel;
  if (hasDpdLabel || (initialShipment.status === "LABEL_RECEIVED" && !isInternalLabelOnly)) {
    return { dpdShipment: initialShipment, labels: existingLabels, reused: true };
  }
  if (initialShipment.status !== "DPD_CREATED" && initialShipment.status !== "LABEL_RECEIVED") {
    throw new DpdShipmentServiceError(
      initialShipment.status === "DPD_CREATING"
        ? "A DPD label request is already processing for this shipment. Refresh before trying again."
        : initialShipment.status === "DPD_STATUS_UNKNOWN"
          ? "The DPD label request has an uncertain result. Do not submit it again; confirm the carrier outcome with Operations."
          : "This shipment is not available for a new DPD label request.",
      409
    );
  }

  // A prior successful carrier response with a local storage failure is kept
  // non-retryable. The carrier AWB proves the request already created a
  // consignment, so calling create_docket again could duplicate it.
  if (initialShipment.dpdShipmentId?.trim()) {
    throw new DpdShipmentServiceError(
      "The DPD booking already has a carrier reference, but its label still needs reconciliation. Do not submit it again; contact Swiftline Operations.",
      409
    );
  }

  const draft = await ShipmentDraft.findById(initialShipment.shipmentDraftId).exec();
  if (!draft) throw new DpdShipmentServiceError("Shipment draft not found.", 404);
  const dpdDestination = resolveDpdLabelDestination({
    enteredCountryCode: draft.consigneeEnteredAddress?.countryCode,
    validatedCountryCode: draft.consigneeValidatedAddress?.countryCode
  });
  if (dpdDestination.validatedCountryMismatch) {
    throw new DpdShipmentServiceError(
      "The delivery address country changed after it was validated. Re-validate the address before requesting a DPD label.",
      409,
      { code: "ADDRESS_COUNTRY_MISMATCH" }
    );
  }
  if (!dpdDestination.requestsDpdLabel) {
    throw new DpdShipmentServiceError(
      "A DPD carrier label is only available for a supported DPD destination.",
      409
    );
  }
  const trackingNumber = initialShipment.swiftlineTrackingNumber?.trim();
  if (!trackingNumber) {
    throw new DpdShipmentServiceError(
      "This shipment does not have a Swiftline tracking number, so a DPD label cannot be requested safely.",
      409
    );
  }

  // Only one request may move this booking into the carrier-requesting state.
  // A second request re-reads the outcome and never calls ALS concurrently.
  const previousStatus = initialShipment.status;
  const claimedShipment = await DpdShipment.findOneAndUpdate(
    { _id: shipmentId, status: previousStatus, dpdShipmentId: { $in: ["", null] } },
    { $set: { status: "DPD_CREATING" } },
    { returnDocument: "after" }
  ).exec();
  if (!claimedShipment) {
    const current = await DpdShipment.findById(shipmentId).exec();
    if (current?.status === "LABEL_RECEIVED") {
      const labels = await LabelDocument.find({ dpdShipmentId: shipmentId }).exec();
      const currentHasDpdLabel = labels.some((label) => label.labelType === "DPD"
        && isAlsDpdShippingLabelFormat(label.format) && !label.voidedAt);
      if (current.dpdShipmentId?.trim() && !currentHasDpdLabel) {
        throw new DpdShipmentServiceError(
          "The carrier booking already has an AWB, but its DPD shipping label needs reconciliation. Do not submit it again; contact Swiftline Operations.",
          409
        );
      }
      if (currentHasDpdLabel) {
        return { dpdShipment: current, labels, reused: true };
      }
    }
    throw new DpdShipmentServiceError(
      current?.status === "DPD_CREATING"
        ? "A DPD label request is already processing for this shipment. Refresh before trying again."
        : "This shipment is not available for a new DPD label request.",
      409
    );
  }

  let carrierAccepted = false;
  try {
    await writeDpdAuditLog(
      "DPD_REQUEST_INITIATED",
      shipmentId,
      "DPD_SHIPMENT",
      userId,
      { bookingType: "DPD", stage: "DPD_LABEL_ONLY", shipmentDraftId: draft._id, swiftlineTrackingNumber: trackingNumber }
    );

    const docket = await createAlsDocket({ draft, trackingNumber, bookedAt: new Date() });
    carrierAccepted = true;

    // Persist the carrier identity before storing the document. If local object
    // storage fails after this point, the non-empty carrier AWB prevents a
    // second carrier call on a later click.
    claimedShipment.dpdShipmentId = docket.awbNumber;
    claimedShipment.dpdTransactionId = docket.docketId;
    claimedShipment.forwardingNumber = docket.forwardingNumber;
    claimedShipment.entryNumber = docket.entryNumber;
    const bookingSnapshot = readShipmentBookingSnapshot(claimedShipment.currentShipmentSnapshot)
      ?? readShipmentBookingSnapshot(claimedShipment.bookingSnapshot);
    claimedShipment.parcelNumbers = bookingSnapshot?.parcels.map((parcel) => parcel.swiftlineParcelNumber)
      ?? docket.parcelNumbers;
    claimedShipment.requestSnapshot = docket.requestSnapshot;
    claimedShipment.responseSnapshot = docket.responseSnapshot;
    claimedShipment.status = "DPD_CREATED";
    await claimedShipment.save();

    await storeGeneratedLabels(docket.labels.map((dpdLabel, index) => ({
        dpdShipmentId: shipmentId,
        shipmentDraftId: claimedShipment.shipmentDraftId,
        parcelNumber: docket.awbNumber
          ? `${docket.awbNumber}${index > 0 ? `-${index + 1}` : ""}`
          : trackingNumber,
        labelType: "DPD",
        buffer: dpdLabel.content,
        format: dpdLabel.format,
        labelVersion: claimedShipment.snapshotRevision || 1
      })));

    if (!docket.labels.some((label) => isAlsDpdShippingLabelFormat(label.format))) {
      await writeDpdAuditLog(
        "DPD_REQUEST_FAILED",
        shipmentId,
        "DPD_SHIPMENT",
        userId,
        {
          bookingType: "DPD",
          stage: "DPD_LABEL_ONLY",
          status: "DPD_CREATED",
          dpdAwbNumber: docket.awbNumber,
          message: "ALS accepted the booking but returned no DPD shipping label."
        }
      );
      throw new DpdShipmentServiceError(
        "ALS created an AWB but returned no DPD shipping label. Do not submit it again; reconcile the carrier label.",
        409
      );
    }

    claimedShipment.status = "LABEL_RECEIVED";
    await claimedShipment.save();
    const labels = await LabelDocument.find({ dpdShipmentId: shipmentId }).exec();
    await writeDpdAuditLog(
      "DPD_REQUEST_SUCCEEDED",
      shipmentId,
      "DPD_SHIPMENT",
      userId,
      {
        bookingType: "DPD",
        stage: "DPD_LABEL_ONLY",
        shipmentDraftId: draft._id,
        swiftlineTrackingNumber: trackingNumber,
        dpdAwbNumber: docket.awbNumber,
        dpdLabelCount: docket.labels.length
      }
    );
    return { dpdShipment: claimedShipment, labels, reused: false };
  } catch (error) {
    if (error instanceof AlsUncertainError) {
      claimedShipment.status = "DPD_STATUS_UNKNOWN";
      claimedShipment.responseSnapshot = {
        ...claimedShipment.responseSnapshot,
        stage: "DPD_LABEL_ONLY",
        message: error.message
      };
      await claimedShipment.save();
      await writeDpdAuditLog(
        "DPD_REQUEST_FAILED",
        shipmentId,
        "DPD_SHIPMENT",
        userId,
        { bookingType: "DPD", stage: "DPD_LABEL_ONLY", status: "DPD_STATUS_UNKNOWN", message: error.message }
      );
      throw new DpdShipmentServiceError(error.message, 409);
    }

    if (carrierAccepted && error instanceof DpdShipmentServiceError) {
      throw error;
    }

    if (carrierAccepted) {
      claimedShipment.status = "DPD_CREATED";
      claimedShipment.responseSnapshot = {
        ...claimedShipment.responseSnapshot,
        localLabelError: error instanceof Error ? error.message : "Unknown local label error",
        stage: "DPD_LABEL_ONLY"
      };
      await claimedShipment.save();
      await writeDpdAuditLog(
        "DPD_REQUEST_FAILED",
        shipmentId,
        "DPD_SHIPMENT",
        userId,
        {
          bookingType: "DPD",
          stage: "DPD_LABEL_ONLY",
          status: "DPD_CREATED",
          message: "DPD accepted the booking, but the carrier label could not be stored locally."
        }
      );
      throw new DpdShipmentServiceError(
        "DPD accepted this shipment, but the carrier label could not be stored locally. Do not submit it again; contact Swiftline Operations.",
        409
      );
    }

    // A definite refusal of an optional carrier label does not undo an
    // already completed Swiftline-only booking. Keep incomplete bookings in
    // their original review state instead of marking them complete.
    claimedShipment.status = previousStatus;
    await claimedShipment.save();
    await writeDpdAuditLog(
      "DPD_REQUEST_FAILED",
      shipmentId,
      "DPD_SHIPMENT",
      userId,
      { bookingType: "DPD", stage: "DPD_LABEL_ONLY", status: previousStatus, reason: error instanceof Error ? error.message : String(error) }
    );
    if (error instanceof AlsRequestError) {
      throw new DpdLabelUnavailableError(error.message, error.statusCode, error.carrierErrors);
    }
    throw error;
  }
}

/**
 * Re-renders every parcel label from the current shipment snapshot.
 *
 * Used after an amendment changes what a label must say. Labels are versioned
 * rather than overwritten, so the copy already sent to a client stays retrievable.
 */
export async function regenerateShipmentLabels(
  dpdShipmentId: mongoose.Types.ObjectId,
  userId: mongoose.Types.ObjectId
) {
  const tenantContext = getTenantContext();
  const operatorBooking = tenantContext?.kind === "OPERATOR";
  const labelType = operatorBooking ? "INTERNAL" : "SWIFTLINE";
  const tenantFilter = operatorBooking ? { tenantId: tenantContext.tenantId } : {};
  const dpdShipment = await DpdShipment.findById(dpdShipmentId).exec();
  if (!dpdShipment) throw new DpdShipmentServiceError("Shipment booking not found.", 404);

  const snapshot = readShipmentBookingSnapshot(dpdShipment.currentShipmentSnapshot)
    ?? readShipmentBookingSnapshot(dpdShipment.bookingSnapshot);
  if (!snapshot) throw new DpdShipmentServiceError("The current shipment snapshot is unavailable.", 409);

  const labelDataSet: ShipmentLabelData[] = [];
  const labelJobs: SwiftlineLabelJob[] = [];
  for (let index = 0; index < snapshot.parcels.length; index += 1) {
    const labelData = bookingSnapshotToLabelData(snapshot, index);
    labelDataSet.push(labelData);
    labelJobs.push({
      dpdShipmentId,
      shipmentDraftId: dpdShipment.shipmentDraftId,
      parcelNumber: labelData.parcelNumber,
      labelVersion: dpdShipment.snapshotRevision || 1
    });
  }
  await storeGeneratedSwiftlineLabels(labelJobs, labelDataSet, labelType);

  const labels = await LabelDocument.find({
    dpdShipmentId,
    labelType,
    labelVersion: dpdShipment.snapshotRevision || 1
  }).exec();
  if (!hasCompleteInternalLabelSet({ parcelCount: snapshot.parcels.length, labels, labelType })) {
    throw new DpdShipmentServiceError(
      operatorBooking
        ? "The amended operator internal label set could not be finalized."
        : "The amended parcel label set could not be finalized.",
      409
    );
  }

  dpdShipment.status = "LABEL_RECEIVED";
  await dpdShipment.save();
  await ShipmentDraft.updateOne(
    { _id: dpdShipment.shipmentDraftId, ...tenantFilter },
    { $set: { bookingState: "BOOKED", lockedAt: new Date() } },
    { runValidators: true }
  ).exec();
  if (operatorBooking) {
    await writeOperatorShipmentAuditLog(
      "OPERATOR_SHIPMENT_DOCUMENTS_RECONCILED",
      dpdShipmentId,
      userId,
      { labelsRegenerated: true, snapshotRevision: dpdShipment.snapshotRevision, parcelCount: snapshot.parcels.length }
    );
  } else {
    await writeDpdAuditLog("DPD_REQUEST_SUCCEEDED", dpdShipmentId, "DPD_SHIPMENT", userId, {
      bookingType: "DPD",
      labelsRegenerated: true,
      snapshotRevision: dpdShipment.snapshotRevision,
      parcelCount: snapshot.parcels.length
    });
  }
  return labels;
}

export async function resetBookingForDevelopment(
  shipmentDraftId: string,
  userId: mongoose.Types.ObjectId
) {
  if (process.env.NODE_ENV === "production") {
    throw new DpdShipmentServiceError("Development booking reset is unavailable in production.", 404);
  }
  if (!mongoose.Types.ObjectId.isValid(shipmentDraftId)) {
    throw new DpdShipmentServiceError("Shipment draft not found.", 404);
  }

  const draft = await ShipmentDraft.findById(shipmentDraftId).exec();
  if (!draft) throw new DpdShipmentServiceError("Shipment draft not found.", 404);
  const dpdShipment = await DpdShipment.findOne({ shipmentDraftId }).exec();
  if (!dpdShipment) {
    if (draft.bookingState !== "BOOKING") {
      throw new DpdShipmentServiceError("No incomplete simulated booking attempt was found.", 409);
    }
    await releaseShipmentBookingCharge({
      shipmentDraftId: draft._id as mongoose.Types.ObjectId,
      createdBy: userId
    });
    draft.bookingState = "EDITABLE";
    draft.bookingAttemptId = "";
    draft.lockedAt = null;
    await draft.save();
    return null;
  }
  const labelCount = await LabelDocument.countDocuments({ dpdShipmentId: dpdShipment._id }).exec();
  if (labelCount || dpdShipment.status === "LABEL_RECEIVED") {
    throw new DpdShipmentServiceError(
      "This booking cannot be reset because label data already exists.",
      409
    );
  }

  await releaseShipmentBookingCharge({
    shipmentDraftId: dpdShipment.shipmentDraftId,
    dpdShipmentId: dpdShipment._id as mongoose.Types.ObjectId,
    createdBy: userId
  });
  dpdShipment.status = "DPD_REJECTED";
  dpdShipment.responseSnapshot = { developmentResetAt: new Date(), resetBy: userId };
  await dpdShipment.save();
  await ShipmentDraft.updateOne(
    { _id: dpdShipment.shipmentDraftId, bookingState: { $in: ["BOOKING", "REVIEW_REQUIRED"] } },
    { $set: { bookingState: "EDITABLE", bookingAttemptId: null, lockedAt: null } },
    { runValidators: true }
  ).exec();

  await writeDpdAuditLog(
    "DPD_REQUEST_FAILED",
    dpdShipment._id as mongoose.Types.ObjectId,
    "DPD_SHIPMENT",
    userId,
    { bookingType: "DPD", developmentReset: true, shipmentDraftId: dpdShipment.shipmentDraftId }
  );

  return dpdShipment;
}
