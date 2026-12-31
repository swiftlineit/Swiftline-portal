import assert from "node:assert/strict";
import { after, before, test, mock } from "node:test";
import type { Request, Response } from "express";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { User } from "../models/user.model.js";
import { Tenant } from "../models/tenant.model.js";
import { Branch } from "../models/branch.model.js";
import { AuditLog } from "../models/auditLog.model.js";
import { EmailOutbox } from "../models/emailOutbox.model.js";
import { StaffEmailVerification, staffEmailVerificationIndexesReady } from "../models/staffEmailVerification.model.js";
import { assertStaffEmailVerified, createEmailVerifiedStaffUser, requestStaffEmailOtp, verifyStaffEmailOtp, StaffEmailVerificationError } from "../services/staffEmailVerification.service.js";
import { getEmailTransport, type OutboundEmail } from "../services/email/transport.js";
import { localStorageDriver } from "../services/storage/localDriver.js";
import { createStaffUser, updateStaffUser } from "../controllers/staff.controller.js";
import { createUser } from "../controllers/user.controller.js";
import { requestStaffEmailVerification, verifyStaffEmailVerification } from "../controllers/staffEmailVerification.controller.js";
import { requireRole } from "../middleware/auth.middleware.js";
import { staffEmailOtpRequestLimiter, staffEmailOtpVerifyLimiter } from "../middleware/rateLimit.middleware.js";
import { runWithTenantContext } from "../services/tenantScope.service.js";
import { comparePassword } from "../services/auth.service.js";

const databaseName = `sl_staff_otp_${Date.now()}`;
let actor: mongoose.Types.ObjectId;
let otherActor: mongoose.Types.ObjectId;
let branchId: mongoose.Types.ObjectId;
let sequence = 0;
const delivered: OutboundEmail[] = [];
const objects = new Set<string>();

before(async () => {
  assert.ok(process.env.PREPAID_OFFLINE_MONGODB_URI, "Run with npm run test:staff-email:offline; no application database may be used.");
  assert.equal(new URL(env.MONGODB_URI).hostname, "127.0.0.1");
  await mongoose.connect(env.MONGODB_URI, { dbName: databaseName, autoIndex: false, autoCreate: false });
  const models: Array<{ createCollection(): Promise<unknown>; createIndexes(): Promise<unknown> }> = [User, Tenant, Branch, AuditLog, EmailOutbox, StaffEmailVerification];
  for (const model of models) {
    await model.createCollection();
    await model.createIndexes();
  }
  const admin = await User.create({ email: "admin@swiftline.test", role: "admin", passwordHash: "fixture", isVerified: true });
  const hr = await User.create({ email: "hr@swiftline.test", role: "hr", passwordHash: "fixture", isVerified: true });
  actor = admin._id as mongoose.Types.ObjectId;
  otherActor = hr._id as mongoose.Types.ObjectId;
  const branch = await Branch.create({ name: "OTP Test Branch", code: "OTP", status: "ACTIVE", createdBy: actor });
  branchId = branch._id as mongoose.Types.ObjectId;
  env.MAIL_DRIVER = "smtp";
  env.SMTP_HOST = "offline.invalid";
  env.SMTP_PORT = 1;
  env.MAIL_FROM = "staff@swiftline.test";
  env.MAIL_SAFELIST = "@swiftline.test";
  mock.method(getEmailTransport(), "send", async (message: OutboundEmail) => {
    delivered.push(message);
    return { messageId: `offline-${delivered.length}` };
  });
  mock.method(localStorageDriver, "putObject", async (input: { key: string; body: Buffer; contentType: string }) => {
    objects.add(input.key);
    return { key: input.key, size: input.body.length, checksumSha256: "fixture", contentType: input.contentType, storedAt: new Date() };
  });
  mock.method(localStorageDriver, "deleteObject", async (key: string) => { objects.delete(key); });
});

