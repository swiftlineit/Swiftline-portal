import mongoose from "mongoose";
import { z } from "zod";
import type { Request, Response } from "express";
import { AuditLog } from "../models/auditLog.model.js";
import { IdempotencyKey } from "../models/idempotencyKey.model.js";
import { SalesEntry } from "../models/salesEntry.model.js";
import { SalesEntryCorrection } from "../models/salesEntryCorrection.model.js";
import { SalesTarget } from "../models/salesTarget.model.js";
import { User, internalRoleValues } from "../models/user.model.js";
import {
  buildSalesCsv,
  calculateSalesMetrics,
  isSalesMonth,
  latestCorrectionsByEntry,
  salesMonthRange,
  type SalesTargetSnapshot
} from "../services/salesControl.service.js";
import { formatIstDate } from "../utils/indiaDateTime.js";

const SALES_ENTRY_IDEMPOTENCY_SCOPE = "SALES_ENTRY";
const SALES_CORRECTION_IDEMPOTENCY_SCOPE = "SALES_CORRECTION";
const MAX_HISTORY_MONTHS = 24;

const employeeIdSchema = z
  .string()
  .refine((value) => mongoose.Types.ObjectId.isValid(value), "Choose a valid employee.");

const targetBodySchema = z.object({
  month: z.string().refine(isSalesMonth, "Month must be in YYYY-MM format."),
  targetBoxes: z.number().int().min(1).max(10_000_000),
  marginPerBoxMinor: z.number().int().min(0).max(1_000_000_000_000)
});

const entryBodySchema = z.object({
  clientName: z.string().trim().min(1, "Client name is required.").max(150),
  boxes: z.number().int().min(1, "Boxes received must be at least 1.").max(10_000_000),
  paymentMinor: z.number().int().min(0, "Payment received cannot be negative.").max(1_000_000_000_000),
  totalMarginMinor: z
    .number()
    .int("Total margin achieved must be a whole amount in paise.")
    .min(0, "Total margin achieved cannot be negative.")
    .max(1_000_000_000_000)
});

const correctionBodySchema = z.object({
  clientName: z.string().trim().min(1, "Client name is required.").max(150),
  boxes: z.number().int().min(0, "Corrected boxes cannot be negative.").max(10_000_000),
  paymentMinor: z.number().int().min(0, "Corrected payment cannot be negative.").max(1_000_000_000_000),
  // Null/omitted preserves a legacy entry's missing margin; a number sets it.
  totalMarginMinor: z
    .number()
    .int("Corrected total margin achieved must be a whole amount in paise.")
    .min(0, "Corrected total margin achieved cannot be negative.")
    .max(1_000_000_000_000)
    .nullable()
    .optional(),
  reason: z.string().trim().min(3, "Enter a reason for the correction.").max(500)
});

interface LeanUser {
  _id: mongoose.Types.ObjectId;
  name?: string;
  firstName?: string;
  lastName?: string;
  email: string;
  role: string;
  userStatus: string;
  staffProfile?: { employeeCode?: string | null } | null;
}

interface LeanTarget {
  _id: mongoose.Types.ObjectId;
  employeeId: mongoose.Types.ObjectId;
  month: string;
  targetBoxes: number;
  marginPerBoxMinor: number;
  updatedAt: Date;
  updatedBy: mongoose.Types.ObjectId;
}

interface LeanEntry {
  _id: mongoose.Types.ObjectId;
  employeeId: mongoose.Types.ObjectId;
  clientName: string;
  boxes: number;
  paymentMinor: number;
  totalMarginMinor?: number | null;
  businessDate: string;
  month: string;
  recordedAt: Date;
  createdBy: mongoose.Types.ObjectId;
}

interface LeanCorrection {
  _id: mongoose.Types.ObjectId;
  entryId: mongoose.Types.ObjectId;
  employeeId: mongoose.Types.ObjectId;
  month: string;
  businessDate: string;
  correctedClientName: string;
  correctedBoxes: number;
  correctedPaymentMinor: number;
  correctedTotalMarginMinor?: number | null;
  reason: string;
  correctedBy: mongoose.Types.ObjectId;
  correctedAt: Date;
}

interface LeanAuditRow {
  _id: mongoose.Types.ObjectId;
  action: string;
  entityType: string;
  entityId: mongoose.Types.ObjectId;
  performedBy: mongoose.Types.ObjectId;
  performedAt: Date;
  metadata: Record<string, unknown>;
  actorName?: string;
  actorEmail?: string;
  actorRole?: string;
}

interface MonthData {
  targets: LeanTarget[];
  entries: LeanEntry[];
  corrections: LeanCorrection[];
  latest: Map<string, LeanCorrection>;
  users: Map<string, LeanUser>;
}

interface EmployeeView {
  id: string;
  name: string;
  email: string;
  role: string;
  userStatus: string;
  employeeCode: string;
}

interface EffectiveEntryView {
  id: string;
  employeeId: string;
  employee: EmployeeView;
  clientName: string;
  boxes: number;
  paymentMinor: number;
  totalMarginMinor: number | null;
  businessDate: string;
  month: string;
  recordedAt: string;
  corrected: boolean;
  correction: {
    id: string;
    reason: string;
    correctedAt: string;
    correctedBy: EmployeeView;
  } | null;
}

interface EmployeePerformanceRow {
  employee: EmployeeView;
  target: {
    id: string;
    targetBoxes: number;
    marginPerBoxMinor: number;
    updatedAt: string;
  } | null;
  metrics: ReturnType<typeof calculateSalesMetrics>;
  entriesCount: number;
}

