"use client";

import { useState } from "react";
import type { OperatorCancellationSettlement as Settlement } from "@/lib/operatorCancellations";
import { formatPaymentMoney as money } from "@/lib/paymentPresentation";
import { input, button } from "./OperatorPaymentUi";

type Payout = { method: "CASH" | "UPI" | "BANK_TRANSFER"; reference: string };

export default function OperatorCancellationSettlement({
  settlement,
  payout,
  feeMinor,
  busy,
  onReview,
  onPayout,
}: {
  settlement?: Settlement;
  payout?: Payout;
  feeMinor: number | null;
  busy: boolean;
  onReview: () => Promise<void>;
  onPayout: (value: Payout) => void;
}) {
  const [loading, setLoading] = useState(false);
  const current =
    settlement?.requestedFeeBaseMinor === feeMinor ? settlement : null;
  return (
    <div className="mt-3 space-y-3">
      <button
        type="button"
        className={button}
        disabled={busy || loading || feeMinor === null}
        onClick={() => {
          setLoading(true);
          void onReview().finally(() => setLoading(false));
        }}
      >
        {loading ? "Calculating…" : "Review settlement amounts"}
      </button>
      {current ? (
        <>
          {current.legacyUncollected ? (
            <p className="text-xs text-slate-600">
              This historical shipment has no collected payment to refund.
            </p>
          ) : null}
          <dl className="space-y-2 text-sm">
            {[
              ["Fee incl. tax", current.feeTotalMinor],
              ["Return to wallet", current.walletRefundMinor],
              ["External payout", current.externalRefundMinor],
            ].map(([label, amount]) => (
              <div key={label} className="flex justify-between gap-2">
                <dt>{label}</dt>
                <dd className="font-semibold">{money(Number(amount))}</dd>
              </div>
            ))}
          </dl>
          {current.externalRefundMinor > 0 ? (
            <>
              <label className="block space-y-1 text-sm">
                <span>Recorded payout method</span>
                <select
                  className={input}
                  disabled={busy}
                  value={payout?.method ?? "UPI"}
                  onChange={(event) =>
                    onPayout({
                      method: event.target.value as Payout["method"],
                      reference: payout?.reference ?? "",
                    })
                  }
                >
                  <option value="UPI">UPI</option>
                  <option value="BANK_TRANSFER">Bank transfer</option>
                  <option value="CASH">Cash refund</option>
                </select>
              </label>
              <label className="block space-y-1 text-sm">
                <span>Outgoing transfer / receipt reference</span>
                <input
                  className={input}
                  disabled={busy}
                  maxLength={120}
                  value={payout?.reference ?? ""}
                  onChange={(event) =>
                    onPayout({
                      method: payout?.method ?? "UPI",
                      reference: event.target.value,
                    })
                  }
                />
              </label>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
