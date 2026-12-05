"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  FiActivity,
  FiChevronDown,
  FiRefreshCw,
  FiSearch,
  FiShield
} from "react-icons/fi";
import { DashboardLoading } from "@/components/DashboardShell";
import DateRangeFilter from "@/components/ui/DateRangeFilter";
import Pagination from "@/components/ui/Pagination";
import { TableToolbar } from "@/components/ui/TableToolbar";
import {
  ACTIVITY_PATH,
  activitySearchParams,
  getActivityMeta,
  listActivity,
  type ActivityMeta,
  type ActivityRow
} from "@/lib/activity";
import { emptyDateRange, type DateRange } from "@/lib/dateRange";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { useAdminUser } from "@/lib/useAdminUser";

const initialPagination = { page: 1, limit: 30, total: 0, totalPages: 1 };

function humanize(value: string) {
  return value
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** One styled select, shared so every filter keeps the same shape. */
function Dropdown({
  value,
  onChange,
  placeholder,
  disabled,
  children
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="relative min-w-0">
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-label={placeholder}
        className={`h-10 w-full appearance-none truncate rounded-xl border py-2 pl-3 pr-9 text-sm font-medium transition focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15 disabled:opacity-60 ${
          value
            ? "border-blue-900/40 bg-blue-50 text-blue-900"
            : "border-slate-300 bg-white text-slate-700 hover:border-slate-400"
        }`}
      >
        <option value="">{placeholder}</option>
        {children}
      </select>
      <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
    </div>
  );
}

function shortId(value: string) {
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

export default function ActivityPage() {
  const { user, loading } = useAdminUser();
  const [meta, setMeta] = useState<ActivityMeta | null>(null);
  const [metaError, setMetaError] = useState("");
  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [pagination, setPagination] = useState(initialPagination);
  const [dateRange, setDateRange] = useState<DateRange>(emptyDateRange);
  const [moduleKey, setModuleKey] = useState("");
  const [action, setAction] = useState("");
  const [performedBy, setPerformedBy] = useState("");
  const [businessAccountId, setBusinessAccountId] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(30);
  const [expandedId, setExpandedId] = useState("");
  const [dataLoading, setDataLoading] = useState(true);
  const [error, setError] = useState("");
  const requestId = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    getActivityMeta()
      .then((result) => {
        if (active) {
          setMeta(result);
          setMetaError("");
        }
      })
      .catch((caught) => {
        if (active) setMetaError(caught instanceof Error ? caught.message : "Filter options could not be loaded.");
      });
    return () => { active = false; };
  }, [user]);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setDataLoading(true);
    setError("");
    try {
      const result = await listActivity({
        dateFrom: dateRange.from || undefined,
        dateTo: dateRange.to || undefined,
        module: moduleKey || undefined,
        action: action || undefined,
        performedBy: performedBy || undefined,
        businessAccountId: businessAccountId || undefined,
        search: search || undefined,
        page,
        limit
      });
      if (requestId.current !== id) return;
      setActivities(result.activities);
      setPagination(result.pagination);
    } catch (caught) {
      if (requestId.current !== id) return;
      setActivities([]);
      setError(caught instanceof Error ? caught.message : "Activity could not be loaded.");
    } finally {
      if (requestId.current === id) setDataLoading(false);
    }
  }, [
    dateRange.from,
    dateRange.to,
    moduleKey,
    action,
    performedBy,
    businessAccountId,
    search,
    page,
    limit
  ]);

  useEffect(() => {
    if (user) void Promise.resolve().then(load);
  }, [user, load]);

  if (loading || !user) return <DashboardLoading />;

  const filterQuery = {
    dateFrom: dateRange.from || undefined,
    dateTo: dateRange.to || undefined,
    module: moduleKey || undefined,
    action: action || undefined,
    performedBy: performedBy || undefined,
    businessAccountId: businessAccountId || undefined,
    search: search || undefined
  };
  const actionOptions = (meta?.actions ?? []).filter((option) => !moduleKey || option.module === moduleKey);
  const activeFilters = [
    dateRange.from,
    dateRange.to,
    moduleKey,
    action,
    performedBy,
    businessAccountId,
    search
  ].filter(Boolean).length;

  function changeModule(value: string) {
    setModuleKey(value);
    setAction("");
    setPage(1);
  }

  function clearFilters() {
    setDateRange(emptyDateRange);
    setModuleKey("");
    setAction("");
    setPerformedBy("");
    setBusinessAccountId("");
    setSearchInput("");
    setSearch("");
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-[1600px]">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold text-slate-950">Activity</h1>
           
          </div>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Review recorded staff and client activity across shipments, prepaid payments, accounts, people, claims, and the help desk.
            Records are append-only and sensitive values are masked. Only administrators can access this page.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex h-10 items-center gap-2 rounded-4xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          <FiRefreshCw />
          Refresh
        </button>
      </div>

      {metaError ? (
        <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          {metaError} The feed still works; reload to restore the filter lists.
        </div>
      ) : null}

      {error ? (
        <div className="mb-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-3">
        <TableToolbar
          exportPath={ACTIVITY_PATH}
          exportParams={activitySearchParams(filterQuery)}
          exportName="activity-log"
          pageSize={limit}
          onPageSizeChange={(next) => {
            setLimit(next);
            setPage(1);
          }}
          rowCount={pagination.total}
        >
          <div className="w-full min-w-0 basis-full space-y-3 border-b border-slate-200 pb-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
              <div className="relative min-w-0 lg:flex-1">
                <FiSearch className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="Search user, account, receipt, invoice"
                  aria-label="Search activity"
                  className="h-10 w-full rounded-xl border border-slate-300 py-2 pl-10 pr-4 text-sm transition focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15"
                />
              </div>

              <div className="min-w-0 lg:shrink-0">
                <DateRangeFilter
                  value={dateRange}
                  onChange={(next) => {
                    setDateRange(next);
                    setPage(1);
                  }}
                />
              </div>

              {activeFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="h-10 shrink-0 rounded-xl px-3 text-sm font-semibold text-blue-900 hover:bg-blue-50"
                >
                  Clear filters ({activeFilters})
                </button>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Dropdown
                value={moduleKey}
                onChange={changeModule}
                placeholder="All modules"
                disabled={!meta}
              >
                {(meta?.modules ?? []).map((option) => (
                  <option key={option.key} value={option.key}>{option.label}</option>
                ))}
              </Dropdown>

              <Dropdown
                value={action}
                onChange={(value) => {
                  setAction(value);
                  setPage(1);
                }}
                placeholder="All activity types"
                disabled={!meta}
              >
                {actionOptions.map((option) => (
                  <option key={option.key} value={option.key}>{option.label}</option>
                ))}
              </Dropdown>

              <Dropdown
                value={performedBy}
                onChange={(value) => {
                  setPerformedBy(value);
                  setPage(1);
                }}
                placeholder="All users"
                disabled={!meta}
              >
                {(meta?.users ?? []).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name || option.email || option.id}
                    {option.employeeCode ? ` (${option.employeeCode})` : ""}
                  </option>
                ))}
              </Dropdown>

              <Dropdown
                value={businessAccountId}
                onChange={(value) => {
                  setBusinessAccountId(value);
                  setPage(1);
                }}
                placeholder="All business accounts"
                disabled={!meta}
              >
                {(meta?.businessAccounts ?? []).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.companyName || option.accountId} · {option.accountId}
                  </option>
                ))}
              </Dropdown>
            </div>
          </div>
        </TableToolbar>
      </div>

     

      {dataLoading && activities.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-semibold text-slate-500">
          Loading activity...
        </div>
      ) : activities.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="font-semibold text-slate-900">No activity matches these filters</p>
          <p className="mt-1 text-sm text-slate-500">Try a wider date range or clear a filter.</p>
        </div>
      ) : (
        <div className={`overflow-x-auto rounded-2xl border border-slate-200 bg-white ${dataLoading ? "opacity-60" : ""}`}>
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-100 text-xs font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">When</th>
                <th className="px-4 py-3">Activity</th>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Business account</th>
                <th className="hidden px-4 py-3 lg:table-cell">Entity</th>
                <th className="px-4 py-3 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {activities.map((row) => {
                const expanded = expandedId === row.id;
                const hasMetadata = Object.keys(row.metadata ?? {}).length > 0;
                return (
                  <RecordRows
                    key={row.id}
                    row={row}
                    expanded={expanded}
                    hasMetadata={hasMetadata}
                    onToggle={() => setExpandedId(expanded ? "" : row.id)}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!dataLoading && activities.length > 0 ? (
        <Pagination
          page={pagination.page}
          totalPages={pagination.totalPages}
          total={pagination.total}
          onPageChange={setPage}
        />
      ) : null}
    </div>
  );
}