function getUserId(request: Request): mongoose.Types.ObjectId | null {
  const id = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return id && mongoose.Types.ObjectId.isValid(String(id))
    ? new mongoose.Types.ObjectId(String(id))
    : null;
}

function getActorName(request: Request): string {
  const user = (request as Request & { user?: { name?: string; email?: string } }).user;
  return user?.name?.trim() || user?.email?.trim() || "Admin";
}

function formatEmployee(user: LeanUser | undefined, id: string): EmployeeView {
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.name?.trim() || user?.email?.trim();
  return {
    id,
    name: name || "Unknown employee",
    email: user?.email ?? "",
    role: user?.role ?? "",
    userStatus: user?.userStatus ?? "",
    employeeCode: user?.staffProfile?.employeeCode?.trim() ?? ""
  };
}

function uniqueObjectIds(values: unknown[]): mongoose.Types.ObjectId[] {
  const seen = new Set<string>();
  const ids: mongoose.Types.ObjectId[] = [];
  for (const value of values) {
    const text = String(value ?? "");
    if (!mongoose.Types.ObjectId.isValid(text) || seen.has(text)) continue;
    seen.add(text);
    ids.push(new mongoose.Types.ObjectId(text));
  }
  return ids;
}

async function loadUsers(ids: unknown[]): Promise<Map<string, LeanUser>> {
  const objectIds = uniqueObjectIds(ids);
  if (!objectIds.length) return new Map();
  const users = await User.find({ _id: { $in: objectIds } })
    .select("name firstName lastName email role userStatus staffProfile.employeeCode")
    .lean<LeanUser[]>()
    .exec();
  return new Map(users.map((user) => [String(user._id), user]));
}

async function loadMonthData(month: string, extraUserIds: unknown[] = []): Promise<MonthData> {
  const [targets, entries] = await Promise.all([
    SalesTarget.find({ month }).lean<LeanTarget[]>().exec(),
    SalesEntry.find({ month }).sort({ recordedAt: -1 }).lean<LeanEntry[]>().exec()
  ]);
  const entryIds = entries.map((entry) => entry._id);
  const corrections = entryIds.length
    ? await SalesEntryCorrection.find({ entryId: { $in: entryIds } })
        .sort({ correctedAt: 1 })
        .lean<LeanCorrection[]>()
        .exec()
        : [];
  const users = await loadUsers([
    ...extraUserIds,
    ...targets.map((target) => target.employeeId),
    ...entries.map((entry) => entry.employeeId),
    ...corrections.map((correction) => correction.correctedBy)
  ]);
  return {
    targets,
    entries,
    corrections,
    latest: latestCorrectionsByEntry(corrections),
    users
  };
}

function effectiveEntries(
  entries: LeanEntry[],
  latest: Map<string, LeanCorrection>,
  users: Map<string, LeanUser>
): EffectiveEntryView[] {
  return entries.map((entry) => {
    const employeeId = String(entry.employeeId);
    const correction = latest.get(String(entry._id));
    return {
      id: String(entry._id),
      employeeId,
      employee: formatEmployee(users.get(employeeId), employeeId),
      clientName: correction?.correctedClientName ?? entry.clientName,
      boxes: correction?.correctedBoxes ?? entry.boxes,
      paymentMinor: correction?.correctedPaymentMinor ?? entry.paymentMinor,
      totalMarginMinor:
        correction?.correctedTotalMarginMinor != null
          ? correction.correctedTotalMarginMinor
          : entry.totalMarginMinor ?? null,
      businessDate: entry.businessDate,
      month: entry.month,
      recordedAt: entry.recordedAt.toISOString(),
      corrected: Boolean(correction),
      correction: correction
        ? {
            id: String(correction._id),
            reason: correction.reason,
            correctedAt: correction.correctedAt.toISOString(),
            correctedBy: formatEmployee(
              users.get(String(correction.correctedBy)),
              String(correction.correctedBy)
            )
          }
        : null
    };
  });
}

function performanceRows(data: MonthData): EmployeePerformanceRow[] {
  const entries = effectiveEntries(data.entries, data.latest, data.users);
  const targetByEmployee = new Map(data.targets.map((target) => [String(target.employeeId), target]));
  const aggregates = new Map<
    string,
    {
      boxes: number;
      paymentMinor: number;
      recordedMarginMinor: number | null;
      recordedMarginEntriesCount: number;
      missingMarginEntriesCount: number;
      entriesCount: number;
    }
  >();

  for (const entry of entries) {
    const current = aggregates.get(entry.employeeId) ?? {
      boxes: 0,
      paymentMinor: 0,
      recordedMarginMinor: null,
      recordedMarginEntriesCount: 0,
      missingMarginEntriesCount: 0,
      entriesCount: 0
    };
    current.boxes += entry.boxes;
    current.paymentMinor += entry.paymentMinor;
    if (entry.totalMarginMinor == null) {
      current.missingMarginEntriesCount += 1;
    } else {
      current.recordedMarginMinor = (current.recordedMarginMinor ?? 0) + entry.totalMarginMinor;
      current.recordedMarginEntriesCount += 1;
    }
    current.entriesCount += 1;
    aggregates.set(entry.employeeId, current);
  }

  const employeeIds = new Set<string>([
    ...targetByEmployee.keys(),
    ...aggregates.keys()
  ]);

  return [...employeeIds]
    .map((employeeId) => {
      const target = targetByEmployee.get(employeeId) ?? null;
      const aggregate = aggregates.get(employeeId) ?? {
        boxes: 0,
        paymentMinor: 0,
        recordedMarginMinor: null,
        recordedMarginEntriesCount: 0,
        missingMarginEntriesCount: 0,
        entriesCount: 0
      };
      const targetSnapshot: SalesTargetSnapshot | null = target
        ? { targetBoxes: target.targetBoxes, marginPerBoxMinor: target.marginPerBoxMinor }
        : null;
      return {
        employee: formatEmployee(data.users.get(employeeId), employeeId),
        target: target
          ? {
              id: String(target._id),
              targetBoxes: target.targetBoxes,
              marginPerBoxMinor: target.marginPerBoxMinor,
              updatedAt: target.updatedAt.toISOString()
            }
          : null,
        metrics: calculateSalesMetrics(aggregate.boxes, aggregate.paymentMinor, targetSnapshot, {
          recordedMarginMinor: aggregate.recordedMarginMinor,
          recordedMarginEntriesCount: aggregate.recordedMarginEntriesCount,
          missingMarginEntriesCount: aggregate.missingMarginEntriesCount
        }),
        entriesCount: aggregate.entriesCount
      };
    })
    .sort((left, right) => left.employee.name.localeCompare(right.employee.name));
}

