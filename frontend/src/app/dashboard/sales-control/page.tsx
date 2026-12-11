"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import {
  FiCalendar,
  FiCheckCircle,
  FiPackage,
  FiRefreshCw
} from "react-icons/fi";
import { DashboardLoading } from "@/components/DashboardShell";
import {
  SalesMetricCard,
  SalesPagination
} from "@/components/sales-control/SalesControlBits";
import { SALES_CONTROL_AREA } from "@/lib/roles";
import {
  createMySalesEntry,
  currentIstDate,
  currentIstMonth,
  formatAchievement,
  formatMinorMoney,
  formatSalesDate,
  formatSalesDateTime,
  formatSalesMonth,
  getMySalesSummary,
  listMySalesEntries,
  newSalesIdempotencyKey,
  progressWidth,
  rupeesToMinor,
  type MySalesSummary,
  type SalesEntry,
  type SalesPagination as Pagination
} from "@/lib/salesControl";
import { useAdminUser } from "@/lib/useAdminUser";

const PAGE_SIZE = 20;

export default function SalesControlPage() {
  const { user, loading } = useAdminUser(SALES_CONTROL_AREA);
  const [month, setMonth] = useState(currentIstMonth());
  const [summary, setSummary] = useState<MySalesSummary | null>(null);
  const [entries, setEntries] = useState<SalesEntry[]>([]);
  const [pagination, setPagination] = useState<Pagination>({ page: 1, limit: PAGE_SIZE, total: 0, pages: 1 });
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [clientName, setClientName] = useState("");
  const [boxes, setBoxes] = useState("");
  const [payment, setPayment] = useState("");
  const [saving, setSaving] = useState(false);
  const idempotencyKey = useRef<string | null>(null);

  const today = currentIstDate();
  const currentMonth = currentIstMonth();
  const isCurrentMonth = month === currentMonth;
  const metrics = summary?.metrics;
  const targetAssigned = Boolean(summary?.target);
  const todayBoxes = summary?.dailyTotals.find((total) => total.businessDate === today)?.boxes ?? 0;

  useEffect(() => {
    if (!user) return;
    let active = true;

    async function load() {
      setBusy(true);
      try {
        const [nextSummary, nextEntries] = await Promise.all([
          getMySalesSummary(month),
          listMySalesEntries({ month, page, limit: PAGE_SIZE })
        ]);
        if (!active) return;
        setSummary(nextSummary);
        setEntries(nextEntries.entries);
        setPagination(nextEntries.pagination);
      } catch (caughtError) {
        if (!active) return;
        toast.error(caughtError instanceof Error ? caughtError.message : "Sales control could not be loaded.");
      } finally {
        if (active) setBusy(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [month, page, reloadKey, user]);

  function changeMonth(value: string) {
    setMonth(value);
    setPage(1);
  }

  function changeField(setter: (value: string) => void, value: string) {
    setter(value);
    idempotencyKey.current = null;
  }

  async function submitEntry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !isCurrentMonth) return;

    const trimmedClient = clientName.trim();
    const parsedBoxes = Number(boxes);
    const paymentMinor = rupeesToMinor(payment);

    if (!trimmedClient) {
      toast.error("Enter the client or company name.");
      return;
    }
    if (!Number.isInteger(parsedBoxes) || parsedBoxes < 1) {
      toast.error("Enter a whole number of boxes, at least 1.");
      return;
    }
    if (paymentMinor == null || paymentMinor < 0) {
      toast.error("Enter a valid payment amount with up to two decimal places.");
      return;
    }

    idempotencyKey.current ??= newSalesIdempotencyKey();
    setSaving(true);
    try {
      await createMySalesEntry(
        { clientName: trimmedClient, boxes: parsedBoxes, paymentMinor },
        idempotencyKey.current
      );
      idempotencyKey.current = null;
      setClientName("");
      setBoxes("");
      setPayment("");
      toast.success(`Shipment recorded for ${today}.`);
      setPage(1);
      setReloadKey((value) => value + 1);
    } catch (caughtError) {
      toast.error(caughtError instanceof Error ? caughtError.message : "The shipment could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  if (loading || !user) return <DashboardLoading />;

  return (
    <div className="mx-auto max-w-8xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">My monthly performance</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            Record client shipments and track your progress against the monthly target set by your admin.
          </p>
        </div>

        <label className="block min-w-52 text-sm font-semibold text-slate-700">
          <div className="relative mt-2">
            <FiCalendar className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
            <input
              type="month"
              value={month}
              max={currentMonth}
              onChange={(event) => changeMonth(event.target.value)}
              className="h-11 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm font-normal outline-none focus:border-teal-700"
            />
          </div>
        </label>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(340px,1fr)]">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Monthly achievement</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">
                {summary?.employee.name ?? user.name ?? "My"} sales
              </h2>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
              {formatSalesMonth(month)}
            </span>
          </div>

          <div className="mt-6 flex items-end justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <span className="text-4xl font-semibold tracking-tight text-slate-900 sm:text-5xl">
                {metrics?.boxesReceived ?? 0}
              </span>
              <span className="text-xl text-slate-400">/ {metrics?.targetBoxes ?? "—"}</span>
            </div>
            <div className="text-right">
              <p className="text-2xl font-semibold text-teal-800">{formatAchievement(metrics?.achievementPercent)}</p>
              <p className="text-xs text-slate-500">of monthly target</p>
            </div>
          </div>

          <div className="mt-4 h-3 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-teal-700 transition-[width] duration-500"
              style={{ width: progressWidth(metrics?.achievementPercent) }}
            />
          </div>

          <p className="mt-3 text-sm text-slate-600">
            {targetAssigned && metrics?.remainingBoxes != null ? (
              metrics.remainingBoxes === 0 ? (
                <span className="font-semibold text-emerald-700">Monthly box target achieved.</span>
              ) : (
                <>
                  <span className="font-semibold text-slate-900">{metrics.remainingBoxes}</span> box
                  {metrics.remainingBoxes === 1 ? "" : "es"} remaining this month.
                </>
              )
            ) : (
              "Awaiting a monthly target from your admin."
            )}
          </p>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <SalesMetricCard
              label="Boxes received today (IST)"
              value={todayBoxes}
              hint={formatSalesMonth(month)}
              valueFirst
            />
            <SalesMetricCard
              label="Monthly payments received"
              value={formatMinorMoney(metrics?.paymentReceivedMinor)}
              hint={`${summary?.entriesCount ?? 0} recorded shipment${summary?.entriesCount === 1 ? "" : "s"}`}
              valueFirst
              align="right"
            />
            <SalesMetricCard
              label="Assigned margin / box (admin-set)"
              value={metrics?.marginPerBoxMinor == null ? "Not assigned" : formatMinorMoney(metrics.marginPerBoxMinor)}
              hint="Used only to estimate contribution"
              valueFirst
            />
            <SalesMetricCard
              label="Estimated contribution"
              value={formatMinorMoney(metrics?.estimatedContributionMinor)}
              hint={
                metrics?.contributionTargetMinor == null
                  ? "Contribution target not assigned"
                  : `Target: ${formatMinorMoney(metrics.contributionTargetMinor)}`
              }
              valueFirst
              align="right"
            />
          </div>

          <div className="mt-5 rounded-xl border border-sky-100 bg-sky-50 px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-sky-800">Monthly target reminder</p>
            <p className="mt-1 text-sm leading-6 text-sky-800">
              {!targetAssigned
                ? "Your monthly target has not been assigned yet. You can still record shipments."
                : metrics?.remainingBoxes === 0
                  ? "Target reached. Keep recording every shipment so the report stays accurate."
                  : `Reminder: ${metrics?.remainingBoxes ?? 0} boxes remaining. Keep your shipment records up to date.`}
            </p>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">New shipment</p>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">Record client shipment</h2>
          <p className="mt-1 text-sm text-slate-500">Enter three details only. Employee, date, and time are captured automatically.</p>

          <form className="mt-5 space-y-4" onSubmit={submitEntry}>
            <label className="block text-sm font-semibold text-slate-700">
              Client name
              <input
                value={clientName}
                onChange={(event) => changeField(setClientName, event.target.value)}
                maxLength={150}
                placeholder="Enter client or company name"
                className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
              />
            </label>

            <label className="block text-sm font-semibold text-slate-700">
              Number of boxes received
              <input
                type="number"
                min={1}
                step={1}
                value={boxes}
                onChange={(event) => changeField(setBoxes, event.target.value)}
                placeholder="e.g. 4"
                className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
              />
            </label>

            <label className="block text-sm font-semibold text-slate-700">
              Payment received (INR)
              <input
                inputMode="decimal"
                value={payment}
                onChange={(event) => changeField(setPayment, event.target.value)}
                placeholder="e.g. 5000.00"
                className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
              />
            </label>

            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs leading-5 text-slate-600">
              <p className="flex items-center gap-2 font-semibold text-slate-800">
                <FiCheckCircle className="size-4 text-emerald-600" />
                Recording for today, {formatSalesDate(today)}
              </p>
              <p className="mt-1">Entries can only be recorded for the current IST day. Past months are read-only.</p>
            </div>

            <button
              type="submit"
              disabled={saving || !isCurrentMonth}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-800 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? <FiRefreshCw className="size-4 animate-spin" /> : null}
              {saving ? "Saving shipment..." : "Save shipment"}
            </button>

            {!isCurrentMonth ? (
              <p className="text-xs font-semibold text-amber-700">
                Switch to {formatSalesMonth(currentMonth)} to record a new shipment.
              </p>
            ) : null}
          </form>
        </section>
      </div>

      <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">My shipment records</h2>
            <p className="mt-1 text-sm text-slate-500">
              {formatSalesMonth(month)} · {pagination.total} record{pagination.total === 1 ? "" : "s"}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] table-fixed text-center text-sm">
            <colgroup>
              <col className="w-1/5" />
              <col className="w-1/5" />
              <col className="w-1/5" />
              <col className="w-1/5" />
              <col className="w-1/5" />
            </colgroup>
            <thead>
              <tr className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3 text-left align-middle font-semibold">Date / time (IST)</th>
                <th className="px-4 py-3 text-center align-middle font-semibold">Client</th>
                <th className="px-4 py-3 text-center align-middle font-semibold">Boxes</th>
                <th className="px-4 py-3 text-center align-middle font-semibold">Payment received</th>
                <th className="px-4 py-3 text-right align-middle font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 text-left align-middle text-slate-600">{formatSalesDateTime(entry.recordedAt)}</td>
                  <td className="break-words px-4 py-3 text-center align-middle font-semibold text-slate-900">{entry.clientName}</td>
                  <td className="px-4 py-3 text-center align-middle tabular-nums text-slate-700">{entry.boxes}</td>
                  <td className="px-4 py-3 text-center align-middle tabular-nums font-semibold text-slate-900">
                    {formatMinorMoney(entry.paymentMinor)}
                  </td>
                  <td className="px-4 py-3 text-right align-middle">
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
                </tr>
              ))}
              {!busy && entries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center">
                    <FiPackage className="mx-auto size-8 text-slate-300" />
                    <p className="mt-2 text-sm font-semibold text-slate-700">No shipments recorded yet.</p>
                    <p className="mt-1 text-xs text-slate-500">Use the form above to add your first shipment for this month.</p>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <SalesPagination page={pagination.page} pages={pagination.pages} total={pagination.total} onPage={setPage} />
      </section>

    </div>
  );
}
