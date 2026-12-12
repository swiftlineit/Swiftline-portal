"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { FiClock, FiRefreshCw, FiSave, FiX } from "react-icons/fi";
import {
  createEntryCorrection,
  formatMinorMoney,
  formatSalesDate,
  formatSalesDateTime,
  listEntryCorrections,
  minorToRupeesInput,
  newSalesIdempotencyKey,
  rupeesToMinor,
  type SalesCorrection,
  type SalesEntry
} from "@/lib/salesControl";

export function CorrectionDialog({
  entry,
  onClose,
  onSaved
}: {
  entry: SalesEntry;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [clientName, setClientName] = useState(entry.clientName);
  const [boxes, setBoxes] = useState(String(entry.boxes));
  const [payment, setPayment] = useState(minorToRupeesInput(entry.paymentMinor));
  const [totalMargin, setTotalMargin] = useState(
    entry.totalMarginMinor == null ? "" : minorToRupeesInput(entry.totalMarginMinor)
  );
  const [reason, setReason] = useState("");
  const [history, setHistory] = useState<SalesCorrection[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const idempotencyKey = useRef<string | null>(null);

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      try {
        const result = await listEntryCorrections(entry.id);
        if (active) setHistory(result.corrections);
      } catch (caughtError) {
        if (active) {
          toast.error(caughtError instanceof Error ? caughtError.message : "Correction history could not be loaded.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [entry.id]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose, saving]);

  function changeField(setter: (value: string) => void, value: string) {
    setter(value);
    idempotencyKey.current = null;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;

    const trimmedClient = clientName.trim();
    const parsedBoxes = Number(boxes);
    const paymentMinor = rupeesToMinor(payment);
    const totalMarginMinor = totalMargin.trim() === "" ? null : rupeesToMinor(totalMargin);
    if (!trimmedClient) {
      toast.error("Client name is required.");
      return;
    }
    if (!Number.isInteger(parsedBoxes) || parsedBoxes < 0) {
      toast.error("Corrected boxes must be a whole number, zero or more.");
      return;
    }
    if (paymentMinor == null) {
      toast.error("Enter a valid corrected payment with up to two decimal places.");
      return;
    }
    if (totalMargin.trim() !== "" && totalMarginMinor == null) {
      toast.error("Enter a valid corrected total margin achieved with up to two decimal places.");
      return;
    }
    if (entry.totalMarginMinor != null && totalMarginMinor == null) {
      toast.error("Enter the corrected total margin achieved. Use 0 if there is no margin.");
      return;
    }
    if (reason.trim().length < 3) {
      toast.error("Enter a reason of at least 3 characters for the correction.");
      return;
    }

    idempotencyKey.current ??= newSalesIdempotencyKey();
    setSaving(true);
    try {
      await createEntryCorrection(
        entry.id,
        {
          clientName: trimmedClient,
          boxes: parsedBoxes,
          paymentMinor,
          totalMarginMinor,
          reason: reason.trim()
        },
        idempotencyKey.current
      );
      onSaved("Sales entry corrected. The original record was preserved.");
      onClose();
    } catch (caughtError) {
      toast.error(caughtError instanceof Error ? caughtError.message : "The correction could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="correction-title"
        className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-t-2xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl"
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-200 bg-white px-5 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">Admin correction</p>
            <h2 id="correction-title" className="mt-1 text-lg font-semibold text-slate-900">
              Correct shipment for {entry.employee.name}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Recorded {formatSalesDateTime(entry.recordedAt)} · Business date {formatSalesDate(entry.businessDate)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            aria-label="Close correction dialog"
          >
            <FiX className="size-4" />
          </button>
        </div>

        <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <form className="space-y-4" onSubmit={submit}>
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-xs leading-5 text-amber-900">
              The original entry is never modified. Saving this form appends a new correction, and the effective values
              update everywhere.
            </div>

            <label className="block text-sm font-semibold text-slate-700">
              Client name
              <input
                value={clientName}
                onChange={(event) => changeField(setClientName, event.target.value)}
                maxLength={150}
                className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
              />
            </label>

            <label className="block text-sm font-semibold text-slate-700">
              Corrected boxes
              <input
                type="number"
                min={0}
                step={1}
                value={boxes}
                onChange={(event) => changeField(setBoxes, event.target.value)}
                className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
              />
            </label>

            <label className="block text-sm font-semibold text-slate-700">
              Corrected payment (INR)
              <input
                inputMode="decimal"
                value={payment}
                onChange={(event) => changeField(setPayment, event.target.value)}
                className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
              />
            </label>

            <label className="block text-sm font-semibold text-slate-700">
              Corrected total margin achieved (INR)
              <input
                inputMode="decimal"
                value={totalMargin}
                onChange={(event) => changeField(setTotalMargin, event.target.value)}
                placeholder="e.g. 1000.00"
                className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-normal outline-none focus:border-teal-700"
              />
              {entry.totalMarginMinor == null ? (
                <span className="mt-1 block text-xs font-normal leading-5 text-slate-500">
                  Leave blank if this shipment has no recorded margin.
                </span>
              ) : null}
            </label>

            <label className="block text-sm font-semibold text-slate-700">
              Reason for correction
              <textarea
                value={reason}
                onChange={(event) => changeField(setReason, event.target.value)}
                maxLength={500}
                rows={3}
                placeholder="Explain what was wrong and why it is being corrected"
                className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal outline-none focus:border-teal-700"
              />
            </label>

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-teal-800 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? <FiRefreshCw className="size-4 animate-spin" /> : <FiSave className="size-4" />}
                {saving ? "Saving correction..." : "Save correction"}
              </button>
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="inline-flex h-11 items-center justify-center rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </form>

          <section>
            <div className="flex items-center gap-2">
              <FiClock className="size-4 text-slate-500" />
              <h3 className="text-sm font-semibold text-slate-900">Correction history</h3>
            </div>
            {loading ? (
              <p className="mt-4 flex items-center gap-2 text-xs font-semibold text-slate-500">
                <FiRefreshCw className="size-4 animate-spin" />
                Loading history...
              </p>
            ) : history.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-slate-300 px-3 py-6 text-center text-xs text-slate-500">
                No corrections have been made to this entry.
              </p>
            ) : (
              <ol className="mt-3 space-y-3">
                {history.map((correction) => (
                  <li key={correction.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        {correction.boxes} boxes · {formatMinorMoney(correction.paymentMinor)} · Margin{" "}
                        {correction.totalMarginMinor == null ? "—" : formatMinorMoney(correction.totalMarginMinor)}
                      </span>
                      <span className="text-[11px] text-slate-500">{formatSalesDateTime(correction.correctedAt)}</span>
                    </div>
                    <p className="mt-1 text-xs font-semibold text-slate-700">{correction.clientName}</p>
                    <p className="mt-1 text-xs leading-5 text-slate-600">{correction.reason}</p>
                    <p className="mt-1 text-[11px] text-slate-500">By {correction.correctedBy?.name ?? "Admin"}</p>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
