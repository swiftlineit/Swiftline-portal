"use client";

import WalletAmendmentOption from "./WalletAmendmentOption";
import { useEffect, useState, type ReactNode } from "react";
import {
  FiCheckCircle,
  FiCopy,
  FiInfo,
  FiLoader,
  FiX,
} from "react-icons/fi";
import {
  getAmendmentQrPaymentOptions,
  getShipmentQrPaymentOptions,
  submitAmendmentQrPayment,
  submitShipmentQrPayment,
  type BranchPaymentQrAccount,
  type ShipmentPaymentAudience,
  type ShipmentQrPayment,
} from "@/lib/shipmentPayments";
import {
  loadPublicPaymentQr,
  submitPublicPaymentQr,
  type PublicPaymentQrAccount,
} from "@/lib/publicShipmentBooking";

type Account = BranchPaymentQrAccount | PublicPaymentQrAccount;

function money(minor: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
  }).format(minor / 100);
}

export function StaticQrPaymentDialog(input: {
  open: boolean;
  onClose: () => void;
  audience: ShipmentPaymentAudience;
  shipmentDraftId: string;
  pricingHash: string;
  amendmentId?: string;
  amendmentAmountMinor?: number;
  useWallet?: boolean;
  onWalletSecured?: () => void;
  onSubmitted: (payment: ShipmentQrPayment) => Promise<void> | void;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [amountMinor, setAmountMinor] = useState(0);
  const [walletAmountMinor, setWalletAmountMinor] = useState(0);
  const [serverPricingHash, setServerPricingHash] = useState(input.pricingHash);
  const [utr, setUtr] = useState("");
  const [amountPaid, setAmountPaid] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!input.open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      const load = input.amendmentId
        ? getAmendmentQrPaymentOptions({
            audience: input.audience,
            amendmentId: input.amendmentId,
          })
        : getShipmentQrPaymentOptions({
            audience: input.audience,
            shipmentDraftId: input.shipmentDraftId,
            useWallet: input.useWallet,
          });
      load
        .then((data) => {
          if (!active) return;
          setAccounts(data.qrAccounts);
          setAmountMinor(data.amountMinor);
          setWalletAmountMinor(
            "walletAmountMinor" in data && typeof data.walletAmountMinor === "number"
              ? data.walletAmountMinor
              : 0,
          );
          setServerPricingHash(data.pricingHash);
          setAmountPaid(
            String((data.payment?.amountPaidMinor ?? data.amountMinor) / 100),
          );
        })
        .catch((caught) => {
          if (active)
            setError(
              caught instanceof Error
                ? caught.message
                : "QR payment details could not be loaded.",
            );
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [input.open, input.audience, input.shipmentDraftId, input.amendmentId, input.useWallet]);

  if (!input.open) return null;

  return (
    <QrSheet
      alternative={input.amendmentId && input.onWalletSecured ? <WalletAmendmentOption draftId={input.shipmentDraftId} amendmentId={input.amendmentId} amountMinor={input.amendmentAmountMinor ?? amountMinor} onSecured={input.onWalletSecured} /> : undefined}
      accounts={accounts}
      amountMinor={amountMinor}
      walletAmountMinor={walletAmountMinor}
      utr={utr}
      amountPaid={amountPaid}
      loading={loading}
      busy={busy}
      error={error}
      onUtr={setUtr}
      onAmountPaid={setAmountPaid}
      onClose={input.onClose}
      onSubmit={async () => {
        setBusy(true);
        setError("");
        try {
          const result = input.amendmentId
            ? await submitAmendmentQrPayment({
                audience: input.audience,
                amendmentId: input.amendmentId,
                acceptedPricingHash: serverPricingHash,
                utr,
                amountPaidMinor: Math.round(Number(amountPaid) * 100),
              })
            : await submitShipmentQrPayment({
                audience: input.audience,
                shipmentDraftId: input.shipmentDraftId,
                acceptedPricingHash: serverPricingHash,
                utr,
                amountPaidMinor: Math.round(Number(amountPaid) * 100),
                useWallet: input.useWallet,
              });
          await input.onSubmitted(result.payment);
        } catch (caught) {
          setError(
            caught instanceof Error
              ? caught.message
              : "The payment reference could not be submitted.",
          );
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}

export function PublicStaticQrPaymentDialog(input: {
  open: boolean;
  onClose: () => void;
  onBooked: () => void;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [amountMinor, setAmountMinor] = useState(0);
  const [utr, setUtr] = useState("");
  const [amountPaid, setAmountPaid] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!input.open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      loadPublicPaymentQr()
        .then((data) => {
          if (!active) return;
          setAccounts(data.qrAccounts);
          setAmountMinor(data.amountMinor);
          setAmountPaid(String(data.amountMinor / 100));
        })
        .catch((caught) => {
          if (active)
            setError(
              caught instanceof Error
                ? caught.message
                : "QR payment details could not be loaded.",
            );
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [input.open]);

  if (!input.open) return null;

  return (
    <QrSheet
      accounts={accounts}
      amountMinor={amountMinor}
      utr={utr}
      amountPaid={amountPaid}
      loading={loading}
      busy={busy}
      error={error}
      onUtr={setUtr}
      onAmountPaid={setAmountPaid}
      onClose={input.onClose}
      onSubmit={async () => {
        setBusy(true);
        setError("");
        try {
          await submitPublicPaymentQr({
            utr,
            amountPaidMinor: Math.round(Number(amountPaid) * 100),
          });
          window.sessionStorage.removeItem("swiftline-public-qr-key");
          input.onBooked();
        } catch (caught) {
          setError(
            caught instanceof Error
              ? caught.message
              : "The payment reference could not be submitted.",
          );
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}

function QrSheet(input: {
  alternative?: ReactNode;
  accounts: Account[];
  amountMinor: number;
  walletAmountMinor?: number;
  utr: string;
  amountPaid: string;
  loading: boolean;
  busy: boolean;
  error: string;
  onUtr: (value: string) => void;
  onAmountPaid: (value: string) => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState("");
  const [copied, setCopied] = useState("");
  const selected =
    input.accounts.find((account) => account.id === selectedId) ??
    input.accounts[0];
  const amountPaidMinor = Math.round(Number(input.amountPaid) * 100);
  const mismatch =
    Number.isFinite(amountPaidMinor) &&
    amountPaidMinor > 0 &&
    amountPaidMinor !== input.amountMinor;
  const canSubmit =
    !input.loading &&
    !input.busy &&
    Boolean(selected) &&
    input.utr.trim().length >= 4 &&
    amountPaidMinor > 0 &&
    !mismatch;

  /** Steps to the next configured QR account, wrapping back to the first. */
  function showAnotherQr() {
    const index = Math.max(
      0,
      input.accounts.findIndex((account) => account.id === selected?.id),
    );
    const next = input.accounts[(index + 1) % input.accounts.length];
    if (next) setSelectedId(next.id);
  }

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      window.setTimeout(() => setCopied(""), 1600);
    } catch {
      setCopied("");
    }
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-payment-title"
    >
      <div className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl border border-white/70 bg-white shadow-2xl sm:rounded-3xl">
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div>
            <h2
              id="qr-payment-title"
              className="text-lg font-bold uppercase tracking-wide text-slate-950"
            >
              {input.alternative ? "Complete amendment payment" : "Scan and pay"}
            </h2>
            <p className="mt-1 text-sm leading-5 text-slate-600">
              {input.alternative ? "Complete payment below to send this amendment for staff review." : "Scan with any UPI app, then enter the reference to confirm the shipment."}
            </p>
          </div>
          <button
            type="button"
            onClick={input.onClose}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-slate-200 text-slate-500 hover:bg-slate-50"
            aria-label="Close QR payment"
          >
            <FiX className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-6">
          {input.alternative ? <div className="mb-4">{input.alternative}</div> : null}
          {input.loading ? (
            <div className="grid min-h-64 place-items-center text-sm font-semibold text-slate-500">
              <span className="inline-flex items-center gap-2">
                <FiLoader className="h-4 w-4 animate-spin" /> Loading QR
                accounts...
              </span>
            </div>
          ) : input.accounts.length === 0 ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
              Static QR is not configured for this branch. Choose online payment
              or contact Swiftline support.
            </div>
          ) : (
            <div className="grid gap-6 md:grid-cols-[300px_minmax(0,1fr)]">
              <div className="mx-auto w-full max-w-[300px] md:mx-0 md:max-w-none">
                <div className="rounded-2xl border border-slate-300 bg-white p-3">
                  {selected?.image ? (
                    // The image is an admin-uploaded data URL from private object storage.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={selected.image.dataUrl}
                      alt={`${selected.payeeName} UPI QR`}
                      className="aspect-square w-full rounded-xl bg-white object-cover"
                    />
                  ) : (
                    <div className="grid aspect-square place-items-center rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs font-semibold leading-5 text-slate-500">
                      QR image has not been uploaded for this account. Use the
                      UPI ID shown here.
                    </div>
                  )}
                  <div className="text-center">
                    {input.accounts.length > 1 ? (
                      <button
                        type="button"
                        onClick={showAnotherQr}
                        className="text-xs font-semibold text-[#0D1282] underline underline-offset-2 hover:text-[#0A0D63]"
                      >
                        Show another QR code
                      </button>
                    ) : null}

                    <p className="mt-2 text-sm font-semibold text-slate-700">
                      Amount to pay:{" "}
                      <span className="text-sm font-extrabold tracking-tight text-slate-950">
                        {money(input.amountMinor)}
                      </span>
                    </p>
                    {input.walletAmountMinor ? (
                      <p className="mt-1 text-xs font-medium text-slate-600">
                        Wallet {money(input.walletAmountMinor)} + QR {money(input.amountMinor)}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="flex min-w-0 flex-col gap-4">
                <div className="relative rounded-xl border border-slate-300 bg-white px-4 pb-4 pt-5">
                  <span className="absolute -top-2 left-3 max-w-[calc(100%-1.5rem)] truncate bg-white px-2 text-[11px] font-bold uppercase tracking-wide text-slate-700">
                    {selected?.payeeName} UPI ID
                  </span>
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate font-mono text-sm font-semibold text-slate-900">
                      {selected?.upiId}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        selected && void copy(selected.upiId, "upi")
                      }
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-[#0D1282] transition hover:bg-slate-50"
                    >
                      {copied === "upi" ? (
                        <FiCheckCircle className="h-3.5 w-3.5" />
                      ) : (
                        <FiCopy className="h-3.5 w-3.5" />
                      )}
                      {copied === "upi" ? "Copied" : "Copy"}
                    </button>
                  </div>
                  {selected?.instructions ? (
                    <p className="mt-3 border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">
                      {selected.instructions}
                    </p>
                  ) : null}
                </div>

                <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-950">
                  <span className="inline-flex items-center gap-1.5 text-sm font-bold">
                    {" "}
                    Book now, verify after
                  </span>
                  <p className="mt-1 text-blue-900">
                    Your shipment is created immediately. Operations verifies
                    the UTR and marks it paid, usually within business hours.
                  </p>
                </div>

                <div>
                  <label className="relative block mt-3">
                    <span className="absolute -top-2 left-3 bg-white px-2 text-[11px] font-bold text-slate-700">
                      UTR / bank reference
                    </span>
                    <input
                      value={input.utr}
                      onChange={(event) =>
                        input.onUtr(event.target.value.toUpperCase())
                      }
                      maxLength={120}
                      placeholder="Example: 458921003388"
                      className="h-12 w-full rounded-xl border border-slate-300 bg-white px-4 font-mono text-sm font-semibold uppercase text-slate-950 outline-none placeholder:font-sans placeholder:font-normal placeholder:normal-case placeholder:text-slate-400 focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/20"
                    />
                  </label>
                  <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-orange-600">
                    <FiInfo className="h-2.5 w-2.5 shrink-0" /> Only enter a
                    reference shown by your bank or UPI app
                  </p>
                </div>

                {mismatch ? (
                  <div className="space-y-3">
                    <label className="relative block">
                      <span className="absolute -top-2 left-3 bg-white px-2 text-[11px] font-bold text-slate-700">
                        Amount paid (INR)
                      </span>
                      <input
                        value={input.amountPaid}
                        onChange={(event) =>
                          input.onAmountPaid(
                            event.target.value.replace(/[^\d.]/g, ""),
                          )
                        }
                        inputMode="decimal"
                        placeholder={String(input.amountMinor / 100)}
                        className="h-12 w-full rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-950 outline-none focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/20"
                      />
                    </label>
                    <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold leading-5 text-amber-950">
                      The amount paid must match {money(input.amountMinor)}. If
                      your bank deducted charges, pay the balance and enter the
                      total received.
                    </div>
                  </div>
                ) : null}

                {input.error ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold leading-5 text-rose-800"
                  >
                    {input.error}
                  </div>
                ) : null}

                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => void input.onSubmit()}
                  className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#0D1282] px-5 text-sm font-bold text-white shadow-sm transition hover:bg-[#0A0D63] disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  {input.busy ? (
                    <>
                      <FiLoader className="h-4 w-4 animate-spin" />{" "}
                      Confirming...
                    </>
                  ) : (
                    <>
                      <FiCheckCircle className="h-4 w-4" /> I confirmed that I
                      have paid the charges
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
