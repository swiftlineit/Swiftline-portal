import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Server } from "node:http";
import express from "express";
import mongoose from "mongoose";
import { Branch } from "../models/branch.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { BusinessAccountMember } from "../models/businessAccountMember.model.js";
import { Claim } from "../models/claim.model.js";
import { DpdShipment } from "../models/dpdShipment.model.js";
import { DriverProfile } from "../models/driverProfile.model.js";
import { PickupAttempt } from "../models/pickupAttempt.model.js";
import { PickupRequest } from "../models/pickupRequest.model.js";
import { PortalNotification } from "../models/portalNotification.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentCancellation } from "../models/shipmentCancellation.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { SupportTicket } from "../models/supportTicket.model.js";
import { User } from "../models/user.model.js";
import { dashboardActionsRouter } from "../routes/dashboardActions.routes.js";
import { shipmentAmendmentRouter } from "../routes/shipmentAmendment.routes.js";
import { shipmentCancellationRouter } from "../routes/shipmentCancellation.routes.js";
import { runWithTenantContext } from "../services/tenantScope.service.js";
import { notifyAssignedPickupBranchStaff } from "../services/portalNotification.service.js";
import { readActionQueue, staffActionQueues, summarizeActionQueues } from "../services/dashboardActions.service.js";

const oid = () => new mongoose.Types.ObjectId();
const dbName = `sl_dashboard_actions_test_${Date.now()}`;
const root = oid();
const foreign = oid();
const branchA = oid();
const branchB = oid();
const foreignBranch = oid();
const accountA = oid();
const accountB = oid();
const owner = oid();
const member = oid();
const financeMember = oid();
const admin = oid();
const operations = oid();
const driver = oid();
const supervisor = oid();
const now = new Date("2026-12-29T10:00:00Z");
const currentPickup = oid();
const currentAttempt = oid();
let server: Server;
let origin: string;
const tenant = <T>(work: () => T) => runWithTenantContext({ tenantId: root, kind: "SWIFTLINE" }, work);

