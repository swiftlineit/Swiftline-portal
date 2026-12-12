"use client";

import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { FiChevronDown } from "react-icons/fi";
import {
  currentIstMonth,
  formatAchievement,
  formatMinorMoney,
  formatSalesMonth,
  getSalesHistory,
  shiftSalesMonth,
  type AdminSalesEmployee,
  type SalesHistoryMonth
} from "@/lib/salesControl";

export function SalesHistoryPanel({ employees }: { employees: AdminSalesEmployee[] }) {
  const currentMonth = currentIstMonth();
  const [fromMonth, setFromMonth] = useState(shiftSalesMonth(currentMonth, -5));
  const [toMonth, setToMonth] = useState(currentMonth);
  const [employeeId, setEmployeeId] = useState("");
  const [months, setMonths] = useState<SalesHistoryMonth[]>([]);
  const [loading, setLoading] = useState(true);

  const rangeError = fromMonth > toMonth ? "The start month must be on or before the end month." : "";
  const visibleMonths = rangeError ? [] : months;

  useEffect(() => {
    if (rangeError) toast.error(rangeError);
  }, [rangeError]);

  useEffect(() => {
    if (fromMonth > toMonth) return;
    let active = true;

    async function load() {
      setLoading(true);
      try {
        const result = await getSalesHistory({
          fromMonth,
          toMonth,
          employeeId: employeeId || undefined
        });
        if (active) setMonths(result.months);
      } catch (caughtError) {
        if (active) {
          setMonths([]);
          toast.error(caughtError instanceof Error ? caughtError.message : "Sales history could not be loaded.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [employeeId, fromMonth, toMonth]);

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
        <div className="flex items-start gap-3">

          <div>
            <h2 className="text-lg font-semibold text-slate-900">Historical report</h2>
            <p className="mt-1 text-sm text-slate-500">Compare up to 24 months at a time. Totals use current corrections.</p>
          </div>
        </div>

      </div>

      <div className="grid gap-3 border-b border-slate-200 bg-slate-50/60 px-4 py-4 sm:grid-cols-2 lg:grid-cols-4 sm:px-5">
        <label className="block text-sm font-semibold text-slate-700">
          From month
          <input
            type="month"
            value={fromMonth}
            max={toMonth}
            onChange={(event) => setFromMonth(event.target.value)}
            className="mt-2 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
          />
        </label>
        <label className="block text-sm font-semibold text-slate-700">
          To month
          <input
            type="month"
            value={toMonth}
            min={fromMonth}
            max={currentMonth}
            onChange={(event) => setToMonth(event.target.value)}
            className="mt-2 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
          />
        </label>
        <label className="block text-sm font-semibold text-slate-700 lg:col-span-2">
          Employee
          <span className="relative mt-2 block">
            <select
              value={employeeId}
              onChange={(event) => setEmployeeId(event.target.value)}
              className="h-10 w-full appearance-none rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-sm font-normal outline-none focus:border-teal-700"
            >
              <option value="">All employees</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.name}
                </option>
              ))}
            </select>
            <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
          </span>
        </label>
      </div>

      <div className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead>
            <tr className="bg-white text-xs uppercase tracking-wide text-slate-500">
              <th className="whitespace-nowrap px-4 py-3 font-semibold">Month</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Boxes / target</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Achievement</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Payments</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Est. contribution (admin margin)</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Recorded margin</th>
              <th className="whitespace-nowrap px-4 py-3 text-right font-semibold">Records</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleMonths.map((month) => (
              <tr key={month.month} className="hover:bg-slate-50/70">
                <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-900">{formatSalesMonth(month.month)}</td>
                <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">
                  {month.totals.boxesReceived} / {month.totals.targetBoxes || "—"}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums font-semibold text-teal-800">
                  {formatAchievement(month.totals.achievementPercent)}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">
                  {formatMinorMoney(month.totals.paymentReceivedMinor)}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">
                  {formatMinorMoney(month.totals.estimatedContributionMinor)}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">
                  {month.totals.recordedMarginMinor == null ? "—" : formatMinorMoney(month.totals.recordedMarginMinor)}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-700">{month.entriesCount}</td>
              </tr>
            ))}
            {!loading && visibleMonths.length === 0 && !rangeError ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                  No sales history for this range.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}
