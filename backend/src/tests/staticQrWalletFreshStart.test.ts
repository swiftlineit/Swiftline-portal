import assert from "node:assert/strict";
import { before, beforeEach, after, test } from "node:test";
import { MongoClient, ObjectId, type Db } from "mongodb";
import { runStaticQrWalletFreshStart } from "../scripts/migrateStaticQrWalletFreshStart.js";
import { tenantMigrationEnv } from "../scripts/tenantMigrationEnv.js";
import {
  applyWalletFreshStart,
  inspectWalletFreshStart,
  walletFreshStartRequiredIndexes,
} from "../scripts/staticQrWalletFreshStart.js";
import {
  walletFreshStartCollection,
  walletFreshStartId,
  walletFreshStartKey,
} from "../services/prepaid/walletCutoverPolicy.js";

const uri = process.env.PREPAID_OFFLINE_MONGODB_URI ?? "";
const target = new URL(uri);
if (
  target.protocol !== "mongodb:" ||
  target.hostname !== "127.0.0.1" ||
  target.username ||
  target.password
) {
  throw new Error(
    "Wallet cutover tests require the isolated local replica set.",
  );
}
const client = new MongoClient(uri);
let db: Db;
const root = new ObjectId(),
  operator = new ObjectId(),
  account = new ObjectId(),
  other = new ObjectId(),
  missingWallet = new ObjectId();
const approval = {
  changeId: "local-wallet-cutover-test",
  backupReference: "isolated-fixture",
  runId: "run-001",
};
let statementId: ObjectId;

before(async () => {
  await client.connect();
  db = client.db(`sl_wallet_cutover_${new ObjectId()}`);
});
after(async () => {
  if (db) await db.dropDatabase();
  await client.close();
});
beforeEach(async () => {
  await db.dropDatabase();
  for (const index of walletFreshStartRequiredIndexes)
    await db
      .collection(index.collection)
      .createIndex(index.key, { name: index.name, unique: true });
  await db.collection("tenants").insertMany([
    { _id: root, kind: "SWIFTLINE", status: "ACTIVE" },
    { _id: operator, kind: "OPERATOR", status: "ACTIVE" },
  ]);
  await db.collection("businessaccounts").insertMany([
    { _id: account, tenantId: root, status: "active" },
    { _id: missingWallet, tenantId: root, status: "suspended" },
    { _id: other, tenantId: operator, status: "active" },
    { _id: new ObjectId(), tenantId: root, accountKind: "INDIVIDUAL_SENTINEL" },
  ]);
  await db.collection("prepaidaccounts").insertMany([
    {
      tenantId: root,
      businessAccountId: account,
      currency: "INR",
      cashBalanceMinor: 437_400,
      reservedBalanceMinor: 0,
      status: "ACTIVE",
      version: 40,
    },
    {
      tenantId: operator,
      businessAccountId: other,
      currency: "INR",
      cashBalanceMinor: 700_000,
      reservedBalanceMinor: 0,
      status: "ACTIVE",
      version: 2,
    },
  ]);
  await db.collection("businesscreditaccounts").insertOne({
    tenantId: root,
    businessAccountId: account,
    currency: "INR",
    status: "ACTIVE",
    approvedCreditLimitMinor: 900_000,
    invoicedOutstandingMinor: 12_000,
    customerAdvanceBalanceMinor: 50_000,
    version: 4,
  });
  const statement = await db.collection("creditbillingstatements").insertOne({
    tenantId: root,
    businessAccountId: account,
    status: "OVERDUE",
    totalAmountMinor: 12_000,
    paidAmountMinor: 2_000,
    outstandingAmountMinor: 10_000,
    lines: [{ shipmentDraftId: new ObjectId() }],
  });
  statementId = statement.insertedId;
  await db.collection("creditbillingstatements").insertOne({
    tenantId: root,
    businessAccountId: account,
    status: "PAID",
    totalAmountMinor: 500,
    paidAmountMinor: 500,
  });
  await db.collection("prepaidtransactions").insertOne({
    tenantId: root,
    businessAccountId: account,
    transactionType: "TOP_UP_SUCCESS",
    amountMinor: 437_400,
    cashBalanceBeforeMinor: 0,
    cashBalanceAfterMinor: 437_400,
    idempotencyKey: "old-payment",
    createdAt: new Date(2020, 0, 1),
  });
  await db.collection("shipmentdrafts").insertOne({
    tenantId: root,
    businessAccountId: account,
    reference: "OLD-BOOKING",
  });
  await db.collection("shipmentinvoices").insertOne({
    tenantId: root,
    businessAccountId: account,
    paymentStatus: "UNPAID",
    totalAmountMinor: 12_000,
  });
  await db.collection("cashreceipts").insertOne({
    tenantId: root,
    businessAccountId: account,
    status: "FINALIZED",
    receiptNumber: "CR-OLD",
  });
});

