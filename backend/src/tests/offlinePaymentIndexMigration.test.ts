import assert from "node:assert/strict";
import test from "node:test";
import {
  duplicateUniqueIndexPipeline,
  findConflictingOfflinePaymentIndexes,
  findMissingOfflinePaymentIndexes,
  findOfflinePaymentIndexNameCollisions,
  isLegacyQrAttemptIndex,
  offlinePaymentIndexPlans
} from "../scripts/offlinePaymentIndexMigration.js";

test("offline payment migration includes declared QR, refund and branch QR indexes", () => {
  const names = new Set(offlinePaymentIndexPlans.map(({ options }) => options.name));
  for (const name of [
    "tenant_qr_payment_reference_unique",
    "tenant_qr_payment_one_active_target_attempt",
    "tenant_qr_payment_target_attempt_number",
    "tenant_qr_payment_idempotency",
    "tenant_qr_payment_queue",
    "tenant_refund_payout_idempotency",
    "tenant_refund_payout_one_active_target",
    "tenant_refund_payout_queue",
    "tenant_branch_refund_payout_queue",
    "tenant_branch_payment_qr_slot",
    "tenant_branch_payment_qrs"
  ]) {
    assert.ok(names.has(name), `missing index plan ${name}`);
  }
});

test("unique index preflight respects partial filters and groups all indexed fields", () => {
  const plan = offlinePaymentIndexPlans.find(({ options }) => options.name === "tenant_qr_payment_reference_unique");
  assert.ok(plan);
  const pipeline = duplicateUniqueIndexPipeline(plan);
  assert.deepEqual(pipeline[0], { $match: { status: { $in: ["SUBMITTED", "APPROVED"] } } });
  assert.deepEqual(pipeline[1], {
    $group: {
      _id: { tenantId: "$tenantId", normalizedReference: "$normalizedReference" },
      rows: { $sum: 1 }
    }
  });
  assert.deepEqual(findMissingOfflinePaymentIndexes([
    { name: plan.options.name, key: plan.key, unique: true, partialFilterExpression: plan.options.partialFilterExpression }
  ], [plan]), []);
});

test("preflight rejects index name collisions and incompatible same-key indexes", () => {
  const plan = offlinePaymentIndexPlans.find(({ options }) => options.name === "tenant_refund_payout_idempotency");
  assert.ok(plan);
  const wrongNamedIndex = [{ name: plan.options.name, key: { tenantId: 1, targetKey: 1 }, unique: true }];
  assert.equal(findOfflinePaymentIndexNameCollisions(wrongNamedIndex, [plan]).length, 1);
  const wrongBehavior = [{ name: "manual_refund_idempotency", key: plan.key, unique: false }];
  assert.equal(findConflictingOfflinePaymentIndexes(wrongBehavior, [plan]).length, 1);
  assert.equal(findMissingOfflinePaymentIndexes(wrongBehavior, [plan]).length, 1);
});

test("legacy QR attempt indexes are identified by their shipment-wide key shape", () => {
  assert.equal(isLegacyQrAttemptIndex({
    unique: true,
    key: { tenantId: 1, shipmentDraftId: 1, isActive: 1 }
  }), true);
  assert.equal(isLegacyQrAttemptIndex({
    unique: true,
    key: { tenantId: 1, targetKey: 1, isActive: 1 }
  }), false);
  assert.equal(isLegacyQrAttemptIndex({
    unique: false,
    key: { tenantId: 1, shipmentDraftId: 1, attemptNumber: 1 }
  }), false);
});
