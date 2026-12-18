"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { toast } from "react-toastify";
import { getWallet, submitWalletTopUp, type WalletContext } from "@/lib/wallet";
import { formatPaymentMoney } from "@/lib/paymentPresentation";
import { FiAlertCircle, FiRepeat, FiLock } from "react-icons/fi";
import WalletTopUpHistory from "./WalletTopUpHistory";

export default function WalletPanel({
  businessAccountId,
  onChanged,
}: {
  businessAccountId: string;
  onChanged?: () => void;
}) {
  const [data, setData] = useState<WalletContext | null>(null);
  const [error, setError] = useState("");
  const [amount, setAmount] = useState("");
  const [utr, setUtr] = useState("");
  const [qrId, setQrId] = useState("");
  const [busy, setBusy] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const requestKey = useRef<{ signature: string; key: string } | null>(null);
  useEffect(() => {
    let active = true;
    void getWallet(businessAccountId, historyPage)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [businessAccountId, historyPage]);
  const selectedQr =
    data?.qrAccounts.find((qr) => qr.id === qrId) ?? data?.qrAccounts[0];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const amountMinor = Math.round(Number(amount) * 100);
    if (!selectedQr || !Number.isSafeInteger(amountMinor) || amountMinor <= 0)
      return setError("Enter a valid amount and select a payment QR.");
    const input = { amountMinor, utr: utr.trim(), qrAccountId: selectedQr.id };
    const signature = JSON.stringify(input);
    // Preserve the request key across network retries; never silently create a second request.
    if (requestKey.current?.signature !== signature)
      requestKey.current = { signature, key: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      await submitWalletTopUp(businessAccountId, input, requestKey.current.key);
      toast.success("Top-up submitted. Funds are available while staff verify the transfer.");
      setAmount("");
      setUtr("");
      requestKey.current = null;
      setHistoryPage(1);
      setData(await getWallet(businessAccountId, 1));
      onChanged?.();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Top-up could not be submitted.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (!data)
    return (
      <div
        className="rounded-xl border border-slate-200 bg-white p-5"
        role="status"
      >
        {error || "Loading wallet…"}
      </div>
    );
  const blockedReason =
    data.wallet.topUpUnavailableReason ??
    (data.wallet.openingReviewRequired
      ? "Historical wallet activity must be reconciled before this wallet can accept top-ups."
      : !data.wallet.topUpsEnabled
        ? "Wallet top-ups have not been enabled by Swiftline yet."
        : !data.qrAccounts.length
          ? "No active payment QR is available for your assigned branch."
          : null);
  return (
    <section aria-label="Business wallet" className="space-y-4">
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
          <span className="text-sm font-semibold text-slate-900">
            Business wallet
          </span>
        </div>
        <div className="grid gap-5 p-5 sm:grid-cols-3 sm:items-stretch sm:gap-0">
          <div className="sm:pr-6">
            <p className="text-xs font-medium text-slate-500">
              Available to book
            </p>
            <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums text-slate-950">
              {data.wallet.openingReviewRequired ? (
                <span className="text-xl text-amber-800">Review pending</span>
              ) : (
                formatPaymentMoney(data.wallet.availableMinor)
              )}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {data.wallet.openingReviewRequired
                ? "Opening balance is not yet approved"
                : "Ready for bookings and amendments"}
            </p>
          </div>
          <div className="border-t border-slate-100 pt-3 text-sm sm:border-t-0 sm:border-l sm:px-6 sm:pt-0 sm:text-center">
            <p className="text-xs text-slate-500">Wallet total</p>
            <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums text-slate-950">
              {data.wallet.openingReviewRequired
                ? "Not approved"
                : formatPaymentMoney(data.wallet.totalMinor)}
            </p>
          </div>
          <div className="border-t border-slate-100 pt-3 text-sm sm:border-t-0 sm:border-l sm:pl-6 sm:pt-0 sm:text-right">
            <p className="text-xs text-slate-500">Held for bookings</p>
            <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums text-slate-950">
              {data.wallet.openingReviewRequired
                ? "Not approved"
                : formatPaymentMoney(data.wallet.heldMinor)}
            </p>
          </div>
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      ) : null}
      {data.wallet.spendingLocked ? (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <FiAlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-700" />
          <p>{data.wallet.spendingLockReason || "Wallet spending is paused while Swiftline reviews an outstanding payment."}</p>
        </div>
      ) : null}
      {data.wallet.openingReviewRequired ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <FiAlertCircle
            aria-hidden
            className="mt-0.5 size-5 shrink-0 text-amber-700"
          />
          <div>
            <p className="font-semibold">Opening balance review required</p>
            <p className="mt-1 leading-6">
              Earlier wallet records need to be reconciled by Swiftline before
              top-ups or wallet payments can start. An active business account
              and a configured QR do not complete this review.
            </p>
            {data.wallet.openingBalanceMinor != null ? (
              <p className="mt-2 font-medium">
                Previously recorded balance:{" "}
                {formatPaymentMoney(data.wallet.openingBalanceMinor)}{" "}
                <span className="font-normal">(awaiting review)</span>
              </p>
            ) : null}
            <p className="mt-2 text-xs text-amber-800">
              Your payment history is preserved. Direct shipment QR payments
              remain separate from this wallet.
            </p>
          </div>
        </div>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <form
          onSubmit={(event) => void submit(event)}
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-5"
        >
          <div>
            <h2 className="font-semibold text-slate-950">Add wallet funds</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Scan the QR, make your transfer and share the bank reference.
            </p>
          </div>
          {!blockedReason ? (
            <>
              {selectedQr ? (
                <div className="flex flex-col items-center gap-5 rounded-lg border border-slate-200 bg-slate-50/70 p-4 sm:flex-row">
                  {selectedQr.image?.dataUrl ? (
                    <Image
                      width={208}
                      height={208}
                      unoptimized
                      src={selectedQr.image.dataUrl}
                      alt={`Payment QR for ${selectedQr.payeeName}`}
                      className="size-48 shrink-0 rounded-md border border-slate-200 bg-white p-2 object-cover sm:size-52"
                    />
                  ) : null}
                  <div className="w-full min-w-0 text-sm sm:flex-1">
                    <p className="mb-1 text-xs text-slate-500">Pay to</p>
                    <p className="break-words font-semibold text-slate-900">
                      {selectedQr.payeeName}
                    </p>
                    <p className="mt-1 break-all text-xs text-slate-600">
                      {selectedQr.upiId}
                    </p>
                    <p className="mt-2 text-slate-600">
                      {selectedQr.instructions}
                    </p>
                    {data.qrAccounts.length > 1 ? (
                      <button type="button" disabled={busy} onClick={() => {
                        const index = data.qrAccounts.findIndex((qr) => qr.id === selectedQr.id);
                        setQrId(data.qrAccounts[(index + 1) % data.qrAccounts.length].id);
                      }} className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-900 hover:underline disabled:opacity-50">
                        <FiRepeat aria-hidden="true" /> Show another QR
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-amber-800">
                  No payment QR is configured. Contact Swiftline.
                </p>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block min-w-0 text-sm font-medium">
                  Amount (INR)
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3"
                  />
                </label>
                <label className="block min-w-0 text-sm font-medium">
                  UTR / bank reference
                  <input
                    required
                    minLength={4}
                    maxLength={120}
                    value={utr}
                    onChange={(event) =>
                      setUtr(event.target.value.toUpperCase())
                    }
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3"
                  />
                </label>
              </div>
              <p className="flex items-start gap-2 text-xs leading-5 text-slate-500">
                <FiLock aria-hidden className="mt-0.5 shrink-0" />
                Submitted funds are available while staff verify your transfer. If rejected, unspent funds are removed and affected shipments may be held.
              </p>
              <button
                disabled={busy || !selectedQr}
                className="h-11 w-full rounded-md bg-[#0D1282] px-4 text-sm font-semibold text-white transition hover:bg-[#090d66] disabled:opacity-50"
              >
                {busy ? "Submitting…" : "Submit for verification"}
              </button>
            </>
          ) : (
            <div className="flex min-h-52 flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/60 p-6 text-center">
              <FiLock aria-hidden className="mb-3 size-6 text-slate-400" />
              <p className="text-sm font-semibold text-slate-800">
                {data.wallet.openingReviewRequired
                  ? "Top-ups await opening balance approval"
                  : "Top-ups unavailable"}
              </p>
              <p className="mt-2 max-w-sm text-xs leading-5 text-slate-600">
                {blockedReason}
              </p>
            </div>
          )}
        </form>
        <WalletTopUpHistory
          data={data}
          businessAccountId={businessAccountId}
          page={historyPage}
          onPageChange={setHistoryPage}
        />
      </div>
    </section>
  );
}
