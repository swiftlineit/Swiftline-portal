import mongoose from "mongoose";
import { AuditLog, type IAuditLog } from "../../models/auditLog.model.js";
import { BusinessAccount } from "../../models/businessAccount.model.js";
import { BusinessAccountMember } from "../../models/businessAccountMember.model.js";
import { roleValues, User } from "../../models/user.model.js";
import { dateRangeCondition } from "../../utils/dateRangeFilter.js";
import {
  activityModuleFilter,
  activityModules,
  auditActionLabel,
  auditActionModule,
  EXCLUDED_AUDIT_ACTIONS,
  EXCLUDED_AUDIT_ENTITY_TYPES,
  type ActivityModuleKey
} from "../audit/auditActionCatalog.js";
import { sanitizeAuditMetadata } from "../audit/auditSanitizer.js";

export type ActivityFilters = {
  dateFrom?: string;
  dateTo?: string;
  performedBy?: string;
  module?: ActivityModuleKey;
  action?: string;
  businessAccountId?: string;
  entityType?: string;
  entityId?: string;
  search?: string;
  page: number;
  limit: number;
};

export type ActivityActor = {
  id: string;
  role: string;
  name: string;
  email: string;
  employeeCode: string;
};

export type ActivityBusinessAccount = {
  id: string;
  accountId: string;
  companyName: string;
};

export type ActivityRow = {
  id: string;
  action: string;
  actionLabel: string;
  module: ActivityModuleKey;
  moduleLabel: string;
  entityType: string;
  entityId: string;
  performedAt: Date;
  actor: ActivityActor;
  businessAccount: ActivityBusinessAccount | null;
  metadata: Record<string, unknown>;
};

type LeanAuditLog = Pick<
  IAuditLog,
  "action" | "entityType" | "entityId" | "performedBy" | "performedAt" | "metadata"
  | "businessAccountId" | "actorRole" | "actorName" | "actorEmail" | "actorEmployeeCode"
> & { _id: mongoose.Types.ObjectId };

const moduleLabels = new Map(activityModules.map((module) => [module.key, module.label]));

/**
 * The one filter every Activity query starts from: this tenant's rows, minus
 * the legacy credit-ledger events that are no longer part of the product.
 */
function baseActivityFilter(): Record<string, unknown> {
  return {
    action: { $nin: [...EXCLUDED_AUDIT_ACTIONS] },
    entityType: { $nin: [...EXCLUDED_AUDIT_ENTITY_TYPES] }
  };
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function objectId(value: string | undefined): mongoose.Types.ObjectId | null {
  return value && mongoose.Types.ObjectId.isValid(value) ? new mongoose.Types.ObjectId(value) : null;
}

async function buildActivityFilter(filters: ActivityFilters): Promise<Record<string, unknown>> {
  // Callers validate these before they reach the query, but keeping the guard
  // here means a direct service call cannot accidentally re-enable credit rows.
  if (filters.action && EXCLUDED_AUDIT_ACTIONS.has(filters.action as never)) return { _id: { $in: [] } };
  if (filters.entityType && EXCLUDED_AUDIT_ENTITY_TYPES.has(filters.entityType as never)) return { _id: { $in: [] } };

  const clauses: Record<string, unknown>[] = [baseActivityFilter()];
  const dateRange = dateRangeCondition(filters.dateFrom, filters.dateTo);
  if (dateRange) clauses.push({ performedAt: dateRange });

  const actorId = objectId(filters.performedBy);
  if (actorId) clauses.push({ performedBy: actorId });

  const businessAccountId = objectId(filters.businessAccountId);
  if (businessAccountId) {
    // Rows written before the account link existed still belong to the account
    // when their actor is a member of it. Include those historical rows without
    // changing the businessAccountId stored on the audit trail.
    const members = await BusinessAccountMember.find({ businessAccount: businessAccountId })
      .select("user")
      .lean()
      .exec();
    const memberIds = [...new Set(members.map((member) => String(member.user)))]
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    const inferred = memberIds.length
      ? [{
          businessAccountId: null,
          $or: [
            { entityType: "USER", entityId: { $in: memberIds } },
            { performedBy: { $in: memberIds } }
          ]
        }]
      : [];
    clauses.push({
      $or: [
        { businessAccountId },
        ...inferred
      ]
    });
  }

  if (filters.module) clauses.push(activityModuleFilter(filters.module));
  if (filters.action) clauses.push({ action: filters.action });
  if (filters.entityType) clauses.push({ entityType: filters.entityType });

  const entityId = objectId(filters.entityId);
  if (entityId) clauses.push({ entityId });

  const search = filters.search?.trim().slice(0, 120);
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    const searchConditions: Record<string, unknown>[] = [
      { actorName: pattern },
      { actorEmail: pattern },
      { actorEmployeeCode: pattern },
      { "metadata.accountId": pattern },
      { "metadata.receiptNumber": pattern },
      { "metadata.invoiceNumber": pattern },
      { "metadata.internalReference": pattern },
      { "metadata.creditNoteNumber": pattern }
    ];
    if (mongoose.Types.ObjectId.isValid(search)) {
      searchConditions.push({ entityId: new mongoose.Types.ObjectId(search) });
    }
    clauses.push({ $or: searchConditions });
  }

  return clauses.length === 1 ? clauses[0]! : { $and: clauses };
}