test("WALLET CUTOVER dry-run is read-only and reports all eligible accounts", async () => {
  const collections = await db.listCollections().toArray();
  const report = await inspectWalletFreshStart(db);
  assert.deepEqual(report.blockers, []);
  assert.equal(report.accounts, 2);
  assert.equal(report.walletsToCreate, 1);
  assert.equal(report.cashToRetireMinor, 437_400);
  assert.equal(report.statementsToVoid, 1);
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    0,
  );
  assert.equal(await db.collection("auditlogs").countDocuments(), 0);
  assert.deepEqual(await db.listCollections().toArray(), collections);
});

test("WALLET CUTOVER zeroes Swiftline funds, activates wallets and voids only pending statements", async () => {
  const originalStatement = await db
    .collection("creditbillingstatements")
    .findOne({ _id: statementId });
  const operatorWallet = await db
    .collection("prepaidaccounts")
    .findOne({ tenantId: operator });
  const untouched = await Promise.all(
    ["shipmentdrafts", "shipmentinvoices", "cashreceipts"].map((name) =>
      db.collection(name).find().toArray(),
    ),
  );
  await applyWalletFreshStart(db, approval);
  const wallets = await db
    .collection("prepaidaccounts")
    .find({ tenantId: root })
    .toArray();
  assert.equal(wallets.length, 2);
  for (const wallet of wallets) {
    assert.equal(wallet.cashBalanceMinor, 0);
    assert.equal(wallet.reservedBalanceMinor, 0);
    assert.equal(wallet.walletPolicyVersion, 1);
    assert.ok(wallet.walletStartedAt instanceof Date);
  }
  assert.deepEqual(
    await db.collection("prepaidaccounts").findOne({ tenantId: operator }),
    operatorWallet,
  );
  const statement = await db
    .collection("creditbillingstatements")
    .findOne({ _id: statementId });
  assert.equal(statement?.status, "VOID");
  assert.equal(
    statement?.outstandingAmountMinor,
    originalStatement?.outstandingAmountMinor,
  );
  assert.equal(statement?.paidAmountMinor, originalStatement?.paidAmountMinor);
  assert.equal(statement?.retirementReason, walletFreshStartKey);
  assert.equal(
    await db
      .collection("creditbillingstatements")
      .countDocuments({ status: "PAID" }),
    1,
  );
  assert.equal(
    (await db.collection("businesscreditaccounts").findOne({ tenantId: root }))
      ?.customerAdvanceBalanceMinor,
    0,
  );
  assert.deepEqual(
    await Promise.all(
      ["shipmentdrafts", "shipmentinvoices", "cashreceipts"].map((name) =>
        db.collection(name).find().toArray(),
      ),
    ),
    untouched,
  );
  const snapshot = await db
    .collection("auditlogs")
    .findOne({ "metadata.recordId": statementId });
  assert.deepEqual(snapshot?.metadata.before, originalStatement);
  assert.equal(
    await db
      .collection("prepaidtransactions")
      .countDocuments({ idempotencyKey: "old-payment" }),
    1,
  );
  const adjustment = await db
    .collection("prepaidtransactions")
    .findOne({ transactionType: "ADMIN_DEBIT" });
  assert.equal(adjustment?.amountMinor, 437_400);
  assert.equal(adjustment?.walletPolicyVersion, 0);
});

