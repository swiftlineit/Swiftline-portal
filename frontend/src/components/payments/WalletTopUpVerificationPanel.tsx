"use client";

import { useEffect, useRef, useState } from "react";
import { FiCheck, FiClock, FiX } from "react-icons/fi";
import { toast } from "react-toastify";
import { useDialog } from "@/lib/useDialog";
import Pagination from "@/components/ui/Pagination";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { formatPaymentMoney } from "@/lib/paymentPresentation";
import {
  listWalletTopUps,
  reviewWalletTopUp,
  type WalletTopUp,
  type WalletTopUpCounts,
} from "@/lib/wallet";

const button =
  "inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-bold transition disabled:opacity-40";
const approveButton = `${button} border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800`;
const rejectButton = `${button} border-rose-200 bg-white text-rose-700 hover:bg-rose-50`;

export default function WalletTopUpVerificationPanel({
  status,
  refreshRevision,
  onCountsChange,
  onLoadingChange,
  onBusyChange,
}: {
  status: WalletTopUp["status"];
  refreshRevision: number;
  onCountsChange: (counts: WalletTopUpCounts) => void;
  onLoadingChange: (loading: boolean) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<{
    rows: WalletTopUp[];
    total: number;
    pages: number;
  } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState<{
    rows: WalletTopUp[];
    decision: "APPROVE" | "REJECT";
  } | null>(null);
  const [reason, setReason] = useState("");
  const [bankChecked, setBankChecked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reviewing = useRef(false);
  const dialogRef = useDialog<HTMLElement>(Boolean(target), () => {
    if (!reviewing.current) setTarget(null);
  });

  useEffect(() => {
    let active = true;
    onLoadingChange(true);
    void listWalletTopUps(status, page)
      .then((result) => {
        if (!active) return;
        if (result.counts) onCountsChange(result.counts);
        if (page > result.totalPages) {
          setPage(result.totalPages);
          return;
        }
        setData({
          rows: result.topUps,
          pages: result.totalPages,
          total: result.total,
        });
        setSelected((ids) =>
          ids.filter((id) =>
            result.topUps.some(
              (row) => row._id === id && row.status === "SUBMITTED",
            ),
          ),
        );
        setError("");
        setLoading(false);
        onLoadingChange(false);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setData(null);
        setSelected([]);
        setError(
          caught instanceof Error
            ? caught.message
            : "Wallet requests could not be loaded.",
        );
        setLoading(false);
        onLoadingChange(false);
      });
    return () => {
      active = false;
    };
  }, [
    status,
    page,
    revision,
    refreshRevision,
    onCountsChange,
    onLoadingChange,
  ]);

  function refresh() {
    setLoading(true);
    setRevision((value) => value + 1);
  }

  function openReview(rows: WalletTopUp[], decision: "APPROVE" | "REJECT") {
    if (!rows.length || reviewing.current) return;
    setTarget({ rows, decision });
    setBankChecked(false);
    setReason("");
    setError("");
  }

  async function submitReview(decision: "APPROVE" | "REJECT") {
    if (
      !target ||
      reviewing.current ||
      (decision === "APPROVE" ? !bankChecked : reason.trim().length < 3)
    )
      return;
    reviewing.current = true;
    setBusy(true);
    onBusyChange(true);
    const failed: string[] = [];
    const failures: string[] = [];
    // Each request uses the existing authorized, idempotent financial transaction.
    // A partial failure never undoes an approval or retries successful rows.
    for (const row of target.rows) {
      try {
        await reviewWalletTopUp(row._id, decision, reason);
      } catch (caught) {
        failed.push(row._id);
        failures.push(
          `${row.utr}: ${caught instanceof Error ? caught.message : "Review failed."}`,
        );
      }
    }
    const succeeded = target.rows.length - failed.length;
    if (succeeded)
      toast.success(
        `${succeeded} top-up${succeeded === 1 ? "" : "s"} ${decision === "APPROVE" ? "verified." : "rejected."}`,
      );
    setSelected(failed);
    setTarget(null);
    setBusy(false);
    onBusyChange(false);
    reviewing.current = false;
    // Keep failure details visible independently of the queue refresh.
    if (failures.length)
      toast.error(
        `${failed.length} request(s) could not be reviewed. ${failures[0]}`,
      );
    refresh();
  }

  const rows = data?.rows ?? [];
  const eligible = rows.filter((row) => row.status === "SUBMITTED");
  const allSelected =
    eligible.length > 0 && eligible.every((row) => selected.includes(row._id));
  function toggle(id: string) {
    setSelected((ids) =>
      ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id],
    );
  }

  return (
    <section aria-label="Wallet top-up verification" className="space-y-4">
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-950">
        New top-ups can be spent while verification is pending. Rejecting a transfer reverses unspent funds and places shipments paid from the rejected amount on hold until the shortfall is settled.
      </p>
      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      ) : null}
      {selected.length > 0 && !loading ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#0D1282]/20 bg-[#0D1282]/5 px-4 py-3">
          <p className="text-sm font-bold text-[#0D1282]">
            {selected.length} top-up{selected.length === 1 ? "" : "s"} selected
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelected([])}
              className={`${button} border-slate-300 bg-white text-slate-700`}
            >
              Clear
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                openReview(
                  eligible.filter((row) => selected.includes(row._id)),
                  "REJECT",
                )
              }
              className={rejectButton}
            >
              <FiX aria-hidden />
              Reject selected
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                openReview(
                  eligible.filter((row) => selected.includes(row._id)),
                  "APPROVE",
                )
              }
              className={approveButton}
            >
              <FiCheck aria-hidden />
              Verify selected
            </button>
          </div>
        </div>
      ) : null}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {loading ? (
          <div
            role="status"
            className="flex min-h-52 items-center justify-center gap-2 text-sm font-semibold text-slate-500"
          >
            <FiClock aria-hidden />
            Loading wallet top-ups...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-100 text-xs uppercase text-slate-600">
                <tr>
                  <th className="w-12 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Select all wallet top-ups awaiting review"
                      checked={allSelected}
                      disabled={busy || !eligible.length}
                      onChange={() =>
                        setSelected(
                          allSelected ? [] : eligible.map((row) => row._id),
                        )
                      }
                      className="h-4 w-4 accent-[#0D1282]"
                    />
                  </th>
                  {[
                    "Submitted",
                    "Business account",
                    "UTR / collection account",
                    "Amount",
                    "Status",
                    "Action",
                  ].map((label) => (
                    <th key={label} className="px-4 py-3 font-semibold">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.map((row) => (
                  <tr
                    key={row._id}
                    className={`align-top ${selected.includes(row._id) ? "bg-[#0D1282]/5" : "hover:bg-slate-50"}`}
                  >
                    <td className="px-4 py-4">
                      <input
                        type="checkbox"
                        aria-label={`Select wallet top-up ${row.utr}`}
                        checked={selected.includes(row._id)}
                        disabled={busy || row.status !== "SUBMITTED"}
                        onChange={() => toggle(row._id)}
                        className="h-4 w-4 accent-[#0D1282]"
                      />
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 text-xs text-slate-600">
                      {formatDashboardDateTime(row.createdAt)}
                    </td>
                    <td className="px-4 py-4 font-medium text-slate-800">
                      {row.businessAccountName}
                    </td>
                    <td className="px-4 py-4">
                      <p className="break-all font-semibold">{row.utr}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {row.payeeSnapshot.payeeName}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 font-semibold">
                      {formatPaymentMoney(row.amountMinor)}
                    </td>
                    <td className="px-4 py-4">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${row.status === "APPROVED" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : row.status === "REJECTED" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-amber-200 bg-amber-50 text-amber-800"}`}
                      >
                        {row.status === "SUBMITTED"
                          ? "Awaiting review"
                          : row.status.toLowerCase()}
                      </span>
                      {row.rejectionReason ? (
                        <p className="mt-1 break-words text-xs text-rose-700">
                          {row.rejectionReason}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-4">
                      {row.status === "SUBMITTED" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openReview([row], "APPROVE")}
                          className="font-semibold text-[#0D1282] hover:underline"
                        >
                          Review
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {!rows.length ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-12 text-center text-slate-500"
                    >
                      {error
                        ? "Queue unavailable. Refresh to try again."
                        : "No top-up requests found."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {!loading && data ? (
        <Pagination
          page={page}
          totalPages={data.pages}
          total={data.total}
          onPageChange={(next) => {
            if (!busy) {
              setPage(next);
              setSelected([]);
              setData(null);
              setLoading(true);
            }
          }}
        />
      ) : null}
      {target ? (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/40 p-4"
          role="presentation"
        >
          <section
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="wallet-review-title"
            className="max-h-[85dvh] w-full max-w-xl space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl"
          >
            <h2 id="wallet-review-title" className="text-lg font-semibold">
              Review wallet top-up{target.rows.length === 1 ? "" : "s"}
            </h2>
            <p className="text-sm text-slate-600">
              Match each UTR, collection account and exact amount with the bank
              record before approval.
            </p>
            <ul className="max-h-56 divide-y divide-slate-200 overflow-y-auto rounded-xl border border-slate-200 px-3">
              {target.rows.map((row) => (
                <li key={row._id} className="space-y-1 py-3 text-sm">
                  <p className="font-semibold">
                    {row.businessAccountName} ·{" "}
                    {formatPaymentMoney(row.amountMinor)}
                  </p>
                  <p className="break-all">UTR: {row.utr}</p>
                  <p className="break-words text-xs text-slate-500">
                    {row.payeeSnapshot.payeeName} · {row.payeeSnapshot.upiId}
                  </p>
                </li>
              ))}
            </ul>
            <p className="text-sm font-semibold">
              Total:{" "}
              {formatPaymentMoney(
                target.rows.reduce((sum, row) => sum + row.amountMinor, 0),
              )}
            </p>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={bankChecked}
                disabled={busy}
                onChange={(event) => setBankChecked(event.target.checked)}
                className="mt-1 h-4 w-4 accent-[#0D1282]"
              />
              I checked the bank transaction and confirmed each selected UTR and
              exact amount were received.
            </label>
            <label className="block text-sm font-medium">
              Rejection reason
              <textarea
                value={reason}
                disabled={busy}
                maxLength={500}
                onChange={(event) => setReason(event.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-sm"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !bankChecked}
                onClick={() => void submitReview("APPROVE")}
                className={approveButton}
              >
                Approve and add funds
              </button>
              <button
                type="button"
                disabled={busy || reason.trim().length < 3}
                onClick={() => void submitReview("REJECT")}
                className={rejectButton}
              >
                Reject
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setTarget(null)}
                className={`${button} border-slate-300 bg-white text-slate-700`}
              >
                Close
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </section>
  );
}
