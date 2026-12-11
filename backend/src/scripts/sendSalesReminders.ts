import mongoose from "mongoose";
import { connectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import {
  runSalesReminders,
  salesReminderTypes,
  type SalesReminderType
} from "../services/salesReminder.service.js";

const usage = `Usage: npm run job:sales:... -- --type=<${salesReminderTypes.join("|")}> [--month=YYYY-MM]`;

function parseArguments(args: string[]) {
  let type: SalesReminderType | null = null;
  let month: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const [flag, inlineValue] = arg.split("=", 2);
    const value = inlineValue ?? args[index + 1];
    if (inlineValue == null && value && !value.startsWith("--")) index += 1;
    if (flag === "--type" && value) {
      type = value as SalesReminderType;
    } else if (flag === "--month" && value) {
      month = value;
    } else {
      throw new Error(usage);
    }
  }
  if (!type || !salesReminderTypes.includes(type)) throw new Error(usage);
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(usage);
  return { type, month };
}

async function main() {
  if (!env.SALES_REMINDERS_ENABLED) {
    console.log("Sales reminders are disabled (SALES_REMINDERS_ENABLED=false). No notifications sent.");
    return;
  }

  const { type, month } = parseArguments(process.argv.slice(2));
  await connectDatabase();
  try {
    const result = await runSalesReminders(type, new Date(), month);
    console.log(
      `Sales reminder ${type} for ${result.month}: ${result.notified} notification(s) queued, ` +
      `${result.skipped} skipped, ${result.failures} failed.`
    );
    if (result.failures) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Sales reminder job failed.");
  process.exitCode = 1;
});