before(async () => {
  await mongoose.connect("mongodb://127.0.0.1:27017", { dbName, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
  assert.equal(mongoose.connection.name, dbName);
  await Branch.collection.insertMany([
    { _id: branchA, tenantId: root, name: "Branch A", code: "AA" },
    { _id: branchB, tenantId: root, name: "Branch B", code: "BB" },
    { _id: foreignBranch, tenantId: foreign, name: "Foreign branch", code: "CC" },
  ]);
  await BusinessAccount.collection.insertMany([
    { _id: accountA, tenantId: root, accountId: "SL-A", status: "active", assignedBranch: branchA },
    { _id: accountB, tenantId: root, accountId: "SL-B", status: "active", assignedBranch: branchB },
  ]);
  await BusinessAccountMember.collection.insertMany([
    { tenantId: root, user: owner, businessAccount: accountA, role: "account_owner", status: "active", assignedBranches: [branchA] },
    { tenantId: root, user: member, businessAccount: accountA, role: "operations", status: "active", assignedBranches: [branchA] },
    { tenantId: root, user: financeMember, businessAccount: accountA, role: "finance", status: "active", assignedBranches: [branchA] },
  ]);
  await PickupRequest.collection.insertMany([
    ...Array.from({ length: 260 }, (_, index) => ({ _id: oid(), requestNumber: `SLP-${index}`, businessAccountId: accountA, branchId: branchA, status: "REQUESTED", createdAt: new Date(now.getTime() - (index + 1) * 1000) })),
    { _id: oid(), requestNumber: "OTHER-BRANCH", businessAccountId: accountB, branchId: branchB, status: "REQUESTED", createdAt: now },
    { _id: oid(), requestNumber: "FOREIGN-TENANT", businessAccountId: oid(), branchId: foreignBranch, status: "REQUESTED", createdAt: now },
    ...["MISSED", "PARTIALLY_COLLECTED", "CANCELLED", "CLOSED_UNSUCCESSFUL", "RECEIVED_AT_DELHI_HUB", "COMPLETED_WITH_MISSING_PARCELS"].map((status) => ({ _id: oid(), requestNumber: status, businessAccountId: accountA, branchId: branchA, status, createdAt: now })),
    { _id: currentPickup, requestNumber: "OTP-CURRENT", businessAccountId: accountA, branchId: branchA, status: "ACTION_REQUIRED", currentAttemptId: currentAttempt, createdAt: now },
    { _id: oid(), requestNumber: "DUE", businessAccountId: accountA, branchId: branchA, status: "CONFIRMED", dispatchAt: new Date(now.getTime() - 1000), createdAt: now },
    { _id: oid(), requestNumber: "FUTURE", businessAccountId: accountA, branchId: branchA, status: "CONFIRMED", dispatchAt: new Date(now.getTime() + 1000), createdAt: now },
    { _id: oid(), requestNumber: "HUB", businessAccountId: accountA, branchId: branchA, status: "COLLECTED", createdAt: now },
  ]);
  await PickupAttempt.collection.insertMany([
    { _id: currentAttempt, pickupRequestId: currentPickup, status: "PROOF_REVIEW_REQUIRED", otpExceptionRequestedAt: now },
    { _id: oid(), pickupRequestId: currentPickup, status: "PROOF_REVIEW_REQUIRED", otpExceptionRequestedAt: now },
    { _id: oid(), pickupRequestId: currentPickup, assignedDriverUserId: driver, status: "ASSIGNED", createdAt: now },
  ]);
  await DriverProfile.collection.insertMany([
    { userId: driver, status: "ACTIVE", deliverySubrole: "DRIVER" },
    { userId: supervisor, status: "ACTIVE", deliverySubrole: "SUPERVISOR" },
  ]);
  await SupportTicket.collection.insertMany([
    ...["OPEN", "ASSIGNED", "IN_PROGRESS", "ACTION_REQUIRED"].map((status) => ({ _id: oid(), ticketNumber: status, businessAccountId: accountA, branchId: branchA, status, createdBy: member, createdAt: now })),
    { _id: oid(), ticketNumber: "OWN", businessAccountId: accountA, branchId: branchA, status: "WAITING_FOR_CUSTOMER", createdBy: member, createdAt: now },
    { _id: oid(), ticketNumber: "SOMEONE-ELSE", businessAccountId: accountA, branchId: branchA, status: "WAITING_FOR_CUSTOMER", createdBy: owner, createdAt: now },
    { _id: oid(), ticketNumber: "OTHER", businessAccountId: accountB, branchId: branchB, status: "WAITING_FOR_CUSTOMER", createdBy: member, createdAt: now },
  ]);
  await Claim.collection.insertMany([
    { _id: oid(), claimNumber: "DOCS", businessAccountId: accountA, branchId: branchA, status: "DOCUMENTS_PENDING", createdAt: now },
    { _id: oid(), claimNumber: "ACCEPT", businessAccountId: accountA, branchId: branchA, status: "DECIDED", acceptanceState: "PENDING", createdAt: now },
    { _id: oid(), claimNumber: "PAY", businessAccountId: accountA, branchId: branchA, status: "PAYMENT_PROCESSING", createdAt: now },
  ]);
  await ShipmentDraft.collection.insertMany([
    { _id: oid(), tenantId: root, businessAccountId: accountA, branchId: branchA, status: "VALIDATION_FAILED", createdAt: now, deletedAt: null },
  ]);
  await ShipmentAmendment.collection.insertMany([
    { _id: oid(), tenantId: root, businessAccountId: accountA, branchId: branchA, status: "PAYMENT_SECURED", createdAt: now },
    { _id: oid(), tenantId: root, businessAccountId: accountB, branchId: branchB, status: "REQUESTED", createdAt: now },
  ]);
  await ShipmentCancellation.collection.insertMany([
    { _id: oid(), tenantId: root, businessAccountId: accountA, branchId: branchA, status: "REQUESTED", createdAt: now },
  ]);
  const users = new Map([
    ["admin", { _id: admin, role: "admin", assignedBranches: [] }],
    ["operations", { _id: operations, role: "operations", assignedBranches: [branchA] }],
    ["unassigned", { _id: oid(), role: "operations", assignedBranches: [] }],
    ["finance", { _id: oid(), role: "finance", assignedBranches: [branchA] }],
    ["client", { _id: member, role: "client", assignedBranches: [] }],
    ["owner", { _id: owner, role: "client", assignedBranches: [] }],
    ["client-finance", { _id: financeMember, role: "client", assignedBranches: [] }],
  ]);
  // This harness supplies authenticated actors to exercise the real route and
  // database scope. Login/session behavior is outside this integration test.
  const app = express();
  app.use((request, _response, next) => {
    Object.assign(request, { user: users.get(String(request.headers["x-fixture-user"])) });
    tenant(next);
  });
  app.use("/actions", dashboardActionsRouter);
  app.use("/amendments", shipmentAmendmentRouter);
  app.use("/cancellations", shipmentCancellationRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}/actions`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState) {
    assert.equal(mongoose.connection.name, dbName);
    assert.ok(dbName.startsWith("sl_dashboard_actions_test_"));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

async function request(path: string, user = "operations") {
  const response = await fetch(`${origin}${path}`, { headers: { "x-fixture-user": user } });
  return { response, body: await response.json() };
}
async function queues(role = "operations", branches: mongoose.Types.ObjectId[] | null = [branchA]) {
  return tenant(() => staffActionQueues({ userId: role === "delivery" ? driver : operations, role, branchIds: branches }, now));
}

test("anonymous requests are rejected", async () => { assert.equal((await request("", "anonymous")).response.status, 401); });
test("exact pickup count includes records beyond the old 200-row limit", async () => {
  const result = await tenant(async () => readActionQueue(await queues(), "pickup-requested", 1));
  assert.equal(result?.pagination.total, 260);
  assert.equal(result?.records.length, 25);
  assert.match(result!.records[0]!.href, /^\/dashboard\/pickups\?pickupId=[a-f\d]{24}#pickup-action$/);
});
test("queue pagination reaches every old pickup without duplicates", async () => {
  const selected = await queues();
  const ids = new Set<string>();
  for (let page = 1; page <= 11; page++) {
    const result = await tenant(() => readActionQueue(selected, "pickup-requested", page));
    for (const row of result!.records) ids.add(row.id);
  }
  assert.equal(ids.size, 260);
});
test("admin sees both Swiftline branches and excludes the independent tenant", async () => {
  const result = await tenant(async () => readActionQueue(await queues("admin", null), "pickup-requested", 1));
  assert.equal(result?.pagination.total, 261);
});
test("unassigned staff get no branch data", async () => {
  const { body } = await request("", "unassigned");
  assert.deepEqual(body.tasks, []);
  assert.deepEqual(body.unavailable, []);
});
test("missed and incomplete collections appear; terminal pickups do not", async () => {
  const result = await tenant(async () => readActionQueue(await queues(), "pickup-exceptions", 1));
  assert.equal(result?.pagination.total, 3);
  assert.deepEqual(new Set(result?.records.map((row) => row.status)), new Set(["MISSED", "ACTION_REQUIRED", "PARTIALLY_COLLECTED"]));
});
test("future scheduled pickups stay out of the due queue", async () => {
  const result = await tenant(async () => readActionQueue(await queues(), "pickup-due", 1));
  assert.equal(result?.pagination.total, 1);
  assert.equal(result?.records[0]?.reference, "DUE");
});
test("OTP review counts only the current attempt, not stale exceptions", async () => {
  const result = await tenant(async () => readActionQueue(await queues(), "pickup-otp", 1));
  assert.equal(result?.pagination.total, 1);
  await PickupAttempt.collection.updateOne({ _id: currentAttempt }, { $set: { otpExceptionApprovedAt: now } });
  const cleared = await tenant(async () => readActionQueue(await queues(), "pickup-otp", 1));
  assert.equal(cleared?.pagination.total, 0);
});
test("collected pickups await hub receipt", async () => {
  const result = await tenant(async () => readActionQueue(await queues(), "pickup-hub", 1));
  assert.equal(result?.pagination.total, 1);
});
test("Operations sees all staff-owned ticket states and funded amendments", async () => {
  const selected = await queues();
  assert.equal((await tenant(() => readActionQueue(selected, "tickets", 1)))?.pagination.total, 4);
  assert.equal((await tenant(() => readActionQueue(selected, "amendments", 1)))?.pagination.total, 1);
});
test("the final-charge action is no longer offered", async () => {
  const selected = await queues();
  assert.ok(!selected.some((item) => item.id === "charge-verification"));
  assert.equal(await readActionQueue(selected, "charge-verification", 1), null);
});
test("queue rows include the shipment number and business account", async () => {
  const draftId = oid();
  await ShipmentDraft.collection.insertOne({ _id: draftId, tenantId: root, businessAccountId: accountA, branchId: branchA, createdAt: now, deletedAt: null });
  await DpdShipment.collection.insertOne({ _id: oid(), tenantId: root, shipmentDraftId: draftId, swiftlineTrackingNumber: "SL-AWB-ROW", status: "LABEL_RECEIVED", createdAt: now });
  await ShipmentAmendment.collection.updateOne({ branchId: branchA }, { $set: { shipmentDraftId: draftId } });
  const result = await tenant(async () => readActionQueue(await queues(), "amendments", 1));
  assert.equal(result?.records[0]?.reference, "SL-AWB-ROW");
  assert.equal(result?.records[0]?.accountName, "SL-A");
  assert.equal(result?.records[0]?.at, now.toISOString());
});
test("Finance can reach settlement work but cannot read operational queues", async () => {
  assert.equal((await request("/pickup-requested", "finance")).response.status, 404);
  const { body } = await request("/claims-payment", "finance");
  assert.equal(body.pagination.total, 1);
  assert.match(body.records[0].href, /#claim-payment$/);
});
test("delivery task matrix excludes read-only shipment alerts", async () => {
  const selected = await queues("delivery");
  assert.deepEqual(selected.map((item) => item.id).sort(), ["my-deliveries", "my-pickups"]);
});
test("supervisors receive pickup review queues without finance approvals", async () => {
  const selected = await tenant(() => staffActionQueues({ userId: supervisor, role: "delivery", branchIds: [branchA] }, now));
  assert.ok(selected.some((item) => item.id === "pickup-requested"));
  assert.ok(!selected.some((item) => item.id === "qr-payments"));
});
test("client tasks require a valid selected account and assigned branch", async () => {
  assert.equal((await request("", "client")).response.status, 400);
  assert.equal((await request(`?businessAccountId=${accountB}`, "client")).response.status, 404);
  assert.equal((await request(`?businessAccountId=${accountA}&branchId=${branchB}`, "client")).response.status, 403);
});
test("client Operations sees its own tickets and cannot accept settlements", async () => {
  const query = `?businessAccountId=${accountA}&branchId=${branchA}`;
  const { body } = await request(`/tickets${query}`, "client");
  assert.equal(body.pagination.total, 2);
  assert.ok(body.records.some((row: { reference: string }) => row.reference === "OWN"));
  assert.equal((await request(`/claim-decisions${query}`, "client")).response.status, 404);
  assert.equal((await request(`/claim-decisions${query}`, "owner")).body.pagination.total, 1);
});
test("client Finance cannot act on bookings or claims documents", async () => {
  const { body } = await request(`?businessAccountId=${accountA}`, "client-finance");
  assert.ok(!body.tasks.some((item: { id: string }) => ["validation", "claim-documents", "claim-decisions", "pickup-followup"].includes(item.id)));
});
test("invalid pagination is rejected", async () => { assert.equal((await request("/pickup-requested?page=-1")).response.status, 400); });
test("exact amendment links enforce branch scope even beyond the list page", async () => {
  const other = await ShipmentAmendment.collection.findOne({ branchId: branchB });
  assert.ok(other);
  const response = await fetch(`${origin.replace("/actions", "/amendments")}?id=${other._id}`, { headers: { "x-fixture-user": "operations" } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).amendments, []);
});
test("unassigned staff cannot load a cancellation through an exact link", async () => {
  const cancellation = await ShipmentCancellation.collection.findOne({ branchId: branchA });
  assert.ok(cancellation);
  const response = await fetch(`${origin.replace("/actions", "/cancellations")}?id=${cancellation._id}`, { headers: { "x-fixture-user": "unassigned" } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).cancellations, []);
});
test("queue failures are reported and cannot produce a false all-clear", async () => {
  const result = await summarizeActionQueues([{ id: "failed", label: "Failed source", detail: "", category: "Pickups", tone: "warning", count: async () => { throw new Error("Fixture failure"); }, records: async () => [] }], "staff");
  assert.deepEqual(result.tasks, []);
  assert.deepEqual(result.unavailable, ["Failed source"]);
});
test("pickup notifications reach all active admins and only assigned Operations", async () => {
  const wrongOps = oid(); const disabled = oid(); const otherAdmin = oid(); const finance = oid();
  await User.collection.insertMany([
    { _id: admin, email: "admin@example.test", role: "admin", userStatus: "active", assignedBranches: [] },
    { _id: otherAdmin, email: "admin2@example.test", role: "admin", userStatus: "active", assignedBranches: [branchB] },
    { _id: operations, email: "ops@example.test", role: "operations", userStatus: "active", assignedBranches: [branchA] },
    { _id: wrongOps, email: "other@example.test", role: "operations", userStatus: "active", assignedBranches: [branchB] },
    { _id: disabled, email: "disabled@example.test", role: "admin", userStatus: "disabled", assignedBranches: [branchA] },
    { _id: finance, email: "finance@example.test", role: "finance", userStatus: "active", assignedBranches: [branchA] },
  ]);
  await tenant(() => notifyAssignedPickupBranchStaff(branchA, { type: "PICKUP_REQUESTED", title: "Pickup fixture", message: "Fixture request", href: "/dashboard/pickups", idempotencyKey: "dashboard-pickup-fixture", metadata: { pickupRequestId: currentPickup } }));
  const recipients = await tenant(() => PortalNotification.distinct("recipientUserId", {}).exec());
  assert.deepEqual(new Set(recipients.map(String)), new Set([admin, otherAdmin, operations].map(String)));
  const notifications = await tenant(() => PortalNotification.find({}).lean().exec());
  assert.ok(notifications.every((notification) => notification.href === `/dashboard/pickups?pickupId=${currentPickup}#pickup-action`));
});
