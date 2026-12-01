import mongoose from "mongoose";
import { connectDatabase } from "../config/database.js";
import { AuditLog } from "../models/auditLog.model.js";

/**
 * Creates the compound indexes used by the admin Activity page.
 *
 * Production disables automatic index creation, so the model declarations alone
 * never reach an existing database. `createIndexes()` is used instead of
 * `syncIndexes()`: this script should add the new access paths, never drop an
 * index somebody else is relying on. Safe to run more than once.
 */
type IndexSpec = [Record<string, 1 | -1>, { name?: string }];

function declaredIndexes(): IndexSpec[] {
  return AuditLog.schema.indexes() as IndexSpec[];
}

function indexName(key: Record<string, unknown>, fallbackName?: string) {
  return fallbackName ?? Object.entries(key).map(([field, direction]) => `${field}_${String(direction)}`).join("_");
}

async function migrateAuditLogIndexes() {
  const apply = process.argv.includes("--apply");
  await connectDatabase();

  try {
    const existing = await AuditLog.collection.indexes();
    const existingNames = new Set(existing.map((index) => index.name));
    const missing = declaredIndexes().filter(([key, options]) => !existingNames.has(indexName(key, options.name)));

    console.log(`AuditLog indexes: existing=${existing.length}; missing=${missing.length}.`);
    for (const [key, options] of missing) {
      console.log(`  + ${indexName(key, options.name)} ${JSON.stringify(key)}`);
    }

    if (!apply) {
      console.log("Dry run only. Rerun with --apply to create the missing indexes.");
      return;
    }
    if (!missing.length) {
      console.log("AuditLog indexes are already in step with the model.");
      return;
    }

    await AuditLog.createIndexes();
    const after = await AuditLog.collection.indexes();
    const afterNames = new Set(after.map((index) => index.name));
    const stillMissing = declaredIndexes()
      .map(([key, options]) => indexName(key, options.name))
      .filter((name) => !afterNames.has(name));
    if (stillMissing.length) throw new Error(`Indexes were not created: ${stillMissing.join(", ")}`);
    console.log("AuditLog indexes created.");
  } finally {
    await mongoose.disconnect();
  }
}

migrateAuditLogIndexes().catch((error) => {
  console.error("Audit log index migration failed.", error);
  process.exitCode = 1;
});
