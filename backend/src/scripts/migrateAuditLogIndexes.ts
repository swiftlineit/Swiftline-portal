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
  activityLogIndexPlans,
  findActivityLogIndexNameCollisions,
  findConflictingActivityLogIndexes,
  findMissingActivityLogIndexes
} from "./activityLogIndexMigration.js";
import type { ExistingIndexShape } from "./tenantMigrationIndexHelpers.js";

const migrationStep = "activity-log-indexes" as const;
const productionFlags = ["--cluster-host", "--change-id", "--backup-ref", "--run-id", "--artifact-sha", "--confirm", "--log-file"] as const;
const usage = "Usage: npm run audit:activity-log-indexes -- --database swiftline [--cluster-host <host>] | npm run migrate:activity-log-indexes -- --database swiftline --apply --cluster-host <host> --change-id <id> --backup-ref <ref> --run-id <id> --artifact-sha <sha> --confirm \"APPLY SWIFTLINE TENANT MIGRATION swiftline\" --log-file <absolute-path>";

type Options = { apply: boolean; database: string; values: Map<string, string> };
type Audit = {
  exists: boolean;
  records: number;
  indexes: ExistingIndexShape[];
  missing: typeof activityLogIndexPlans;
  conflicts: ReturnType<typeof findConflictingActivityLogIndexes>;
  nameCollisions: ReturnType<typeof findActivityLogIndexNameCollisions>;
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

async function inspect(): Promise<Audit> {
  const db = mongoose.connection.db;
  if (!db) throw new Error("No MongoDB database is connected.");
  const collectionInfo = await db.listCollections({ name: "auditlogs" }, { nameOnly: false }).next();
  if (collectionInfo && collectionInfo.type !== "collection") throw new Error("auditlogs exists but is not a MongoDB collection.");
  const exists = Boolean(collectionInfo);
  const collection = db.collection("auditlogs");
  const indexes = exists ? await collection.listIndexes().toArray() as ExistingIndexShape[] : [];
  const records = exists ? await collection.countDocuments({}, { maxTimeMS: 30_000 }) : 0;
  return {
    exists,
    records,
    indexes,
    missing: findMissingActivityLogIndexes(indexes),
    conflicts: findConflictingActivityLogIndexes(indexes),
    nameCollisions: findActivityLogIndexNameCollisions(indexes)
  };
}

function report(audit: Audit, database: string) {
  console.log(`Activity log index audit for ${database}:`);
  console.log(`  auditlogs exists=${audit.exists}; records=${audit.records}`);
  console.log(`  missing indexes: ${audit.missing.map((plan) => plan.options.name).join(", ") || "none"}`);
  console.log(`  conflicting indexes: ${audit.conflicts.map(({ index }) => index.name ?? "unnamed").join(", ") || "none"}`);
}

function assertSafeToApply(audit: Audit) {
  if (audit.conflicts.length || audit.nameCollisions.length) {
    throw new Error("Preflight found conflicting Activity indexes. No index was changed.");
  }
}

async function applyIndexes() {
  const before = await inspect();
  assertSafeToApply(before);
  const db = mongoose.connection.db;
  if (!db) throw new Error("No MongoDB database is connected.");
  if (!before.exists) await db.createCollection("auditlogs");
  const collection = db.collection("auditlogs");
  const currentIndexes = await collection.listIndexes().toArray() as ExistingIndexShape[];
  for (const plan of findMissingActivityLogIndexes(currentIndexes)) {
    await collection.createIndex(plan.key, {
      ...(plan.options.name ? { name: plan.options.name } : {}),
      ...(plan.options.unique === true ? { unique: true } : {}),
      ...(plan.options.partialFilterExpression ? { partialFilterExpression: plan.options.partialFilterExpression } : {})
    });
  }
  const after = await inspect();
  assertSafeToApply(after);
  if (after.missing.length) throw new Error(`Post-migration verification failed; missing indexes: ${after.missing.map(({ options }) => options.name).join(", ")}.`);
  return { before, after };
}

export async function migrateAuditLogIndexes(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  const production = tenantMigrationEnv.nodeEnvironment === "production";
  let auditUri = tenantMigrationEnv.applicationMongoUri;
  let migrationUri = auditUri;
  let authorization: ProductionTenantMigrationAuthorization | undefined;
  let auditLog: fs.FileHandle | undefined;
  let release: { repository: string; sha: string } | undefined;
  try {
    if (production) {
      if ([process.env.CI, process.env.GITHUB_ACTIONS].some(isEnvironmentFlagEnabled)) throw new Error("Production index migrations cannot run from CI/CD.");
      const host = options.values.get("--cluster-host");
      auditUri = tenantMigrationEnv.auditMongoUri ?? "";
      if (!host || !auditUri) throw new Error("--cluster-host and TENANT_AUDIT_MONGODB_URI are required in production.");
      const auditTarget = assertProductionTenantAuditTarget({
        nodeEnvironment: tenantMigrationEnv.nodeEnvironment,
        expectedDatabase: options.database,
        expectedClusterHost: host,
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
          expectedClusterHost: host,
          mongoUri: migrationUri,
          allowedClusterHost: tenantMigrationEnv.allowedClusterHost,
          apply: true,
          confirmation: options.values.get("--confirm")!,
          changeId: options.values.get("--change-id")!,
          backupReference: options.values.get("--backup-ref")!,
          runId: options.values.get("--run-id")!
        });
        release = verifyRelease(options.values.get("--artifact-sha")!);
        auditLog = await openAuditLog(options.values.get("--log-file")!, release.repository);
      }
    } else if (!auditUri) {
      throw new Error("MONGODB_URI is required outside production.");
    }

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
        event: "activity-log-index-preflight-passed",
        database: options.database,
        changeId: options.values.get("--change-id"),
        runId: options.values.get("--run-id"),
        artifactSha: release?.sha,
        indexesToCreate: preflight.missing.map((plan) => plan.options.name)
      })}\n`);
      await auditLog.sync();
    }
    const result = await applyIndexes();
    report(result.after, options.database);
    if (auditLog) {
      await auditLog.appendFile(`${JSON.stringify({
        at: new Date().toISOString(),
        event: "activity-log-indexes-applied",
        database: options.database,
        changeId: options.values.get("--change-id"),
        runId: options.values.get("--run-id"),
        artifactSha: release?.sha,
        recordsPreserved: result.after.records
      })}\n`);
      await auditLog.sync();
    }
    console.log("Activity log indexes are ready. Audit records were preserved.");
  } finally {
    await mongoose.disconnect().catch(() => undefined);
    await auditLog?.close();
  }
}

if (isMainModule(import.meta.url)) migrateAuditLogIndexes().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Activity log index migration failed.");
  process.exitCode = 1;
});
