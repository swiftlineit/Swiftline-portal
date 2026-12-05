import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import mongoose from "mongoose";
import { tenantMigrationEnv } from "./tenantMigrationEnv.js";
import {
  assertExpectedDatabaseName,
  assertProductionTenantAuditTarget,
  assertTenantMigrationExecutionAllowed,
  createProductionTenantMigrationAuthorization,
  isEnvironmentFlagEnabled,
  isMainModule,
  parseMongoSrvCredentialUser,
  parseMongoSrvTarget,
  type ProductionTenantMigrationAuthorization
} from "./migrationSafety.js";
import {
  duplicateUniqueIndexPipeline,
  findConflictingOfflinePaymentIndexes,
  findMissingOfflinePaymentIndexes,
  findOfflinePaymentIndexNameCollisions,
  isLegacyQrAttemptIndex,
  offlinePaymentIndexPlans
} from "./offlinePaymentIndexMigration.js";
import type { ExistingIndexShape, PlannedIndexShape } from "./tenantMigrationIndexHelpers.js";

const migrationStep = "offline-payment-indexes" as const;
const productionFlags = ["--cluster-host", "--change-id", "--backup-ref", "--run-id", "--artifact-sha", "--confirm", "--log-file"] as const;
const usage = "Usage: npm run audit:offline-payment-indexes -- --database swiftline [--cluster-host <host>] | npm run migrate:offline-payment-indexes -- --database swiftline --apply --cluster-host <host> --change-id <id> --backup-ref <ref> --run-id <id> --artifact-sha <sha> --confirm \"APPLY SWIFTLINE TENANT MIGRATION swiftline\" --log-file <absolute-path>";

type Options = {
  apply: boolean;
  database: string;
  values: Map<string, string>;
};

type CollectionAudit = {
  collection: string;
  exists: boolean;
  records: number;
  indexes: ExistingIndexShape[];
  missing: PlannedIndexShape[];
  conflicts: Array<{ plan: PlannedIndexShape; index: ExistingIndexShape }>;
  nameCollisions: Array<{ plan: PlannedIndexShape; index: ExistingIndexShape }>;
  duplicateIndexes: string[];
  qrRowsMissingRequiredFields: number;
};

function parseArguments(args: string[]): Options {
  const values = new Map<string, string>();
  let apply = false;
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]!;
    if (flag === "--apply") {
      if (apply) throw new Error(usage);
      apply = true;
      continue;
    }
    if (!["--database", ...productionFlags].includes(flag)) throw new Error(usage);
    const value = args[index + 1];
    if (!value || value.startsWith("--") || values.has(flag)) throw new Error(usage);
    values.set(flag, value.trim());
    index += 1;
  }
  const database = values.get("--database");
  if (!database) throw new Error(usage);
  return { apply, database, values };
}

