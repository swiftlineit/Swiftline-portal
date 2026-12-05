import mongoose from "mongoose";
import { tenantMigrationEnv } from "./tenantMigrationEnv.js";
import { assertNonProductionEnvironment } from "./migrationSafety.js";

const usage = "Usage: npm run audit:offline-payment-indexes -- --database <name> | npm run migrate:offline-payment-indexes -- --database <name> --apply";

function parseArgs(args: string[]) {
  let apply = false;
  let database = "";
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--apply") apply = true;
    else if (args[i] === "--database") database = String(args[++i] ?? "").trim();
    else throw new Error(usage);
  }
  if (!database) throw new Error(usage);
  return { apply, database };
}

function isLegacyQrAttemptIndex(index: { unique?: boolean; key?: unknown }) {
  const key = index.key as Record<string, number> | undefined;
  if (index.unique !== true || !key) return false;
  return "shipmentDraftId" in key
    && ("isActive" in key || "attemptNumber" in key)
    && !("targetKey" in key);
}

export async function migrateOfflinePaymentIndexes(args = process.argv.slice(2)) {
  const { apply, database } = parseArgs(args);
  if (apply) assertNonProductionEnvironment(tenantMigrationEnv.nodeEnvironment, "Offline payment index migration");
  const uri = tenantMigrationEnv.applicationMongoUri;
  if (!uri) throw new Error("MONGODB_URI is required.");

  await mongoose.connect(uri, { family: 4, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 15_000 });
  try {
  if (mongoose.connection.db?.databaseName !== database) {
    throw new Error(`Expected database ${database}, connected to ${mongoose.connection.db?.databaseName ?? "unknown"}.`);
  }
  const db = mongoose.connection.db;
  if (!db) throw new Error("No MongoDB database is connected.");

  const qr = db.collection("shipmentqrpayments");
  const cash = db.collection("cashreceipts");
  const refund = db.collection("shipmentrefundpayouts");

  const qrMissingPurpose = await qr.countDocuments({ paymentPurpose: { $exists: false } }, { maxTimeMS: 30_000 });
  const qrMissingTarget = await qr.countDocuments({ targetKey: { $exists: false } }, { maxTimeMS: 30_000 });
  const qrIndexes = await qr.listIndexes().toArray();
  const legacyQrIndexes = qrIndexes.filter(isLegacyQrAttemptIndex);
  const cashMissingPurpose = await cash.countDocuments({
    receiptType: { $ne: "STANDALONE" },
    $or: [{ receiptPurpose: { $exists: false } }, { receiptPurpose: null }]
  }, { maxTimeMS: 30_000 });
  const cashMissingTarget = await cash.countDocuments({
    receiptType: { $ne: "STANDALONE" },
    status: { $in: ["DRAFT", "FINALIZED"] },
    $or: [{ activeReceiptKey: { $exists: false } }, { activeReceiptKey: null }, { activeReceiptKey: "" }]
  }, { maxTimeMS: 30_000 });
  const standaloneCashWithActiveKey = await cash.countDocuments({
    receiptType: "STANDALONE",
    activeReceiptKey: { $type: "string" }
  }, { maxTimeMS: 30_000 });
  const duplicateActiveTargets = await cash.aggregate([
    { $match: { shipmentDraftId: { $type: "objectId" }, status: { $in: ["DRAFT", "FINALIZED"] } } },
    {
      $project: {
        tenantId: 1,
        targetKey: {
          $cond: [
            { $eq: [{ $type: "$amendmentId" }, "objectId"] },
            { $concat: ["AMENDMENT:", { $toString: "$amendmentId" }] },
            { $concat: ["BOOKING:", { $toString: "$shipmentDraftId" }] }
          ]
        }
      }
    },
    { $group: { _id: { tenantId: "$tenantId", targetKey: "$targetKey" }, rows: { $sum: 1 } } },
    { $match: { rows: { $gt: 1 } } },
    { $limit: 1 }
  ], { maxTimeMS: 30_000 }).toArray();

  console.log(`Offline payment migration audit for ${database}:`);
  console.log(`  QR rows missing purpose: ${qrMissingPurpose}`);
  console.log(`  QR rows missing target key: ${qrMissingTarget}`);
  console.log(`  Legacy unique QR attempt indexes: ${legacyQrIndexes.map((index) => String(index.name ?? "unnamed")).join(", ") || "none"}`);
  console.log(`  Cash receipt rows missing purpose: ${cashMissingPurpose}`);
  console.log(`  Cash receipt rows missing target key: ${cashMissingTarget}`);
  console.log(`  Standalone cash receipts with a shipment target key: ${standaloneCashWithActiveKey}`);
  console.log(`  Duplicate active cash-receipt targets: ${duplicateActiveTargets.length}`);

  if (apply) {
    if (duplicateActiveTargets.length) {
      throw new Error("Duplicate active cash-receipt targets were found. No records or indexes were changed.");
    }
    await qr.updateMany(
      { $or: [{ paymentPurpose: { $exists: false } }, { paymentPurpose: null }] },
      [{ $set: { paymentPurpose: "SHIPMENT_BOOKING", targetKey: { $concat: ["BOOKING:", { $toString: "$shipmentDraftId" }] } } }],
      { maxTimeMS: 30_000 }
    );
    await qr.updateMany(
      { paymentPurpose: "SHIPMENT_AMENDMENT", amendmentId: { $type: "objectId" }, $or: [{ targetKey: { $exists: false } }, { targetKey: null }, { targetKey: "" }] },
      [{ $set: { targetKey: { $concat: ["AMENDMENT:", { $toString: "$amendmentId" }] } } }],
      { maxTimeMS: 30_000 }
    );
    await cash.updateMany(
      {
        receiptType: { $ne: "STANDALONE" },
        $or: [{ receiptPurpose: { $exists: false } }, { receiptPurpose: null }]
      },
      [{
        $set: {
          receiptPurpose: { $cond: [{ $ne: [{ $ifNull: ["$amendmentId", null] }, null] }, "SHIPMENT_AMENDMENT", "SHIPMENT_BOOKING"] },
          activeReceiptKey: {
            $cond: [
              { $in: ["$status", ["DRAFT", "FINALIZED"]] },
              {
                $cond: [
                  { $ne: [{ $ifNull: ["$amendmentId", null] }, null] },
                  { $concat: ["AMENDMENT:", { $toString: "$amendmentId" }] },
                  { $concat: ["BOOKING:", { $toString: "$shipmentDraftId" }] }
                ]
              },
              null
            ]
          }
        }
      }],
      { maxTimeMS: 30_000 }
    );
    await cash.updateMany(
      {
        receiptType: { $ne: "STANDALONE" },
        status: { $in: ["DRAFT", "FINALIZED"] },
        $or: [{ activeReceiptKey: { $exists: false } }, { activeReceiptKey: null }, { activeReceiptKey: "" }]
      },
      [{
        $set: {
          activeReceiptKey: {
            $cond: [
              { $ne: [{ $ifNull: ["$amendmentId", null] }, null] },
              { $concat: ["AMENDMENT:", { $toString: "$amendmentId" }] },
              { $concat: ["BOOKING:", { $toString: "$shipmentDraftId" }] }
            ]
          }
        }
      }],
      { maxTimeMS: 30_000 }
    );
    await cash.updateMany(
      { receiptType: "STANDALONE", activeReceiptKey: { $type: "string" } },
      { $set: { activeReceiptKey: null } },
      { maxTimeMS: 30_000 }
    );

    for (const collection of [qr, cash]) {
      const indexes = await collection.listIndexes().toArray();
      for (const index of indexes) {
        const name = String(index.name ?? "");
        const legacyQrIndex = collection === qr && isLegacyQrAttemptIndex(index);
        const legacyCashIndex = collection === cash
          && ["tenant_active_cash_receipt", "tenant_one_active_shipment_cash_receipt"].includes(name);
        if (legacyQrIndex || legacyCashIndex) await collection.dropIndex(name);
      }
    }

    await qr.createIndex(
      { tenantId: 1, normalizedReference: 1 },
      { unique: true, name: "tenant_qr_payment_reference_unique", partialFilterExpression: { status: { $in: ["SUBMITTED", "APPROVED"] } } }
    );
    await qr.createIndex(
      { tenantId: 1, targetKey: 1, isActive: 1 },
      { unique: true, name: "tenant_qr_payment_one_active_target_attempt", partialFilterExpression: { isActive: true } }
    );
    await qr.createIndex(
      { tenantId: 1, targetKey: 1, attemptNumber: 1 },
      { unique: true, name: "tenant_qr_payment_target_attempt_number" }
    );
    await qr.createIndex(
      { tenantId: 1, idempotencyKey: 1 },
      { unique: true, name: "tenant_qr_payment_idempotency" }
    );
    await qr.createIndex(
      { tenantId: 1, branchId: 1, status: 1, submittedAt: -1 },
      { name: "tenant_qr_payment_queue" }
    );
    await cash.createIndex(
      { tenantId: 1, activeReceiptKey: 1 },
      { unique: true, name: "tenant_one_active_target_cash_receipt", partialFilterExpression: { activeReceiptKey: { $type: "string" } } }
    );
    await refund.createIndex(
      { tenantId: 1, targetKey: 1 },
      { unique: true, name: "tenant_refund_payout_one_active_target", partialFilterExpression: { status: { $in: ["PENDING_VERIFICATION", "VERIFIED"] } } }
    );

    console.log("Offline payment migration apply completed.");
  } else {
    console.log("Read-only audit complete. No records or indexes were changed.");
  }

  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1]?.endsWith("migrateOfflinePaymentIndexes.ts")) {
  void migrateOfflinePaymentIndexes().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