function totalsFor(rows: EmployeePerformanceRow[]) {
  const total = rows.reduce(
    (sum, row) => {
      sum.boxesReceived += row.metrics.boxesReceived;
      sum.paymentReceivedMinor += row.metrics.paymentReceivedMinor;
      sum.targetBoxes += row.metrics.targetBoxes ?? 0;
      sum.contributionTargetMinor += row.metrics.contributionTargetMinor ?? 0;
      sum.estimatedContributionMinor += row.metrics.estimatedContributionMinor ?? 0;
      if (row.metrics.recordedMarginMinor != null) {
        sum.recordedMarginMinor = (sum.recordedMarginMinor ?? 0) + row.metrics.recordedMarginMinor;
      }
      sum.recordedMarginEntriesCount += row.metrics.recordedMarginEntriesCount;
      sum.missingMarginEntriesCount += row.metrics.missingMarginEntriesCount;
      if (row.metrics.targetBoxes === null) sum.employeesWithoutTarget += 1;
      else sum.employeesWithTarget += 1;
      return sum;
    },
    {
      boxesReceived: 0,
      paymentReceivedMinor: 0,
      targetBoxes: 0,
      contributionTargetMinor: 0,
      estimatedContributionMinor: 0,
      recordedMarginMinor: null as number | null,
      recordedMarginEntriesCount: 0,
      missingMarginEntriesCount: 0,
      employeesWithTarget: 0,
      employeesWithoutTarget: 0
    }
  );

  const comparableVariance =
    total.recordedMarginMinor != null &&
    rows.length > 0 &&
    rows.every(
      (row) => row.metrics.estimatedContributionMinor != null && row.metrics.recordedMarginMinor != null
    )
      ? total.recordedMarginMinor - total.estimatedContributionMinor
      : null;

  return {
    ...total,
    achievementPercent:
      total.targetBoxes > 0
        ? Math.round(((total.boxesReceived / total.targetBoxes) * 100 + Number.EPSILON) * 100) / 100
        : null,
    marginVarianceMinor: comparableVariance,
    entriesCount: rows.reduce((sum, row) => sum + row.entriesCount, 0)
  };
}

function dailyTotals(entries: EffectiveEntryView[]) {
  const byDate = new Map<
    string,
    {
      businessDate: string;
      boxes: number;
      paymentMinor: number;
      recordedMarginMinor: number | null;
      recordedMarginEntriesCount: number;
      missingMarginEntriesCount: number;
      entriesCount: number;
    }
  >();
  for (const entry of entries) {
    const current = byDate.get(entry.businessDate) ?? {
      businessDate: entry.businessDate,
      boxes: 0,
      paymentMinor: 0,
      recordedMarginMinor: null,
      recordedMarginEntriesCount: 0,
      missingMarginEntriesCount: 0,
      entriesCount: 0
    };
    current.boxes += entry.boxes;
    current.paymentMinor += entry.paymentMinor;
    if (entry.totalMarginMinor == null) {
      current.missingMarginEntriesCount += 1;
    } else {
      current.recordedMarginMinor = (current.recordedMarginMinor ?? 0) + entry.totalMarginMinor;
      current.recordedMarginEntriesCount += 1;
    }
    current.entriesCount += 1;
    byDate.set(entry.businessDate, current);
  }
  return [...byDate.values()].sort((left, right) => right.businessDate.localeCompare(left.businessDate));
}

async function targetHistory(month: string) {
  const rows = await AuditLog.find({
    entityType: "SALES_TARGET",
    action: { $in: ["SALES_TARGET_ASSIGNED", "SALES_TARGET_REVISED"] },
    "metadata.month": month
  })
    .sort({ performedAt: -1 })
    .limit(100)
    .lean<LeanAuditRow[]>()
    .exec();

  const users = await loadUsers(
    rows.flatMap((row) => [row.metadata.employeeId ?? row.entityId, row.performedBy])
  );

  return rows.map((row) => {
    const employeeId = String(row.metadata.employeeId ?? row.entityId);
    const performerId = String(row.performedBy);
    const performer = formatEmployee(users.get(performerId), performerId);
    const performedBy =
      row.actorName?.trim() ||
      (performer.name !== "Unknown employee" ? performer.name : "") ||
      row.actorEmail?.trim() ||
      performer.email ||
      "Unknown employee";
    return {
      id: String(row._id),
      employee: formatEmployee(users.get(employeeId), employeeId),
      action: row.action,
      previous: row.metadata.previous ?? null,
      next: row.metadata.next ?? null,
      performedAt: row.performedAt.toISOString(),
      performedBy
    };
  });
}

