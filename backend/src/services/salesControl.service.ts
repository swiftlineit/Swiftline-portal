import { formatIstDate } from "../utils/indiaDateTime.js";

export const SALES_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const SALES_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface SalesTargetSnapshot {
  targetBoxes: number;
  marginPerBoxMinor: number;
}

export interface SalesMetrics {
  targetBoxes: number | null;
  marginPerBoxMinor: number | null;
  boxesReceived: number;
  paymentReceivedMinor: number;
  achievementPercent: number | null;
  remainingBoxes: number | null;
  contributionTargetMinor: number | null;
  estimatedContributionMinor: number | null;
  recordedMarginMinor: number | null;
  marginVarianceMinor: number | null;
  recordedMarginEntriesCount: number;
  missingMarginEntriesCount: number;
}

export interface RecordedMarginSnapshot {
  recordedMarginMinor?: number | null;
  recordedMarginEntriesCount?: number;
  missingMarginEntriesCount?: number;
}

export interface SalesCorrectionTimelineItem {
  entryId: unknown;
  correctedAt: Date | string;
}

export interface SalesCsvRow {
  employeeName: string;
  employeeEmail: string;
  businessDate: string;
  recordedAt: Date | string;
  clientName: string;
  boxes: number;
  paymentMinor: number;
  totalMarginMinor: number | null;
  corrected: boolean;
}

export function isSalesMonth(value: string | undefined | null): value is string {
  return typeof value === "string" && SALES_MONTH_PATTERN.test(value);
}

export function isSalesDate(value: string | undefined | null): value is string {
  if (typeof value !== "string" || !SALES_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return date.toISOString().slice(0, 10) === value;
}

/** Inclusive month range used by the historical report. */
export function salesMonthRange(fromMonth: string, toMonth: string): string[] | null {
  if (!isSalesMonth(fromMonth) || !isSalesMonth(toMonth) || fromMonth > toMonth) return null;
  const months: string[] = [];
  let year = Number(fromMonth.slice(0, 4));
  let month = Number(fromMonth.slice(5, 7));
  while (months.length < 120) {
    const value = `${year}-${String(month).padStart(2, "0")}`;
    months.push(value);
    if (value === toMonth) return months;
    month += 1;
    if (month === 13) {
      month = 1;
      year += 1;
    }
  }
  return null;
}

export function roundAchievementPercent(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateSalesMetrics(
  boxesReceived: number,
  paymentReceivedMinor: number,
  target?: SalesTargetSnapshot | null,
  recorded: RecordedMarginSnapshot = {}
): SalesMetrics {
  const boxes = Math.max(0, Math.trunc(boxesReceived));
  const payment = Math.max(0, Math.trunc(paymentReceivedMinor));
  const recordedMarginMinor =
    recorded.recordedMarginMinor == null ? null : Math.max(0, Math.trunc(recorded.recordedMarginMinor));
  const recordedMarginEntriesCount = Math.max(0, Math.trunc(recorded.recordedMarginEntriesCount ?? 0));
  const missingMarginEntriesCount = Math.max(0, Math.trunc(recorded.missingMarginEntriesCount ?? 0));

  if (!target) {
    return {
      targetBoxes: null,
      marginPerBoxMinor: null,
      boxesReceived: boxes,
      paymentReceivedMinor: payment,
      achievementPercent: null,
      remainingBoxes: null,
      contributionTargetMinor: null,
      estimatedContributionMinor: null,
      recordedMarginMinor,
      marginVarianceMinor: null,
      recordedMarginEntriesCount,
      missingMarginEntriesCount
    };
  }

  const estimatedContributionMinor = boxes * target.marginPerBoxMinor;
  return {
    targetBoxes: target.targetBoxes,
    marginPerBoxMinor: target.marginPerBoxMinor,
    boxesReceived: boxes,
    paymentReceivedMinor: payment,
    achievementPercent:
      target.targetBoxes > 0 ? roundAchievementPercent((boxes / target.targetBoxes) * 100) : null,
    remainingBoxes: Math.max(target.targetBoxes - boxes, 0),
    contributionTargetMinor: target.targetBoxes * target.marginPerBoxMinor,
    estimatedContributionMinor,
    recordedMarginMinor,
    marginVarianceMinor: recordedMarginMinor == null ? null : recordedMarginMinor - estimatedContributionMinor,
    recordedMarginEntriesCount,
    missingMarginEntriesCount
  };
}

/** Latest correction wins; correctedAt then id make equal-timestamp records deterministic. */
export function latestCorrectionsByEntry<T extends SalesCorrectionTimelineItem>(
  corrections: T[]
): Map<string, T> {
  const latest = new Map<string, T>();
  for (const correction of corrections) {
    const entryId = String(correction.entryId);
    const existing = latest.get(entryId);
    if (!existing) {
      latest.set(entryId, correction);
      continue;
    }
    const incomingTime = new Date(correction.correctedAt).getTime();
    const existingTime = new Date(existing.correctedAt).getTime();
    if (incomingTime > existingTime) {
      latest.set(entryId, correction);
      continue;
    }
    if (incomingTime === existingTime) {
      const incomingId = String((correction as { _id?: unknown })._id ?? "");
      const existingId = String((existing as { _id?: unknown })._id ?? "");
      if (incomingId > existingId) latest.set(entryId, correction);
    }
  }
  return latest;
}

function formatIstDateTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  }).format(date);
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildSalesCsv(rows: SalesCsvRow[]): string {
  const header = [
    "Business date (IST)",
    "Recorded at (IST)",
    "Employee",
    "Employee email",
    "Client",
    "Boxes",
    "Payment received (INR)",
    "Total margin achieved (INR)",
    "Admin corrected"
  ];
  const lines = rows.map((row) =>
    [
      row.businessDate,
      formatIstDateTime(row.recordedAt),
      row.employeeName,
      row.employeeEmail,
      row.clientName,
      row.boxes,
      (row.paymentMinor / 100).toFixed(2),
      row.totalMarginMinor == null ? "" : (row.totalMarginMinor / 100).toFixed(2),
      row.corrected ? "Yes" : "No"
    ]
      .map(csvCell)
      .join(",")
  );
  return [header.join(","), ...lines].join("\r\n");
}

export function todayIstDate(now = new Date()): string {
  return formatIstDate(now);
}
