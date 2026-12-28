"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { operatorPaymentRequest } from "@/lib/operatorPayments";
import { formatPaymentMoney as money } from "@/lib/paymentPresentation";
import { useDialog } from "@/lib/useDialog";
import { card, input, button, Pager } from "./OperatorPaymentUi";

type Queue = "qr" | "wallet" | "refunds" | "recoveries";

type PaymentRow = {
  id?: string;
  _id?: string;
  amountMinor: number;
  outstandingMinor?: number;
  utr?: string;
  reference?: string;
  status: string;
  businessAccountName?: string;
  trackingNumber?: string;
  shipmentDraftId?: string;
  rejectionReason?: string;
  payeeSnapshot?: { payeeName: string; upiId: string };
  createdAt?: string;
  submittedAt?: string;
  verifiedWalletAvailableMinor?: number;
};

type QueueResult = {
  payments?: PaymentRow[];
  topUps?: PaymentRow[];
  payouts?: PaymentRow[];
  recoveries?: PaymentRow[];
  totalPages?: number;
  total?: number;
  counts?: Record<string, number>;
};

const queuePaths: Record<Queue, string> = {
  qr: "verification",
  wallet: "wallet/verification",
  refunds: "refunds",
  recoveries: "wallet/recoveries",
};

export default function Verification({
  slug,
  canReview,
  onReviewed,
}: {
  slug: string;
  canReview: boolean;
  onReviewed: () => void;
}) {
  const [queue, setQueue] = useState<Queue>("qr");
  const [status, setStatus] = useState("ALL");
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState<PaymentRow[]>([]);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<{
    row: PaymentRow;
    decision: "APPROVE" | "REJECT";
    requestKey: string;
  } | null>(null);
  const [reason, setReason] = useState("");
  const [bankConfirmed, setBankConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recoveryMethod, setRecoveryMethod] = useState<
    "WALLET" | "CASH" | "UPI" | "BANK_TRANSFER"
  >("WALLET");
  const [recoveryAmount, setRecoveryAmount] = useState("");
  const [recoveryReference, setRecoveryReference] = useState("");
  const reviewing = useRef(false);
  const dialog = useDialog<HTMLElement>(Boolean(target), () => {
    if (!reviewing.current) setTarget(null);
  });
  useEffect(() => {
    let active = true;
    void operatorPaymentRequest<QueueResult>(
      slug,
      `${queuePaths[queue]}?page=${page}&status=${status}`,
    )
      .then((result) => {
        if (!active) return;
        setRows(
          result.payments ??
            result.topUps ??
            result.payouts ??
            result.recoveries ??
            [],
        );
        const total = result.total ?? (status === "ALL" ? Object.values(result.counts ?? {}).reduce((sum, count) => sum + count, 0) : result.counts?.[status] ?? 0);
        setPages(result.totalPages ?? Math.max(1, Math.ceil(total / 20)));
        setError("");
      })
      .catch((caught: Error) => {
        if (active) {
          setRows([]);
          setError(caught.message);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug, queue, status, page, revision]);
  async function review(event: React.FormEvent) {
    event.preventDefault();
    if (!target || reviewing.current) return;
    reviewing.current = true;
    setBusy(true);
    setError("");
    try {
      const id = target.row.id ?? target.row._id!;
      const path =
        queue === "recoveries"
          ? `wallet/recoveries/${id}/${recoveryMethod === "WALLET" ? "apply-wallet" : "settle"}`
          : `${queuePaths[queue]}/${id}/review`;
      await operatorPaymentRequest(
        slug,
        path,
        queue === "recoveries"
          ? recoveryMethod === "WALLET"
            ? {
                amountMinor: Math.round(Number(recoveryAmount) * 100),
                walletConfirmed: true,
                idempotencyKey: target.requestKey,
              }
            : {
                amountMinor: Math.round(Number(recoveryAmount) * 100),
                method: recoveryMethod,
                reference: recoveryReference.trim(),
                bankConfirmed,
              }
          : {
              decision: target.decision,
              rejectionReason: reason.trim(),
              bankConfirmed,
            },
      );
      setTarget(null);
      setLoading(true);
      setRevision((value) => value + 1);
      onReviewed();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The review could not be saved.",
      );
    } finally {
      reviewing.current = false;
      setBusy(false);
    }
  }
  const statusOptions =
    queue === "refunds"
      ? ["PENDING_VERIFICATION", "VERIFIED", "REJECTED"]
      : queue === "recoveries"
        ? ["OPEN", "PARTIAL", "RESOLVED"]
        : ["SUBMITTED", "APPROVED", "REJECTED"];
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Payment verification</h2>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <select
            aria-label="Verification queue"
            className={`${input} sm:w-auto`}
            value={queue}
            disabled={busy}
            onChange={(event) => {
              const value = event.target.value as Queue;
              setQueue(value);
              setStatus("ALL");
              setPage(1);
              setLoading(true);
            }}
          >
            <option value="qr">Shipment QR</option>
            <option value="wallet">Wallet top-ups</option>
            <option value="refunds">Refunds</option>
            <option value="recoveries">Recoveries</option>
          </select>
          <select
            aria-label="Payment status"
            className={`${input} sm:w-auto`}
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
              setLoading(true);
            }}
          >
            <option value="ALL">All payments</option>
            {statusOptions.map((value) => (
              <option key={value} value={value}>
                {value.toLowerCase().replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error ? (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}
      {loading ? (
        <p role="status" className="py-8 text-sm text-slate-500">
          Loading payments…
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="operator-payment-table w-full min-w-[620px] text-left text-sm">
            <thead className="border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="py-3 pr-4">Account / shipment</th>
                <th className="py-3 pr-4">Reference</th>
                <th className="py-3 pr-4">Amount</th>
                <th className="py-3 pr-4">Status</th>
                <th className="py-3">Review</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.id ?? row._id}
                  className="border-b border-slate-100"
                >
                  <td className="py-4 pr-4">
                    {row.businessAccountName ||
                      row.trackingNumber ||
                      "Shipment payment"}
                    {row.shipmentDraftId ? (
                      <Link
                        href={`/portal/${encodeURIComponent(slug)}/shipments/${row.shipmentDraftId}`}
                        className="mt-1 block text-xs text-[#0D1282] underline"
                      >
                        Open shipment
                      </Link>
                    ) : null}
                  </td>
                  <td className="max-w-56 break-all py-4 pr-4">
                    {row.utr || row.reference || "—"}
                    {row.payeeSnapshot ? (
                      <p className="mt-1 text-xs text-slate-500">
                        {row.payeeSnapshot.payeeName} ·{" "}
                        {row.payeeSnapshot.upiId}
                      </p>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap py-4 pr-4 font-semibold">
                    {money(row.outstandingMinor ?? row.amountMinor)}
                  </td>
                  <td className="py-4 pr-4 text-xs">
                    {row.status.toLowerCase().replaceAll("_", " ")}
                  </td>
                  <td className="py-4">
                    {canReview &&
                    [
                      "SUBMITTED",
                      "PENDING_VERIFICATION",
                      "OPEN",
                      "PARTIAL",
                    ].includes(row.status) ? (
                      <div className="flex justify-end gap-2">
                        <button
                          className="min-h-11 rounded-lg border border-emerald-600 bg-emerald-50 px-4 text-sm font-semibold text-emerald-800 hover:bg-emerald-100"
                          onClick={() => {
                            setTarget({
                              row,
                              decision: "APPROVE",
                              requestKey: crypto.randomUUID(),
                            });
                            setRecoveryMethod(
                              row.verifiedWalletAvailableMinor
                                ? "WALLET"
                                : "UPI",
                            );
                            setRecoveryAmount(
                              (
                                (Math.min(
                                  row.outstandingMinor ?? 0,
                                  row.verifiedWalletAvailableMinor ?? 0,
                                ) ||
                                  row.outstandingMinor ||
                                  row.amountMinor) / 100
                              ).toFixed(2),
                            );
                            setRecoveryReference("");
                            setBankConfirmed(false);
                            setReason("");
                          }}
                        >
                          {queue === "recoveries"
                            ? "Settle recovery"
                            : "Verify"}
                        </button>
                        {queue !== "recoveries" ? (
                          <button
                            className="min-h-11 rounded-lg border border-rose-600 bg-rose-50 px-4 text-sm font-semibold text-rose-800 hover:bg-rose-100"
                            onClick={() => {
                              setTarget({
                                row,
                                decision: "REJECT",
                                requestKey: crypto.randomUUID(),
                              });
                              setReason("");
                              setBankConfirmed(false);
                            }}
                          >
                            Reject
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length ? (
            <p className="py-8 text-center text-sm text-slate-500">
              No payments in this queue.
            </p>
          ) : null}
        </div>
      )}
      <Pager
        page={page}
        pages={pages}
        onChange={(value) => {
          setPage(value);
          setLoading(true);
        }}
      />
      {target ? (
        <div className="fixed inset-0 z-[100] grid place-items-center bg-slate-950/50 p-4">
          <section
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="operator-payment-review-title"
            className="w-full max-w-md rounded-xl bg-white p-5"
          >
            <h3
              id="operator-payment-review-title"
              className="text-lg font-semibold"
            >
              {queue === "recoveries"
                ? "Settle payment recovery"
                : target.decision === "APPROVE"
                  ? "Verify payment"
                  : "Reject payment"}
            </h3>
            <p className="mt-3 break-all text-sm text-slate-600">
              {target.row.utr || target.row.reference} ·{" "}
              {money(target.row.outstandingMinor ?? target.row.amountMinor)}
            </p>
            <form onSubmit={review} className="mt-4 space-y-4">
              {queue === "recoveries" ? (
                <>
                  <label className="block space-y-1 text-sm">
                    <span>Settlement method</span>
                    <select
                      className={input}
                      value={recoveryMethod}
                      disabled={busy}
                      onChange={(event) => {
                        setRecoveryMethod(event.target.value as typeof recoveryMethod);
                        setBankConfirmed(false);
                      }}
                    >
                      <option
                        value="WALLET"
                        disabled={!target.row.verifiedWalletAvailableMinor}
                      >
                        Verified wallet funds
                      </option>
                      <option value="UPI">Confirmed UPI transfer</option>
                      <option value="BANK_TRANSFER">
                        Confirmed bank transfer
                      </option>
                      <option value="CASH">Received staff cash</option>
                    </select>
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>Amount (₹)</span>
                    <input
                      className={input}
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      value={recoveryAmount}
                      disabled={busy}
                      onChange={(event) => {
                        setRecoveryAmount(event.target.value);
                        setBankConfirmed(false);
                      }}
                    />
                  </label>
                  {recoveryMethod !== "WALLET" ? (
                    <label className="block space-y-1 text-sm">
                      <span>Transfer / receipt reference</span>
                      <input
                        className={input}
                        required
                        minLength={4}
                        maxLength={120}
                        value={recoveryReference}
                        disabled={busy}
                        onChange={(event) => {
                          setRecoveryReference(event.target.value);
                          setBankConfirmed(false);
                        }}
                      />
                    </label>
                  ) : null}
                </>
              ) : null}
              {target.decision === "APPROVE" ? (
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    required
                    checked={bankConfirmed}
                    onChange={(event) => setBankConfirmed(event.target.checked)}
                    className="mt-1 size-4"
                  />
                  <span>
                    {queue === "recoveries"
                      ? recoveryMethod === "WALLET"
                        ? "I confirm use of verified wallet funds for this recovery."
                        : "I checked the received payment and its reference."
                      : queue === "refunds"
                        ? "I checked the outgoing transfer, recipient and amount."
                        : "I checked the receiving bank account, UTR and amount."}
                  </span>
                </label>
              ) : (
                <label className="block space-y-2 text-sm">
                  <span>Rejection reason</span>
                  <textarea
                    className={input}
                    rows={3}
                    minLength={3}
                    maxLength={500}
                    required
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
              )}
              {error ? (
                <p role="alert" className="text-sm text-rose-700">
                  {error}
                </p>
              ) : null}
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  className="min-h-11 px-3 text-sm"
                  disabled={busy}
                  onClick={() => setTarget(null)}
                >
                  Cancel
                </button>
                <button
                  className={button}
                  disabled={
                    busy || (target.decision === "APPROVE" && !bankConfirmed)
                  }
                >
                  {busy ? "Saving…" : "Confirm"}
                </button>
              </div>
            </form>
          </section>
        </div>
      ) : null}
    </section>
  );
}
