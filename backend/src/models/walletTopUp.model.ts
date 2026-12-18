import mongoose from "mongoose";
import {
  addTenantOwnership,
  type TenantOwnedFields,
} from "./plugins/tenantOwnedSchema.plugin.js";

export interface IWalletTopUp extends mongoose.Document, TenantOwnedFields {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  amountMinor: number;
  currency: "INR";
  utr: string;
  normalizedReference: string;
  qrAccountId: mongoose.Types.ObjectId;
  payeeSnapshot: {
    payeeName: string;
    upiId: string;
    slot: string;
    version: number;
  };
  status: "SUBMITTED" | "APPROVED" | "REJECTED";
  /** New policy top-ups are provisional immediately; legacy requests stay approval-first. */
  walletPolicyVersion: number;
  availableMinor: number;
  reservedMinor: number;
  spentMinor: number;
  recoveredMinor: number;
  idempotencyKey: string;
  submittedBy: mongoose.Types.ObjectId;
  reviewedBy?: mongoose.Types.ObjectId | null;
  reviewedAt?: Date | null;
  rejectionReason: string;
  createdAt: Date;
  walletLaunchKey?: string | null;
}

const schema = new mongoose.Schema<IWalletTopUp>(
  {
    businessAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    currency: { type: String, enum: ["INR"], default: "INR" },
    utr: { type: String, required: true, trim: true, maxlength: 120 },
    normalizedReference: { type: String, required: true, maxlength: 120 },
    qrAccountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    payeeSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ["SUBMITTED", "APPROVED", "REJECTED"],
      default: "SUBMITTED",
    },
    walletPolicyVersion: { type: Number, default: 0, min: 0 },
    availableMinor: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    reservedMinor: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    spentMinor: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    recoveredMinor: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    idempotencyKey: { type: String, required: true, maxlength: 160 },
    walletLaunchKey: { type: String, default: null, maxlength: 100 },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, required: true },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    reviewedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: "", maxlength: 500 },
  },
  { timestamps: true },
);
schema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, name: "tenant_wallet_topup_request" },
);
schema.index(
  { tenantId: 1, branchId: 1, status: 1, createdAt: -1 },
  { name: "tenant_wallet_topup_queue" },
);
addTenantOwnership(schema);
schema.index(
  { tenantId: 1, businessAccountId: 1, createdAt: -1, _id: -1 },
  { name: "tenant_wallet_topup_history" },
);
export const WalletTopUp = mongoose.model<IWalletTopUp>("WalletTopUp", schema);