after(async () => {
  mock.restoreAll();
  if (mongoose.connection.readyState !== 0) {
    assert.equal(mongoose.connection.name, databaseName);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

function nextEmail() { return `staff-${++sequence}@swiftline.test`; }
function request(body: unknown, role = "admin", files?: unknown) {
  return { body, files, user: { _id: role === "hr" ? otherActor : actor, role }, params: {}, query: {} } as unknown as Request;
}
function response() {
  const state = { statusCode: 200, body: {} as Record<string, unknown>, headers: {} as Record<string, string> };
  const res = {
    status(code: number) { state.statusCode = code; return res; },
    json(body: Record<string, unknown>) { state.body = body; return res; },
    setHeader(key: string, value: string) { state.headers[key] = value; return res; }
  } as unknown as Response;
  return { res, state };
}
async function codeFor(email: string) {
  const row = await EmailOutbox.findOne({ toEmail: email, notificationType: "STAFF_EMAIL_OTP" }).sort({ createdAt: -1 }).lean().exec();
  const code = String(row?.payload?.code ?? "");
  assert.match(code, /^\d{6}$/);
  return code;
}
async function proofFor(email = nextEmail(), requestedBy = actor) {
  await requestStaffEmailOtp(email, requestedBy);
  const verified = await verifyStaffEmailOtp(email, await codeFor(email), requestedBy);
  return { email, requestedBy, verificationToken: verified.verificationToken };
}
function invalidProof(error: unknown) { return error instanceof StaffEmailVerificationError && error.code === "STAFF_EMAIL_VERIFICATION_REQUIRED"; }
function staffBody(email: string, verificationToken = "") {
  const serial = ++sequence;
  return {
    firstName: "Test", lastName: "Staff", email, verificationToken,
    phone: `+9198${String(serial).padStart(8, "0")}`, password: "StaffPassw0rd!", role: "operations",
    assignedBranches: [String(branchId)], dateOfJoining: "2026-12-01", aadhaarNumber: `234${String(serial).padStart(9, "0")}`
  };
}
function pdfFiles() {
  const buffer = Buffer.from("%PDF-1.4\nfixture");
  return { aadhaar: [{ buffer, size: buffer.length, originalname: "aadhaar.pdf", mimetype: "application/pdf" }] };
}

test("request and verify create no user, hide secrets, and bind a normalized email to the requesting admin", async () => {
  const email = nextEmail();
  const count = await User.countDocuments();
  const result = response();
  await requestStaffEmailVerification(request({ email: ` ${email.toUpperCase()} ` }), result.res);
  assert.equal(result.state.statusCode, 200);
  assert.equal(result.state.headers["Cache-Control"], "no-store");
  assert.equal(result.state.body.expiresInSeconds! as number <= 600, true);
  assert.equal("code" in result.state.body, false);
  const record = await StaffEmailVerification.findOne({ email }).lean();
  assert.ok(record);
  assert.equal("otpHash" in record, false);
  assert.equal("proofHash" in record, false);
  const verified = response();
  await verifyStaffEmailVerification(request({ email, code: await codeFor(email) }), verified.res);
  assert.match(String(verified.state.body.verificationToken), /^[a-f0-9]{64}$/);
  assert.equal(verified.state.body.expiresInSeconds, 1800);
  assert.equal(await User.countDocuments(), count);
  await assertStaffEmailVerified({ email: email.toUpperCase(), requestedBy: actor, verificationToken: String(verified.state.body.verificationToken) });
  const stored = await StaffEmailVerification.findOne({ email }).select("+proofHash +otpHash").lean();
  assert.notEqual(stored?.proofHash, verified.state.body.verificationToken);
  assert.equal(stored?.otpHash, "");
});

test("both OTP endpoints validate input and reject missing authenticated actors", async () => {
  for (const handler of [requestStaffEmailVerification, verifyStaffEmailVerification]) {
    const missing = response();
    await handler({ body: {}, user: undefined } as unknown as Request, missing.res);
    assert.equal(missing.state.statusCode, 401);
    const invalid = response();
    await handler(request({ email: "bad", code: "123" }), invalid.res);
    assert.equal(invalid.state.statusCode, 400);
  }
});

test("mailbox cooldown atomically permits only one concurrent send, even across admins", async () => {
  const email = nextEmail();
  const before = delivered.length;
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => requestStaffEmailOtp(email, i % 2 ? actor : otherActor)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(delivered.length - before, 1);
  for (const result of results) if (result.status === "rejected") {
    assert.ok(result.reason instanceof StaffEmailVerificationError);
    assert.equal(result.reason.statusCode, 429);
  }
});

test("a different admin cannot verify a code or spend the resulting proof", async () => {
  const email = nextEmail();
  await requestStaffEmailOtp(email, actor);
  await assert.rejects(verifyStaffEmailOtp(email, await codeFor(email), otherActor), StaffEmailVerificationError);
  assert.equal((await StaffEmailVerification.findOne({ email }))?.otpAttempts, 0);
  const result = await verifyStaffEmailOtp(email, await codeFor(email), actor);
  await assert.rejects(assertStaffEmailVerified({ email, verificationToken: result.verificationToken, requestedBy: otherActor }), invalidProof);
});

test("five concurrent wrong attempts exhaust a code without exceeding the comparison budget", async () => {
  const email = nextEmail();
  await requestStaffEmailOtp(email, actor);
  const code = await codeFor(email);
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => verifyStaffEmailOtp(email, wrong, actor)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 0);
  assert.equal((await StaffEmailVerification.findOne({ email }))?.otpAttempts, 5);
  await assert.rejects(verifyStaffEmailOtp(email, code, actor), StaffEmailVerificationError);
});

test("expired codes, reused codes, and concurrent correct verifications cannot mint extra proofs", async () => {
  const expired = nextEmail();
  await requestStaffEmailOtp(expired, actor);
  const expiredCode = await codeFor(expired);
  await StaffEmailVerification.updateOne({ email: expired }, { $set: { otpExpiresAt: new Date(0) } });
  await assert.rejects(verifyStaffEmailOtp(expired, expiredCode, actor), StaffEmailVerificationError);
  const email = nextEmail();
  await requestStaffEmailOtp(email, actor);
  const code = await codeFor(email);
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => verifyStaffEmailOtp(email, code, actor)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  await assert.rejects(verifyStaffEmailOtp(email, code, actor), StaffEmailVerificationError);
});

test("resend invalidates both older codes and earlier verified proof", async () => {
  const proof = await proofFor();
  const oldCode = await codeFor(proof.email);
  await StaffEmailVerification.updateOne({ email: proof.email }, { $set: { sentAt: new Date(Date.now() - 61_000) } });
  await requestStaffEmailOtp(proof.email, actor);
  await assert.rejects(assertStaffEmailVerified(proof), invalidProof);
  const newCode = await codeFor(proof.email);
  // A random six-digit resend may equal the previous code; its challenge still
  // replaces the old hash. Only assert different values when they differ.
  if (oldCode !== newCode) await assert.rejects(verifyStaffEmailOtp(proof.email, oldCode, actor), StaffEmailVerificationError);
  await verifyStaffEmailOtp(proof.email, newCode, actor);
});

test("missing, forged, wrong-email, and expired proofs are rejected", async () => {
  const proof = await proofFor();
  await assert.rejects(assertStaffEmailVerified({ ...proof, verificationToken: "" }), invalidProof);
  await assert.rejects(assertStaffEmailVerified({ ...proof, verificationToken: "a".repeat(64) }), invalidProof);
  await assert.rejects(assertStaffEmailVerified({ ...proof, email: nextEmail() }), invalidProof);
  await StaffEmailVerification.updateOne({ email: proof.email }, { $set: { verificationExpiresAt: new Date(0) } });
  await assert.rejects(assertStaffEmailVerified(proof), invalidProof);
});

test("delivery failures, safelist cancellation, and noop delivery leave no usable code", async () => {
  const transport = getEmailTransport();
  const send = mock.method(transport, "send", async () => { throw new Error("Offline delivery failure"); });
  const failed = nextEmail();
  await assert.rejects(requestStaffEmailOtp(failed, actor), (error: unknown) => error instanceof StaffEmailVerificationError && error.statusCode === 503);
  send.mock.restore();
  assert.equal((await StaffEmailVerification.findOne({ email: failed }))?.delivery, "failed");
  assert.equal((await EmailOutbox.findOne({ toEmail: failed }))?.status, "CANCELLED");
  await assert.rejects(verifyStaffEmailOtp(failed, await codeFor(failed), actor), StaffEmailVerificationError);
  const blocked = `blocked-${++sequence}@outside.test`;
  await assert.rejects(requestStaffEmailOtp(blocked, actor), StaffEmailVerificationError);
  env.MAIL_DRIVER = "noop";
  try { await assert.rejects(requestStaffEmailOtp(nextEmail(), actor), StaffEmailVerificationError); }
  finally { env.MAIL_DRIVER = "smtp"; }
});

test("existing identities receive no code", async () => {
  const before = delivered.length;
  await assert.rejects(requestStaffEmailOtp("ADMIN@SWIFTLINE.TEST", actor), (error: unknown) => error instanceof StaffEmailVerificationError && error.statusCode === 409);
  assert.equal(delivered.length, before);
});

test("index setup is additive and rerunnable; missing constraints disable OTP before any code is sent", async () => {
  await StaffEmailVerification.createCollection();
  await StaffEmailVerification.createIndexes();
  await StaffEmailVerification.createIndexes();
  assert.equal(await staffEmailVerificationIndexesReady(), true);
  const indexes = await StaffEmailVerification.collection.indexes();
  const mailbox = indexes.find((index) => index.unique && "email" in index.key);
  assert.ok(mailbox?.name);
  const before = delivered.length;
  await StaffEmailVerification.collection.dropIndex(mailbox.name);
  try {
    assert.equal(await staffEmailVerificationIndexesReady(), false);
    await assert.rejects(requestStaffEmailOtp(nextEmail(), actor), (error: unknown) => error instanceof StaffEmailVerificationError && error.code === "STAFF_EMAIL_OTP_NOT_READY");
    assert.equal(delivered.length, before);
  } finally { await StaffEmailVerification.createIndexes(); }
});

test("creation failure rolls back consumption and allows retry; successful creation consumes proof once", async () => {
  const proof = await proofFor();
  await assert.rejects(createEmailVerifiedStaffUser(proof, { _id: actor, role: "operations", passwordHash: "fixture" }));
  await assertStaffEmailVerified(proof);
  const verifiedAt = (await StaffEmailVerification.findOne({ email: proof.email }))?.verifiedAt;
  const user = await createEmailVerifiedStaffUser(proof, { role: "operations", passwordHash: "fixture", userStatus: "active" });
  assert.equal(user.isVerified, true);
  assert.equal(user.emailVerifiedAt?.getTime(), verifiedAt?.getTime());
  await assert.rejects(assertStaffEmailVerified(proof), invalidProof);
  await assert.rejects(createEmailVerifiedStaffUser(proof, { role: "operations", passwordHash: "fixture" }), invalidProof);
});

test("concurrent account submissions create exactly one user", async () => {
  const proof = await proofFor();
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => createEmailVerifiedStaffUser(proof, { role: "hr", passwordHash: "fixture" })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await User.countDocuments({ email: proof.email }), 1);
});

test("Add Staff requires proof before storage and keeps current active/password/branch behavior", async () => {
  const email = nextEmail();
  const body = staffBody(email);
  const before = objects.size;
  await assert.rejects(createStaffUser(request(body, "admin", pdfFiles()), response().res), invalidProof);
  assert.equal(objects.size, before);
  const proof = await proofFor(email);
  const result = response();
  await createStaffUser(request({ ...body, verificationToken: proof.verificationToken }, "admin", pdfFiles()), result.res);
  assert.equal(result.state.statusCode, 201);
  const user = await User.findOne({ email }).exec();
  assert.equal(user?.userStatus, "active");
  assert.equal(user?.isVerified, true);
  assert.equal(String(user?.assignedBranches[0]), String(branchId));
  assert.equal(await comparePassword(body.password, user!.passwordHash ?? ""), true);
  assert.equal(objects.size, before + 1);
  const audit = await AuditLog.findOne({ entityId: user!._id, action: "USER_CREATED" }).lean();
  assert.equal(new Date(audit?.metadata?.emailVerifiedAt as string).getTime(), user?.emailVerifiedAt?.getTime());
  // Existing staff edits do not require another OTP.
  const update = request({ firstName: "Updated" });
  update.params.id = String(user!._id);
  const updated = response();
  await updateStaffUser(update, updated.res);
  assert.equal(updated.state.statusCode, 200);
});

test("HR cannot grant admin; admins still can after verification", async () => {
  const proof = await proofFor(nextEmail(), otherActor);
  const body = { ...staffBody(proof.email, proof.verificationToken), role: "admin", assignedBranches: [] };
  const denied = response();
  await createStaffUser(request(body, "hr", pdfFiles()), denied.res);
  assert.equal(denied.state.statusCode, 403);
  await assertStaffEmailVerified(proof);
  const adminProof = await proofFor();
  const accepted = response();
  await createStaffUser(request({ ...staffBody(adminProof.email, adminProof.verificationToken), role: "admin", assignedBranches: [] }, "admin", pdfFiles()), accepted.res);
  assert.equal(accepted.state.statusCode, 201);
});

test("invalid branches, missing/invalid documents, and duplicate identities keep proof usable", async () => {
  const proof = await proofFor();
  const body = staffBody(proof.email, proof.verificationToken);
  for (const [changes, files, expected] of [
    [{ assignedBranches: [] }, pdfFiles(), "Assign at least one branch"],
    [{ assignedBranches: [String(new mongoose.Types.ObjectId())] }, pdfFiles(), "valid active branches"],
    [{}, {}, "Upload the Aadhaar"],
    [{}, { aadhaar: [{ ...pdfFiles().aadhaar[0], buffer: Buffer.from("not a PDF") }] }, "not a valid PDF"],
    [{ email: "admin@swiftline.test" }, pdfFiles(), "email already exists"]
  ] as const) {
    const result = response();
    await createStaffUser(request({ ...body, ...changes }, "admin", files), result.res);
    assert.ok(result.state.statusCode >= 400);
    assert.match(String(result.state.body.message), new RegExp(expected));
    await assertStaffEmailVerified(proof);
  }
});

test("partial storage failure cleans uploaded objects and retains verification", async () => {
  const proof = await proofFor();
  const before = objects.size;
  let calls = 0;
  const original = localStorageDriver.putObject;
  const put = mock.method(localStorageDriver, "putObject", async (input: Parameters<typeof original>[0]) => {
    if (++calls === 2) throw new Error("Offline storage failure");
    return original(input);
  });
  const files = pdfFiles();
  try {
    await assert.rejects(createStaffUser(request(staffBody(proof.email, proof.verificationToken), "admin", { ...files, pan: files.aadhaar }), response().res), /Offline storage failure/);
  } finally { put.mock.restore(); }
  assert.equal(objects.size, before);
  await assertStaffEmailVerified(proof);
});

test("database failure after document upload cleans storage, rolls back proof, and allows the same form to retry", async () => {
  const proof = await proofFor();
  const body = staffBody(proof.email, proof.verificationToken);
  const before = objects.size;
  const create = mock.method(User, "create", async () => { throw new Error("Offline user write failure"); });
  try {
    await assert.rejects(createStaffUser(request(body, "admin", pdfFiles()), response().res), /Offline user write failure/);
  } finally { create.mock.restore(); }
  assert.equal(objects.size, before);
  await assertStaffEmailVerified(proof);
  const result = response();
  await createStaffUser(request(body, "admin", pdfFiles()), result.res);
  assert.equal(result.state.statusCode, 201);
});

test("legacy API requires staff proof but client creation stays compatible", async () => {
  const email = nextEmail();
  const body = { email, password: "LegacyPassw0rd!", role: "operations", assignedBranches: [String(branchId)] };
  await assert.rejects(createUser(request(body), response().res), invalidProof);
  const proof = await proofFor(email);
  const result = response();
  await createUser(request({ ...body, verificationToken: proof.verificationToken }), result.res);
  assert.equal(result.state.statusCode, 201);
  await assert.rejects(assertStaffEmailVerified(proof), invalidProof);
  const client = response();
  await createUser(request({ email: nextEmail(), password: "ClientPassw0rd!", role: "client" }), client.res);
  assert.equal(client.state.statusCode, 201);
});

test("verification proof cannot cross tenant context or mutate a read-only support context", async () => {
  const proof = await proofFor();
  await runWithTenantContext({ tenantId: new mongoose.Types.ObjectId(), kind: "OPERATOR" }, async () => {
    await assert.rejects(assertStaffEmailVerified(proof), invalidProof);
  });
  const record = await StaffEmailVerification.findOne({ email: proof.email });
  await runWithTenantContext({ tenantId: record!.tenantId!, kind: "SWIFTLINE", readOnly: true }, async () => {
    await assert.rejects(requestStaffEmailOtp(nextEmail(), actor), /read-only/);
  });
});

test("route permissions allow Admin/HR only and OTP actions use separate rate limiters", () => {
  for (const role of ["admin", "hr", "operations", "finance", "delivery", "client", "anonymous"]) {
    const req = request({}, role);
    if (role === "anonymous") delete (req as Request & { user?: unknown }).user;
    const result = response();
    let allowed = false;
    requireRole("admin", "hr")(req, result.res, () => { allowed = true; });
    assert.equal(allowed, role === "admin" || role === "hr");
  }
  // These are distinct limiter instances; onboarding never consumes login OTP limits.
  assert.notEqual(staffEmailOtpRequestLimiter, staffEmailOtpVerifyLimiter);
});

test("dedicated request and verification limits count successful requests and isolate administrators", async () => {
  for (const [limiter, maximum] of [[staffEmailOtpRequestLimiter, 10], [staffEmailOtpVerifyLimiter, 30]] as const) {
    await limiter.resetKey(String(actor));
    await limiter.resetKey(String(otherActor));
    async function attempt(role: "admin" | "hr") {
      const result = response();
      result.res.send = ((body: Record<string, unknown>) => { result.state.body = body; return result.res; }) as Response["send"];
      let nextError: unknown;
      await limiter(request({ email: nextEmail() }, role), result.res, (error?: unknown) => { nextError = error; });
      if (nextError) throw nextError;
      return result.state.statusCode;
    }
    for (let index = 0; index < maximum; index += 1) assert.equal(await attempt("admin"), 200);
    assert.equal(await attempt("admin"), 429);
    assert.equal(await attempt("hr"), 200);
  }
});
