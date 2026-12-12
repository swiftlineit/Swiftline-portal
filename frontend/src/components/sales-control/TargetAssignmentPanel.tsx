"use client";

import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { FiChevronDown, FiRefreshCw, FiSave } from "react-icons/fi";
import {
  formatMinorMoney,
  formatSalesDateTime,
  getSalesTarget,
  minorToRupeesInput,
  rupeesToMinor,
  saveSalesTarget,
  type AdminSalesEmployee,
  type SalesTarget
} from "@/lib/salesControl";

type TargetRecord = SalesTarget & { id: string; month: string };

export function TargetAssignmentPanel({
  month,
  employees,
  onSaved
}: {
  month: string;
  employees: AdminSalesEmployee[];
  onSaved: (message: string) => void;
}) {
  const [employeeId, setEmployeeId] = useState("");
  const [target, setTarget] = useState<TargetRecord | null>(null);
  const [boxes, setBoxes] = useState("");
  const [margin, setMargin] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;

    async function load() {
      if (!employeeId) {
        setTarget(null);
        setBoxes("");
        setMargin("");
        return;
      }
      setLoading(true);
      try {
        const result = await getSalesTarget(employeeId, month);
        if (!active) return;
        setTarget(result.target);
        setBoxes(result.target ? String(result.target.targetBoxes) : "");
        setMargin(result.target ? minorToRupeesInput(result.target.marginPerBoxMinor) : "");
      } catch (caughtError) {
        if (!active) return;
        setTarget(null);
        setBoxes("");
        setMargin("");
        toast.error(caughtError instanceof Error ? caughtError.message : "The target could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [employeeId, month]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!employeeId || saving) return;

    const parsedBoxes = Number(boxes);
    const marginMinor = rupeesToMinor(margin);
    if (!Number.isInteger(parsedBoxes) || parsedBoxes < 1) {
      toast.error("Enter a whole-number box target of at least 1.");
      return;
    }
    if (marginMinor == null) {
      toast.error("Enter a valid margin per box with up to two decimal places.");
      return;
    }

    setSaving(true);
    try {
      const result = await saveSalesTarget(employeeId, {
        month,
        targetBoxes: parsedBoxes,
        marginPerBoxMinor: marginMinor
      });
      setTarget(result.target);
      onSaved("Monthly target saved.");
    } catch (caughtError) {
      toast.error(caughtError instanceof Error ? caughtError.message : "The target could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="h-full rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start gap-3">
        {/* <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-800">
          <FiTarget className="size-5" />
        </span> */}
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Assign monthly target</h2>
          <p className="mt-1 text-sm leading-5 text-slate-500">
            Set the box target and admin margin for one employee. This admin margin is used for estimates; employees record the actual total margin on each shipment. Every revision is recorded with its previous values.
          </p>
        </div>
      </div>

      <form className="mt-5 space-y-4" onSubmit={submit}>
        <label className="block text-sm font-semibold text-slate-700">
          Employee
          <span className="relative mt-2 block">
            <select
              value={employeeId}
              onChange={(event) => {
                setEmployeeId(event.target.value);
              }}
              className="h-11 w-full appearance-none rounded-xl border border-slate-300 bg-white pl-3 pr-10 text-sm font-normal outline-none focus:border-teal-700"
            >
              <option value="">Choose an active employee</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.name}{employee.employeeCode ? ` (${employee.employeeCode})` : ""}
                  {employee.hasTarget ? " · target set" : ""}
                </option>
              ))}
            </select>
            <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
          </span>
        </label>

        {employeeId ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-semibold text-slate-700">
                Monthly box target
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={boxes}
                  onChange={(event) => setBoxes(event.target.value)}
                  disabled={loading}
                  placeholder="e.g. 500"
                  className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700 disabled:bg-slate-50"
                />
              </label>
              <label className="block text-sm font-semibold text-slate-700">
                Margin per box (INR)
                <input
                  inputMode="decimal"
                  value={margin}
                  onChange={(event) => setMargin(event.target.value)}
                  disabled={loading}
                  placeholder="e.g. 200.00"
                  className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700 disabled:bg-slate-50"
                />
              </label>
            </div>

            {loading ? (
              <p className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                <FiRefreshCw className="size-4 animate-spin" />
                Loading current target...
              </p>
            ) : target ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs leading-5 text-slate-600">
                Current: <span className="font-semibold text-slate-900">{target.targetBoxes} boxes</span> at{" "}
                <span className="font-semibold text-slate-900">{formatMinorMoney(target.marginPerBoxMinor)}</span> per box.
                Last updated {formatSalesDateTime(target.updatedAt)}.
              </div>
            ) : (
              <p className="rounded-xl border border-sky-100 bg-sky-50 px-3 py-3 text-xs font-semibold text-sky-800">
                No target is assigned for this employee in {month}.
              </p>
            )}

            <button
              type="submit"
              disabled={saving || loading}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-800 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? <FiRefreshCw className="size-4 animate-spin" /> : <FiSave className="size-4" />}
              {saving ? "Saving target..." : target ? "Update monthly target" : "Assign monthly target"}
            </button>
          </>
        ) : (
          <p className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">
            Choose an employee to view or assign their monthly target.
          </p>
        )}

        <p className="text-xs leading-5 text-slate-500">
          Margin is an estimate used for contribution reporting. It is not verified profit.
        </p>
      </form>
    </section>
  );
}