function parseMonth(request: Request, response: Response): string | null {
  const month = typeof request.query.month === "string" ? request.query.month : "";
  if (!isSalesMonth(month)) {
    response.status(400).json({ success: false, message: "Choose a valid month in YYYY-MM format." });
    return null;
  }
  return month;
}

function parseOptionalEmployeeId(value: unknown): string | null | undefined {
  if (value == null || value === "") return undefined;
  const text = typeof value === "string" ? value : "";
  return mongoose.Types.ObjectId.isValid(text) ? text : null;
}

function pagination(request: Request) {
  const page = Math.max(1, Number.parseInt(String(request.query.page ?? "1"), 10) || 1);
  const limit = Math.min(200, Math.max(1, Number.parseInt(String(request.query.limit ?? "50"), 10) || 50));
  return { page, limit, skip: (page - 1) * limit };
}

function idempotencyKey(request: Request): string {
  return typeof request.headers["idempotency-key"] === "string"
    ? request.headers["idempotency-key"].trim().slice(0, 100)
    : "";
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: number }).code === 11000;
}

function serializedEntry(entry: LeanEntry) {
  return {
    id: String(entry._id),
    employeeId: String(entry.employeeId),
    clientName: entry.clientName,
    boxes: entry.boxes,
    paymentMinor: entry.paymentMinor,
    totalMarginMinor: entry.totalMarginMinor ?? null,
    businessDate: entry.businessDate,
    month: entry.month,
    recordedAt: entry.recordedAt.toISOString()
  };
}

function serializedCorrection(correction: LeanCorrection) {
  return {
    id: String(correction._id),
    entryId: String(correction.entryId),
    employeeId: String(correction.employeeId),
    clientName: correction.correctedClientName,
    boxes: correction.correctedBoxes,
    paymentMinor: correction.correctedPaymentMinor,
    totalMarginMinor: correction.correctedTotalMarginMinor ?? null,
    reason: correction.reason,
    correctedAt: correction.correctedAt.toISOString(),
    correctedBy: String(correction.correctedBy)
  };
}

async function employeeSummary(request: Request, response: Response) {
  const userId = getUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });
  const month = parseMonth(request, response);
  if (!month) return response;

  const data = await loadMonthData(month, [userId]);
  const target = data.targets.find((item) => String(item.employeeId) === String(userId)) ?? null;
  const entries = effectiveEntries(
    data.entries.filter((entry) => String(entry.employeeId) === String(userId)),
    data.latest,
    data.users
  );
  const recordedMargins = entries.reduce<{ recordedMarginMinor: number | null; recordedMarginEntriesCount: number; missingMarginEntriesCount: number }>(
    (sum, entry) => {
      if (entry.totalMarginMinor == null) {
        sum.missingMarginEntriesCount += 1;
      } else {
        sum.recordedMarginMinor = (sum.recordedMarginMinor ?? 0) + entry.totalMarginMinor;
        sum.recordedMarginEntriesCount += 1;
      }
      return sum;
    },
    { recordedMarginMinor: null, recordedMarginEntriesCount: 0, missingMarginEntriesCount: 0 }
  );
  const metrics = calculateSalesMetrics(
    entries.reduce((sum, entry) => sum + entry.boxes, 0),
    entries.reduce((sum, entry) => sum + entry.paymentMinor, 0),
    target ? { targetBoxes: target.targetBoxes, marginPerBoxMinor: target.marginPerBoxMinor } : null,
    recordedMargins
  );
  const employee = formatEmployee(data.users.get(String(userId)), String(userId));

  return response.status(200).json({
    success: true,
    month,
    employee,
    target: target
      ? {
          targetBoxes: target.targetBoxes,
          marginPerBoxMinor: target.marginPerBoxMinor,
          updatedAt: target.updatedAt.toISOString()
        }
      : null,
    metrics,
    dailyTotals: dailyTotals(entries),
    entriesCount: entries.length
  });
}

async function employeeEntries(request: Request, response: Response) {
  const userId = getUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });
  const month = parseMonth(request, response);
  if (!month) return response;

  const data = await loadMonthData(month);
  const client = typeof request.query.client === "string" ? request.query.client.trim().toLowerCase() : "";
  const entries = effectiveEntries(
    data.entries.filter((entry) => String(entry.employeeId) === String(userId)),
    data.latest,
    data.users
  ).filter((entry) => !client || entry.clientName.toLowerCase().includes(client));
  const { page, limit, skip } = pagination(request);

  return response.status(200).json({
    success: true,
    month,
    entries: entries.slice(skip, skip + limit),
    pagination: { page, limit, total: entries.length, pages: Math.max(1, Math.ceil(entries.length / limit)) }
  });
}

