import mongoose from "mongoose";
import type { PortalNotificationType } from "../models/portalNotification.model.js";
import { SalesEntry } from "../models/salesEntry.model.js";
import { SalesEntryCorrection } from "../models/salesEntryCorrection.model.js";
import { SalesTarget } from "../models/salesTarget.model.js";
import { User, internalRoleValues } from "../models/user.model.js";
import { calculateSalesMetrics, latestCorrectionsByEntry } from "./salesControl.service.js";
import { formatIstDate } from "../utils/indiaDateTime.js";
import { notifyActiveAdmins, notifyPortalUsers } from "./portalNotification.service.js";

export const salesReminderTypes = [
  "monthly-progress",
  "daily-shipment",
  "remaining-target",
  "management-summary",
  "month-end-report"
] as const;

export type SalesReminderType = (typeof salesReminderTypes)[number];

type Status = "ok" | "failed";

interface ReminderResult {
  type: SalesReminderType;
  month: string;
  notified: number;
  skipped: number;
  failures: number;
}

interface LeanUser {
  _id: mongoose.Types.ObjectId;
  name?: string;
  firstName?: string;
  lastName?: string;
  email: string;
  role: string;
  userStatus: string;
}

interface LeanTarget {
  employeeId: mongoose.Types.ObjectId;
  targetBoxes: number;
  marginPerBoxMinor: number;
}

interface LeanEntry {
  _id: mongoose.Types.ObjectId;
  employeeId: mongoose.Types.ObjectId;
  boxes: number;
  paymentMinor: number;
  businessDate: string;
}

interface LeanCorrection {
  _id: mongoose.Types.ObjectId;
  entryId: mongoose.Types.ObjectId;
  correctedBoxes: number;
  correctedPaymentMinor: number;
  correctedAt: Date;
}

interface EmployeeProgress {
  user: LeanUser;
  target: LeanTarget;
  boxes: number;
  paymentMinor: number;
  todayBoxes: number;
  todayPaymentMinor: number;
  achievementPercent: number | null;
  remainingBoxes: number | null;
  estimatedContributionMinor: number;
}

function employeeName(user: LeanUser) {
  return [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.name?.trim() || user.email;
}

function money(minor: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  }).format(minor / 100);
}

function monthFromDate(date: Date) {
  return formatIstDate(date).slice(0, 7);
}

function previousMonth(date: Date) {
  const [year, month] = monthFromDate(date).split("-").map(Number);
  const previous = new Date(Date.UTC(year!, month! - 2, 1));
  return previous.toISOString().slice(0, 7);
}

function clampMessage(message: string) {
  return message.length <= 500 ? message : `${message.slice(0, 497)}...`;
}

async function loadProgress(month: string): Promise<{
  progress: EmployeeProgress[];
  activeStaff: LeanUser[];
  activeTargetIds: Set<string>;
  monthEntries: LeanEntry[];
}> {
  const [targets, entries, activeStaff] = await Promise.all([
    SalesTarget.find({ month }).lean<LeanTarget[]>().exec(),
    SalesEntry.find({ month }).lean<LeanEntry[]>().exec(),
    User.find({ role: { $in: internalRoleValues }, userStatus: "active" })
      .select("_id name firstName lastName email role userStatus")
      .lean<LeanUser[]>()
      .exec()
  ]);

  const entryIds = entries.map((entry) => entry._id);
  const corrections = entryIds.length
    ? await SalesEntryCorrection.find({ entryId: { $in: entryIds } })
        .lean<LeanCorrection[]>()
        .exec()
    : [];
  const latest = latestCorrectionsByEntry(corrections);
  const employeeIds = [...new Set(targets.map((target) => String(target.employeeId)))];
  const users = employeeIds.length
    ? await User.find({ _id: { $in: employeeIds }, role: { $in: internalRoleValues } })
        .select("_id name firstName lastName email role userStatus")
        .lean<LeanUser[]>()
        .exec()
    : [];
  const userById = new Map(users.map((user) => [String(user._id), user]));
  const targetByEmployee = new Map(targets.map((target) => [String(target.employeeId), target]));
  const totals = new Map<string, { boxes: number; paymentMinor: number; todayBoxes: number; todayPaymentMinor: number }>();
  const today = formatIstDate(new Date());

  for (const entry of entries) {
    const correction = latest.get(String(entry._id));
    const boxes = correction?.correctedBoxes ?? entry.boxes;
    const paymentMinor = correction?.correctedPaymentMinor ?? entry.paymentMinor;
    const employeeId = String(entry.employeeId);
    const current = totals.get(employeeId) ?? { boxes: 0, paymentMinor: 0, todayBoxes: 0, todayPaymentMinor: 0 };
    current.boxes += boxes;
    current.paymentMinor += paymentMinor;
    if (entry.businessDate === today) {
      current.todayBoxes += boxes;
      current.todayPaymentMinor += paymentMinor;
    }
    totals.set(employeeId, current);
  }

  const activeTargetIds = new Set(targets.map((target) => String(target.employeeId)));
  const progress = employeeIds.flatMap((employeeId) => {
    const user = userById.get(employeeId);
    const target = targetByEmployee.get(employeeId);
    if (!user || !target) return [];
    const aggregate = totals.get(employeeId) ?? { boxes: 0, paymentMinor: 0, todayBoxes: 0, todayPaymentMinor: 0 };
    const metrics = calculateSalesMetrics(aggregate.boxes, aggregate.paymentMinor, {
      targetBoxes: target.targetBoxes,
      marginPerBoxMinor: target.marginPerBoxMinor
    });
    return [{
      user,
      target,
      boxes: aggregate.boxes,
      paymentMinor: aggregate.paymentMinor,
      todayBoxes: aggregate.todayBoxes,
      todayPaymentMinor: aggregate.todayPaymentMinor,
      achievementPercent: metrics.achievementPercent,
      remainingBoxes: metrics.remainingBoxes,
      estimatedContributionMinor: metrics.estimatedContributionMinor ?? 0
    }];
  });

  return { progress, activeStaff, activeTargetIds, monthEntries: entries };
}

