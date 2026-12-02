import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AuditAction } from "../models/auditLog.model.js";
import {
  activityModuleFilter,
  auditActionLabel,
  auditActionModule,
  EXCLUDED_AUDIT_ACTIONS,
  HIDDEN_ACTIVITY_ACTIONS,
  hiddenActivityActions,
  isActivityActionVisible
} from "../services/audit/auditActionCatalog.js";
import { sanitizeAuditMetadata } from "../services/audit/auditSanitizer.js";

describe("activity audit metadata", () => {
  test("masks identity, payment, and storage identifiers but keeps operational facts", () => {
    const sanitized = sanitizeAuditMetadata({
      amount: 125000,
      status: "CAPTURED",
      method: "UPI",
      reason: "Customer requested cancellation",
      aadhaarNumber: "1234 5678 9012",
      panNumber: "ABCDE1234F",
      gstin: "22AAAAA0000A1Z5",
      razorpayPaymentId: "pay_123",
      refundId: "rfnd_456",
      storageKey: "private/kyc/aadhaar.pdf",
      signedUrl: "https://storage.example.com/signed",
      bankAccountNumber: "1234567890",
      nested: { upiId: "customer@ybl", note: "keep me" }
    });

    assert.equal(sanitized.amount, 125000);
    assert.equal(sanitized.status, "CAPTURED");
    assert.equal(sanitized.method, "UPI");
    assert.equal(sanitized.reason, "Customer requested cancellation");
    assert.equal(sanitized.aadhaarNumber, "[redacted]");
    assert.equal(sanitized.panNumber, "[redacted]");
    assert.equal(sanitized.gstin, "[redacted]");
    assert.equal(sanitized.razorpayPaymentId, "[redacted]");
    assert.equal(sanitized.refundId, "[redacted]");
    assert.equal(sanitized.storageKey, "[redacted]");
    assert.equal(sanitized.signedUrl, "[redacted]");
    assert.equal(sanitized.bankAccountNumber, "[redacted]");
    assert.deepEqual(sanitized.nested, { upiId: "[redacted]", note: "keep me" });
  });

  test("handles circular metadata without throwing", () => {
    const input: Record<string, unknown> = { status: "RECORDED" };
    input.self = input;

    assert.deepEqual(sanitizeAuditMetadata(input), {
      status: "RECORDED",
      self: "[circular]"
    });
  });

  test("returns an empty object for metadata that is not an object", () => {
    assert.deepEqual(sanitizeAuditMetadata(null), {});
    assert.deepEqual(sanitizeAuditMetadata(["secret"]), {});
    assert.deepEqual(sanitizeAuditMetadata("password=123"), {});
  });
});

describe("activity catalogue", () => {
  test("groups prepaid money events away from ordinary shipment operations", () => {
    for (const action of [
      "SHIPMENT_DIRECT_PAYMENT_CREATED",
      "SHIPMENT_CASH_RECEIPT_RECORDED",
      "SHIPMENT_AMENDMENT_REFUND_RECORDED",
      "SHIPMENT_CANCELLATION_REFUND_RECORDED",
      "STANDALONE_CASH_RECEIPT_CREATED",
      "PREPAID_ZERO_OPENING_APPLIED"
    ] as AuditAction[]) {
      assert.equal(auditActionModule(action), "prepaid-payments", action);
    }
    assert.equal(auditActionModule("SHIPMENT_CREATED" as AuditAction), "operations");
  });

  test("assigns every module from action prefixes and explicit labels", () => {
    assert.equal(auditActionModule("CLAIM_APPROVED" as AuditAction), "claims");
    assert.equal(auditActionModule("SUPPORT_TICKET_REPLIED" as AuditAction), "help-desk");
    assert.equal(auditActionModule("OPERATOR_ACCOUNT_CREATED" as AuditAction), "platform");
    assert.equal(auditActionModule("BUSINESS_ACCOUNT_APPROVED" as AuditAction), "accounts-pricing");
    assert.equal(auditActionModule("USER_STATUS_CHANGED" as AuditAction), "people-access");
    assert.equal(auditActionModule("DPD_CONFIGURATION_UPDATED" as AuditAction), "administration");
    assert.equal(auditActionLabel("SHIPMENT_DIRECT_PAYMENT_CAPTURED" as AuditAction), "Captured online shipment payment");
  });

  test("keeps legacy credit actions visible in storage but out of the activity surface", () => {
    assert.equal(EXCLUDED_AUDIT_ACTIONS.has("CREDIT_PAYMENT_VERIFIED"), true);
    assert.equal(isActivityActionVisible("CREDIT_PAYMENT_VERIFIED"), false);
    assert.equal(isActivityActionVisible("SHIPMENT_DIRECT_PAYMENT_CAPTURED"), true);
  });

  test("keeps draft-edit actions in storage but out of the activity surface", () => {
    assert.equal(HIDDEN_ACTIVITY_ACTIONS.has("SHIPMENT_DRAFT_UPDATED"), true);
    assert.equal(isActivityActionVisible("SHIPMENT_DRAFT_UPDATED"), false);
    assert.ok(hiddenActivityActions().includes("SHIPMENT_DRAFT_UPDATED"));
  });

  test("the operations query does not pull prepaid shipment events back in", () => {
    const filter = activityModuleFilter("operations") as { $or: Array<{ action: { $regex: string } }> };
    const patterns = filter.$or.map((condition) => new RegExp(condition.action.$regex));

    assert.ok(patterns.some((pattern) => pattern.test("SHIPMENT_CREATED")));
    assert.ok(patterns.every((pattern) => !pattern.test("SHIPMENT_DIRECT_PAYMENT_CREATED")));
    assert.ok(patterns.every((pattern) => !pattern.test("SHIPMENT_AMENDMENT_REFUND_RECORDED")));
    assert.ok(patterns.every((pattern) => !pattern.test("DPD_CONFIGURATION_UPDATED")));
    assert.ok(patterns.every((pattern) => !pattern.test("DPD_BOOKING_SETTING_UPDATED")));
  });
});