async function createEmployeeEntry(request: Request, response: Response) {
  const userId = getUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });
  const key = idempotencyKey(request);
  if (!key) {
    return response.status(400).json({ success: false, message: "An Idempotency-Key header is required." });
  }

  const parsed = entryBodySchema.safeParse(request.body);
  if (!parsed.success) {
    return response.status(400).json({
      success: false,
      message: parsed.error.issues[0]?.message ?? "Check the sales entry."
    });
  }

  const existingKey = await IdempotencyKey.findOne({
    scope: SALES_ENTRY_IDEMPOTENCY_SCOPE,
    userId,
    key
  }).lean<{ entityId: mongoose.Types.ObjectId }>().exec();
  if (existingKey) {
    const existingEntry = await SalesEntry.findById(existingKey.entityId).lean<LeanEntry>().exec();
    if (existingEntry) {
      return response.status(200).json({
        success: true,
        message: "Entry already recorded.",
        entry: serializedEntry(existingEntry)
      });
    }
  }

  const recordedAt = new Date();
  const businessDate = formatIstDate(recordedAt);
  const month = businessDate.slice(0, 7);
  const entryId = new mongoose.Types.ObjectId();
  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const entry = new SalesEntry({
        _id: entryId,
        employeeId: userId,
        clientName: parsed.data.clientName,
        boxes: parsed.data.boxes,
        paymentMinor: parsed.data.paymentMinor,
        totalMarginMinor: parsed.data.totalMarginMinor,
        businessDate,
        month,
        recordedAt,
        createdBy: userId
      });
      await entry.save({ session });

      await IdempotencyKey.create(
        [{
          scope: SALES_ENTRY_IDEMPOTENCY_SCOPE,
          userId,
          key,
          entityId: entryId
        }],
        { session }
      );

      await AuditLog.create(
        [{
          action: "SALES_ENTRY_CREATED",
          entityType: "SALES_ENTRY",
          entityId: entryId,
          performedBy: userId,
          metadata: {
            employeeId: String(userId),
            clientName: parsed.data.clientName,
            boxes: parsed.data.boxes,
            paymentMinor: parsed.data.paymentMinor,
            totalMarginMinor: parsed.data.totalMarginMinor,
            businessDate,
            month
          }
        }],
        { session }
      );
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const racedKey = await IdempotencyKey.findOne({
        scope: SALES_ENTRY_IDEMPOTENCY_SCOPE,
        userId,
        key
      }).lean<{ entityId: mongoose.Types.ObjectId }>().exec();
      const racedEntry = racedKey
        ? await SalesEntry.findById(racedKey.entityId).lean<LeanEntry>().exec()
        : null;
      if (racedEntry) {
        return response.status(200).json({
          success: true,
          message: "Entry already recorded.",
          entry: serializedEntry(racedEntry)
        });
      }
    }
    throw error;
  } finally {
    await session.endSession();
  }

  const entry = await SalesEntry.findById(entryId).lean<LeanEntry>().exec();
  return response.status(201).json({
    success: true,
    message: "Sales entry recorded.",
    entry: entry ? serializedEntry(entry) : { id: String(entryId) }
  });
}

async function listAdminEmployees(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;

  const [activeUsers, targets, entries] = await Promise.all([
    User.find({ role: { $in: internalRoleValues }, userStatus: "active" })
      .select("name firstName lastName email role userStatus staffProfile.employeeCode")
      .sort({ name: 1, firstName: 1 })
      .lean<LeanUser[]>()
      .exec(),
    SalesTarget.find({ month }).select("employeeId").lean<Array<{ employeeId: mongoose.Types.ObjectId }>>().exec(),
    SalesEntry.find({ month }).select("employeeId").lean<Array<{ employeeId: mongoose.Types.ObjectId }>>().exec()
  ]);

  const targetIds = new Set(targets.map((target) => String(target.employeeId)));
  const historicalIds = uniqueObjectIds([
    ...targets.map((target) => target.employeeId),
    ...entries.map((entry) => entry.employeeId)
  ]);
  const activeIds = new Set(activeUsers.map((user) => String(user._id)));
  const missingHistoricalIds = historicalIds.filter((id) => !activeIds.has(String(id)));
  const historicalUsers = missingHistoricalIds.length
    ? await User.find({ _id: { $in: missingHistoricalIds }, role: { $in: internalRoleValues } })
        .select("name firstName lastName email role userStatus staffProfile.employeeCode")
        .lean<LeanUser[]>()
        .exec()
    : [];

  const allUsers = [...activeUsers, ...historicalUsers];
  return response.status(200).json({
    success: true,
    month,
    assignableEmployees: activeUsers.map((user) => ({
      ...formatEmployee(user, String(user._id)),
      hasTarget: targetIds.has(String(user._id))
    })),
    employees: allUsers
      .map((user) => ({
        ...formatEmployee(user, String(user._id)),
        hasTarget: targetIds.has(String(user._id))
      }))
      .sort((left, right) => {
        const leftActive = left.userStatus === "active" ? 0 : 1;
        const rightActive = right.userStatus === "active" ? 0 : 1;
        return leftActive - rightActive || left.name.localeCompare(right.name);
      })
  });
}

async function listTargets(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;

  const targets = await SalesTarget.find({ month }).sort({ updatedAt: -1 }).lean<LeanTarget[]>().exec();
  const users = await loadUsers(targets.map((target) => target.employeeId));
  return response.status(200).json({
    success: true,
    month,
    targets: targets.map((target) => ({
      id: String(target._id),
      employee: formatEmployee(users.get(String(target.employeeId)), String(target.employeeId)),
      month: target.month,
      targetBoxes: target.targetBoxes,
      marginPerBoxMinor: target.marginPerBoxMinor,
      updatedAt: target.updatedAt.toISOString()
    }))
  });
}

async function getTarget(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;
  const parsedEmployeeId = employeeIdSchema.safeParse(request.params.employeeId);
  if (!parsedEmployeeId.success) {
    return response.status(400).json({ success: false, message: parsedEmployeeId.error.issues[0]?.message });
  }

  const target = await SalesTarget.findOne({
    employeeId: parsedEmployeeId.data,
    month
  }).lean<LeanTarget>().exec();
  if (!target) return response.status(200).json({ success: true, month, target: null });

  const users = await loadUsers([target.employeeId]);
  return response.status(200).json({
    success: true,
    month,
    target: {
      id: String(target._id),
      employee: formatEmployee(users.get(String(target.employeeId)), String(target.employeeId)),
      month: target.month,
      targetBoxes: target.targetBoxes,
      marginPerBoxMinor: target.marginPerBoxMinor,
      updatedAt: target.updatedAt.toISOString()
    }
  });
}

