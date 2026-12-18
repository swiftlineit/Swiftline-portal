"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { FiAlertCircle, FiCheck, FiCheckCircle, FiClock, FiFileText } from "react-icons/fi";
import { toast } from "react-toastify";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { formatPaymentMoney } from "@/lib/paymentPresentation";
import { applyWalletRecoveryFromBalance, listWalletRecoveries, settleWalletRecoveryOffline, type WalletRecovery } from "@/lib/wallet";

const buttonClass = "inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50";

export default function WalletRecoveryVerificationPanel({
  refreshRevision,
  onCountChange,
  onLoadingChange,
  onBusyChange,
}: {
  refreshRevision: number;
  onCountChange: (count: number) => void;
  onLoadingChange: (loading: boolean) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState<WalletRecovery[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [resolvedRequestKey, setResolvedRequestKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<WalletRecovery | null>(null);
  const [settlementMode, setSettlementMode] = useState<"WALLET" | "OFFLINE">("OFFLINE");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"CASH" | "UPI" | "BANK_TRANSFER">("UPI");
  const [reference, setReference] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const requestKey = `${page}:${revision}:${refreshRevision}`;
  const loading = resolvedRequestKey !== requestKey;

  useEffect(() => {
    let active = true;
    onLoadingChange(true);
    void listWalletRecoveries(page)
      .then((result) => {
        if (!active) return;
        if (page > result.totalPages) {
          setPage(result.totalPages);
          return;
        }
        setRows(result.recoveries);
        setTotal(result.total);
        setTotalPages(result.totalPages);
        setError("");
        onCountChange(result.total);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "Payment recoveries could not be loaded.");
        setRows([]);
      })
      .finally(() => {
        if (!active) return;
        setResolvedRequestKey(requestKey);
        onLoadingChange(false);
      });
    return () => { active = false; };
  }, [page, revision, refreshRevision, requestKey, onCountChange, onLoadingChange]);

  function openSettlement(row: WalletRecovery, mode: "WALLET" | "OFFLINE") {
    setTarget(row);
    setSettlementMode(mode);
    const amountMinor = mode === "WALLET"
      ? Math.min(row.outstandingMinor, row.verifiedWalletAvailableMinor)
      : row.outstandingMinor;
    setAmount((amountMinor / 100).toFixed(2));
    setMethod("UPI");
    setReference("");
    setConfirmed(false);
    setIdempotencyKey(crypto.randomUUID());
  }

  async function submitSettlement(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || !confirmed || busy) return;
    const amountMinor = Math.round(Number(amount) * 100);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > target.outstandingMinor || (settlementMode === "WALLET" && amountMinor > target.verifiedWalletAvailableMinor)) {
      setError(settlementMode === "WALLET"
        ? "Enter an amount within both the outstanding recovery and verified wallet balance."
        : "Enter an amount no greater than the outstanding recovery.");
      return;
    }
    setBusy(true);
    onBusyChange(true);
    setError("");
    try {
      if (settlementMode === "WALLET") {
        await applyWalletRecoveryFromBalance(target.id, { amountMinor, idempotencyKey });
        toast.success("Verified wallet funds applied to the payment recovery.");
      } else {
        await settleWalletRecoveryOffline(target.id, { amountMinor, method, reference: reference.trim() });
        toast.success("Offline payment recorded.");
      }
      setTarget(null);
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Offline payment could not be recorded.");
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <section aria-label="Wallet payment recoveries" className="space-y-4">
      <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <FiAlertCircle aria-hidden className="mt-0.5 shrink-0 text-amber-700" />
        <p>Approving a top-up verifies the funds but leaves them in the wallet. Choose when to apply verified wallet funds to a recovery, or record an offline payment after confirming it was received.</p>
      </div>
      {error ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</p> : null}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {loading ? (
          <div role="status" className="flex min-h-52 items-center justify-center gap-2 text-sm font-semibold text-slate-500"><FiClock aria-hidden className="animate-pulse" /> Loading payment recoveries...</div>
        ) : rows.length ? (
          <div className="divide-y divide-slate-100">
            {rows.map((row) => (
              <article key={row.id} className="flex flex-wrap items-center justify-between gap-4 p-4 sm:px-5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/dashboard/shipments/${encodeURIComponent(row.shipmentDraftId)}`} className="font-semibold text-[#0D1282] hover:underline">{row.shipmentReference}</Link>
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800">{row.status === "PARTIAL" ? "Partially settled" : "Open"}</span>
                  </div>
                  <p className="mt-1 truncate text-sm font-medium text-slate-800">{row.businessAccountName}</p>
                  <p className="mt-1 text-xs text-slate-500">{row.sourceType === "WALLET_TOP_UP" ? "Rejected wallet top-up" : "Rejected shipment QR payment"} · {row.sourceReference} · {formatDashboardDateTime(row.createdAt)}</p>
                  <p className="mt-1 text-xs text-slate-500">Received {formatPaymentMoney(row.amountMinor)} · settled {formatPaymentMoney(row.recoveredMinor)}</p>
                  <p className="mt-1 text-xs font-medium text-slate-600">Verified wallet funds available: {formatPaymentMoney(row.verifiedWalletAvailableMinor)}</p>
                </div>
                <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:justify-end">
                  <div className="text-left sm:text-right">
                    <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Outstanding</p>
                    <p className="text-base font-bold tabular-nums text-slate-950">{formatPaymentMoney(row.outstandingMinor)}</p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" disabled={row.verifiedWalletAvailableMinor <= 0} onClick={() => openSettlement(row, "WALLET")} className={`${buttonClass} border-[#0D1282] bg-[#0D1282] text-white hover:bg-[#090d66]`}>
                      <FiCheck aria-hidden /> Use wallet funds
                    </button>
                    <button type="button" onClick={() => openSettlement(row, "OFFLINE")} className={`${buttonClass} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
                      <FiFileText aria-hidden /> Record offline payment
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div role="status" className="flex min-h-52 flex-col items-center justify-center px-6 py-8 text-center">
            <FiCheckCircle aria-hidden className="mb-3 size-8 text-emerald-500" />
            <p className="text-sm font-semibold text-slate-900">No open payment recoveries</p>
            <p className="mt-1 max-w-sm text-xs leading-5 text-slate-500">Shipments affected by rejected top-ups or mixed QR payments will appear here until the shortfall is settled.</p>
          </div>
        )}
        <footer className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/60 px-4 py-3 text-xs text-slate-600 sm:px-5">
          <span>{total} open {total === 1 ? "recovery" : "recoveries"} · Page {page} of {totalPages}</span>
          <div className="flex gap-2">
            <button type="button" disabled={loading || page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className={`${buttonClass} border-slate-300 bg-white text-slate-700`}>Previous</button>
            <button type="button" disabled={loading || page >= totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))} className={`${buttonClass} border-slate-300 bg-white text-slate-700`}>Next</button>
          </div>
        </footer>
      </div>

      {target ? (
        <div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-slate-950/50 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setTarget(null); }}>
          <form onSubmit={(event) => void submitSettlement(event)} role="dialog" aria-modal="true" aria-labelledby="recovery-settlement-title" className="w-full max-w-lg space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[#0D1282]">{settlementMode === "WALLET" ? "Wallet settlement" : "Offline settlement"}</p>
              <h2 id="recovery-settlement-title" className="mt-1 text-lg font-semibold text-slate-950">{target.shipmentReference}</h2>
              <p className="mt-1 text-sm text-slate-500">{target.businessAccountName} · {formatPaymentMoney(target.outstandingMinor)} outstanding</p>
            </div>
            <label className="block text-sm font-medium text-slate-700">Amount (INR)
              <input required type="number" min="0.01" max={((settlementMode === "WALLET" ? Math.min(target.outstandingMinor, target.verifiedWalletAvailableMinor) : target.outstandingMinor) / 100).toFixed(2)} step="0.01" value={amount} onChange={(event) => { setAmount(event.target.value); setIdempotencyKey(crypto.randomUUID()); }} className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3" />
            </label>
            {settlementMode === "OFFLINE" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-medium text-slate-700">Payment method
                  <select value={method} onChange={(event) => setMethod(event.target.value as typeof method)} className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3">
                    <option value="UPI">UPI</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CASH">Cash</option>
                  </select>
                </label>
                <label className="text-sm font-medium text-slate-700">Reference / receipt number
                  <input required minLength={4} maxLength={120} value={reference} onChange={(event) => setReference(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3" />
                </label>
              </div>
            ) : <p className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-xs leading-5 text-blue-900">Only verified, unreserved wallet funds will be used. Pending top-ups cannot settle this recovery.</p>}
            <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-700">
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1 size-4 accent-[#0D1282]" />
              {settlementMode === "WALLET" ? "I confirm Swiftline should apply the verified wallet funds entered above to this payment recovery." : "I confirmed this payment was received and the reference matches the offline record."}
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => setTarget(null)} className={`${buttonClass} border-slate-300 bg-white text-slate-700`}>Cancel</button>
              <button type="submit" disabled={busy || !confirmed || (settlementMode === "OFFLINE" && reference.trim().length < 4)} className={`${buttonClass} border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800`}>{busy ? "Applying..." : settlementMode === "WALLET" ? "Apply wallet funds" : "Confirm payment received"}</button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
}
