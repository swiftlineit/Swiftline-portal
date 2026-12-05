import mongoose from "mongoose";
import { counterPaymentMethodValues, type CounterPaymentMethod } from "./counterPayment.model.js";
import { isMinorUnitInteger, prepaidCurrencyValues, type PrepaidCurrency } from "./financialTypes.js";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";

/**
 * A refund that staff paid outside the portal.
 *
 * The record is deliberately separate from the cancellation/amendment it
 * settles. Recording the payout is not the same as confirming it reached the
 * customer: a second staff action must verify the bank/cash reference before
 * financial closure is allowed. Either action may be performed by the same
 * permitted staff user; both actors and timestamps remain in the audit trail.
 */
export const shipmentRefundPayoutPurposeValues = ["CANCELLATION", "AMENDMENT"] as const;
export type ShipmentRefundPayoutPurpose = (typeof shipmentRefundPayoutPurposeValues)[number];

export const shipmentRefundPayoutStatusValues = [
  "PENDING_VERIFICATION",
  "VERIFIED",
  "REJECTED",
  "CANCELLED"
] as const;
export type ShipmentRefundPayoutStatus = (typeof shipmentRefundPayoutStatusValues)[number];

export interface IShipmentRefundPayout extends mongoose.Document, TenantOwnedFields {
  purpose: ShipmentRefundPayoutPurpose;
  // `CANCELLATION:<id>` or `AMENDMENT:<id>`. Keeping a single target key makes
  // the one-active-payout rule work for both workflows without a sparse index.
  targetKey: string;
  shipmentDraftId: mongoose.Types.ObjectId;
  cancellationId?: mongoose.Types.ObjectId | null;
  amendmentId?: mongoose.Types.ObjectId | null;
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  amountMinor: number;
  currency: PrepaidCurrency;
  method: CounterPaymentMethod;
  reference: string;
  note: string;
  status: ShipmentRefundPayoutStatus;
  recordedBy: mongoose.Types.ObjectId;
  recordedAt: Date;
  verifiedBy?: mongoose.Types.ObjectId | null;
  verifiedAt?: Date | null;
  rejectedBy?: mongoose.Types.ObjectId | null;
  rejectedAt?: Date | null;
  rejectionReason: string;
  idempotencyKey: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const shipmentRefundPayoutSchema = new mongoose.Schema<IShipmentRefundPayout>({
  purpose: { type: String, enum: shipmentRefundPayoutPurposeValues, required: true, index: true },
  targetKey: { type: String, required: true, trim: true, maxlength: 160, index: true },
  shipmentDraftId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentDraft", required: true, index: true },
  cancellationId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentCancellation", default: null, index: true },
  amendmentId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentAmendment", default: null, index: true },
  businessAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "BusinessAccount", required: true, index: true },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch", required: true, index: true },
  amountMinor: {
    type: Number,
    required: true,
    min: 1,
    validate: { validator: isMinorUnitInteger, message: "amountMinor must be an integer minor-unit amount" }
  },
  currency: { type: String, enum: prepaidCurrencyValues, default: "INR", required: true },
  method: { type: String, enum: counterPaymentMethodValues, required: true },
  reference: { type: String, trim: true, maxlength: 120, default: "" },
  note: { type: String, trim: true, maxlength: 500, default: "" },
  status: { type: String, enum: shipmentRefundPayoutStatusValues, required: true, default: "PENDING_VERIFICATION", index: true },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  recordedAt: { type: Date, required: true, default: Date.now, index: true },
  verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  verifiedAt: { type: Date, default: null },
  rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  rejectedAt: { type: Date, default: null },
  rejectionReason: { type: String, trim: true, maxlength: 500, default: "" },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 256 },
  version: { type: Number, default: 0, min: 0, validate: { validator: isMinorUnitInteger, message: "version must be an integer" } }
}, { timestamps: true });

shipmentRefundPayoutSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, name: "tenant_refund_payout_idempotency" }
);
// A cancellation/amendment can only have one live payout at a time. Rejected
// rows stay for audit but no longer block a corrected payout.
shipmentRefundPayoutSchema.index(
  { tenantId: 1, targetKey: 1 },
  {
    unique: true,
    name: "tenant_refund_payout_one_active_target",
    partialFilterExpression: { status: { $in: ["PENDING_VERIFICATION", "VERIFIED"] } }
  }
);
shipmentRefundPayoutSchema.index(
  { tenantId: 1, status: 1, recordedAt: -1 },
  { name: "tenant_refund_payout_queue" }
);
shipmentRefundPayoutSchema.index(
  { tenantId: 1, branchId: 1, status: 1, recordedAt: -1 },
  { name: "tenant_branch_refund_payout_queue" }
);

addTenantOwnership(shipmentRefundPayoutSchema);

export const ShipmentRefundPayout = mongoose.model<IShipmentRefundPayout>(
  "ShipmentRefundPayout",
  shipmentRefundPayoutSchema
);