async function upsertTarget(request: Request, response: Response) {
  const userId = getUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });
  const parsedEmployeeId = employeeIdSchema.safeParse(request.params.employeeId);
  if (!parsedEmployeeId.success) {
    return response.status(400).json({ success: false, message: parsedEmployeeId.error.issues[0]?.message });
  }
  const parsed = targetBodySchema.safeParse(request.body);
  if (!parsed.success) {
    return response.status(400).json({
      success: false,
      message: parsed.error.issues[0]?.message ?? "Check the sales target."
    });
  }

  // Targets are assigned only to active internal staff. Historical targets for
  // suspended or disabled employees remain readable, but cannot be created now.
  const employee = await User.findOne({
    _id: parsedEmployeeId.data,
    role: { $in: internalRoleValues },
    userStatus: "active"
  }).select("name firstName lastName email role userStatus staffProfile.employeeCode").lean<LeanUser>().exec();
  if (!employee) {
    return response.status(400).json({
      success: false,
      message: "Only active internal staff can receive a sales target."
    });
  }

  const session = await mongoose.startSession();
  let changed = false;

  try {
    await session.withTransaction(async () => {
      const existing = await SalesTarget.findOne({
        employeeId: parsedEmployeeId.data,
        month: parsed.data.month
      }).session(session);

      if (existing) {
        changed =
          existing.targetBoxes !== parsed.data.targetBoxes ||
          existing.marginPerBoxMinor !== parsed.data.marginPerBoxMinor;
        if (changed) {
          const previous = {
            targetBoxes: existing.targetBoxes,
            marginPerBoxMinor: existing.marginPerBoxMinor
          };
          existing.targetBoxes = parsed.data.targetBoxes;
          existing.marginPerBoxMinor = parsed.data.marginPerBoxMinor;
          existing.updatedBy = userId;
          await existing.save({ session });
          await AuditLog.create(
            [{
              action: "SALES_TARGET_REVISED",
              entityType: "SALES_TARGET",
              entityId: existing._id,
              performedBy: userId,
              metadata: {
                employeeId: String(parsedEmployeeId.data),
                month: parsed.data.month,
                previous,
                next: {
                  targetBoxes: parsed.data.targetBoxes,
                  marginPerBoxMinor: parsed.data.marginPerBoxMinor
                }
              }
            }],
            { session }
          );
        }
      } else {
        const created = new SalesTarget({
          employeeId: parsedEmployeeId.data,
          month: parsed.data.month,
          targetBoxes: parsed.data.targetBoxes,
          marginPerBoxMinor: parsed.data.marginPerBoxMinor,
          createdBy: userId,
          updatedBy: userId
        });
        await created.save({ session });
        await AuditLog.create(
          [{
            action: "SALES_TARGET_ASSIGNED",
            entityType: "SALES_TARGET",
            entityId: created._id,
            performedBy: userId,
            metadata: {
              employeeId: String(parsedEmployeeId.data),
              month: parsed.data.month,
              previous: null,
              next: {
                targetBoxes: parsed.data.targetBoxes,
                marginPerBoxMinor: parsed.data.marginPerBoxMinor
              }
            }
          }],
          { session }
        );
        changed = true;
      }
    });
  } finally {
    await session.endSession();
  }

  const savedTarget = await SalesTarget.findOne({
    employeeId: parsedEmployeeId.data,
    month: parsed.data.month
  }).lean<LeanTarget>().exec();

  return response.status(200).json({
    success: true,
    message: changed
      ? "Sales target saved. Current-month contribution estimates now use the updated margin."
      : "Sales target is already up to date.",
    target: savedTarget
      ? {
          id: String(savedTarget._id),
          employee: formatEmployee(employee, String(employee._id)),
          month: savedTarget.month,
          targetBoxes: savedTarget.targetBoxes,
          marginPerBoxMinor: savedTarget.marginPerBoxMinor,
          updatedAt: savedTarget.updatedAt.toISOString()
        }
      : null
  });
}

async function adminSummary(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;
  const employeeId = parseOptionalEmployeeId(request.query.employeeId);
  if (employeeId === null) {
    return response.status(400).json({ success: false, message: "Choose a valid employee." });
  }

  const data = await loadMonthData(month);
  const rows = performanceRows(data);
  const filteredRows = employeeId ? rows.filter((row) => row.employee.id === employeeId) : rows;
  const entries = effectiveEntries(data.entries, data.latest, data.users)
    .filter((entry) => !employeeId || entry.employeeId === employeeId);

  return response.status(200).json({
    success: true,
    month,
    employeeId: employeeId ?? null,
    employees: rows,
    totals: totalsFor(filteredRows),
    dailyTotals: dailyTotals(entries),
    targetHistory: await targetHistory(month),
    entriesCount: entries.length
  });
}

async function adminEntries(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;
  const employeeId = parseOptionalEmployeeId(request.query.employeeId);
  if (employeeId === null) {
    return response.status(400).json({ success: false, message: "Choose a valid employee." });
  }

  const data = await loadMonthData(month);
  const client = typeof request.query.client === "string" ? request.query.client.trim().toLowerCase() : "";
  const entries = effectiveEntries(data.entries, data.latest, data.users)
    .filter((entry) => !employeeId || entry.employeeId === employeeId)
    .filter((entry) => !client || entry.clientName.toLowerCase().includes(client));
  const { page, limit, skip } = pagination(request);

  return response.status(200).json({
    success: true,
    month,
    employeeId: employeeId ?? null,
    entries: entries.slice(skip, skip + limit),
    pagination: { page, limit, total: entries.length, pages: Math.max(1, Math.ceil(entries.length / limit)) }
  });
}

