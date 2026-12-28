"use client";

import { useEffect, useRef, useState } from "react";
import { useDialog } from "@/lib/useDialog";
import { OperatorLoadingIndicator } from "./OperatorLoadingState";
import Image from "next/image";
import {
  getOperatorWallet,
  operatorPaymentPath,
  operatorPaymentRequest,
} from "@/lib/operatorPayments";
import type { WalletContext } from "@/lib/wallet";
import { formatPaymentMoney as money } from "@/lib/paymentPresentation";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { openLedgerDocument } from "@/lib/prepaidLedger";
import { card, input, button, Pager } from "./OperatorPaymentUi";

export default function BusinessWallet({
  slug,
  id,
  canTopUp,
  topUpOpen,
  onCloseTopUp,
  refreshKey,
  onChanged,
}: {
  slug: string;
  id: string;
  canTopUp: boolean;
  topUpOpen: boolean;
  onCloseTopUp: () => void;
  refreshKey: number;
  onChanged: () => void;
}) {
  const [data, setData] = useState<WalletContext | null>(null);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [amount, setAmount] = useState("");
  const [utr, setUtr] = useState("");
  const [qrId, setQrId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const modalOpen = canTopUp && topUpOpen && Boolean(data);
  const dialogRef = useDialog<HTMLDivElement>(modalOpen, () => { if (!busy) onCloseTopUp(); });
  useEffect(() => {
    if (!modalOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [modalOpen]);
  const key = useRef<{ signature: string; value: string } | null>(null);
  useEffect(() => {
    let active = true;
    void getOperatorWallet(slug, id, page)
      .then((result) => {
        if (active) {
          setData(result);
          setError("");
        }
      })
      .catch((caught: Error) => {
        if (active) setError(caught.message);
      });
    return () => {
      active = false;
    };
  }, [slug, id, page, revision, refreshKey]);
  const qr =
    data?.qrAccounts.find((row) => row.id === qrId) ?? data?.qrAccounts[0];
  async function addFunds(event: React.FormEvent) {
    event.preventDefault();
    const amountMinor = Math.round(Number(amount) * 100);
    if (!qr || !Number.isSafeInteger(amountMinor) || amountMinor <= 0)
      return setError("Enter a valid amount and select a QR account.");
    const body = {
      amountMinor,
      utr: utr.trim(),
      qrAccountId: qr.id,
      qrVersion: qr.version,
    };
    const signature = JSON.stringify(body);
    if (key.current?.signature !== signature)
      key.current = { signature, value: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      await operatorPaymentRequest(
        slug,
        `wallet/accounts/${encodeURIComponent(id)}/top-ups`,
        body,
        key.current.value,
      );
      setAmount("");
      setUtr("");
      key.current = null;
      setPage(1);
      setRevision((value) => value + 1);
      onChanged();
      onCloseTopUp();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The top-up could not be submitted.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      {error && !modalOpen ? (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
          <button
            className="ml-3 underline"
            onClick={() => setRevision((value) => value + 1)}
          >
            Retry
          </button>
        </p>
      ) : null}
      {!data ? (
        <OperatorLoadingIndicator label="Loading payments" className="min-h-[35vh]" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              ["Available", data.wallet.availableMinor],
              ["Held", data.wallet.heldMinor],
              ["Total", data.wallet.totalMinor],
            ].map(([label, value]) => (
              <div key={label} className={`${card} flex flex-wrap items-center justify-between gap-2`}>
                <p className="text-sm text-slate-500">{label}</p>
                <p className="text-xl font-semibold tabular-nums text-slate-950 sm:text-2xl">
                  {money(Number(value))}
                </p>
              </div>
            ))}
          </div>
          {data.wallet.spendingLocked ? (
            <p
              role="alert"
              className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
            >
              Wallet spending is held until the rejected payment is resolved
              with your operator.
            </p>
          ) : null}
          {modalOpen ? (
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="wallet-topup-title" tabIndex={-1} className="max-h-[calc(100dvh-2rem)] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl sm:p-6">
              <div className="flex items-center justify-between gap-4">
                <h2 id="wallet-topup-title" className="text-lg font-semibold">Add wallet funds</h2>
                <button type="button" aria-label="Close add wallet funds" disabled={busy} onClick={onCloseTopUp} className="flex h-10 w-10 items-center justify-center rounded-lg text-xl text-slate-500 hover:bg-slate-100 disabled:opacity-50">&#215;</button>
              </div>
              {error ? <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p> : null}
              {data.wallet.topUpsEnabled && qr ? (
                <form
                  onSubmit={addFunds}
                  className="mt-5 grid items-start gap-6 sm:grid-cols-[200px_minmax(0,1fr)]"
                >
                  <div className="flex flex-col items-center rounded-xl border border-slate-200 bg-slate-50 p-4 text-center">
                    {qr.image ? (
                      <Image
                        src={qr.image.dataUrl}
                        width={168}
                        height={168}
                        unoptimized
                        alt={`Payment QR for ${qr.payeeName}`}
                        className="h-40 w-40 rounded-lg bg-white object-contain"
                      />
                    ) : (
                      <p className="text-sm text-slate-600">
                        QR image unavailable. Contact your operator.
                      </p>
                    )}
                    <p className="mt-2 break-words text-sm font-semibold">
                      {qr.payeeName}
                    </p>
                    <p className="break-all text-sm text-slate-600">
                      {qr.upiId}
                    </p>
                  </div>
                  <div className="grid w-full gap-4">
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                      <span>Collection account</span>
                      <select
                        className={input}
                        value={qr.id}
                        disabled={busy}
                        onChange={(event) => setQrId(event.target.value)}
                      >
                        {data.qrAccounts.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.slot === "PRIMARY" ? "Primary" : "Backup"} ·{" "}
                            {row.payeeName}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                      <span>Amount paid (₹)</span>
                      <input
                        className={input}
                        type="number"
                        disabled={busy}
                        inputMode="decimal"
                        min="0.01"
                        step="0.01"
                        required
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                      />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                      <span>UTR / bank reference</span>
                      <input
                        className={input}
                        minLength={4}
                        maxLength={120}
                        required
                        value={utr}
                        disabled={busy}
                        onChange={(event) => setUtr(event.target.value)}
                      />
                    </label>
                    <p className="text-xs leading-5 text-slate-500">
                      Available immediately, pending bank verification.
                    </p>
                    <button className={`${button} justify-self-start`} disabled={busy || !qr.image}>
                      {busy ? "Submitting…" : "Submit top-up"}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="mt-3 text-sm text-slate-600">
                  {data.wallet.topUpUnavailableReason ||
                    "Your operator needs to configure an active branch QR before you can add funds."}
                </p>
              )}
            </div>
            </div>
          ) : null}
          <section className={card}>
            <h2 className="font-semibold">Top-up history</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="operator-payment-table w-full min-w-[680px] text-left text-sm">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th scope="col" className="py-3 pr-5">UTR / reference</th>
                    <th scope="col" className="py-3 pr-5">Date & time</th>
                    <th scope="col" className="py-3 pr-5">Status</th>
                    <th scope="col" className="py-3 pr-5 text-right">Amount</th>
                    <th scope="col" className="py-3">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
              {data.topUps.length ? (
                data.topUps.map((row) => (
                  <tr
                    key={row._id}
                  >
                    <td className="max-w-64 py-4 pr-5 align-top">
                      <p className="break-all font-medium">{row.utr}</p>
                      {row.rejectionReason ? (
                        <p className="mt-1 text-xs text-rose-700">
                          {row.rejectionReason}
                        </p>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap py-4 pr-5 align-top text-slate-600">{formatDashboardDateTime(row.createdAt)}</td>
                    <td className="py-4 pr-5 align-top">
                      <span className={`inline-flex whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium ${row.status === "APPROVED" ? "bg-emerald-50 text-emerald-800" : row.status === "REJECTED" ? "bg-rose-50 text-rose-800" : "bg-amber-50 text-amber-900"}`}>
                        {row.status === "SUBMITTED" ? "Pending" : row.status === "APPROVED" ? "Verified" : "Rejected"}
                      </span>
                    </td>
                    <td className="whitespace-nowrap py-4 pr-5 text-right align-top font-semibold tabular-nums">{money(row.amountMinor)}</td>
                    <td className="py-4 align-top">
                      {row.status === "APPROVED" ? (
                        <button
                          className="text-[#0D1282] underline"
                          onClick={() =>
                            void openLedgerDocument(
                              operatorPaymentPath(
                                slug,
                                `wallet/accounts/${id}/top-ups/${row._id}/receipt`,
                              ),
                            ).catch((caught: Error) => setError(caught.message))
                          }
                        >
                          Receipt
                        </button>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                ))
              ) : (
                <tr><td colSpan={5} className="py-8 text-center text-sm text-slate-500">No top-ups yet.</td></tr>
              )}
                </tbody>
              </table>
            </div>
            <Pager
              page={page}
              pages={data.pagination.totalPages}
              onChange={setPage}
            />
          </section>
        </>
      )}
    </div>
  );
}
