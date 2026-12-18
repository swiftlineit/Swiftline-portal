import mongoose from "mongoose";
import { isMinorUnitInteger, type PrepaidCurrency } from "./financialTypes.js";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";

export const walletRecoverySourceValues = ["WALLET_TOP_UP", "SHIPMENT_QR_PAYMENT"] as const;
export type WalletRecoverySource = (typeof walletRecoverySourceValues)[number];

export interface IWalletRecovery extends mongoose.Document, TenantOwnedFields {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  amendmentId?: mongoose.Types.ObjectId | null;
  sourceType: WalletRecoverySource;
  sourceId: mongoose.Types.ObjectId;
  amountMinor: number;
  recoveredMinor: number;
  currency: PrepaidCurrency;
  status: "OPEN" | "PARTIAL" | "RESOLVED";
  reason: string;
  createdBy: mongoose.Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const recoverySchema = new mongoose.Schema<IWalletRecovery>({
  businessAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "BusinessAccount", required: true, index: true },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch", required: true, index: true },
  shipmentDraftId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentDraft", required: true, index: true },
  amendmentId: { type: mongoose.Schema.Types.ObjectId, ref: "ShipmentAmendment", default: null, index: true },
  sourceType: { type: String, enum: walletRecoverySourceValues, required: true },
  sourceId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  amountMinor: { type: Number, required: true, min: 1, validate: { validator: isMinorUnitInteger, message: "amountMinor must be an integer minor-unit amount" } },
  recoveredMinor: { type: Number, default: 0, min: 0, validate: { validator: isMinorUnitInteger, message: "recoveredMinor must be an integer minor-unit amount" } },
  currency: { type: String, enum: ["INR"], default: "INR", required: true },
  status: { type: String, enum: ["OPEN", "PARTIAL", "RESOLVED"], default: "OPEN", index: true },
  reason: { type: String, trim: true, maxlength: 500, required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  version: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger }
}, { timestamps: true });

recoverySchema.index(
  { tenantId: 1, sourceType: 1, sourceId: 1, shipmentDraftId: 1, amendmentId: 1 },
  { unique: true, name: "tenant_wallet_recovery_source_target" }
);
recoverySchema.index({ tenantId: 1, businessAccountId: 1, status: 1, createdAt: 1 }, { name: "tenant_wallet_recovery_fifo" });
addTenantOwnership(recoverySchema);

export const WalletRecovery = mongoose.model<IWalletRecovery>("WalletRecovery", recoverySchema);
