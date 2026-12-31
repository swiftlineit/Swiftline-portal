import crypto from "node:crypto";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { StaffEmailVerification, staffEmailVerificationIndexesReady } from "../models/staffEmailVerification.model.js";
import { User, type IUser } from "../models/user.model.js";
import { sendStaffEmailOtpEmail } from "./mail.service.js";
import { normalizeUserEmail } from "./userIdentity.service.js";

const OTP_TTL_MS = 10 * 60_000;
const RESEND_MS = 60_000;
const MAX_ATTEMPTS = 5;
const PROOF_TTL_MS = 30 * 60_000;

export class StaffEmailVerificationError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 400,
    public readonly code = "STAFF_EMAIL_VERIFICATION_REQUIRED",
    public readonly resendInSeconds?: number
  ) {
    super(message);
    this.name = "StaffEmailVerificationError";
  }
}

function otpDigest(email: string, challengeId: string, code: string) {
  return crypto.createHmac("sha256", env.JWT_SECRET)
    .update(`staff-email-otp:${email}:${challengeId}:${code}`).digest("hex");
}

function proofDigest(token: string) {
  return crypto.createHash("sha256").update(`staff-email-proof:${token}`).digest("hex");
}

export async function requestStaffEmailOtp(rawEmail: string, requestedBy: mongoose.Types.ObjectId) {
  await StaffEmailVerification.init();
  if (!await staffEmailVerificationIndexesReady()) {
    throw new StaffEmailVerificationError("Staff email verification is not available yet. Please contact an administrator.", 503, "STAFF_EMAIL_OTP_NOT_READY");
  }
  const email = normalizeUserEmail(rawEmail);
  if (await User.exists({ email })) {
    throw new StaffEmailVerificationError("A user with this email already exists.", 409, "STAFF_EMAIL_EXISTS");
  }
  const now = new Date();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const challengeId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
  try {
    // The unique mailbox index makes simultaneous upserts lose safely rather
    // than allowing multiple sends or resetting the attempt count twice.
    await StaffEmailVerification.findOneAndUpdate({
      email,
      sentAt: { $lte: new Date(now.getTime() - RESEND_MS) }
    }, { $set: {
      email, requestedBy, challengeId, otpHash: otpDigest(email, challengeId, code),
      otpExpiresAt: expiresAt, otpAttempts: 0, sentAt: now, delivery: "pending",
      proofHash: "", verifiedAt: null, verificationExpiresAt: null, consumedAt: null,
      purgeAt: new Date(now.getTime() + 60 * 60_000)
    } }, { upsert: true, returnDocument: "after" }).exec();
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const current = await StaffEmailVerification.findOne({ email }).select("sentAt").lean().exec();
    const remaining = Math.max(1, Math.ceil(((current?.sentAt.getTime() ?? now.getTime()) + RESEND_MS - Date.now()) / 1000));
    throw new StaffEmailVerificationError(`Wait ${remaining} seconds before requesting another email code.`, 429, "STAFF_EMAIL_OTP_COOLDOWN", remaining);
  }

  try {
    const delivery = await sendStaffEmailOtpEmail({ to: email, name: email.split("@")[0] || email, code, expiresAt });
    if (!delivery.sent || delivery.skipped) throw new Error("Staff OTP delivery was skipped.");
    const updated = await StaffEmailVerification.updateOne({ email, challengeId, delivery: "pending", otpExpiresAt: { $gt: new Date() } }, {
      $set: { delivery: "sent" }
    }).exec();
    if (updated.modifiedCount !== 1) throw new Error("Staff OTP delivery expired or was superseded.");
  } catch {
    await StaffEmailVerification.updateOne({ email, challengeId }, { $set: { delivery: "failed", otpHash: "" } }).exec();
    throw new StaffEmailVerificationError("The verification email could not be sent. Check the email address and try again after 60 seconds.", 503, "STAFF_EMAIL_OTP_DELIVERY_FAILED", 60);
  }

  return { success: true, message: "Verification code sent to the new staff member's email.", expiresInSeconds: Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)), resendInSeconds: Math.max(0, Math.ceil((now.getTime() + RESEND_MS - Date.now()) / 1000)) };
}

