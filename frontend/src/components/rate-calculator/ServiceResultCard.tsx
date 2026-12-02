"use client";

import { FiAlertTriangle, FiArrowRight, FiClock } from "react-icons/fi";
import { formatEstimateMoney } from "@/lib/shipmentCostEstimate";
import type {
  RateCalculatorServiceResult,
  RateCalculatorServiceType,
  RateCalculatorTransit
} from "@/lib/rateCalculator";

const serviceLabels: Record<RateCalculatorServiceType, string> = {
  COURIER: "Courier",
  CARGO: "Cargo"
};

function transitText(transit: RateCalculatorTransit | null) {
  if (!transit) return "Transit unavailable";
  const unit = transit.basis === "BUSINESS_DAYS" ? "business days" : "calendar days";
  return transit.daysMin === transit.daysMax
    ? `${transit.daysMin} ${unit}`
    : `${transit.daysMin}-${transit.daysMax} ${unit}`;
}

/**
 * One service's quote: total, transit and the lines that make up the total.
 *
 * The service the customer picks becomes the draft's service type, so the card
 * that was cheapest on screen is the one that reaches booking. An unavailable
 * service stays visible with its reason rather than disappearing, because "not
 * offered on Cargo" is different from "not offered at all".
 */
export default function ServiceResultCard({
  result,
  onCreateDraft,
  creating
}: {
  result: RateCalculatorServiceResult;
  onCreateDraft: (serviceType: RateCalculatorServiceType) => void;
  creating: boolean;
}) {
  const { pricing } = result;
  const totalChargeable = pricing.parcels.reduce((sum, parcel) => sum + parcel.chargeableWeightKg, 0);

  return (
    <section className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">{serviceLabels[result.serviceType]}</h2>
          <p className="mt-1 inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
            <FiClock className="h-3 w-3 text-slate-400" aria-hidden="true" />
            {transitText(result.transit)}
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            result.available ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              result.available ? "bg-emerald-500" : "bg-slate-400"
            }`}
            aria-hidden="true"
          />
          {result.available ? "Available" : "Unavailable"}
        </span>
      </div>

      {result.available ? (
        <div className="flex flex-1 flex-col p-4">
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Total</p>
              <p className="mt-1 text-[22px] font-semibold leading-none tracking-tight tabular-nums text-slate-900">
                {formatEstimateMoney(Math.round(pricing.totalAmount * 100))}
              </p>
            </div>
            <p className="rounded-full bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
              {totalChargeable.toFixed(2)} kg chargeable
            </p>
          </div>

          <div className="mt-4 rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-0.5">
            <dl className="divide-y divide-slate-100">
              {pricing.lines.map((line) => {
                const isDeduction = line.kind === "DEDUCTION";
                return (
                  <div key={line.code} className="py-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="min-w-0 text-[11px] text-slate-600">{line.label}</dt>
                      <dd
                        className={`whitespace-nowrap text-[11px] font-semibold tabular-nums ${
                          isDeduction ? "text-emerald-700" : "text-slate-800"
                        }`}
                      >
                        {isDeduction ? "-" : ""}
                        {formatEstimateMoney(line.amountMinor)}
                      </dd>
                    </div>
                    {isDeduction && line.basis ? (
                      <dd className="mt-0.5 text-[10px] leading-4 text-slate-400">
                        Route discount — {line.basis}
                      </dd>
                    ) : null}
                  </div>
                );
              })}
              {pricing.gstRate === 0 ? (
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <dt className="text-[11px] text-slate-600">GST</dt>
                  <dd className="whitespace-nowrap text-[11px] font-semibold text-slate-800">-</dd>
                </div>
              ) : null}
            </dl>
          </div>

          <div className="mt-2.5 flex-1 space-y-1.5">
            {pricing.parcels.map((parcel) => (
              <div key={parcel.sequence} className="text-[10px] leading-4 text-slate-500">
                <p className="font-semibold text-slate-700">Box {parcel.sequence} :</p>
                <p>
                  {parcel.chargeableWeightKg.toFixed(2)} kg chargeable (actual{" "}
                  {parcel.actualWeightKg.toFixed(2)} · volumetric {parcel.volumetricWeightKg.toFixed(2)})
                </p>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onCreateDraft(result.serviceType)}
            disabled={creating}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-slate-900 to-[#0D1282] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:from-slate-800 hover:to-[#0a0e66] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {creating ? "Preparing booking..." : `Continue with ${serviceLabels[result.serviceType]}`}
            {!creating ? <FiArrowRight className="h-3.5 w-3.5" aria-hidden="true" /> : null}
          </button>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-5 py-8 text-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400">
            <FiAlertTriangle className="h-4 w-4" aria-hidden="true" />
          </span>
          <p className="mt-2.5 max-w-xs text-[13px] font-medium leading-5 text-slate-700">
            {result.reason ?? "This service is not available for this shipment."}
          </p>
          <p className="mt-1.5 max-w-xs text-[11px] leading-4 text-slate-400">
            Adjust the destination or package details and calculate again.
          </p>
        </div>
      )}
    </section>
  );
}