function insideDirectory(parent: string, candidate: string) {
  const relative = path.relative(parent, candidate);
  return relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function verifyRelease(expectedSha: string) {
  const repository = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim();
  const changes = execFileSync("git", ["status", "--porcelain"], { cwd: repository, encoding: "utf8" });
  if (!/^[a-f\d]{7,40}$/i.test(expectedSha) || !head.toLowerCase().startsWith(expectedSha.toLowerCase()) || changes.trim()) {
    throw new Error("Production apply requires the matching release commit in a clean Git checkout.");
  }
  return { repository, sha: head };
}

async function openAuditLog(filePath: string, repository: string) {
  if (!path.isAbsolute(filePath)) throw new Error("--log-file must be an absolute path outside the repository.");
  const absolutePath = path.resolve(filePath);
  if (insideDirectory(repository, absolutePath)) throw new Error("Production migration logs must be outside the release checkout.");
  return fs.open(absolutePath, "wx", 0o600);
}

function plansByCollection() {
  const result = new Map<string, typeof offlinePaymentIndexPlans>();
  for (const plan of offlinePaymentIndexPlans) {
    const plans = result.get(plan.collection) ?? [];
    plans.push(plan);
    result.set(plan.collection, plans);
  }
  return result;
}

async function inspect(): Promise<CollectionAudit[]> {
  const db = mongoose.connection.db;
  if (!db) throw new Error("No MongoDB database is connected.");
  const collections = await db.listCollections({}, { nameOnly: false }).toArray();
  const collectionByName = new Map(collections.map((entry) => [entry.name, entry]));
  const audits: CollectionAudit[] = [];

  for (const [collectionName, plans] of plansByCollection()) {
    const collectionInfo = collectionByName.get(collectionName);
    if (collectionInfo && collectionInfo.type !== "collection") {
      throw new Error(`${collectionName} exists but is not a MongoDB collection.`);
    }
    const exists = Boolean(collectionInfo);
    const collection = db.collection(collectionName);
    const indexes = exists ? await collection.listIndexes().toArray() as ExistingIndexShape[] : [];
    const records = exists ? await collection.countDocuments({}, { maxTimeMS: 30_000 }) : 0;
    const missing = findMissingOfflinePaymentIndexes(indexes, plans);
    const conflicts = findConflictingOfflinePaymentIndexes(indexes, plans);
    const nameCollisions = findOfflinePaymentIndexNameCollisions(indexes, plans);
    const duplicateIndexes: string[] = [];
    if (exists) {
      for (const plan of plans.filter((item) => item.options.unique === true)) {
        const duplicates = await collection.aggregate(duplicateUniqueIndexPipeline(plan), {
          maxTimeMS: 30_000,
          allowDiskUse: false
        }).toArray();
        if (duplicates.length) duplicateIndexes.push(plan.options.name ?? "unnamed");
      }
    }
    const qrRowsMissingRequiredFields = collectionName === "shipmentqrpayments" && exists
      ? await collection.countDocuments({
          $or: [
            { paymentPurpose: { $exists: false } },
            { paymentPurpose: null },
            { targetKey: { $exists: false } },
            { targetKey: null },
            { targetKey: "" },
            { normalizedReference: { $exists: false } },
            { normalizedReference: "" },
            { idempotencyKey: { $exists: false } },
            { idempotencyKey: "" },
            { attemptNumber: { $exists: false } }
          ]
        }, { maxTimeMS: 30_000 })
      : 0;

    audits.push({
      collection: collectionName,
      exists,
      records,
      indexes,
      missing,
      conflicts,
      nameCollisions,
      duplicateIndexes,
      qrRowsMissingRequiredFields
    });
  }
  return audits;
}

function report(audits: CollectionAudit[], database: string) {
  console.log(`Offline payment index audit for ${database}:`);
  for (const audit of audits) {
    console.log(`  ${audit.collection}: exists=${audit.exists}; records=${audit.records}`);
    console.log(`    missing indexes: ${audit.missing.map((plan) => plan.options.name).join(", ") || "none"}`);
    console.log(`    duplicate unique-index keys: ${audit.duplicateIndexes.join(", ") || "none"}`);
    if (audit.collection === "shipmentqrpayments") {
      console.log(`    rows missing required payment keys: ${audit.qrRowsMissingRequiredFields}`);
    }
  }
}

function assertSafeToApply(audits: CollectionAudit[]) {
  const conflicts = audits.flatMap((audit) => audit.conflicts);
  const nameCollisions = audits.flatMap((audit) => audit.nameCollisions);
  const duplicateIndexes = audits.flatMap((audit) => audit.duplicateIndexes.map((name) => `${audit.collection}.${name}`));
  const incompleteQrRows = audits.find((audit) => audit.collection === "shipmentqrpayments")?.qrRowsMissingRequiredFields ?? 0;
  if (conflicts.length || nameCollisions.length || duplicateIndexes.length || incompleteQrRows) {
    throw new Error([
      conflicts.length ? "Conflicting indexes were found." : "",
      nameCollisions.length ? "Unexpected index-name collisions were found." : "",
      duplicateIndexes.length ? `Duplicate keys prevent unique indexes: ${duplicateIndexes.join(", ")}.` : "",
      incompleteQrRows ? `${incompleteQrRows} QR payment row(s) lack required target/idempotency fields; repair them before applying indexes.` : ""
    ].filter(Boolean).join(" "));
  }
}

async function applyIndexes() {
  const before = await inspect();
  assertSafeToApply(before);
  const db = mongoose.connection.db;
  if (!db) throw new Error("No MongoDB database is connected.");

  for (const audit of before) {
    if (!audit.exists) await db.createCollection(audit.collection);
    const collection = db.collection(audit.collection);
    const currentIndexes = await collection.listIndexes().toArray() as ExistingIndexShape[];
    const plans = plansByCollection().get(audit.collection) ?? [];
    const missing = findMissingOfflinePaymentIndexes(currentIndexes, plans);
    for (const plan of missing) {
      await collection.createIndex(plan.key, {
        ...(plan.options.name ? { name: plan.options.name } : {}),
        ...(plan.options.unique === true ? { unique: true } : {}),
        ...(plan.options.partialFilterExpression ? { partialFilterExpression: plan.options.partialFilterExpression } : {})
      });
    }
  }

  const postCreate = await inspect();
  assertSafeToApply(postCreate);
  const qr = db.collection("shipmentqrpayments");
  const qrIndexes = await qr.listIndexes().toArray();
  const legacyToDrop = qrIndexes.filter(isLegacyQrAttemptIndex).map((index) => index.name).filter(Boolean);
  for (const name of legacyToDrop) await qr.dropIndex(String(name));

  const after = await inspect();
  assertSafeToApply(after);
  const missing = after.flatMap((audit) => audit.missing.map((plan) => `${audit.collection}.${plan.options.name}`));
  if (missing.length) throw new Error(`Post-migration verification failed; missing indexes: ${missing.join(", ")}.`);
  return { before, after, dropped: legacyToDrop.map(String) };
}

export async function migrateOfflinePaymentIndexes(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  const production = tenantMigrationEnv.nodeEnvironment === "production";
  let auditUri = tenantMigrationEnv.applicationMongoUri;
  let migrationUri = auditUri;
  let authorization: ProductionTenantMigrationAuthorization | undefined;
  let auditLog: fs.FileHandle | undefined;
  let release: { repository: string; sha: string } | undefined;
  let changeId: string | undefined;
  let runId: string | undefined;

  try {
    if (production) {
      if ([process.env.CI, process.env.GITHUB_ACTIONS].some(isEnvironmentFlagEnabled)) {
        throw new Error("Production index migrations cannot run from CI/CD.");
      }
      const clusterHost = options.values.get("--cluster-host");
      auditUri = tenantMigrationEnv.auditMongoUri ?? "";
      if (!clusterHost || !auditUri) throw new Error("--cluster-host and TENANT_AUDIT_MONGODB_URI are required in production.");
      const auditTarget = assertProductionTenantAuditTarget({
        nodeEnvironment: tenantMigrationEnv.nodeEnvironment,
        expectedDatabase: options.database,
        expectedClusterHost: clusterHost,
        mongoUri: auditUri,
        allowedClusterHost: tenantMigrationEnv.allowedClusterHost,
        applyRequested: false
      });

      if (options.apply) {
        const missing = productionFlags.filter((flag) => !options.values.get(flag));
        if (missing.length) throw new Error(`Production apply requires ${missing.join(", ")}.`);
        migrationUri = tenantMigrationEnv.migrationMongoUri ?? "";
        if (!migrationUri) throw new Error("TENANT_MIGRATION_MONGODB_URI is required for production apply.");
        if (parseMongoSrvCredentialUser(auditUri) === parseMongoSrvCredentialUser(migrationUri)) {
          throw new Error("Audit and migration must use separate MongoDB users.");
        }
        const migrationTarget = parseMongoSrvTarget(migrationUri);
        if (migrationTarget.database !== auditTarget.database || migrationTarget.clusterHost !== auditTarget.clusterHost) {
          throw new Error("Migration credentials do not match the audited database and cluster.");
        }
        authorization = createProductionTenantMigrationAuthorization({
          nodeEnvironment: tenantMigrationEnv.nodeEnvironment,
          ci: process.env.CI ?? process.env.GITHUB_ACTIONS,
          expectedDatabase: options.database,
          expectedClusterHost: clusterHost,
          mongoUri: migrationUri,
          allowedClusterHost: tenantMigrationEnv.allowedClusterHost,
          apply: true,
          confirmation: options.values.get("--confirm")!,
          changeId: options.values.get("--change-id")!,
          backupReference: options.values.get("--backup-ref")!,
          runId: options.values.get("--run-id")!
        });
        release = verifyRelease(options.values.get("--artifact-sha")!);
        changeId = options.values.get("--change-id");
        runId = options.values.get("--run-id");
        auditLog = await openAuditLog(options.values.get("--log-file")!, release.repository);
      }
    } else {
      if (!auditUri) throw new Error("MONGODB_URI is required outside production.");
      if (options.apply && !auditUri) throw new Error("MONGODB_URI is required.");
    }

    if (!auditUri) throw new Error("A MongoDB URI is required.");
    await mongoose.connect(auditUri, { family: 4, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 15_000 });
    assertExpectedDatabaseName(options.database, mongoose.connection.db?.databaseName);
    const preflight = await inspect();
    report(preflight, options.database);
    assertSafeToApply(preflight);
    if (!options.apply) {
      console.log("Read-only audit complete. No records or indexes were changed.");
      return;
    }

    assertTenantMigrationExecutionAllowed({
      nodeEnvironment: tenantMigrationEnv.nodeEnvironment,
      step: migrationStep,
      expectedDatabase: options.database,
      mongoUri: migrationUri,
      authorization
    });

    if (production) {
      await mongoose.disconnect();
      await mongoose.connect(migrationUri, { family: 4, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 15_000 });
      assertExpectedDatabaseName(options.database, mongoose.connection.db?.databaseName);
      const migrationPreflight = await inspect();
      report(migrationPreflight, options.database);
      assertSafeToApply(migrationPreflight);
    }

    if (auditLog) {
      await auditLog.appendFile(`${JSON.stringify({
        at: new Date().toISOString(),
        event: "offline-payment-index-preflight-passed",
        database: options.database,
        changeId,
        runId,
        artifactSha: release?.sha,
        indexesToCreate: preflight.flatMap((audit) => audit.missing.map((plan) => `${audit.collection}.${plan.options.name}`))
      })}\n`);
      await auditLog.sync();
    }

    const result = await applyIndexes();
    report(result.after, options.database);
    if (auditLog) {
      await auditLog.appendFile(`${JSON.stringify({
        at: new Date().toISOString(),
        event: "offline-payment-indexes-applied",
        database: options.database,
        changeId,
        runId,
        artifactSha: release?.sha,
        indexesReplaced: result.dropped
      })}\n`);
      await auditLog.sync();
    }
    console.log("Offline payment and Branch QR indexes are ready. No records were modified.");
  } finally {
    await mongoose.disconnect().catch(() => undefined);
    await auditLog?.close();
  }
}

if (isMainModule(import.meta.url)) {
  migrateOfflinePaymentIndexes().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Offline payment index migration failed.");
    process.exitCode = 1;
  });
}