async function sendEmployeeReminder(
  type: PortalNotificationType,
  progress: EmployeeProgress,
  month: string,
  idempotencyKey: string,
  title: string,
  message: string,
  metadata: Record<string, unknown>
): Promise<Status> {
  try {
    await notifyPortalUsers([progress.user._id], {
      type,
      title,
      message: clampMessage(message),
      href: "/dashboard/sales-control",
      idempotencyKey,
      metadata: { month, ...metadata }
    });
    return "ok";
  } catch (error) {
    console.error(`Sales reminder failed for ${employeeName(progress.user)}.`, error);
    return "failed";
  }
}

/**
 * One scheduled pass. Each notification type is idempotent per employee and
 * period/day, so rerunning a failed cron tick cannot spam anyone.
 */
export async function runSalesReminders(
  type: SalesReminderType,
  now = new Date(),
  requestedMonth?: string
): Promise<ReminderResult> {
  const month = requestedMonth ?? (type === "month-end-report" ? previousMonth(now) : monthFromDate(now));
  const today = formatIstDate(now);
  const { progress, activeStaff, activeTargetIds } = await loadProgress(month);
  let notified = 0;
  let skipped = 0;
  let failures = 0;

  if (type === "management-summary") {
    const boxes = progress.reduce((sum, row) => sum + row.boxes, 0);
    const paymentMinor = progress.reduce((sum, row) => sum + row.paymentMinor, 0);
    const todayBoxes = progress.reduce((sum, row) => sum + row.todayBoxes, 0);
    const todayPaymentMinor = progress.reduce((sum, row) => sum + row.todayPaymentMinor, 0);
    const targetBoxes = progress.reduce((sum, row) => sum + row.target.targetBoxes, 0);
    const unassigned = activeStaff.filter((staff) => !activeTargetIds.has(String(staff._id))).length;
    const belowHalf = progress.filter((row) => (row.achievementPercent ?? 0) < 50).length;
    const estimatedContributionMinor = progress.reduce((sum, row) => sum + row.estimatedContributionMinor, 0);
    try {
      await notifyActiveAdmins({
        type: "SALES_MANAGEMENT_SUMMARY",
        title: `Sales control summary- ${month}`,
        message: clampMessage(
          `${boxes} of ${targetBoxes} boxes received (${targetBoxes ? Math.round((boxes / targetBoxes) * 10000) / 100 : 0}%). ` +
          `Today: ${todayBoxes} box(es), ${money(todayPaymentMinor)}. Payments this month: ${money(paymentMinor)}. ` +
          `Estimated contribution: ${money(estimatedContributionMinor)}. ${belowHalf} employee(s) below 50%; ${unassigned} active staff without a target.`
        ),
        href: "/dashboard/sales-control/admin",
        idempotencyKey: `sales-management:${today}`,
        metadata: {
          month,
          boxes,
          targetBoxes,
          paymentMinor,
          todayBoxes,
          todayPaymentMinor,
          estimatedContributionMinor,
          belowHalf,
          unassigned
        }
      });
      notified = 1;
    } catch (error) {
      failures += 1;
      console.error("Sales management summary failed.", error);
    }
    return { type, month, notified, skipped, failures };
  }

  if (type === "month-end-report") {
    const boxes = progress.reduce((sum, row) => sum + row.boxes, 0);
    const paymentMinor = progress.reduce((sum, row) => sum + row.paymentMinor, 0);
    const targetBoxes = progress.reduce((sum, row) => sum + row.target.targetBoxes, 0);
    const estimatedContributionMinor = progress.reduce((sum, row) => sum + row.estimatedContributionMinor, 0);
    const top = [...progress].sort((left, right) => right.boxes - left.boxes)[0] ?? null;
    try {
      await notifyActiveAdmins({
        type: "SALES_MONTH_END_REPORT",
        title: `Month-end sales report- ${month}`,
        message: clampMessage(
          `${boxes} of ${targetBoxes} boxes received (${targetBoxes ? Math.round((boxes / targetBoxes) * 10000) / 100 : 0}%). ` +
          `Payments: ${money(paymentMinor)}. Estimated contribution: ${money(estimatedContributionMinor)}. ` +
          `Top performer: ${top ? `${employeeName(top.user)} with ${top.boxes} box(es)` : "no assigned targets"}.`
        ),
        href: "/dashboard/sales-control/admin",
        idempotencyKey: `sales-month-end:${month}`,
        metadata: {
          month,
          boxes,
          targetBoxes,
          paymentMinor,
          estimatedContributionMinor,
          topPerformer: top ? employeeName(top.user) : null
        }
      });
      notified = 1;
    } catch (error) {
      failures += 1;
      console.error("Sales month-end report failed.", error);
    }
    return { type, month, notified, skipped, failures };
  }

  for (const row of progress) {
    const name = employeeName(row.user);
    if (type === "monthly-progress") {
      const status = await sendEmployeeReminder(
        "SALES_MONTHLY_PROGRESS",
        row,
        month,
        `sales-monthly-progress:${month}:${String(row.user._id)}:${today}`,
        `Monthly sales progress update`,
        `Hello ${name}, you have received ${row.boxes} of ${row.target.targetBoxes} boxes this month (${row.achievementPercent ?? 0}%). ` +
        `Payments recorded: ${money(row.paymentMinor)}. Estimated contribution: ${money(row.estimatedContributionMinor)}.`,
        { boxes: row.boxes, targetBoxes: row.target.targetBoxes, achievementPercent: row.achievementPercent }
      );
      if (status === "ok") notified += 1;
      else failures += 1;
    } else if (type === "daily-shipment") {
      const status = await sendEmployeeReminder(
        "SALES_DAILY_UPDATE",
        row,
        month,
        `sales-daily:${today}:${String(row.user._id)}`,
        `Daily sales update`,
        `Hello ${name}, today you have recorded ${row.todayBoxes} box(es) and ${money(row.todayPaymentMinor)} in payments. ` +
        `Month to date: ${row.boxes} of ${row.target.targetBoxes} boxes.`,
        { todayBoxes: row.todayBoxes, todayPaymentMinor: row.todayPaymentMinor, boxes: row.boxes }
      );
      if (status === "ok") notified += 1;
      else failures += 1;
    } else if (type === "remaining-target") {
      if ((row.remainingBoxes ?? 0) <= 0) {
        skipped += 1;
        continue;
      }
      const status = await sendEmployeeReminder(
        "SALES_REMAINING_TARGET",
        row,
        month,
        `sales-remaining:${today}:${String(row.user._id)}`,
        `Target reminder`,
        `Hello ${name}, ${row.remainingBoxes} box(es) remain to reach your ${row.target.targetBoxes}-box target this month. ` +
        `You have received ${row.boxes} so far (${row.achievementPercent ?? 0}%).`,
        { remainingBoxes: row.remainingBoxes, boxes: row.boxes, targetBoxes: row.target.targetBoxes }
      );
      if (status === "ok") notified += 1;
      else failures += 1;
    }
  }

  return { type, month, notified, skipped, failures };
}