async function resolveActors(rows: LeanAuditLog[]) {
  const missing = rows
    .filter((row) => !row.actorName && !row.actorEmail && !row.actorRole)
    .map((row) => row.performedBy)
    .filter(Boolean);
  if (!missing.length) return new Map<string, ActivityActor>();

  const users = await User.find({ _id: { $in: [...new Set(missing.map(String))] } })
    .select("name firstName lastName email role staffProfile.employeeCode")
    .lean()
    .exec();

  return new Map(users.map((user) => [
    String(user._id),
    {
      id: String(user._id),
      role: user.role ?? "",
      name: [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.name?.trim() || "",
      email: user.email ?? "",
      employeeCode: user.staffProfile?.employeeCode?.trim() ?? ""
    }
  ]));
}

async function resolveBusinessAccounts(
  rows: LeanAuditLog[],
  actors: Map<string, ActivityActor>
): Promise<{
  accounts: Map<string, ActivityBusinessAccount>;
  accountIdByRow: Map<string, string>;
}> {
  const accountIdByRow = new Map<string, string>();
  const accountIds = new Set<string>();
  const userByRow = new Map<string, string>();

  for (const row of rows) {
    if (row.businessAccountId instanceof mongoose.Types.ObjectId) {
      const accountId = String(row.businessAccountId);
      accountIdByRow.set(String(row._id), accountId);
      accountIds.add(accountId);
      continue;
    }

    const actorRole = row.actorRole || actors.get(String(row.performedBy))?.role || "";
    // Session history and older client actions predate the stored account link.
    // A user entity always identifies the person whose account we want; other
    // client actions fall back to the actor.
    const candidate = row.entityType === "USER"
      ? String(row.entityId)
      : actorRole === "client" ? String(row.performedBy) : "";
    if (candidate && mongoose.Types.ObjectId.isValid(candidate)) {
      userByRow.set(String(row._id), candidate);
    }
  }

  if (userByRow.size) {
    const userIds = [...new Set(userByRow.values())].map((id) => new mongoose.Types.ObjectId(id));
    const memberships = await BusinessAccountMember.find({ user: { $in: userIds } })
      .select("user businessAccount status")
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec();
    const currentStatuses = new Set(["active", "suspended", "invited", "pending_approval"]);
    const bestByUser = new Map<string, { accountId: string; current: boolean }>();
    for (const membership of memberships) {
      const userId = String(membership.user);
      const current = currentStatuses.has(membership.status);
      const existing = bestByUser.get(userId);
      if (!existing || (current && !existing.current)) {
        bestByUser.set(userId, { accountId: String(membership.businessAccount), current });
      }
    }
    for (const [rowId, userId] of userByRow) {
      const accountId = bestByUser.get(userId)?.accountId;
      if (!accountId) continue;
      accountIdByRow.set(rowId, accountId);
      accountIds.add(accountId);
    }
  }

  if (!accountIds.size) {
    return { accounts: new Map(), accountIdByRow };
  }

  const accounts = await BusinessAccount.find({ _id: { $in: [...accountIds] } })
    .select("accountId company.companyName")
    .lean()
    .exec();

  return {
    accounts: new Map(accounts.map((account) => [
      String(account._id),
      {
        id: String(account._id),
        accountId: account.accountId,
        companyName: account.company?.companyName?.trim() ?? ""
      }
    ])),
    accountIdByRow
  };
}

function serializeRows(
  rows: LeanAuditLog[],
  actors: Map<string, ActivityActor>,
  accounts: Map<string, ActivityBusinessAccount>,
  accountIdByRow: Map<string, string>
): ActivityRow[] {
  return rows.map((row) => {
    const module = auditActionModule(row.action);
    const actor = actors.get(String(row.performedBy)) ?? {
      id: String(row.performedBy),
      role: row.actorRole ?? "",
      name: row.actorName ?? "",
      email: row.actorEmail ?? "",
      employeeCode: row.actorEmployeeCode ?? ""
    };
    const accountId = accountIdByRow.get(String(row._id));
    return {
      id: String(row._id),
      action: row.action,
      actionLabel: auditActionLabel(row.action),
      module,
      moduleLabel: moduleLabels.get(module) ?? module,
      entityType: row.entityType,
      entityId: String(row.entityId),
      performedAt: row.performedAt,
      // Prefer the snapshot on the row. The fallback exists only for rows written
      // before snapshots were added, and is never used to overwrite history.
      actor: {
        ...actor,
        role: row.actorRole || actor.role,
        name: row.actorName || actor.name,
        email: row.actorEmail || actor.email,
        employeeCode: row.actorEmployeeCode || actor.employeeCode
      },
      businessAccount: accountId
        ? accounts.get(accountId) ?? null
        : null,
      metadata: sanitizeAuditMetadata(row.metadata)
    };
  });
}

export async function listActivity(filters: ActivityFilters): Promise<{
  activities: ActivityRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const filter = await buildActivityFilter(filters);
  const skip = (filters.page - 1) * filters.limit;

  const [rows, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ performedAt: -1, _id: -1 })
      .skip(skip)
      .limit(filters.limit)
      .lean<LeanAuditLog[]>()
      .exec(),
    AuditLog.countDocuments(filter).exec()
  ]);

  const actors = await resolveActors(rows);
  const { accounts, accountIdByRow } = await resolveBusinessAccounts(rows, actors);

  return {
    activities: serializeRows(rows, actors, accounts, accountIdByRow),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.limit))
    }
  };
}