function RecordRows({
  row,
  expanded,
  hasMetadata,
  onToggle
}: {
  row: ActivityRow;
  expanded: boolean;
  hasMetadata: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="align-top hover:bg-slate-50">
        <td className="whitespace-nowrap px-4 py-3 text-slate-600">
          {formatDashboardDateTime(row.performedAt)}
        </td>
        <td className="px-4 py-3">
          <p className="font-semibold text-slate-900">{row.actionLabel}</p>
          <p className="mt-0.5 text-xs text-slate-500">{row.moduleLabel}</p>
        </td>
        <td className="px-4 py-3">
          <p className="font-medium text-slate-800">{row.actor.name || "System"}</p>
          <p className="text-xs text-slate-500">
            {row.actor.employeeCode || row.actor.email || row.actor.role || "No staff snapshot"}
          </p>
        </td>
        <td className="px-4 py-3">
          {row.businessAccount ? (
            <>
              <p className="font-medium text-slate-800">
                {row.businessAccount.companyName || row.businessAccount.accountId}
              </p>
              <p className="text-xs text-slate-500">{row.businessAccount.accountId}</p>
            </>
          ) : (
            <span className="text-slate-400">-</span>
          )}
        </td>
        <td className="hidden px-4 py-3 lg:table-cell">
          <p className="font-medium text-slate-700">{row.entityTypeLabel || humanize(row.entityType)}</p>
          <p className="text-xs text-slate-400" title={row.entityId}>{shortId(row.entityId)}</p>
          {row.entityReference ? (
            <Link
              href={row.entityHref || "#"}
              className="mt-0.5 block font-mono text-[11px] font-semibold text-blue-900 hover:underline"
            >
              AWB {row.entityReference}
            </Link>
          ) : null}
        </td>
        <td className="px-4 py-3 text-right">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-blue-900 hover:bg-blue-50"
          >
            {expanded ? "Hide" : "View"}
            <FiChevronDown className={`transition ${expanded ? "rotate-180" : ""}`} />
          </button>
        </td>
      </tr>
      {expanded ? (
        <tr className="bg-slate-50">
          <td colSpan={6} className="px-4 py-4">
            <div className="grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
                <dt className="font-semibold text-slate-500">Entity</dt>
                <dd className="break-all text-slate-800">
                  {row.entityTypeLabel || humanize(row.entityType)}
                  <span className="mt-0.5 block font-mono text-[11px] text-slate-500">{row.entityId}</span>
                  {row.entityReference ? (
                    <Link
                      href={row.entityHref || "#"}
                      className="mt-0.5 block font-mono text-[11px] font-semibold text-blue-900 hover:underline"
                    >
                      AWB {row.entityReference}
                    </Link>
                  ) : null}
                </dd>
                <dt className="font-semibold text-slate-500">Email</dt>
                <dd className="break-all text-slate-800">{row.actor.email || "-"}</dd>
                <dt className="font-semibold text-slate-500">Role</dt>
                <dd className="text-slate-800">{humanize(row.actor.role) || "-"}</dd>
                <dt className="font-semibold text-slate-500">Employee code</dt>
                <dd className="text-slate-800">{row.actor.employeeCode || "-"}</dd>
                <dt className="font-semibold text-slate-500">Business account</dt>
                <dd className="break-all text-slate-800">
                  {row.businessAccount
                    ? `${row.businessAccount.companyName || row.businessAccount.accountId} (${row.businessAccount.accountId})`
                    : "-"}
                </dd>
              </dl>
              <div className="min-w-0">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Recorded details</p>
                {hasMetadata ? (
                  <pre className="max-h-80 overflow-auto rounded-xl border border-slate-200 bg-white p-3 text-[11px] leading-relaxed text-slate-700">
                    {JSON.stringify(row.metadata, null, 2)}
                  </pre>
                ) : (
                  <p className="rounded-xl border border-dashed border-slate-300 bg-white p-3 text-xs text-slate-500">
                    No extra details were recorded for this action.
                  </p>
                )}
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}