async function exportReport(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;
  const employeeId = parseOptionalEmployeeId(request.query.employeeId);
  if (employeeId === null) {
    return response.status(400).json({ success: false, message: "Choose a valid employee." });
  }
  if (String(request.query.format ?? "csv") !== "csv") {
    return response.status(400).json({ success: false, message: "Only CSV export is supported." });
  }

  const data = await loadMonthData(month);
  const client = typeof request.query.client === "string" ? request.query.client.trim().toLowerCase() : "";
  const entries = effectiveEntries(data.entries, data.latest, data.users)
    .filter((entry) => !employeeId || entry.employeeId === employeeId)
    .filter((entry) => !client || entry.clientName.toLowerCase().includes(client));

  const csv = buildSalesCsv(
    entries.map((entry) => ({
      employeeName: entry.employee.name,
      employeeEmail: entry.employee.email,
      businessDate: entry.businessDate,
      recordedAt: entry.recordedAt,
      clientName: entry.clientName,
      boxes: entry.boxes,
      paymentMinor: entry.paymentMinor,
      totalMarginMinor: entry.totalMarginMinor,
      corrected: entry.corrected
    }))
  );

  response.setHeader("Content-Type", "text/csv; charset=utf-8");
  response.setHeader(
    "Content-Disposition",
    `attachment; filename="sales-control-${month}.csv"`
  );
  return response.status(200).send(csv);
}

async function adminHistory(request: Request, response: Response) {
  const fromMonth = typeof request.query.fromMonth === "string" ? request.query.fromMonth : "";
  const toMonth = typeof request.query.toMonth === "string" ? request.query.toMonth : "";
  const months = salesMonthRange(fromMonth, toMonth);
  if (!months) {
    return response.status(400).json({
      success: false,
      message: "Choose a valid month range in YYYY-MM format."
    });
  }
  if (months.length > MAX_HISTORY_MONTHS) {
    return response.status(400).json({
      success: false,
      message: `Choose no more than ${MAX_HISTORY_MONTHS} months at a time.`
    });
  }
  const employeeId = parseOptionalEmployeeId(request.query.employeeId);
  if (employeeId === null) {
    return response.status(400).json({ success: false, message: "Choose a valid employee." });
  }

  const [targets, entries] = await Promise.all([
    SalesTarget.find({ month: { $in: months } }).lean<LeanTarget[]>().exec(),
    SalesEntry.find({ month: { $in: months } }).lean<LeanEntry[]>().exec()
  ]);
  const entryIds = entries.map((entry) => entry._id);
  const corrections = entryIds.length
    ? await SalesEntryCorrection.find({ entryId: { $in: entryIds } }).lean<LeanCorrection[]>().exec()
    : [];
  const latest = latestCorrectionsByEntry(corrections);
  const users = await loadUsers([
    ...targets.map((target) => target.employeeId),
    ...entries.map((entry) => entry.employeeId),
    ...corrections.map((correction) => correction.correctedBy)
  ]);
  const resolvedEntries = effectiveEntries(entries, latest, users)
    .filter((entry) => !employeeId || entry.employeeId === employeeId);

  return response.status(200).json({
    success: true,
    employeeId: employeeId ?? null,
    months: months.map((month) => {
      const monthEntries = resolvedEntries.filter((entry) => entry.month === month);
      const monthTargets = targets.filter(
        (target) => target.month === month && (!employeeId || String(target.employeeId) === employeeId)
      );
      const monthRawEntries = entries.filter(
        (entry) => entry.month === month && (!employeeId || String(entry.employeeId) === employeeId)
      );
      const totals = totalsFor(
        performanceRows({
          targets: monthTargets,
          entries: monthRawEntries,
          corrections,
          latest,
          users
        })
      );
      return {
        month,
        totals,
        entriesCount: monthEntries.length
      };
    })
  });
}

async function targetHistoryEndpoint(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;
  return response.status(200).json({
    success: true,
    month,
    history: await targetHistory(month)
  });
}

async function entryCorrections(request: Request, response: Response) {
  const entryId = typeof request.params.entryId === "string" ? request.params.entryId : "";
  if (!mongoose.Types.ObjectId.isValid(entryId)) {
    return response.status(400).json({ success: false, message: "Choose a valid sales entry." });
  }
  const entry = await SalesEntry.findById(entryId).lean<LeanEntry>().exec();
  if (!entry) return response.status(404).json({ success: false, message: "Sales entry not found." });

  const corrections = await SalesEntryCorrection.find({ entryId })
    .sort({ correctedAt: -1 })
    .lean<LeanCorrection[]>()
    .exec();
  const users = await loadUsers(corrections.map((correction) => correction.correctedBy));

  return response.status(200).json({
    success: true,
    corrections: corrections.map((correction) => ({
      ...serializedCorrection(correction),
      correctedBy: formatEmployee(
        users.get(String(correction.correctedBy)),
        String(correction.correctedBy)
      )
    }))
  });
}