export async function verifyStaffEmailOtp(rawEmail: string, code: string, requestedBy: mongoose.Types.ObjectId) {
  const email = normalizeUserEmail(rawEmail);
  // Reserve one attempt before comparing. Parallel requests cannot all read
  // the same attempt count and exceed the five-comparison budget.
  const record = await StaffEmailVerification.findOneAndUpdate({
    email, requestedBy, delivery: "sent", consumedAt: null,
    otpHash: { $ne: "" }, otpExpiresAt: { $gt: new Date() }, otpAttempts: { $lt: MAX_ATTEMPTS }
  }, { $inc: { otpAttempts: 1 } }, { returnDocument: "after" }).select("+otpHash").exec();
  if (!record) throw new StaffEmailVerificationError("The email code is invalid, expired, or has reached its attempt limit. Request a new code.", 400, "STAFF_EMAIL_OTP_INVALID");

  const provided = Buffer.from(otpDigest(email, record.challengeId, code), "hex");
  const stored = Buffer.from(record.otpHash, "hex");
  if (provided.length !== stored.length || !crypto.timingSafeEqual(provided, stored)) {
    throw new StaffEmailVerificationError("Incorrect email verification code. Please try again.", 400, "STAFF_EMAIL_OTP_INCORRECT");
  }

  const verificationToken = crypto.randomBytes(32).toString("hex");
  const verifiedAt = new Date();
  const updated = await StaffEmailVerification.updateOne({
    _id: record._id, challengeId: record.challengeId, otpHash: record.otpHash,
    otpExpiresAt: { $gt: verifiedAt }, verifiedAt: null
  }, { $set: {
    otpHash: "", proofHash: proofDigest(verificationToken), verifiedAt,
    verificationExpiresAt: new Date(verifiedAt.getTime() + PROOF_TTL_MS)
  } }).exec();
  if (updated.modifiedCount !== 1) throw new StaffEmailVerificationError("The email code was already used or replaced. Request a new code.", 400, "STAFF_EMAIL_OTP_INVALID");
  return { success: true, message: "Email verified successfully.", verifiedEmail: email, verificationToken, expiresInSeconds: PROOF_TTL_MS / 1000 };
}

type VerificationInput = { email: string; requestedBy: mongoose.Types.ObjectId; verificationToken: string };

function proofFilter(input: VerificationInput) {
  if (!/^[a-f0-9]{64}$/.test(input.verificationToken)) {
    throw new StaffEmailVerificationError("Verify the new staff member's email before creating the account.");
  }
  return {
    email: normalizeUserEmail(input.email), requestedBy: input.requestedBy,
    proofHash: proofDigest(input.verificationToken), verifiedAt: { $ne: null },
    verificationExpiresAt: { $gt: new Date() }, consumedAt: null, delivery: "sent" as const
  };
}

export async function assertStaffEmailVerified(input: VerificationInput) {
  if (!await StaffEmailVerification.exists(proofFilter(input))) {
    throw new StaffEmailVerificationError("Email verification is missing or expired. Verify the new staff member's email again.");
  }
}

/** Consuming proof and creating its user must either both commit or both roll back. */
export async function createEmailVerifiedStaffUser(input: VerificationInput, payload: mongoose.AnyKeys<IUser>) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const proof = await StaffEmailVerification.findOneAndUpdate(proofFilter(input), {
        $set: { consumedAt: new Date(), proofHash: "" }
      }, { returnDocument: "after", session }).exec();
      if (!proof?.verifiedAt) throw new StaffEmailVerificationError("Email verification is missing, expired, or already used. Verify the email again.");
      const [user] = await User.create([{
        ...payload, email: normalizeUserEmail(input.email), isVerified: true, emailVerifiedAt: proof.verifiedAt
      }], { session });
      if (!user) throw new Error("Staff account could not be created.");
      return user;
    });
  } finally {
    await session.endSession();
  }
}