test("WALLET CUTOVER retries never reset funds deposited after launch", async () => {
  await applyWalletFreshStart(db, approval);
  const count = await db.collection("auditlogs").countDocuments();
  await db
    .collection("prepaidaccounts")
    .updateOne(
      { tenantId: root, businessAccountId: account },
      { $set: { cashBalanceMinor: 123_456 } },
    );
  assert.equal(
    (await applyWalletFreshStart(db, { ...approval, runId: "retry-002" }))
      .alreadyApplied,
    true,
  );
  assert.equal(
    (
      await db
        .collection("prepaidaccounts")
        .findOne({ tenantId: root, businessAccountId: account })
    )?.cashBalanceMinor,
    123_456,
  );
  assert.equal(await db.collection("auditlogs").countDocuments(), count);
  assert.equal(
    await db
      .collection("prepaidtransactions")
      .countDocuments({ transactionType: "ADMIN_DEBIT" }),
    1,
  );
});

test("WALLET CUTOVER concurrent applications commit only one reset", async () => {
  await Promise.all([
    applyWalletFreshStart(db, approval),
    applyWalletFreshStart(db, approval),
  ]);
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    1,
  );
  assert.equal(
    await db
      .collection("prepaidtransactions")
      .countDocuments({ transactionType: "ADMIN_DEBIT" }),
    1,
  );
});

test("WALLET CUTOVER a mid-transaction failure rolls back balances, statements and marker", async () => {
  await db.collection("auditlogs").insertOne({
    _id: walletFreshStartId(root, `creditbillingstatements:${statementId}`),
    note: "forced conflict",
  });
  await assert.rejects(applyWalletFreshStart(db, approval));
  assert.equal(
    (
      await db
        .collection("prepaidaccounts")
        .findOne({ tenantId: root, businessAccountId: account })
    )?.cashBalanceMinor,
    437_400,
  );
  assert.equal(
    (
      await db
        .collection("creditbillingstatements")
        .findOne({ _id: statementId })
    )?.status,
    "OVERDUE",
  );
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    0,
  );
  assert.equal(
    await db
      .collection("prepaidtransactions")
      .countDocuments({ transactionType: "ADMIN_DEBIT" }),
    0,
  );
});

test("WALLET CUTOVER held balances and unreviewed top-ups block without losing money", async () => {
  await db
    .collection("prepaidaccounts")
    .updateOne(
      { tenantId: root, businessAccountId: account },
      { $set: { reservedBalanceMinor: 100 } },
    );
  await db.collection("wallettopups").insertOne({
    tenantId: root,
    businessAccountId: account,
    status: "SUBMITTED",
  });
  const report = await inspectWalletFreshStart(db);
  assert.ok(report.blockers.some((message) => message.includes("held funds")));
  assert.ok(
    report.blockers.some((message) => message.includes("wallettopups")),
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    0,
  );
});

