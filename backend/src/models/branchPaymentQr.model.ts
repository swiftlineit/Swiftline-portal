import mongoose from "mongoose";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";

/**
 * Admin-managed collection accounts shown when a customer chooses to pay a
 * shipment by static UPI QR. A branch always has one primary and may have one
 * backup account, so replacing an account is an update to a slot rather than a
 * growing list that could leave old codes visible.
 */
export const branchPaymentQrSlotValues = ["PRIMARY", "BACKUP"] as const;
export type BranchPaymentQrSlot = (typeof branchPaymentQrSlotValues)[number];

export interface IBranchPaymentQrImage {
  storageKey: string;
  fileName: string;
  mimeType: string;
  uploadedAt: Date;
}

export interface IBranchPaymentQr extends mongoose.Document, TenantOwnedFields {
  branchId: mongoose.Types.ObjectId;
  slot: BranchPaymentQrSlot;
  isActive: boolean;
  payeeName: string;
  upiId: string;
  instructions: string;
  image?: IBranchPaymentQrImage | null;
  version: number;
  createdBy?: mongoose.Types.ObjectId | null;
  updatedBy?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const branchPaymentQrSchema = new mongoose.Schema<IBranchPaymentQr>({
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch", required: true, index: true },
  slot: { type: String, enum: branchPaymentQrSlotValues, required: true },
  isActive: { type: Boolean, default: true, required: true },
  payeeName: { type: String, trim: true, maxlength: 160, default: "" },
  upiId: { type: String, trim: true, maxlength: 160, default: "" },
  instructions: { type: String, trim: true, maxlength: 600, default: "" },
  image: {
    type: {
      _id: false,
      storageKey: { type: String, required: true, trim: true, maxlength: 1024 },
      fileName: { type: String, trim: true, maxlength: 240, default: "" },
      mimeType: { type: String, trim: true, maxlength: 120, default: "image/png" },
      uploadedAt: { type: Date, default: Date.now }
    },
    default: null
  },
  version: { type: Number, min: 0, default: 0 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }
}, { timestamps: true });

// One live configuration per branch and slot. Upserts replace the existing row
// so a stale QR code cannot remain downloadable after an admin changes it.
branchPaymentQrSchema.index(
  { tenantId: 1, branchId: 1, slot: 1 },
  { unique: true, name: "tenant_branch_payment_qr_slot" }
);
branchPaymentQrSchema.index({ tenantId: 1, branchId: 1, isActive: 1 }, { name: "tenant_branch_payment_qrs" });

addTenantOwnership(branchPaymentQrSchema);

export const BranchPaymentQr = mongoose.model<IBranchPaymentQr>("BranchPaymentQr", branchPaymentQrSchema);