export async function listActivityForExport(filters: ActivityFilters): Promise<ActivityRow[]> {
  const filter = await buildActivityFilter(filters);
  const rows = await AuditLog.find(filter)
    .sort({ performedAt: -1, _id: -1 })
    .limit(filters.limit)
    .lean<LeanAuditLog[]>()
    .exec();
  const actors = await resolveActors(rows);
  const { accounts, accountIdByRow } = await resolveBusinessAccounts(rows, actors);
  return serializeRows(rows, actors, accounts, accountIdByRow);
}

export async function getActivityMeta() {
  const [actions, users, accounts] = await Promise.all([
    AuditLog.distinct("action", baseActivityFilter()).exec(),
    User.find({ role: { $in: roleValues } })
      .select("name firstName lastName email role staffProfile.employeeCode")
      .sort({ firstName: 1, lastName: 1, name: 1 })
      .lean()
      .exec(),
    BusinessAccount.find({})
      .select("accountId company.companyName")
      .sort({ "company.companyName": 1, accountId: 1 })
      .lean()
      .exec()
  ]);

  const visibleActions = (actions as string[])
    .filter((action) => !EXCLUDED_AUDIT_ACTIONS.has(action as never))
    .map((action) => ({
      key: action,
      label: auditActionLabel(action as Parameters<typeof auditActionLabel>[0]),
      module: auditActionModule(action as Parameters<typeof auditActionModule>[0])
    }))
    .sort((left, right) => left.module.localeCompare(right.module) || left.label.localeCompare(right.label));

  return {
    modules: activityModules,
    actions: visibleActions,
    users: users.map((user) => ({
      id: String(user._id),
      role: user.role ?? "",
      name: [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.name?.trim() || "",
      email: user.email ?? "",
      employeeCode: user.staffProfile?.employeeCode?.trim() ?? ""
    })),
    businessAccounts: accounts.map((account) => ({
      id: String(account._id),
      accountId: account.accountId,
      companyName: account.company?.companyName?.trim() ?? ""
    }))
  };
}
