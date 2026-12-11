import mongoose from "mongoose";
import { connectDatabase } from "../config/database.js";
import { SalesEntry } from "../models/salesEntry.model.js";
import { SalesEntryCorrection } from "../models/salesEntryCorrection.model.js";
import { SalesTarget } from "../models/salesTarget.model.js";

const models = [SalesTarget, SalesEntry, SalesEntryCorrection];

type ExpectedIndex = [
  Record<string, 1 | -1>,
  { name?: string; unique?: boolean }
];

interface ExistingIndex {
  name?: string;
  key?: Record<string, 1 | -1>;
  unique?: boolean;
}

function indexKey(value: Record<string, 1 | -1>) {
  return JSON.stringify(Object.entries(value));
}

function hasExpectedIndex(existing: ExistingIndex[], [fields, options]: ExpectedIndex) {
  const key = indexKey(fields);
  return existing.some((index) =>
    (options.name && index.name === options.name) ||
    (!options.name && index.key && indexKey(index.key) === key)
  );
}

async function auditIndexes() {
  const db = mongoose.connection.db;
  if (!db) throw new Error("No database connection.");
  const findings: string[] = [];
  let missingCount = 0;

  for (const model of models) {
    const exists = await db
      .listCollections({ name: model.collection.collectionName }, { nameOnly: true })
      .hasNext();
    const existing = exists ? await model.collection.listIndexes().toArray() : [];
    const expected = model.schema.indexes() as ExpectedIndex[];
    const missing = expected.filter((index) => !hasExpectedIndex(existing, index));
    missingCount += missing.length;
    console.log(
      `${model.collection.name}: ${exists ? "exists" : "new collection"}; ` +
      `missing: ${missing.map(([fields, options]) => options.name ?? indexKey(fields)).join(", ") || "none"}`
    );
    if (exists && await model.collection.countDocuments({ tenantId: { $exists: false } })) {
      findings.push(`${model.collection.name}: records without tenant ownership exist`);
    }
  }

  return { findings, missingCount };
}

async function main() {
  const apply = process.argv.includes("--apply");
  await connectDatabase();
  try {
    const audit = await auditIndexes();
    if (audit.findings.length) {
      throw new Error(`Sales control index audit blocked apply: ${audit.findings.join("; ")}`);
    }
    if (!apply) {
      console.log("Read-only audit complete. Re-run with --apply to create the missing sales control indexes.");
      return;
    }

    for (const model of models) await model.createIndexes();
    const final = await auditIndexes();
    if (final.findings.length || final.missingCount) {
      throw new Error(
        `Sales control index verification failed: ` +
        `${final.findings.join("; ") || `${final.missingCount} index(es) missing`}`
      );
    }
    console.log("Sales control indexes are ready.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Sales control index migration failed.");
  process.exitCode = 1;
});
