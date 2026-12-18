import mongoose from "mongoose";
import {
  addTenantOwnership,
  type TenantOwnedFields,
} from "./plugins/tenantOwnedSchema.plugin.js";

export interface IWalletReservation
  extends mongoose.Document, TenantOwnedFields {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  amendmentId?: mongoose.Types.ObjectId | null;
  targetKey: string;
  amountMinor: number;
  provisionalAllocations: Array<{ topUpId: mongoose.Types.ObjectId; amountMinor: number }>;
  status: "HELD" | "COMPLETED" | "RELEASED";
  attempt: number;
  createdBy: mongoose.Types.ObjectId;
  walletLaunchKey?: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const schema = new mongoose.Schema<IWalletReservation>(
  {
    businessAccountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    branchId: { type: mongoose.Schema.Types.ObjectId, required: true },
    shipmentDraftId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    amendmentId: { type: mongoose.Schema.Types.ObjectId, default: null },
    targetKey: { type: String, required: true, maxlength: 180 },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    provisionalAllocations: { type: [{
      _id: false,
      topUpId: { type: mongoose.Schema.Types.ObjectId, ref: "WalletTopUp", required: true },
      amountMinor: { type: Number, required: true, min: 1, validate: Number.isSafeInteger }
    }], default: [] },
    status: {
      type: String,
      enum: ["HELD", "COMPLETED", "RELEASED"],
      default: "HELD",
    },
    attempt: { type: Number, default: 1, min: 1 },
    walletLaunchKey: { type: String, default: null, maxlength: 100 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  },
  { timestamps: true },
);
schema.index(
  { tenantId: 1, targetKey: 1 },
  { unique: true, name: "tenant_wallet_reservation_target" },
);
addTenantOwnership(schema);
schema.index(
  { tenantId: 1, businessAccountId: 1, status: 1 },
  { name: "tenant_wallet_active_holds" },
);
export const WalletReservation = mongoose.model<IWalletReservation>(
  "WalletReservation",
  schema,
);
