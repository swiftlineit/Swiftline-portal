import mongoose from "mongoose";
import { isMinorUnitInteger, prepaidCurrencyValues, type PrepaidCurrency } from "./financialTypes.js";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";

/**
 * A customer-submitted reference for a static QR payment.
 *
 * The submission books the shipment immediately but does not mark it paid.
 * Operations verify the reference from the branch bank statement and only then
 * move the funding and charge to COMPLETED. Keeping every attempt lets a
 * rejected reference be corrected without losing the first one for audit.
 */
export const shipmentQrPaymentAudienceValues = ["CLIENT", "STAFF", "PUBLIC"] as const;
export type ShipmentQrPaymentAudience = (typeof shipmentQrPaymentAudienceValues)[number];

export const shipmentQrPaymentPurposeValues = ["SHIPMENT_BOOKING", "SHIPMENT_AMENDMENT"] as const;
export type ShipmentQrPaymentPurpose = (typeof shipmentQrPaymentPurposeValues)[number];

export const shipmentQrPaymentStatusValues = [
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
  "SUPERSEDED",
  "CANCELLED"
] as const;
export type ShipmentQrPaymentStatus = (typeof shipmentQrPaymentStatusValues)[number];

export interface IShipmentQrPayment extends mongoose.Document, TenantOwnedFields {
  audience: ShipmentQrPaymentAudience;
  paymentPurpose: ShipmentQrPaymentPurpose;
  // Booking payments target the draft; amendment payments target the amendment.
  // The key is stable across retries and keeps the one-active-attempt indexes
  // purpose-aware without adding a sparse nullable compound index.
  targetKey: string;
  businessAccountId?: mongoose.Types.ObjectId | null;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  amendmentId?: mongoose.Types.ObjectId | null;
  publicBookingId?: mongoose.Types.ObjectId | null;
  publicReference: string;
  customerName: string;
  customerEmail: string;
  amountMinor: number;
  amountPaidMinor: number;
  /** Wallet portion secured alongside this QR remainder for business bookings. */
  walletAmountMinor: number;
  shipmentTotalMinor: number;
  currency: PrepaidCurrency;
  pricingHash: string;
  pricingRevision: number;
  qrAccountId?: mongoose.Types.ObjectId | null;
  payeeSnapshot?: { payeeName: string; upiId: string; slot: string; version: number } | null;
  utr: string;
  normalizedReference: string;
  status: ShipmentQrPaymentStatus;
  attemptNumber: number;
  isActive: boolean;
  idempotencyKey: string;
  submittedBy?: mongoose.Types.ObjectId | null;
  submittedAt: Date;
  reviewedBy?: mongoose.Types.ObjectId | null;
  reviewedAt?: Date | null;
  rejectionReason: string;
  internalNotes: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * UPI references are compared case-insensitively and without separators so a
 * customer typing spaces or hyphens cannot reuse the same bank reference twice.
 */
export { normalizeQrPaymentReference } from "../utils/qrPaymentReference.js";

const shipmentQrPaymentSchema = new mongoose.Schema<IShipmentQrPayment>({
  audience: { type: String, enum: shipmentQrPaymentAudienceValues, required: true, index: true },
  paymentPurpose: {
    type: String,
    enum: shipmentQrPaymentPurposeValues,
    required: true,
    default: "SHIPMENT_BOOKING",
    index: true
  },
  targetKey: { type: String, required: true, trim: true, maxlength: 160, index: true },
  businessAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "BusinessAccount", default: null, index: true },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch", required: true, index: true },
  shipmentDraftId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentDraft", required: true, index: true },
  amendmentId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentAmendment", default: null, index: true },
  publicBookingId: { type: mongoose.Schema.Types.ObjectId, ref: "PublicShipmentBooking", default: null, index: true },
  publicReference: { type: String, trim: true, uppercase: true, maxlength: 32, default: "" },
  customerName: { type: String, trim: true, maxlength: 160, default: "" },
  customerEmail: { type: String, trim: true, lowercase: true, maxlength: 320, default: "" },
  amountMinor: { type: Number, required: true, min: 1, validate: { validator: isMinorUnitInteger, message: "amountMinor must be an integer minor-unit amount" } },
  amountPaidMinor: { type: Number, required: true, min: 0, validate: { validator: isMinorUnitInteger, message: "amountPaidMinor must be an integer minor-unit amount" } },
  walletAmountMinor: { type: Number, default: 0, min: 0, validate: { validator: isMinorUnitInteger, message: "walletAmountMinor must be an integer minor-unit amount" } },
  shipmentTotalMinor: { type: Number, default: 0, min: 0, validate: { validator: isMinorUnitInteger, message: "shipmentTotalMinor must be an integer minor-unit amount" } },
  currency: { type: String, enum: prepaidCurrencyValues, default: "INR", required: true },
  pricingHash: { type: String, required: true, trim: true, maxlength: 128 },
  pricingRevision: { type: Number, min: 0, default: 0 },
  qrAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "BranchPaymentQr", default: null },
  payeeSnapshot: {
    type: new mongoose.Schema({
      payeeName: { type: String, required: true, maxlength: 160 },
      upiId: { type: String, required: true, maxlength: 160 },
      slot: { type: String, enum: ["PRIMARY", "BACKUP"], required: true },
      version: { type: Number, required: true, min: 0 },
    }, { _id: false }),
    default: null,
  },
  utr: { type: String, required: true, trim: true, maxlength: 120 },
  normalizedReference: { type: String, required: true, trim: true, uppercase: true, maxlength: 120 },
  status: { type: String, enum: shipmentQrPaymentStatusValues, required: true, default: "SUBMITTED", index: true },
  attemptNumber: { type: Number, required: true, min: 1 },
  // The active row is the one the shipment's funding points at. Rejected rows
  // are retained but deactivated so the same reference may be corrected.
  isActive: { type: Boolean, required: true, default: true, index: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 256 },
  submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  submittedAt: { type: Date, required: true, default: Date.now },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  reviewedAt: { type: Date, default: null },
  rejectionReason: { type: String, trim: true, maxlength: 500, default: "" },
  internalNotes: { type: String, trim: true, maxlength: 1000, default: "" }
}, { timestamps: true });

// A bank reference can only settle one shipment. Rejected rows are excluded so
// a customer can correct a reference after Operations asks them to.
shipmentQrPaymentSchema.index(
  { tenantId: 1, normalizedReference: 1 },
  {
    unique: true,
    name: "tenant_qr_payment_reference_unique",
    partialFilterExpression: { status: { $in: ["SUBMITTED", "APPROVED"] } }
  }
);
shipmentQrPaymentSchema.index(
  { tenantId: 1, targetKey: 1, isActive: 1 },
  {
    unique: true,
    name: "tenant_qr_payment_one_active_target_attempt",
    partialFilterExpression: { isActive: true }
  }
);
shipmentQrPaymentSchema.index(
  { tenantId: 1, targetKey: 1, attemptNumber: 1 },
  { unique: true, name: "tenant_qr_payment_target_attempt_number" }
);
shipmentQrPaymentSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, name: "tenant_qr_payment_idempotency" }
);
shipmentQrPaymentSchema.index({ tenantId: 1, branchId: 1, status: 1, submittedAt: -1 }, { name: "tenant_qr_payment_queue" });

addTenantOwnership(shipmentQrPaymentSchema);

export const ShipmentQrPayment = mongoose.model<IShipmentQrPayment>("ShipmentQrPayment", shipmentQrPaymentSchema);