async function adminCorrections(request: Request, response: Response) {
  const month = parseMonth(request, response);
  if (!month) return response;
  const employeeId = parseOptionalEmployeeId(request.query.employeeId);
  if (employeeId === null) {
    return response.status(400).json({ success: false, message: "Choose a valid employee." });
  }

  const data = await loadMonthData(month);
  const entries = new Map(data.entries.map((entry) => [String(entry._id), entry]));
  const corrections = data.corrections
    .filter((correction) => {
      const entry = entries.get(String(correction.entryId));
      return Boolean(entry) && (!employeeId || String(correction.employeeId) === employeeId);
    })
    .sort((left, right) => right.correctedAt.getTime() - left.correctedAt.getTime())
    .slice(0, 200)
    .map((correction) => {
      const entry = entries.get(String(correction.entryId))!;
      return {
        id: String(correction._id),
        entryId: String(correction.entryId),
        employee: formatEmployee(data.users.get(String(correction.employeeId)), String(correction.employeeId)),
        businessDate: correction.businessDate,
        original: {
          clientName: entry.clientName,
          boxes: entry.boxes,
          paymentMinor: entry.paymentMinor,
          totalMarginMinor: entry.totalMarginMinor ?? null
        },
        corrected: {
          clientName: correction.correctedClientName,
          boxes: correction.correctedBoxes,
          paymentMinor: correction.correctedPaymentMinor,
          totalMarginMinor: correction.correctedTotalMarginMinor ?? null
        },
        reason: correction.reason,
        correctedAt: correction.correctedAt.toISOString(),
        correctedBy: formatEmployee(
          data.users.get(String(correction.correctedBy)),
          String(correction.correctedBy)
        )
      };
    });

  return response.status(200).json({ success: true, month, employeeId: employeeId ?? null, corrections });
}

async function createCorrection(request: Request, response: Response) {
  const userId = getUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });
  const entryId = typeof request.params.entryId === "string" ? request.params.entryId : "";
  if (!mongoose.Types.ObjectId.isValid(entryId)) {
    return response.status(400).json({ success: false, message: "Choose a valid sales entry." });
  }
  const parsed = correctionBodySchema.safeParse(request.body);
  if (!parsed.success) {
    return response.status(400).json({
      success: false,
      message: parsed.error.issues[0]?.message ?? "Check the correction."
    });
  }

  const entry = await SalesEntry.findById(entryId).lean<LeanEntry>().exec();
  if (!entry) return response.status(404).json({ success: false, message: "Sales entry not found." });

  const key = idempotencyKey(request);
  if (key) {
    const existingKey = await IdempotencyKey.findOne({
      scope: SALES_CORRECTION_IDEMPOTENCY_SCOPE,
      userId,
      key
    }).lean<{ entityId: mongoose.Types.ObjectId }>().exec();
    if (existingKey) {
      const existingCorrection = await SalesEntryCorrection.findById(existingKey.entityId)
        .lean<LeanCorrection>()
        .exec();
      if (existingCorrection) {
        return response.status(200).json({
          success: true,
          message: "Correction already recorded.",
          correction: serializedCorrection(existingCorrection)
        });
      }
    }
  }

  const correctionId = new mongoose.Types.ObjectId();
  const correctedAt = new Date();
  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const correction = new SalesEntryCorrection({
        _id: correctionId,
        entryId: entry._id,
        employeeId: entry.employeeId,
        month: entry.month,
        businessDate: entry.businessDate,
        correctedClientName: parsed.data.clientName,
        correctedBoxes: parsed.data.boxes,
        correctedPaymentMinor: parsed.data.paymentMinor,
        correctedTotalMarginMinor: parsed.data.totalMarginMinor ?? null,
        reason: parsed.data.reason,
        correctedBy: userId,
        correctedAt
      });
      await correction.save({ session });

      if (key) {
        await IdempotencyKey.create(
          [{
            scope: SALES_CORRECTION_IDEMPOTENCY_SCOPE,
            userId,
            key,
            entityId: correctionId
          }],
          { session }
        );
      }

      await AuditLog.create(
        [{
          action: "SALES_ENTRY_CORRECTED",
          entityType: "SALES_ENTRY_CORRECTION",
          entityId: correctionId,
          performedBy: userId,
          metadata: {
            entryId: String(entry._id),
            employeeId: String(entry.employeeId),
            month: entry.month,
            businessDate: entry.businessDate,
            previous: {
              clientName: entry.clientName,
              boxes: entry.boxes,
              paymentMinor: entry.paymentMinor,
              totalMarginMinor: entry.totalMarginMinor ?? null
            },
            corrected: {
              clientName: parsed.data.clientName,
              boxes: parsed.data.boxes,
              paymentMinor: parsed.data.paymentMinor,
              totalMarginMinor: parsed.data.totalMarginMinor ?? null
            },
            reason: parsed.data.reason
          }
        }],
        { session }
      );
    });
  } catch (error) {
    if (isDuplicateKeyError(error) && key) {
      const racedKey = await IdempotencyKey.findOne({
        scope: SALES_CORRECTION_IDEMPOTENCY_SCOPE,
        userId,
        key
      }).lean<{ entityId: mongoose.Types.ObjectId }>().exec();
      const racedCorrection = racedKey
        ? await SalesEntryCorrection.findById(racedKey.entityId).lean<LeanCorrection>().exec()
        : null;
      if (racedCorrection) {
        return response.status(200).json({
          success: true,
          message: "Correction already recorded.",
          correction: serializedCorrection(racedCorrection)
        });
      }
    }
    throw error;
  } finally {
    await session.endSession();
  }

  const correction = await SalesEntryCorrection.findById(correctionId).lean<LeanCorrection>().exec();
  return response.status(201).json({
    success: true,
    message: `Sales entry corrected by ${getActorName(request)}. The original entry remains in the audit trail.`,
    correction: correction ? serializedCorrection(correction) : { id: String(correctionId) }
  });
}

export {
  adminCorrections,
  adminEntries,
  adminHistory,
  adminSummary,
  createCorrection,
  createEmployeeEntry,
  employeeEntries,
  employeeSummary,
  entryCorrections,
  exportReport,
  getTarget,
  listAdminEmployees,
  listTargets,
  targetHistoryEndpoint,
  upsertTarget
};
