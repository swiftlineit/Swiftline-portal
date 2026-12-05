import assert from "node:assert/strict";
import test from "node:test";
import {
  activityLogIndexPlans,
  findActivityLogIndexNameCollisions,
  findConflictingActivityLogIndexes,
  findMissingActivityLogIndexes
} from "../scripts/activityLogIndexMigration.js";

test("Activity index plans include the tenant feed filters", () => {
  const names = new Set(activityLogIndexPlans.map(({ options }) => options.name));
  for (const name of [
    "audit_tenant_performed",
    "audit_tenant_account_performed",
    "audit_tenant_actor_performed",
    "audit_tenant_action_performed",
    "audit_tenant_entity_performed"
  ]) {
    assert.ok(names.has(name), `missing index plan ${name}`);
  }
});

test("Activity index preflight treats key and behavior conflicts as blockers", () => {
  const plan = activityLogIndexPlans.find(({ options }) => options.name === "audit_tenant_performed");
  assert.ok(plan);
  const matching = activityLogIndexPlans.map(({ key, options }) => ({
    name: options.name,
    key,
    unique: options.unique
  }));
  assert.deepEqual(findMissingActivityLogIndexes(matching), []);
  const conflicting = [
    ...matching.filter(({ name }) => name !== plan.options.name),
    { name: plan.options.name, key: { tenantId: 1, performedAt: 1 }, unique: false }
  ];
  assert.equal(findConflictingActivityLogIndexes(conflicting).length, 1);
  assert.equal(findActivityLogIndexNameCollisions(conflicting).length, 1);
});
