"use client";
import { useEffect, useState } from "react";
import { getWalletBookingContext, secureWalletAmendment } from "@/lib/wallet";
import { formatPaymentMoney } from "@/lib/paymentPresentation";

export default function WalletAmendmentOption({
  draftId,
  amendmentId,
  amountMinor,
  onSecured,
}: {
  draftId: string;
  amendmentId: string;
  amountMinor: number;
  onSecured: () => void;
}) {
  const [context, setContext] = useState<{
    enabled: boolean;
    availableMinor?: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void getWalletBookingContext(draftId)
      .then((result) => {
        if (active) setContext(result);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [draftId]);
  if (!context?.enabled) return null;
  const insufficient =
    context.availableMinor !== undefined &&
    context.availableMinor < amountMinor;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
      <p className="font-semibold">Pay the amendment from your wallet</p>
      {context.availableMinor !== undefined ? (
        <p className="mt-1 text-xs text-slate-600">
          Available: {formatPaymentMoney(context.availableMinor)}
        </p>
      ) : null}
      <p className="mt-1 text-xs text-slate-600">
        The additional amount is held until staff approval. Rejection releases
        it.
      </p>
      {insufficient ? (
        <p className="mt-2 text-xs text-amber-800">
          Add wallet funds first, or use the QR payment below.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-red-700">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        disabled={busy || insufficient || amountMinor <= 0}
        onClick={() => {
          setBusy(true);
          setError("");
          void secureWalletAmendment(amendmentId)
            .then(onSecured)
            .catch((e: Error) => setError(e.message))
            .finally(() => setBusy(false));
        }}
        className="mt-3 rounded-lg bg-blue-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
      >
        {busy ? "Securing funds…" : "Use wallet funds"}
      </button>
    </div>
  );
}
