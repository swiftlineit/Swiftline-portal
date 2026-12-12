"use client";

import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { BsCurrencyRupee } from "react-icons/bs";
import {
  FiCalendar,
  FiChevronDown,
  FiDownload,
  FiEdit3,
  FiPackage,
  FiRefreshCw,
  FiSearch,
  FiTrendingUp,
  FiUsers
} from "react-icons/fi";
import { DashboardLoading } from "@/components/DashboardShell";
import { CorrectionDialog } from "@/components/sales-control/CorrectionDialog";
import { SalesHistoryPanel } from "@/components/sales-control/SalesHistoryPanel";
import { SalesMetricCard, SalesPagination } from "@/components/sales-control/SalesControlBits";
import { TargetAssignmentPanel } from "@/components/sales-control/TargetAssignmentPanel";
import {
  currentIstMonth,
  downloadSalesCsv,
  formatAchievement,
  formatMinorMoney,
  formatSalesDate,
  formatSalesDateTime,
  formatSalesMonth,
  formatSignedMinorMoney,
  getAdminSalesCorrections,
  getAdminSalesSummary,
  listAdminSalesEmployees,
  listAdminSalesEntries,
  progressWidth,
  type AdminSalesEmployee,
  type AdminSalesSummary,
  type SalesCorrectionHistoryItem,
  type SalesEntry,
  type SalesPagination as Pagination
} from "@/lib/salesControl";
import { useAdminUser } from "@/lib/useAdminUser";

const PAGE_SIZE = 25;
const DAILY_PAGE_SIZE = 7;

