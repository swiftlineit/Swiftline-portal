import mongoose from "mongoose";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";

interface IStaffEmailVerification extends mongoose.Document, TenantOwnedFields {
  email: string;
  requestedBy: mongoose.Types.ObjectId;
  challengeId: string;
  otpHash: string;
  otpExpiresAt: Date;
  otpAttempts: number;
  sentAt: Date;
  delivery: "pending" | "sent" | "failed";
  proofHash: string;
  verifiedAt: Date | null;
  verificationExpiresAt: Date | null;
  consumedAt: Date | null;
  purgeAt: Date;
}

const schema = new mongoose.Schema<IStaffEmailVerification>({
  email: { type: String, required: true, trim: true, lowercase: true },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  challengeId: { type: String, required: true },
  otpHash: { type: String, required: true, select: false },
  otpExpiresAt: { type: Date, required: true },
  otpAttempts: { type: Number, default: 0, min: 0 },
  sentAt: { type: Date, required: true },
  delivery: { type: String, enum: ["pending", "sent", "failed"], required: true },
  proofHash: { type: String, default: "", select: false },
  verifiedAt: { type: Date, default: null },
  verificationExpiresAt: { type: Date, default: null },
  consumedAt: { type: Date, default: null },
  purgeAt: { type: Date, required: true }
}, { timestamps: true });

addTenantOwnership(schema);
// A mailbox shares one cooldown across administrators and concurrent requests.
schema.index({ tenantId: 1, email: 1 }, { unique: true });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const StaffEmailVerification = mongoose.model<IStaffEmailVerification>("StaffEmailVerification", schema);

/** Production creates indexes explicitly; never run an unprotected OTP upsert. */
export async function staffEmailVerificationIndexesReady() {
  try {
    const indexes = await StaffEmailVerification.collection.indexes();
    const mailbox = indexes.some((index) => JSON.stringify(index.key) === JSON.stringify({ tenantId: 1, email: 1 })
      && index.unique === true && !index.sparse && !index.partialFilterExpression);
    const expiry = indexes.some((index) => JSON.stringify(index.key) === JSON.stringify({ purgeAt: 1 })
      && index.expireAfterSeconds === 0 && !index.partialFilterExpression);
    return mailbox && expiry;
  } catch (error) {
    if ((error as { code?: number }).code === 26) return false;
    throw error;
  }
}
