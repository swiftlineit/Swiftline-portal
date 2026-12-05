import type { Request, Response } from "express";
import mongoose from "mongoose";
import {
  activityModules,
  EXCLUDED_AUDIT_ENTITY_TYPES,
  isActivityActionVisible,
  type ActivityModuleKey
} from "../services/audit/auditActionCatalog.js";
import { recordAudit } from "../services/audit/recordAudit.js";
import {
  getActivityMeta,
  listActivity,
  listActivityForExport,
  type ActivityFilters,
  type ActivityRow
} from "../services/activity/activityLog.service.js";
import type { ExportColumn } from "../services/export/tableExport.service.js";
import {
  describeFilters,
  exportFormat,
  listWindow,
  sendTableExport
} from "../services/export/tableExportHttp.js";
import { dateRangeParams } from "../utils/dateRangeFilter.js";

function authenticatedUserId(request: Request): mongoose.Types.ObjectId | null {
  const id = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return id && mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : null;
}

function queryString(request: Request, key: string) {
  return typeof request.query[key] === "string" ? request.query[key].trim() : "";
}

const moduleKeys = new Set<string>(activityModules.map((module) => module.key));

function invalidSelection(value: string, valid: Set<string>) {
  return Boolean(value) && !valid.has(value);
}

function parseDateInput(value: string) {
  if (!value) return true;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(new Date(`${value}T00:00:00.000Z`).getTime());
}

function parseFilters(request: Request, limit: number): ActivityFilters | { error: string } {
  const dateRange = dateRangeParams(request.query as Record<string, unknown>);
  if (!parseDateInput(dateRange.dateFrom) || !parseDateInput(dateRange.dateTo)) {
    return { error: "Choose valid activity dates." };
  }
  if (dateRange.dateFrom && dateRange.dateTo && dateRange.dateFrom > dateRange.dateTo) {
    return { error: "The activity start date must be before the end date." };
  }

  const module = queryString(request, "module");
  if (invalidSelection(module, moduleKeys)) return { error: "Choose a valid activity module." };

  const performedBy = queryString(request, "performedBy");
  const businessAccountId = queryString(request, "businessAccountId");
  const entityId = queryString(request, "entityId");
  for (const [label, value] of [
    ["staff member", performedBy],
    ["business account", businessAccountId],
    ["entity", entityId]
  ] as const) {
    if (value && !mongoose.Types.ObjectId.isValid(value)) return { error: `Choose a valid ${label}.` };
  }

  const action = queryString(request, "action").slice(0, 120);
  if (action && !isActivityActionVisible(action)) {
    return { error: "That activity type is not available." };
  }

  const entityType = queryString(request, "entityType").slice(0, 80);
  if (entityType && EXCLUDED_AUDIT_ENTITY_TYPES.has(entityType as never)) {
    return { error: "That activity type is not available." };
  }

  return {
    dateFrom: dateRange.dateFrom,
    dateTo: dateRange.dateTo,
    performedBy: performedBy || undefined,
    module: (module || undefined) as ActivityModuleKey | undefined,
    action: action || undefined,
    businessAccountId: businessAccountId || undefined,
    entityType: entityType || undefined,
    entityId: entityId || undefined,
    search: queryString(request, "search").slice(0, 120) || undefined,
    page: listWindow(request, null).page,
    limit
  };
}

function detailsText(row: ActivityRow) {
  const text = JSON.stringify(row.metadata);
  return text.length > 32000 ? `${text.slice(0, 32000)}…` : text;
}

const activityExportColumns: Array<ExportColumn<ActivityRow>> = [
  { header: "When", value: (row) => row.performedAt, width: 20 },
  { header: "Module", value: (row) => row.moduleLabel, width: 18 },
  { header: "Activity", value: (row) => row.actionLabel, width: 32 },
  { header: "Action", value: (row) => row.actionDisplayKey, width: 32 },
  { header: "User", value: (row) => row.actor.name, width: 22 },
  { header: "Email", value: (row) => row.actor.email, width: 26 },
  { header: "Employee code", value: (row) => row.actor.employeeCode, width: 16 },
  { header: "Role", value: (row) => row.actor.role, width: 14 },
  {
    header: "Business account",
    value: (row) => row.businessAccount
      ? `${row.businessAccount.companyName || row.businessAccount.accountId} (${row.businessAccount.accountId})`
      : "",
    width: 30
  },
  { header: "Entity", value: (row) => row.entityTypeLabel, width: 22 },
  { header: "Entity ID", value: (row) => row.entityId, width: 26 },
  { header: "Details", value: (row) => detailsText(row), width: 60 }
];

export async function getActivityMetaController(_request: Request, response: Response): Promise<Response> {
  return response.status(200).json({ success: true, ...await getActivityMeta() });
}

export async function listActivityController(request: Request, response: Response): Promise<Response> {
  const userId = authenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });

  const format = exportFormat(request);
  const window = listWindow(request, format, 30);
  const parsed = parseFilters(request, window.limit);
  if ("error" in parsed) return response.status(400).json({ success: false, message: parsed.error });

  if (format) {
    const rows = await listActivityForExport(parsed);
    await recordAudit({
      action: "ACTIVITY_LOG_EXPORTED",
      entityType: "USER",
      entityId: userId,
      performedBy: userId,
      metadata: {
        format,
        rowCount: rows.length,
        dateFrom: parsed.dateFrom || null,
        dateTo: parsed.dateTo || null,
        module: parsed.module ?? null,
        action: parsed.action ?? null,
        businessAccountId: parsed.businessAccountId ?? null,
        search: parsed.search ?? null
      }
    });

    return sendTableExport(response, format, {
      title: "Activity Log",
      columns: activityExportColumns,
      rows,
      appliedFilters: describeFilters({
        From: parsed.dateFrom,
        To: parsed.dateTo,
        Module: parsed.module,
        Activity: parsed.action,
        "Business account": parsed.businessAccountId,
        Search: parsed.search
      })
    });
  }

  const result = await listActivity({ ...parsed, page: window.page });
  return response.status(200).json({
    success: true,
    ...result,
    filters: {
      modules: activityModules
    }
  });
}
