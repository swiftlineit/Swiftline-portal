import mongoose from "mongoose";
import { env } from "../config/env.js";
import { StaffEmailVerification, staffEmailVerificationIndexesReady } from "../models/staffEmailVerification.model.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) throw new Error("Only --apply is accepted.");
  const apply = args.includes("--apply");
  await mongoose.connect(env.MONGODB_URI, { family: 4, autoIndex: false, autoCreate: false });
  try {
    if (apply) {
      // Additive and rerunnable: only this verification collection receives
      // indexes. Failed unique-index creation leaves OTP disabled.
      await StaffEmailVerification.createCollection();
      await StaffEmailVerification.createIndexes();
    }
    const ready = await staffEmailVerificationIndexesReady();
    console.log(JSON.stringify({ mode: apply ? "APPLY" : "DRY_RUN", collection: StaffEmailVerification.collection.name, indexesReady: ready }));
    if (!ready) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Staff email verification index setup failed.", error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
