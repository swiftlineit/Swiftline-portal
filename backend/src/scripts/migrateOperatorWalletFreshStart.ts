import mongoose from "mongoose";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { tenantMigrationEnv } from "./tenantMigrationEnv.js";
import {
  applyOperatorWalletFreshStart,
  inspectOperatorWalletFreshStart,
} from "./operatorWalletFreshStart.js";
import {
  assertExpectedDatabaseName,
  assertProductionTenantAuditTarget,
  assertTenantMigrationExecutionAllowed,
  createProductionTenantMigrationAuthorization,
  isMainModule,
  parseMongoSrvCredentialUser,
  parseMongoSrvTarget,
  type ProductionTenantMigrationAuthorization,
} from "./migrationSafety.js";

const step = "operator-static-qr-wallet-fresh-start";
const valueOptions = [
  "--database",
  "--operator-tenant-id",
  "--actor-id",
  "--cluster-host",
  "--change-id",
  "--backup-ref",
  "--run-id",
  "--artifact-sha",
  "--confirm",
  "--log-file",
];
const flagOptions = ["--apply", "--writers-paused", "--confirm-test-balances"];

export async function runOperatorWalletFreshStart(
  args = process.argv.slice(2),
) {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i += 1) {
    const option = args[i]!;
    if (flagOptions.includes(option) && !flags.has(option)) {
      flags.add(option);
      continue;
    }
    const value = args[i + 1];
    if (
      !valueOptions.includes(option) ||
      values.has(option) ||
      !value?.trim() ||
      value.startsWith("--")
    )
      throw new Error(
        `Invalid or repeated operator migration option: ${option}`,
      );
    values.set(option, value.trim());
    i += 1;
  }
  const database = values.get("--database") ?? "";
  const tenantId = values.get("--operator-tenant-id") ?? "";
  if (!database || !/^[a-f\d]{24}$/i.test(tenantId))
    throw new Error("Pass --database and the exact --operator-tenant-id.");
  const apply = flags.has("--apply");
  const production = tenantMigrationEnv.nodeEnvironment === "production";
  const host = values.get("--cluster-host") ?? "";
  let auditUri = tenantMigrationEnv.applicationMongoUri;
  let writeUri = auditUri;
  let authorization: ProductionTenantMigrationAuthorization | undefined;
  let log: Awaited<ReturnType<typeof fs.open>> | undefined;
  const actor = values.get("--actor-id") ?? "";
  if (
    apply &&
    (!flags.has("--writers-paused") ||
      !flags.has("--confirm-test-balances") ||
      !/^[a-f\d]{24}$/i.test(actor) ||
      !values.get("--change-id") ||
      !values.get("--backup-ref"))
  )
    throw new Error(
      "Apply requires a valid actor, change/backup references, paused operator writers and explicit confirmation that the retired balances are test data.",
    );
  try {
    if (production) {
      auditUri = tenantMigrationEnv.auditMongoUri ?? "";
      if (!auditUri)
        throw new Error("A separate TENANT_AUDIT_MONGODB_URI is required.");
      const audited = assertProductionTenantAuditTarget({
        nodeEnvironment: "production",
        expectedDatabase: database,
        expectedClusterHost: host,
        mongoUri: auditUri,
        allowedClusterHost: tenantMigrationEnv.allowedClusterHost,
        applyRequested: false,
      });
      if (apply) {
        writeUri = tenantMigrationEnv.migrationMongoUri ?? "";
        if (
          !writeUri ||
          parseMongoSrvCredentialUser(auditUri) ===
            parseMongoSrvCredentialUser(writeUri)
        )
          throw new Error("Use distinct audit and migration database users.");
        const writer = parseMongoSrvTarget(writeUri);
        if (
          writer.database !== audited.database ||
          writer.clusterHost !== audited.clusterHost
        )
          throw new Error("Audit and writer targets do not match.");
        authorization = createProductionTenantMigrationAuthorization({
          nodeEnvironment: "production",
          ci: process.env.CI ?? process.env.GITHUB_ACTIONS,
          expectedDatabase: database,
          expectedClusterHost: host,
          mongoUri: writeUri,
          allowedClusterHost: tenantMigrationEnv.allowedClusterHost,
          apply,
          confirmation: values.get("--confirm") ?? "",
          changeId: values.get("--change-id") ?? "",
          backupReference: values.get("--backup-ref") ?? "",
          runId: values.get("--run-id") ?? "",
        });
        const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], {
          encoding: "utf8",
        }).trim();
        const sha = execFileSync("git", ["rev-parse", "HEAD"], {
          encoding: "utf8",
        }).trim();
        const artifact = values.get("--artifact-sha") ?? "";
        if (
          !/^[a-f\d]{40}$/i.test(artifact) ||
          sha.toLowerCase() !== artifact.toLowerCase() ||
          execFileSync("git", ["status", "--porcelain"], {
            encoding: "utf8",
          }).trim()
        )
          throw new Error(
            "Use a clean checkout matching the exact --artifact-sha.",
          );
        const logPath = values.get("--log-file") ?? "";
        const relative = path.relative(repo, path.resolve(logPath));
        if (
          !path.isAbsolute(logPath) ||
          !(
            relative === ".." ||
            relative.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relative)
          )
        )
          throw new Error(
            "Use an absolute, new audit log outside the repository.",
          );
        log = await fs.open(logPath, "wx", 0o600);
        await log.appendFile(
          `${JSON.stringify({ event: "STARTED", step, tenantId, database, host, sha, changeId: values.get("--change-id"), backupReference: values.get("--backup-ref"), runId: values.get("--run-id"), at: new Date().toISOString() })}\n`,
        );
        await log.sync();
      }
    } else if (apply) {
      if (
        !/^mongodb:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(
          writeUri,
        )
      )
        throw new Error(
          "Non-production CLI apply is restricted to a loopback test database.",
        );
    }
    await mongoose.connect(auditUri, {
      autoCreate: false,
      autoIndex: false,
      serverSelectionTimeoutMS: 15000,
      maxPoolSize: 2,
    });
    assertExpectedDatabaseName(database, mongoose.connection.name);
    const audit = await inspectOperatorWalletFreshStart(
      new mongoose.Types.ObjectId(tenantId),
    );
    const summary = {
      mode: "READ_ONLY_PREFLIGHT",
      database,
      tenantId,
      policy: audit.tenant.operatorPayments?.policyKey ?? null,
      accounts: audit.accounts.length,
      creditAccounts: audit.credits.length,
      creditDuesMinor: audit.credits.reduce(
        (sum, row) =>
          sum + row.unbilledCreditMinor + row.invoicedOutstandingMinor,
        0,
      ),
      advancesMinor: audit.credits.reduce(
        (sum, row) => sum + row.customerAdvanceBalanceMinor,
        0,
      ),
      blockers: audit.blockers,
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!apply) {
      if (audit.blockers.length)
        throw new Error("Read-only audit found launch blockers. Review the blocker list before applying.");
      return summary;
    }
    if (audit.blockers.length && !audit.tenant.operatorPayments)
      throw new Error("Resolve all operator launch blockers before apply.");
    assertTenantMigrationExecutionAllowed({
      nodeEnvironment: tenantMigrationEnv.nodeEnvironment,
      step,
      expectedDatabase: database,
      mongoUri: writeUri,
      authorization,
    });
    await mongoose.disconnect();
    await mongoose.connect(writeUri, {
      autoCreate: false,
      autoIndex: false,
      serverSelectionTimeoutMS: 15000,
      maxPoolSize: 2,
    });
    assertExpectedDatabaseName(database, mongoose.connection.name);
    const result = await applyOperatorWalletFreshStart({
      tenantId: new mongoose.Types.ObjectId(tenantId),
      actorId: new mongoose.Types.ObjectId(actor),
      writersPaused: true,
      testBalancesConfirmed: true,
      changeId: values.get("--change-id")!,
      backupReference: values.get("--backup-ref")!,
    });
    console.log(
      JSON.stringify(
        { mode: "APPLIED", database, tenantId, ...result },
        null,
        2,
      ),
    );
    if (log) {
      await log.appendFile(
        `${JSON.stringify({ event: "COMPLETED", tenantId, before: summary, result, at: new Date().toISOString() })}\n`,
      );
      await log.sync();
    }
    return result;
  } catch (error) {
    if (log) {
      await log.appendFile(
        `${JSON.stringify({ event: "FAILED", tenantId, errorType: error instanceof Error ? error.name : "UnknownError", at: new Date().toISOString() })}\n`,
      );
      await log.sync();
    }
    throw error;
  } finally {
    await mongoose.disconnect();
    await log?.close();
  }
}

if (isMainModule(import.meta.url))
  runOperatorWalletFreshStart().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Operator wallet launch failed.",
    );
    process.exitCode = 1;
  });
