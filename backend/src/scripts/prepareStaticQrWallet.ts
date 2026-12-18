import mongoose from "mongoose";
import { env } from "../config/env.js";
import { WalletTopUp } from "../models/walletTopUp.model.js";
import { WalletReservation } from "../models/walletReservation.model.js";
import { QrPaymentReference } from "../models/qrPaymentReference.model.js";
import { PrepaidAccount } from "../models/prepaidAccount.model.js";
import { PrepaidTransaction } from "../models/prepaidTransaction.model.js";
import { WalletRecovery } from "../models/walletRecovery.model.js";
import { WalletRecoveryPayment } from "../models/walletRecoveryPayment.model.js";
import {
  ShipmentQrPayment,
  normalizeQrPaymentReference,
} from "../models/shipmentQrPayment.model.js";
import {
  assertExpectedDatabaseName,
  assertNonProductionEnvironment,
  isMainModule,
} from "./migrationSafety.js";

/** Additive preparation only. Never changes a balance, payment, invoice or booking. */
export async function inspectWalletPreparation() {
  const claims = new Map<
    string,
    {
      tenantId: mongoose.Types.ObjectId;
      normalizedReference: string;
      ownerKey: string;
    }
  >();
  const conflicts: string[] = [];
  for (const [model, prefix] of [
    [ShipmentQrPayment, "SHIPMENT_QR"],
    [WalletTopUp, "WALLET_TOPUP"],
  ] as const) {
    const cursor = model.collection.find({
      status: { $in: ["SUBMITTED", "APPROVED"] },
    });
    for await (const row of cursor) {
      const normalizedReference = normalizeQrPaymentReference(row.utr);
      if (!row.tenantId || !normalizedReference || normalizedReference !== row.normalizedReference) {
        const issue = !row.tenantId
          ? "missing tenant ownership"
          : !normalizedReference
            ? "empty normalized bank reference"
            : "stored bank reference does not match the submitted reference";
        conflicts.push(`${prefix}:${row._id}: ${issue}`);
        continue;
      }
      const ownerKey = `${prefix}:${row._id}`;
      const key = `${row.tenantId}:${normalizedReference}`;
      if (claims.has(key) && claims.get(key)!.ownerKey !== ownerKey)
        conflicts.push(`${ownerKey}: duplicate bank reference`);
      claims.set(key, {
        tenantId: row.tenantId,
        normalizedReference,
        ownerKey,
      });
    }
  }
  for (const claim of claims.values()) {
    const prior = await QrPaymentReference.collection.findOne({
      tenantId: claim.tenantId,
      normalizedReference: claim.normalizedReference,
    });
    if (prior && prior.ownerKey !== claim.ownerKey)
      conflicts.push(`${claim.ownerKey}: reference already claimed`);
  }
  const historicalWallets = await PrepaidAccount.collection.countDocuments({
    walletPolicyVersion: { $ne: 1 },
  });
  return { claims: [...claims.values()], conflicts, historicalWallets };
}

export async function applyWalletPreparation() {
  const inspected = await inspectWalletPreparation();
  if (inspected.conflicts.length)
    throw new Error(
      "Resolve the preparation conflicts before creating wallet indexes.",
    );
  // createIndexes never drops existing indexes; incompatible indexes fail visibly.
  for (const model of [
    WalletTopUp,
    WalletReservation,
    WalletRecovery,
    WalletRecoveryPayment,
    QrPaymentReference,
    PrepaidAccount,
    PrepaidTransaction,
  ]) {
    await model.createIndexes();
  }
  for (const claim of inspected.claims) {
    await QrPaymentReference.collection.updateOne(
      {
        tenantId: claim.tenantId,
        normalizedReference: claim.normalizedReference,
        ownerKey: claim.ownerKey,
      },
      { $setOnInsert: claim },
      { upsert: true },
    );
  }
  const checked = await inspectWalletPreparation();
  if (checked.conflicts.length)
    throw new Error("Reference verification failed; keep the wallet disabled.");
  return {
    referenceCount: checked.claims.length,
    historicalWallets: checked.historicalWallets,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const database = args
    .find((value) => value.startsWith("--database="))
    ?.slice("--database=".length);
  if (!database) throw new Error("Pass --database=<expected-database>.");
  if (
    args.some(
      (value) =>
        !["--apply", "--writers-paused"].includes(value) &&
        !value.startsWith("--database="),
    )
  )
    throw new Error("Unknown wallet preparation argument.");
  if (apply) {
    // Production preparation requires a separately reviewed operational change.
    assertNonProductionEnvironment(
      env.NODE_ENV,
      "Static QR wallet preparation --apply",
    );
    let loopback = false;
    try {
      const target = new URL(env.MONGODB_URI);
      loopback =
        target.protocol === "mongodb:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname);
    } catch {
      // Do not expose a credential-bearing multi-host URI in an Invalid URL error.
    }
    if (!loopback) {
      throw new Error(
        "CLI --apply is limited to a local development database. Remote preparation requires a separately reviewed operational change.",
      );
    }
    if (!args.includes("--writers-paused"))
      throw new Error("Pause all QR/payment writers before --apply.");
  }
  await mongoose.connect(env.MONGODB_URI, {
    autoIndex: false,
    autoCreate: false,
  });
  try {
    assertExpectedDatabaseName(database, mongoose.connection.db?.databaseName);
    if (apply) console.log(await applyWalletPreparation());
    else {
      const result = await inspectWalletPreparation();
      console.log({
        mode: "READ_ONLY",
        referenceCount: result.claims.length,
        conflicts: result.conflicts,
        historicalWallets: result.historicalWallets,
      });
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (isMainModule(import.meta.url))
  void main().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Wallet preparation failed.",
    );
    process.exitCode = 1;
  });