test("WALLET CUTOVER unresolved legacy reservations and wallet funding block", async () => {
  await db
    .collection("walletreservations")
    .insertOne({ tenantId: root, businessAccountId: account, status: "HELD" });
  await db.collection("shipmentfundings").insertOne({
    tenantId: root,
    businessAccountId: account,
    source: "BUSINESS_WALLET",
    status: "REVIEW_REQUIRED",
  });
  assert.equal(
    (await inspectWalletFreshStart(db)).blockers.filter((message) =>
      /walletreservations|shipmentfundings/.test(message),
    ).length,
    2,
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
});

test("WALLET CUTOVER external pending refunds remain intact and do not seed the new wallet", async () => {
  const payment = {
    tenantId: root,
    businessAccountId: account,
    status: "REFUND_PENDING",
    amountMinor: 300_000,
    razorpayRefundId: "rf_old_pending",
  };
  const { insertedId } = await db
    .collection("shipmentdirectpayments")
    .insertOne(payment);
  assert.equal(
    (await inspectWalletFreshStart(db)).externalRefundsRequiringReview,
    1,
  );
  await applyWalletFreshStart(db, approval);
  assert.deepEqual(
    await db.collection("shipmentdirectpayments").findOne({ _id: insertedId }),
    { _id: insertedId, ...payment },
  );
  assert.equal(
    (
      await db
        .collection("prepaidaccounts")
        .findOne({ tenantId: root, businessAccountId: account })
    )?.cashBalanceMinor,
    0,
  );
});

test("WALLET CUTOVER mismatched ownership and invalid money fail closed", async () => {
  await db
    .collection("prepaidaccounts")
    .updateOne(
      { tenantId: root, businessAccountId: account },
      { $set: { tenantId: operator, cashBalanceMinor: -1 } },
    );
  const report = await inspectWalletFreshStart(db);
  assert.ok(report.blockers.some((message) => message.includes("ownership")));
  assert.ok(
    report.blockers.some((message) => message.includes("invalid currency")),
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
});

test("WALLET CUTOVER invalid completion metadata cannot bypass the reset guard", async () => {
  await db.collection(walletFreshStartCollection).insertOne({
    _id: walletFreshStartId(root),
    tenantId: operator,
    policyKey: walletFreshStartKey,
    activatedAt: new Date(),
  });
  await assert.rejects(inspectWalletFreshStart(db), /inconsistent/);
});

test("WALLET CUTOVER requires an explicit approval reference", async () => {
  await assert.rejects(
    applyWalletFreshStart(db, { ...approval, backupReference: "" }),
    /backup reference/,
  );
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    0,
  );
});

test("WALLET CUTOVER missing unique financial indexes prevents activation", async () => {
  await db
    .collection("prepaidtransactions")
    .dropIndex("tenant_wallet_transaction_idempotency");
  assert.ok(
    (await inspectWalletFreshStart(db)).blockers.some((message) =>
      message.includes("tenant_wallet_transaction_idempotency"),
    ),
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    0,
  );
});

test("WALLET CUTOVER active QR references require a matching shared registry claim", async () => {
  const id = new ObjectId();
  await db.collection("shipmentqrpayments").insertOne({
    _id: id,
    tenantId: root,
    businessAccountId: account,
    status: "APPROVED",
    normalizedReference: "UTR12345",
    utr: "utr-12345",
  });
  assert.ok(
    (await inspectWalletFreshStart(db)).blockers.some((message) =>
      message.includes("bank reference"),
    ),
  );
  await db.collection("qrpaymentreferences").insertOne({
    tenantId: root,
    normalizedReference: "UTR12345",
    ownerKey: `SHIPMENT_QR:${id}`,
  });
  assert.deepEqual((await inspectWalletFreshStart(db)).blockers, []);
});

test("WALLET CUTOVER retires prelaunch version-one funds and every pending statement status", async () => {
  await db
    .collection("prepaidaccounts")
    .updateOne({ tenantId: root }, { $set: { walletPolicyVersion: 1 } });
  await db.collection("creditbillingstatements").insertMany(
    ["ISSUED", "PARTIALLY_PAID"].map((status) => ({
      tenantId: root,
      businessAccountId: account,
      status,
      paidAmountMinor: 10,
    })),
  );
  await applyWalletFreshStart(db, approval);
  assert.equal(
    (
      await db
        .collection("prepaidaccounts")
        .findOne({ tenantId: root, businessAccountId: account })
    )?.cashBalanceMinor,
    0,
  );
  assert.equal(
    await db
      .collection("creditbillingstatements")
      .countDocuments({ tenantId: root, status: "VOID" }),
    3,
  );
  assert.equal(
    await db
      .collection("creditbillingstatements")
      .countDocuments({ tenantId: root, status: "PAID" }),
    1,
  );
  assert.equal(
    await db
      .collection("creditbillingstatements")
      .countDocuments({ tenantId: root, paidAmountMinor: 10 }),
    2,
  );
});

test("WALLET CUTOVER lost launch markers cannot reset newly deposited funds", async () => {
  await applyWalletFreshStart(db, approval);
  await db
    .collection("prepaidaccounts")
    .updateOne(
      { tenantId: root, businessAccountId: account },
      { $set: { cashBalanceMinor: 555_000 } },
    );
  await db
    .collection(walletFreshStartCollection)
    .deleteOne({ _id: walletFreshStartId(root) });
  assert.ok(
    (await inspectWalletFreshStart(db)).blockers.some((message) =>
      message.includes("completion audit"),
    ),
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
  assert.equal(
    (
      await db
        .collection("prepaidaccounts")
        .findOne({ tenantId: root, businessAccountId: account })
    )?.cashBalanceMinor,
    555_000,
  );
});

test("WALLET CUTOVER unfinished manual refund reviews must finish before cutover", async () => {
  await db.collection("shipmentrefundpayouts").insertOne({
    tenantId: root,
    businessAccountId: account,
    status: "PENDING_VERIFICATION",
  });
  assert.ok(
    (await inspectWalletFreshStart(db)).blockers.some((message) =>
      message.includes("shipmentrefundpayouts"),
    ),
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
});

test("WALLET CUTOVER CLI rejects unknown options and running financial writers before connecting", async () => {
  await assert.rejects(runStaticQrWalletFreshStart([]), /Pass --database/);
  await assert.rejects(
    runStaticQrWalletFreshStart(["--apply", "--apply"]),
    /Unknown/,
  );
  const previous = process.env.WALLET_TOPUPS_ENABLED;
  try {
    process.env.WALLET_TOPUPS_ENABLED = "1";
    await assert.rejects(
      runStaticQrWalletFreshStart([
        "--apply",
        "--database",
        db.databaseName,
        "--writers-paused",
      ]),
      /Disable wallet top-ups/,
    );
  } finally {
    if (previous === undefined) delete process.env.WALLET_TOPUPS_ENABLED;
    else process.env.WALLET_TOPUPS_ENABLED = previous;
  }
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    0,
  );
});

test("WALLET CUTOVER CLI refuses remote development apply and requires paused writers", async () => {
  const previous = {
    uri: tenantMigrationEnv.applicationMongoUri,
    mode: tenantMigrationEnv.nodeEnvironment,
    topups: process.env.WALLET_TOPUPS_ENABLED,
    spending: process.env.WALLET_SPENDING_ENABLED,
  };
  try {
    tenantMigrationEnv.nodeEnvironment = "test";
    process.env.WALLET_TOPUPS_ENABLED = process.env.WALLET_SPENDING_ENABLED =
      "false";
    await assert.rejects(
      runStaticQrWalletFreshStart(["--apply", "--database", db.databaseName]),
      /Pause all booking/,
    );
    tenantMigrationEnv.applicationMongoUri =
      "mongodb+srv://example:example@cluster.example.test/swiftline";
    await assert.rejects(
      runStaticQrWalletFreshStart([
        "--apply",
        "--database",
        "swiftline",
        "--writers-paused",
      ]),
      /Remote apply requires/,
    );
    tenantMigrationEnv.applicationMongoUri =
      "mongodb://example:example@cluster-a.example.test:27017,cluster-b.example.test:27017/swiftline";
    await assert.rejects(
      runStaticQrWalletFreshStart([
        "--apply",
        "--database",
        "swiftline",
        "--writers-paused",
      ]),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Remote apply requires/);
        assert.ok(!error.message.includes("example:example"));
        return true;
      },
    );
  } finally {
    tenantMigrationEnv.applicationMongoUri = previous.uri;
    tenantMigrationEnv.nodeEnvironment = previous.mode;
    for (const [name, value] of [
      ["WALLET_TOPUPS_ENABLED", previous.topups],
      ["WALLET_SPENDING_ENABLED", previous.spending],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  assert.equal(
    await db.collection(walletFreshStartCollection).countDocuments(),
    0,
  );
});

test("WALLET CUTOVER stamped launch activity without a marker cannot be retired again", async () => {
  await db.collection("prepaidtransactions").insertOne({
    tenantId: root,
    businessAccountId: account,
    walletLaunchKey: walletFreshStartKey,
    idempotencyKey: "orphan-current-deposit",
    amountMinor: 500,
  });
  assert.ok(
    (await inspectWalletFreshStart(db)).blockers.some((message) =>
      message.includes("current launch records"),
    ),
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
  assert.equal(
    (
      await db
        .collection("prepaidaccounts")
        .findOne({ tenantId: root, businessAccountId: account })
    )?.cashBalanceMinor,
    437_400,
  );
});

test("WALLET CUTOVER retains existing wallet suspension while retiring funds", async () => {
  await db
    .collection("prepaidaccounts")
    .updateOne(
      { tenantId: root, businessAccountId: account },
      { $set: { status: "SUSPENDED" } },
    );
  await applyWalletFreshStart(db, approval);
  const wallet = await db
    .collection("prepaidaccounts")
    .findOne({ tenantId: root, businessAccountId: account });
  assert.equal(wallet?.status, "SUSPENDED");
  assert.equal(wallet?.cashBalanceMinor, 0);
});

test("WALLET CUTOVER preserves credit evidence for deleted businesses without creating wallets", async () => {
  const orphan = {
    _id: new ObjectId(),
    tenantId: root,
    businessAccountId: new ObjectId(),
    status: "APPROVED",
    customerAdvanceBalanceMinor: 9487502,
  };
  await db.collection("businesscreditaccounts").insertOne(orphan);
  const before = await db
    .collection("businesscreditaccounts")
    .findOne({ _id: orphan._id });
  const report = await inspectWalletFreshStart(db);
  assert.deepEqual(report.blockers, []);
  assert.equal(report.unlinkedLegacyCreditAccounts, 1);
  assert.equal(report.creditAccountsToClose, 1);
  await applyWalletFreshStart(db, approval);
  assert.deepEqual(
    await db.collection("businesscreditaccounts").findOne({ _id: orphan._id }),
    before,
  );
  assert.equal(
    await db
      .collection("prepaidaccounts")
      .countDocuments({ businessAccountId: orphan.businessAccountId }),
    0,
  );
});

test("WALLET CUTOVER never treats a cross-tenant credit parent as a deleted business", async () => {
  await db.collection("businesscreditaccounts").insertOne({
    tenantId: root,
    businessAccountId: "invalid-parent-metadata",
    currency: "INR",
    status: "APPROVED",
    version: 0,
  });
  await db.collection("businesscreditaccounts").insertOne({
    tenantId: root,
    businessAccountId: other,
    currency: "INR",
    status: "APPROVED",
    version: 0,
  });
  assert.equal((await inspectWalletFreshStart(db)).unlinkedLegacyCreditAccounts, 0);
  assert.ok(
    (await inspectWalletFreshStart(db)).blockers.some((message) =>
      message.includes("businesscreditaccounts: missing/mismatched"),
    ),
  );
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
});

test("WALLET CUTOVER retains an open amendment only when its full external refund is verified", async () => {
  const amendmentId = new ObjectId(),
    payoutId = new ObjectId(),
    shipmentDraftId = new ObjectId();
  const amendment = {
    _id: amendmentId,
    tenantId: root,
    businessAccountId: account,
    shipmentDraftId,
    status: "REQUESTED",
    refundStatus: "REFUND_VERIFIED",
    refundPayoutId: payoutId,
    fundingPreview: { deltaAmountMinor: -1000 },
  };
  await db.collection("shipmentamendments").insertOne(amendment);
  assert.ok(
    (await inspectWalletFreshStart(db)).blockers.some((message) =>
      message.includes("verified refund must match"),
    ),
  );
  const payout = {
    _id: payoutId,
    tenantId: root,
    businessAccountId: account,
    shipmentDraftId,
    amendmentId,
    purpose: "AMENDMENT",
    status: "VERIFIED",
    method: "UPI",
    amountMinor: 999,
  };
  await db.collection("shipmentrefundpayouts").insertOne(payout);
  await assert.rejects(applyWalletFreshStart(db, approval), /blocked/);
  await db
    .collection("shipmentrefundpayouts")
    .updateOne({ _id: payoutId }, { $set: { amountMinor: 1000 } });
  assert.deepEqual((await inspectWalletFreshStart(db)).blockers, []);
  await applyWalletFreshStart(db, approval);
  assert.deepEqual(
    await db.collection("shipmentamendments").findOne({ _id: amendmentId }),
    amendment,
  );
  assert.equal(
    (await db.collection("shipmentrefundpayouts").findOne({ _id: payoutId }))
      ?.status,
    "VERIFIED",
  );
});
