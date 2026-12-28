"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import Image from "next/image";
import {
  getOperatorQrOptions,
  operatorPaymentRequest,
  submitOperatorQr,
  type OperatorQrOptions,
} from "@/lib/operatorPayments";
import { formatPaymentMoney } from "@/lib/paymentPresentation";
import { input } from "./OperatorPaymentUi";

export type OperatorBookingFunding = {
  paymentSource: "STATIC_QR" | "BUSINESS_WALLET" | "BUSINESS_WALLET_QR";
  fundingReferenceId?: string;
};
export type OperatorBookingPaymentHandle = {
  prepare: () => Promise<OperatorBookingFunding | null>;
};

const OperatorBookingPayment = forwardRef<
  OperatorBookingPaymentHandle,
  {
    slug: string;
    draftId: string;
    pricingHash: string;
    business: boolean;
    disabled: boolean;
    onCashChange: (cash: boolean) => void;
    target?: "shipments" | "amendments";
    walletDraftId?: string;
    beforeLoad?: () => Promise<unknown>;
  }
>(function OperatorBookingPayment(
  {
    slug,
    draftId,
    pricingHash,
    business,
    disabled,
    onCashChange,
    target = "shipments",
    walletDraftId,
    beforeLoad,
  },
  ref,
) {
  const [method, setMethod] = useState("STATIC_QR");
  const [options, setOptions] = useState<OperatorQrOptions | null>(null);
  const [qrId, setQrId] = useState("");
  const [utr, setUtr] = useState("");
  const [available, setAvailable] = useState<number | null>(null);
  const [walletEnabled, setWalletEnabled] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [loadedMethod, setLoadedMethod] = useState("");
  const requestKey = useRef<{ signature: string; key: string } | null>(null);
  const qr =
    options?.qrAccounts.find((account) => account.id === qrId) ??
    options?.qrAccounts[0];
  const qrReady = options?.pricingHash === pricingHash && loadedMethod === method;
  useEffect(() => {
    let active = true;
    if (method === "STATIC_QR" || method === "BUSINESS_WALLET_QR") {
      void (async () => {
        // QR quotes must use the saved draft, after the latest form edits persist.
        await beforeLoad?.();
        if (!active) return null;
        return getOperatorQrOptions(slug, target, draftId, method === "BUSINESS_WALLET_QR");
      })()
        .then((result) => {
          if (active && result) {
            if (!result.qrAccounts.length) throw new Error("No active branch QR is available.");
            if (target === "shipments" && result.pricingHash !== pricingHash) {
              setError("The shipment price changed. Refresh the branch QR.");
              return;
            }
            setLoadedMethod(method);
            setOptions(result);
            setError("");
          }
        })
        .catch((caught: Error) => {
          if (active) {
            setOptions(null);
            setError(caught.message);
          }
        });
    }
    if (business)
      void operatorPaymentRequest<{ enabled: boolean; availableMinor?: number }>(
        slug,
        `wallet/booking/${encodeURIComponent(walletDraftId ?? draftId)}`,
      )
        .then((result) => {
          if (active) { setAvailable(result.availableMinor ?? null); setWalletEnabled(result.enabled); }
        })
        .catch(() => {
          if (active) { setAvailable(null); setWalletEnabled(false); }
        });
    return () => {
      active = false;
    };
  }, [slug, draftId, pricingHash, method, business, target, walletDraftId, beforeLoad, retry]);

  useImperativeHandle(ref, () => ({
    async prepare() {
      if (method === "CASH") return null;
      if (method === "BUSINESS_WALLET") {
        if (!walletEnabled) throw new Error("Wallet spending is unavailable. Choose branch QR.");
        if (target === "amendments")
          await operatorPaymentRequest(
            slug,
            `wallet/amendments/${encodeURIComponent(draftId)}/secure`,
            {},
          );
        return { paymentSource: "BUSINESS_WALLET" };
      }
      if (!qr || !qr.image || (target === "shipments" && !qrReady))
        throw new Error(
          "Refresh the branch QR and current price before paying.",
        );
      const previous = options?.payment;
      if (
        previous &&
        ["SUBMITTED", "APPROVED"].includes(previous.status) &&
        previous.pricingHash === pricingHash
      ) {
        return {
          paymentSource: previous.walletAmountMinor
            ? "BUSINESS_WALLET_QR"
            : "STATIC_QR",
          fundingReferenceId: previous.id,
        };
      }
      if (utr.trim().length < 4)
        throw new Error("Enter the UTR shown after paying the branch QR.");
      const body = {
        utr: utr.trim(),
        amountPaidMinor: options!.amountMinor,
        acceptedPricingHash:
          target === "amendments" ? options!.pricingHash : pricingHash,
        qrAccountId: qr.id,
        qrVersion: qr.version,
        useWallet: method === "BUSINESS_WALLET_QR",
      };
      const signature = JSON.stringify(body);
      if (requestKey.current?.signature !== signature)
        requestKey.current = { signature, key: crypto.randomUUID() };
      const result = await submitOperatorQr(
        slug,
        target,
        draftId,
        body,
        requestKey.current.key,
      );
      setOptions((current) =>
        current ? { ...current, payment: result.payment } : current,
      );
      return {
        paymentSource: result.payment.walletAmountMinor
          ? "BUSINESS_WALLET_QR"
          : "STATIC_QR",
        fundingReferenceId: result.payment.id,
      };
    },
  }));

  const control = input;
  return (
    <section
      aria-label="Operator payment method"
      className="operator-booking-payment mb-4 min-w-0 space-y-4"
    >
      <label className="flex flex-col gap-2.5 text-sm font-semibold">
        <span>Payment method</span>
        <select
          value={method}
          disabled={disabled}
          className={control}
          onChange={(event) => {
            setMethod(event.target.value);
            onCashChange(event.target.value === "CASH");
            setError("");
          }}
        >
          <option value="STATIC_QR">Branch QR</option>
          {business ? (
            <>
              <option value="BUSINESS_WALLET" disabled={!walletEnabled}>Business wallet</option>
              {target === "shipments" ? (
                <option value="BUSINESS_WALLET_QR" disabled={!walletEnabled}>Wallet + branch QR</option>
              ) : null}
            </>
          ) : target === "shipments" ? (
            <option value="CASH">Staff cash collection</option>
          ) : null}
        </select>
      </label>
      {business && available !== null ? (
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3 text-xs text-slate-600">
          <span>Wallet available</span>
          <strong className="whitespace-nowrap text-sm tabular-nums text-slate-950">{formatPaymentMoney(available)}</strong>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-rose-700">
          {error}
        </p>
      ) : null}
      {["STATIC_QR", "BUSINESS_WALLET_QR"].includes(method) ? (
        qr && (qrReady || target === "amendments") ? (
          <>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="mb-3 flex items-center justify-between gap-3 text-sm">
                <span className="text-slate-600">Amount to pay</span>
                <strong className="whitespace-nowrap tabular-nums">{formatPaymentMoney(options!.amountMinor)}</strong>
              </div>
            {qr.image ? (
              <Image
                src={qr.image.dataUrl}
                alt={`Payment QR for ${qr.payeeName}`}
                width={144}
                height={144}
                unoptimized
                className="mx-auto h-36 w-36 rounded-lg bg-white object-contain"
              />
            ) : (
              <p className="text-xs text-rose-700">
                QR image unavailable. Contact the branch.
              </p>
            )}
            <p className="mt-3 break-words text-center text-xs font-semibold text-slate-700">
              {qr.payeeName}
            </p>
            <p className="mt-0.5 break-all text-center text-xs text-slate-500">{qr.upiId}</p>
            {options!.qrAccounts.length > 1 ? (
              <button type="button" disabled={disabled} className="mx-auto mt-3 block min-h-9 text-xs font-semibold text-[#0D1282] underline underline-offset-4 disabled:opacity-50" onClick={() => { const accounts = options!.qrAccounts; setQrId(accounts[(accounts.findIndex((account) => account.id === qr.id) + 1) % accounts.length].id); }}>Use another QR</button>
            ) : null}
            </div>
            {options?.payment &&
            ["SUBMITTED", "APPROVED"].includes(options.payment.status) ? (
              <p className="text-xs text-emerald-800">
                Reference submitted: {options.payment.utr}. Continue the
                booking.
              </p>
            ) : (
              <label className="flex flex-col gap-2.5 text-xs font-medium">
                <span>UTR / bank reference</span>
                <input
                  className={control}
                  value={utr}
                  disabled={disabled}
                  maxLength={120}
                  onChange={(event) => setUtr(event.target.value)}
                />
              </label>
            )}

          </>
        ) : (
          <div role="status" className="text-xs text-slate-500">
            {error
              ? "Branch QR unavailable."
              : "Loading branch QR\u2026"}
            {error ? <button type="button" disabled={disabled} className="ml-2 min-h-9 font-semibold text-[#0D1282] underline" onClick={() => { setError(""); setRetry((value) => value + 1); }}>Refresh QR</button> : null}
          </div>
        )
      ) : null}
    </section>
  );
});

export default OperatorBookingPayment;
