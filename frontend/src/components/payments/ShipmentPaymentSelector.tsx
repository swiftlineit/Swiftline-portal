"use client";

import { useEffect, useState } from "react";
import { getWalletBookingContext } from "@/lib/wallet";
import { formatPaymentMoney } from "@/lib/paymentPresentation";

export type ShipmentPaymentMethod = "STATIC_QR" | "BUSINESS_WALLET" | "BUSINESS_WALLET_QR" | "CASH_RECEIPT";

/** Selects funding only; both booking actions use the existing server workflow. */
export default function ShipmentPaymentSelector({
  draftId, business, amountMinor, value, disabled, allowCash = false,
  onChange, onWalletBlockedChange,
}: {
  draftId: string;
  business: boolean;
  amountMinor: number;
  value: ShipmentPaymentMethod;
  disabled: boolean;
  allowCash?: boolean;
  onChange: (value: ShipmentPaymentMethod) => void;
  onWalletBlockedChange: (blocked: boolean) => void;
}) {
  const [context, setContext] = useState<{ draftId: string; enabled: boolean; availableMinor?: number } | null>(null);
  const wallet = context?.draftId === draftId ? context : null;
  useEffect(() => {
    if (!business) return;
    let active = true;
    void getWalletBookingContext(draftId).then((result) => {
      if (active) setContext({ ...result, draftId });
    }).catch(() => { if (active) setContext(null); });
    return () => { active = false; };
  }, [business, draftId]);

  const insufficient = wallet?.availableMinor !== undefined && wallet.availableMinor < amountMinor;
  const walletContribution = wallet?.availableMinor === undefined ? 0 : Math.min(wallet.availableMinor, amountMinor);
  const qrRemainder = Math.max(amountMinor - walletContribution, 0);
  const blocked = !business || !wallet?.enabled || insufficient;
  useEffect(() => { onWalletBlockedChange(blocked); }, [blocked, onWalletBlockedChange]);

  const options: Array<{ value: ShipmentPaymentMethod; label: string }> = [
    { value: "STATIC_QR", label: "UPI QR" },
    ...(business && wallet?.enabled ? [{ value: "BUSINESS_WALLET" as const, label: "Business wallet" }] : []),
    ...(business && wallet?.enabled && walletContribution > 0 && qrRemainder > 0 ? [{ value: "BUSINESS_WALLET_QR" as const, label: "Wallet + UPI QR" }] : []),
    ...(business && allowCash ? [{ value: "CASH_RECEIPT" as const, label: "Cash received by Swiftline" }] : []),
  ];
  return (
    <fieldset disabled={disabled} className="mb-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
      <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-600">Payment method</legend>
      {options.map((option) => (
        <label key={option.value} className={`flex cursor-pointer items-center gap-2 rounded-lg border bg-white px-3 py-2.5 text-xs font-semibold ${value === option.value ? "border-blue-700 text-blue-950 ring-1 ring-blue-700" : "border-slate-200 text-slate-700"}`}>
          <input type="radio" name="shipment-payment-method" value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="accent-blue-800" />
          {option.label}
        </label>
      ))}
      {value === "BUSINESS_WALLET" && wallet?.availableMinor !== undefined ? (
        <p className={`text-xs ${insufficient ? "text-amber-800" : "text-slate-600"}`}>
          Available: {formatPaymentMoney(wallet.availableMinor)}
          {insufficient ? " · Add funds or select UPI QR." : ""}
        </p>
      ) : null}
      {value === "BUSINESS_WALLET_QR" && walletContribution > 0 ? (
        <p className="text-xs text-slate-600">
          Wallet {formatPaymentMoney(walletContribution)} + UPI QR {formatPaymentMoney(qrRemainder)}
        </p>
      ) : null}
    </fieldset>
  );
}