export default function SalesControlAdminPage() {
  const { user, loading } = useAdminUser();
  const currentMonth = currentIstMonth();
  const [month, setMonth] = useState(currentMonth);
  const [employeeId, setEmployeeId] = useState("");
  const [clientInput, setClientInput] = useState("");
  const [appliedClient, setAppliedClient] = useState("");
  const [page, setPage] = useState(1);
  const [dailyPage, setDailyPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [summary, setSummary] = useState<AdminSalesSummary | null>(null);
  const [employees, setEmployees] = useState<AdminSalesEmployee[]>([]);
  const [assignableEmployees, setAssignableEmployees] = useState<AdminSalesEmployee[]>([]);
  const [entries, setEntries] = useState<SalesEntry[]>([]);
  const [pagination, setPagination] = useState<Pagination>({ page: 1, limit: PAGE_SIZE, total: 0, pages: 1 });
  const [corrections, setCorrections] = useState<SalesCorrectionHistoryItem[]>([]);
  const [busy, setBusy] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [correctionEntry, setCorrectionEntry] = useState<SalesEntry | null>(null);

  useEffect(() => {
    if (!user) return;
    let active = true;

    async function load() {
      setBusy(true);
      try {
        const [nextSummary, nextEntries, nextEmployees, nextCorrections] = await Promise.all([
          getAdminSalesSummary(month, employeeId || undefined),
          listAdminSalesEntries({
            month,
            employeeId: employeeId || undefined,
            client: appliedClient || undefined,
            page,
            limit: PAGE_SIZE
          }),
          listAdminSalesEmployees(month),
          getAdminSalesCorrections(month, employeeId || undefined)
        ]);
        if (!active) return;
        setSummary(nextSummary);
        setEntries(nextEntries.entries);
        setPagination(nextEntries.pagination);
        setEmployees(nextEmployees.employees);
        setAssignableEmployees(nextEmployees.assignableEmployees);
        setCorrections(nextCorrections.corrections);
      } catch (caughtError) {
        if (!active) return;
        toast.error(caughtError instanceof Error ? caughtError.message : "Sales reports could not be loaded.");
      } finally {
        if (active) setBusy(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [appliedClient, employeeId, month, page, reloadKey, user]);

  function refresh(message?: string) {
    if (message) toast.success(message);
    setReloadKey((value) => value + 1);
  }

  function changeMonth(value: string) {
    setMonth(value);
    setPage(1);
    setDailyPage(1);
  }

  function changeEmployee(value: string) {
    setEmployeeId(value);
    setPage(1);
    setDailyPage(1);
  }

  function applyClientFilter(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAppliedClient(clientInput.trim());
    setPage(1);
  }

  function clearClientFilter() {
    setClientInput("");
    setAppliedClient("");
    setPage(1);
  }

  async function exportCsv() {
    if (downloading) return;
    setDownloading(true);
    try {
      const blob = await downloadSalesCsv({
        month,
        employeeId: employeeId || undefined,
        client: appliedClient || undefined
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `sales-control-${month}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success("CSV report downloaded.");
    } catch (caughtError) {
      toast.error(caughtError instanceof Error ? caughtError.message : "The CSV report could not be downloaded.");
    } finally {
      setDownloading(false);
    }
  }

  if (loading || !user) return <DashboardLoading />;

  const totals = summary?.totals;
  const targetHistory = (summary?.targetHistory ?? []).filter(
    (item) => !employeeId || item.employee.id === employeeId
  );
  const selectedEmployee = employees.find((employee) => employee.id === employeeId);
  const dailyTotalPages = Math.max(1, Math.ceil((summary?.dailyTotals.length ?? 0) / DAILY_PAGE_SIZE));
  const currentDailyPage = Math.min(dailyPage, dailyTotalPages);
  const pagedDailyTotals = (summary?.dailyTotals ?? []).slice(
    (currentDailyPage - 1) * DAILY_PAGE_SIZE,
    currentDailyPage * DAILY_PAGE_SIZE
  );

  return (
    <div className="mx-auto max-w-8xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">Management overview</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            Set individual monthly targets and review team results, corrections, and historical performance.
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          disabled={downloading}
          className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-800 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {downloading ? <FiRefreshCw className="size-4 animate-spin" /> : <FiDownload className="size-4" />}
          {downloading ? "Preparing CSV..." : "Download CSV"}
        </button>
      </div>

      <form
        onSubmit={applyClientFilter}
        className="mt-5 grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2 xl:grid-cols-[190px_240px_minmax(0,1fr)_auto]"
      >
        <label className="block text-sm font-semibold text-slate-700">
          Month
          <div className="relative mt-2">
            <FiCalendar className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
            <input
              type="month"
              value={month}
              max={currentMonth}
              onChange={(event) => changeMonth(event.target.value)}
              className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm font-normal outline-none focus:border-teal-700"
            />
          </div>
        </label>

        <label className="block text-sm font-semibold text-slate-700">
          Employee
          <span className="relative mt-2 block">
            <select
              value={employeeId}
              onChange={(event) => changeEmployee(event.target.value)}
              className="h-10 w-full appearance-none rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-sm font-normal outline-none focus:border-teal-700"
            >
              <option value="">All employees</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.name}
                  {employee.userStatus && employee.userStatus !== "active" ? ` (${employee.userStatus})` : ""}
                </option>
              ))}
            </select>
            <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
          </span>
        </label>

        <label className="block text-sm font-semibold text-slate-700">
          Client search
          <div className="relative mt-2">
            <FiSearch className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
            <input
              value={clientInput}
              onChange={(event) => setClientInput(event.target.value)}
              placeholder="Search by client name"
              className="h-10 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm font-normal outline-none focus:border-teal-700"
            />
          </div>
        </label>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <FiSearch className="size-4" />
            Apply
          </button>
          {appliedClient ? (
            <button
              type="button"
              onClick={clearClientFilter}
              className="inline-flex h-10 items-center justify-center rounded-xl px-3 text-sm font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              Clear
            </button>
          ) : null}
        </div>
      </form>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SalesMetricCard
          label="Monthly boxes"
          value={
            <>
              {totals?.boxesReceived ?? 0}
              <span className="text-lg font-normal text-slate-400"> / {totals?.targetBoxes || "—"}</span>
            </>
          }
          hint={`${formatAchievement(totals?.achievementPercent)} achieved${
            employeeId ? ` · ${selectedEmployee?.name ?? "selected employee"}` : ""
          }`}
          icon={<FiPackage className="size-4" />}
          accent="blue"
        />
        <SalesMetricCard
          label="Payments received"
          value={formatMinorMoney(totals?.paymentReceivedMinor)}
          hint={`${totals?.entriesCount ?? 0} shipment record${totals?.entriesCount === 1 ? "" : "s"}`}
          icon={<BsCurrencyRupee className="size-4" />}
          accent="teal"
        />
        <SalesMetricCard
          label="Est. contribution (admin margin)"
          value={formatMinorMoney(totals?.estimatedContributionMinor)}
          hint={`Target: ${formatMinorMoney(totals?.contributionTargetMinor)}${
            totals?.recordedMarginMinor == null ? "" : ` · Recorded: ${formatMinorMoney(totals.recordedMarginMinor)}`
          }`}
          icon={<FiTrendingUp className="size-4" />}
          accent="amber"
        />
        <SalesMetricCard
          label="Target coverage"
          value={`${totals?.employeesWithTarget ?? 0} with target`}
          hint={`${totals?.employeesWithoutTarget ?? 0} employee${
            totals?.employeesWithoutTarget === 1 ? "" : "s"
          } without a target`}
          icon={<FiUsers className="size-4" />}
          accent="slate"
        />
      </div>

      <div className="mt-5">
        <section className="w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Team performance</h2>
              <p className="mt-1 text-sm text-slate-500">
                {formatSalesMonth(month)} · {summary?.employees.length ?? 0} employee
                {summary?.employees.length === 1 ? "" : "s"} with targets or records
              </p>
            </div>

          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3 font-semibold">Employee</th>
                  <th className="whitespace-nowrap px-4 py-3 font-semibold">Boxes / target</th>
                  <th className="px-4 py-3 font-semibold">Achievement</th>
                  <th className="whitespace-nowrap px-4 py-3 font-semibold">Payments</th>
                  <th className="whitespace-nowrap px-4 py-3 font-semibold">Est. contribution (admin margin)</th>
                  <th className="whitespace-nowrap px-4 py-3 font-semibold">Recorded margin</th>
                  <th className="whitespace-nowrap px-4 py-3 font-semibold">Records</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(summary?.employees ?? []).map((row) => {
                  const selected = employeeId === row.employee.id;
                  return (
                    <tr key={row.employee.id} className={selected ? "bg-teal-50 shadow-[inset_4px_0_0_0_#0f766e]" : "hover:bg-slate-50/70"}>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{row.employee.name}</p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {row.employee.employeeCode || row.employee.email}
                          {row.employee.userStatus && row.employee.userStatus !== "active"
                            ? ` · ${row.employee.userStatus}`
                            : ""}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">
                        {row.metrics.boxesReceived} / {row.metrics.targetBoxes ?? "—"}
                      </td>
                      <td className="min-w-32 px-4 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-700">
                            {formatAchievement(row.metrics.achievementPercent)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full bg-teal-700"
                            style={{ width: progressWidth(row.metrics.achievementPercent) }}
                          />
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">
                        {formatMinorMoney(row.metrics.paymentReceivedMinor)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">
                        {formatMinorMoney(row.metrics.estimatedContributionMinor)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">
                        {row.metrics.recordedMarginMinor == null ? "—" : formatMinorMoney(row.metrics.recordedMarginMinor)}
                        {row.metrics.marginVarianceMinor != null ? (
                          <p className="mt-0.5 text-xs font-normal text-slate-500">
                            {formatSignedMinorMoney(row.metrics.marginVarianceMinor)} vs estimate
                          </p>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">
                        {row.entriesCount}
                      </td>
                    </tr>
                  );
                })}
                {summary && summary.employees.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center text-sm text-slate-500">
                      No targets or shipment records for {formatSalesMonth(month)} yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-[minmax(340px,1fr)_minmax(0,1.55fr)]">
        <div className="order-1 h-full xl:col-start-1 xl:row-start-1">
          <TargetAssignmentPanel
            month={month}
            employees={assignableEmployees}
            onSaved={(message) => refresh(message)}
          />
        </div>

        <section className="order-3 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm xl:col-span-2 xl:row-start-2">
          <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
            <h2 className="text-lg font-semibold text-slate-900">Target change history</h2>
            <p className="mt-1 text-sm text-slate-500">
              Every assignment and revision for {formatSalesMonth(month)}
              {employeeId ? ` · ${selectedEmployee?.name ?? "selected employee"}` : ""}
            </p>
          </div>
          <div className="max-h-80 overflow-y-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Employee</th>
                  <th className="px-4 py-3 font-semibold">Previous</th>
                  <th className="px-4 py-3 font-semibold">New</th>
                  <th className="px-4 py-3 font-semibold">Changed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {targetHistory.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{item.employee.name}</p>
                      <p className="mt-0.5 text-xs text-slate-500">{item.action === "SALES_TARGET_ASSIGNED" ? "Assigned" : "Revised"}</p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                      {item.previous
                        ? `${item.previous.targetBoxes} boxes · ${formatMinorMoney(item.previous.marginPerBoxMinor)}`
                        : "Not assigned"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs font-semibold text-slate-900">
                      {item.next
                        ? `${item.next.targetBoxes} boxes · ${formatMinorMoney(item.next.marginPerBoxMinor)}`
                        : "Not assigned"}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                      <p>{formatSalesDateTime(item.performedAt)}</p>
                      <p className="mt-0.5">By {item.performedBy}</p>
                    </td>
                  </tr>
                ))}
                {summary && targetHistory.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-sm text-slate-500">
                      No target changes recorded for this month.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>

        <section className="order-2 flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm xl:col-start-2 xl:row-start-1">
          <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
            <h2 className="text-lg font-semibold text-slate-900">Daily totals</h2>
            <p className="mt-1 text-sm text-slate-500">
              {employeeId ? `${selectedEmployee?.name ?? "Selected employee"} · ` : ""}
              {formatSalesMonth(month)}
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Date (IST)</th>
                  <th className="px-4 py-3 text-right font-semibold">Boxes</th>
                  <th className="px-4 py-3 text-right font-semibold">Payments</th>
                  <th className="px-4 py-3 text-right font-semibold">Recorded margin</th>
                  <th className="px-4 py-3 text-right font-semibold">Records</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedDailyTotals.map((day) => (
                  <tr key={day.businessDate} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">{formatSalesDate(day.businessDate)}</td>
                    <td className="px-4 py-3 text-right tabular-nums font-semibold text-slate-900">{day.boxes}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">
                      {formatMinorMoney(day.paymentMinor)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">
                      {day.recordedMarginMinor == null ? "—" : formatMinorMoney(day.recordedMarginMinor)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-700">{day.entriesCount}</td>
                  </tr>
                ))}
                {summary && summary.dailyTotals.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">
                      No shipments recorded.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
            <span>
              Page {currentDailyPage} of {dailyTotalPages} · {summary?.dailyTotals.length ?? 0} days
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDailyPage(currentDailyPage - 1)}
                disabled={currentDailyPage <= 1}
                className="inline-flex h-8 items-center rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                onClick={() => setDailyPage(currentDailyPage + 1)}
                disabled={currentDailyPage >= dailyTotalPages}
                className="inline-flex h-8 items-center rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        </section>
      </div>

      <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Team shipment records</h2>
            <p className="mt-1 text-sm text-slate-500">
              {formatSalesMonth(month)}
              {employeeId ? ` · ${selectedEmployee?.name ?? "selected employee"}` : ""}
              {appliedClient ? ` · client matches “${appliedClient}”` : ""}
              {` · ${pagination.total} record${pagination.total === 1 ? "" : "s"}`}
            </p>
          </div>

        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead>
              <tr className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3 font-semibold">Employee</th>
                <th className="whitespace-nowrap px-4 py-3 font-semibold">Date / time (IST)</th>
                <th className="px-4 py-3 font-semibold">Client</th>
                <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Boxes</th>
                <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Payment</th>
                <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Total margin achieved</th>
                <th className="whitespace-nowrap px-4 py-3 font-semibold">Status</th>
                <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{entry.employee.name}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{entry.employee.email}</p>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-600">{formatSalesDateTime(entry.recordedAt)}</td>
                  <td className="px-4 py-3 font-semibold text-slate-900">{entry.clientName}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-slate-700">{entry.boxes}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums font-semibold text-slate-900">
                    {formatMinorMoney(entry.paymentMinor)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">
                    {entry.totalMarginMinor == null ? "—" : formatMinorMoney(entry.totalMarginMinor)}
                  </td>
                  <td className="px-4 py-3">
                    {entry.corrected ? (
                      <span
                        className="inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800"
                        title={entry.correction?.reason}
                      >
                        Corrected
                      </span>
                    ) : (
                      <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
                        Recorded
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => setCorrectionEntry(entry)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                    >
                      <FiEdit3 className="size-3.5" />
                      Correct
                    </button>
                  </td>
                </tr>
              ))}
              {!busy && entries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center">
                    <FiPackage className="mx-auto size-8 text-slate-300" />
                    <p className="mt-2 text-sm font-semibold text-slate-700">No shipment records found.</p>
                    <p className="mt-1 text-xs text-slate-500">Try a different month, employee, or client search.</p>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <SalesPagination page={pagination.page} pages={pagination.pages} total={pagination.total} onPage={setPage} />
      </section>

      <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-slate-900">Correction history</h2>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Latest {corrections.length} correction{corrections.length === 1 ? "" : "s"} for {formatSalesMonth(month)}
            {employeeId ? ` · ${selectedEmployee?.name ?? "selected employee"}` : ""}. Original entries are preserved.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead>
              <tr className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3 font-semibold">Employee / date</th>
                <th className="px-4 py-3 font-semibold">Original</th>
                <th className="px-4 py-3 font-semibold">Corrected</th>
                <th className="px-4 py-3 font-semibold">Reason</th>
                <th className="whitespace-nowrap px-4 py-3 font-semibold">Corrected by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {corrections.map((correction) => (
                <tr key={correction.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{correction.employee.name}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{formatSalesDate(correction.businessDate)}</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    <p className="font-semibold text-slate-800">{correction.original.clientName}</p>
                    <p className="mt-0.5">
                      {correction.original.boxes} boxes · {formatMinorMoney(correction.original.paymentMinor)}
                    </p>
                    <p className="mt-0.5">
                      Margin: {correction.original.totalMarginMinor == null ? "—" : formatMinorMoney(correction.original.totalMarginMinor)}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    <p className="font-semibold text-slate-900">{correction.corrected.clientName}</p>
                    <p className="mt-0.5">
                      {correction.corrected.boxes} boxes · {formatMinorMoney(correction.corrected.paymentMinor)}
                    </p>
                    <p className="mt-0.5">
                      Margin: {correction.corrected.totalMarginMinor == null ? "—" : formatMinorMoney(correction.corrected.totalMarginMinor)}
                    </p>
                  </td>
                  <td className="max-w-xs px-4 py-3 text-xs leading-5 text-slate-600">{correction.reason}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                    <p className="font-semibold text-slate-700">{correction.correctedBy?.name ?? "Admin"}</p>
                    <p className="mt-0.5">{formatSalesDateTime(correction.correctedAt)}</p>
                  </td>
                </tr>
              ))}
              {corrections.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">
                    No corrections have been recorded for this month.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <div className="mt-5">
        <SalesHistoryPanel employees={employees} />
      </div>



      {correctionEntry ? (
        <CorrectionDialog
          entry={correctionEntry}
          onClose={() => setCorrectionEntry(null)}
          onSaved={(message) => refresh(message)}
        />
      ) : null}
    </div>
  );
}
