import mongoose from "mongoose";
import { isMinorUnitInteger, type PrepaidCurrency } from "./financialTypes.js";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";

export const walletRecoveryMethodValues = ["CASH", "UPI", "BANK_TRANSFER"] as const;
export type WalletRecoveryMethod = (typeof walletRecoveryMethodValues)[number];

export interface IWalletRecoveryPayment extends mongoose.Document, TenantOwnedFields {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  recoveryId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  walletTopUpId?: mongoose.Types.ObjectId | null;
  amountMinor: number;
  currency: PrepaidCurrency;
  method: WalletRecoveryMethod | "APPROVED_TOP_UP" | "BUSINESS_WALLET" | "SHIPMENT_REFUND_OFFSET";
  reference: string;
  normalizedReference: string;
  idempotencyKey: string;
  recordedBy: mongoose.Types.ObjectId;
  createdAt: Date;
}

const schema = new mongoose.Schema<IWalletRecoveryPayment>({
  businessAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "BusinessAccount", required: true, index: true },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch", required: true, index: true },
  recoveryId: { type: mongoose.Schema.Types.ObjectId, ref: "WalletRecovery", required: true, index: true },
  shipmentDraftId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentDraft", required: true, index: true },
  walletTopUpId: { type: mongoose.Schema.Types.ObjectId, ref: "WalletTopUp", default: null, index: true },
  amountMinor: { type: Number, required: true, min: 1, validate: { validator: isMinorUnitInteger, message: "amountMinor must be an integer minor-unit amount" } },
  currency: { type: String, enum: ["INR"], default: "INR", required: true },
  method: { type: String, enum: [...walletRecoveryMethodValues, "APPROVED_TOP_UP", "BUSINESS_WALLET", "SHIPMENT_REFUND_OFFSET"], required: true },
  reference: { type: String, trim: true, maxlength: 120, default: "" },
  normalizedReference: { type: String, trim: true, uppercase: true, maxlength: 120, default: "" },
  idempotencyKey: { type: String, trim: true, maxlength: 200, required: true },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.index({ tenantId: 1, idempotencyKey: 1 }, { unique: true, name: "tenant_wallet_recovery_payment_idempotency" });
schema.index(
  { tenantId: 1, normalizedReference: 1 },
  { unique: true, name: "tenant_wallet_recovery_payment_reference", partialFilterExpression: { normalizedReference: { $type: "string", $gt: "" } } }
);
addTenantOwnership(schema, { allowReadOnlyAuditAppend: true });

const rejectMutation = () => { throw new Error("Wallet recovery payments are append-only."); };
for (const operation of ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne", "findOneAndReplace", "deleteOne", "deleteMany", "findOneAndDelete"] as const) {
  schema.pre(operation as mongoose.MongooseQueryMiddleware, { document: false, query: true }, rejectMutation);
}
schema.pre("save", function rejectExistingSave() { if (!this.isNew) rejectMutation(); });

export const WalletRecoveryPayment = mongoose.model<IWalletRecoveryPayment>("WalletRecoveryPayment", schema);
