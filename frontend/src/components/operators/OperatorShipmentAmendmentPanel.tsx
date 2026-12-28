"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import OperatorBookingPayment, { type OperatorBookingPaymentHandle } from "./OperatorBookingPayment";
import { useRouter } from "next/navigation";
import { FiClock, FiFileText } from "react-icons/fi";
import ShipmentAmendmentPanel from "@/components/shipments/ShipmentAmendmentPanel";
import type { ShipmentDraft, ShipmentServiceType } from "@/lib/dpdLabels";
import {
  getOperatorShipmentAmendments,
  OperatorAmendmentRequestError,
  previewOperatorShipmentAmendment,
  requestOperatorShipmentAmendment,
  type OperatorShipmentAmendment
} from "@/lib/operatorAmendments";
import type { ShipmentAddress } from "@/lib/dpdLabels";

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function statusText(status: OperatorShipmentAmendment["status"]) {
  if (status === "REQUESTED") return "Awaiting operator review";
  if (status === "AWAITING_PAYMENT") return "Additional payment required";
  if (status === "PAYMENT_SECURED") return "Payment secured; awaiting operator review";
  if (status === "APPROVED" || status === "APPLIED") return "Approved and applied";
  return "Declined by operator staff";
}

export default function OperatorShipmentAmendmentPanel({
  operatorSlug,
  draftId,
  address,
  parcelList,
  serviceType,
  business = true
}: {
  operatorSlug: string;
  draftId: string;
  address: ShipmentAddress;
  parcelList: ShipmentDraft["parcelList"];
  serviceType: ShipmentServiceType;
  business?: boolean;
}) {
  const router = useRouter();
  const [canRequest, setCanRequest] = useState(false);
  const [eligibilityMessage, setEligibilityMessage] = useState("");
  const [amendments, setAmendments] = useState<OperatorShipmentAmendment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const payment = useRef<OperatorBookingPaymentHandle>(null);

  const fetchStatus = useCallback((signal?: AbortSignal) => (
    getOperatorShipmentAmendments(operatorSlug, draftId, signal)
  ), [operatorSlug, draftId]);

  const applyStatus = useCallback((result: Awaited<ReturnType<typeof fetchStatus>>) => {
    setCanRequest(result.canRequest);
    setEligibilityMessage(result.eligibilityMessage);
    setAmendments(result.amendments);
    setError("");
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetchStatus(controller.signal).then((result) => {
      if (active && !controller.signal.aborted) applyStatus(result);
    }).catch((cause: unknown) => {
      if (!active || controller.signal.aborted) return;
      if (cause instanceof OperatorAmendmentRequestError && cause.canonicalSlug) {
        router.replace(`/portal/${encodeURIComponent(cause.canonicalSlug)}/shipments/${encodeURIComponent(draftId)}`);
        return;
      }
      setError(cause instanceof Error ? cause.message : "Unable to load amendment status.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [applyStatus, draftId, fetchStatus, router]);

  async function refreshStatus() {
    try {
      applyStatus(await fetchStatus());
    } catch (cause) {
      if (cause instanceof OperatorAmendmentRequestError && cause.canonicalSlug) {
        router.replace(`/portal/${encodeURIComponent(cause.canonicalSlug)}/shipments/${encodeURIComponent(draftId)}`);
      } else {
        setError(cause instanceof Error ? cause.message : "Unable to refresh amendment status.");
      }
    }
  }

  async function preview(input: Parameters<typeof previewOperatorShipmentAmendment>[2]) {
    const result = await previewOperatorShipmentAmendment(operatorSlug, draftId, input);
    return { pricingImpact: result.pricingImpact, fundingPreview: result.fundingPreview };
  }

  async function submit(input: Parameters<typeof requestOperatorShipmentAmendment>[2]) {
    setBusy(true);
    setError("");
    try {
      await requestOperatorShipmentAmendment(operatorSlug, draftId, input);
      await refreshStatus();
    } catch (cause) {
      if (cause instanceof OperatorAmendmentRequestError && cause.canonicalSlug) {
        router.replace(`/portal/${encodeURIComponent(cause.canonicalSlug)}/shipments/${encodeURIComponent(draftId)}`);
      }
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  const latest = amendments[0] ?? null;

  return (
    <section aria-labelledby="operator-amendments-heading" className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="flex items-start gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
        <FiFileText aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#0D1282]" />
        <div className="min-w-0">
          <h2 id="operator-amendments-heading" className="text-base font-semibold text-slate-950">Shipment amendments</h2>
          <p className="mt-1 text-sm leading-5 text-slate-600">Operator staff review corrections and any change in charges.</p>
        </div>
      </div>

      {error ? <p role="alert" className="border-b border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-800 sm:px-5">{error}</p> : null}
      {loading ? <div aria-label="Loading amendment status" className="m-4 h-14 animate-pulse rounded-md bg-slate-100 sm:m-5" /> : null}

      {!loading && latest ? (
        <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
          <div className="flex items-start gap-3">
            <FiClock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900">{statusText(latest.status)}</p>
              <p className="mt-1 text-xs tabular-nums text-slate-500">Requested {formatDate(latest.requestedAt)}</p>
              {latest.reviewNote ? <p className="mt-2 text-sm leading-5 text-slate-700">{latest.reviewNote}</p> : null}
            </div>
          </div>
        </div>
      ) : null}

      {!loading ? (
        <div className="p-4 sm:p-5">
          {latest?.status === "AWAITING_PAYMENT" ? latest.paymentStatus === "PENDING_VERIFICATION" ? <p role="status" className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Payment submitted. The operator will verify your transfer before applying the amendment.</p> : <div className="mb-5">
            <OperatorBookingPayment ref={payment} slug={operatorSlug} draftId={latest.id} walletDraftId={draftId} pricingHash="" business={business} disabled={busy} target="amendments" onCashChange={() => undefined} />
            <button type="button" disabled={busy} className="min-h-11 rounded-lg bg-[#0D1282] px-4 text-sm font-semibold text-white disabled:opacity-50" onClick={() => {
              setBusy(true); setError("");
              void payment.current?.prepare().then(() => refreshStatus()).catch((caught: Error) => setError(caught.message)).finally(() => setBusy(false));
            }}>{busy ? "Submitting…" : "Submit amendment payment"}</button>
          </div> : null}
          <ShipmentAmendmentPanel
            address={address}
            parcelList={parcelList}
            serviceType={serviceType}
            canAmend={canRequest}
            blockedReason={eligibilityMessage}
            busy={busy}
            onPreview={preview}
            onSubmit={submit}
          />
          {!canRequest && !latest && eligibilityMessage ? <p className="mt-3 text-sm leading-5 text-slate-600">{eligibilityMessage}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
