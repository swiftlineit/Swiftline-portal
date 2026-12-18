"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FiCheckCircle, FiClock, FiFileText, FiMapPin, FiPackage, FiTruck } from "react-icons/fi";
import { toast } from "react-toastify";
import {
  ClientDashboardLoading,
  ClientShellUser
} from "@/components/client/ClientDashboardShell";
import ShipmentAmendmentPanel, { type AmendmentPaymentResult } from "@/components/shipments/ShipmentAmendmentPanel";
import ShipmentInvoiceHistory from "@/components/shipments/ShipmentInvoiceHistory";
import CustomsInvoiceCard from "@/components/shipments/CustomsInvoiceCard";
import ShipmentManifestPanel from "@/components/shipments/ShipmentManifestPanel";
import ParcelActivityPanel from "@/components/shipments/ParcelActivityPanel";
import HubReceiptPanel from "@/components/shipments/HubReceiptPanel";
import ShipmentCancellationPanel from "@/components/shipments/ShipmentCancellationPanel";
import { ShipmentLabelsPanel } from "@/components/shipments/ShipmentLabelsPanel";
import ShipmentKycDocumentsPanel, { collectShipmentKycDocuments } from "@/components/shipments/ShipmentKycDocumentsPanel";
import ShipmentSupportingDocuments from "@/components/shipments/ShipmentSupportingDocuments";
import RaiseClaimButton from "@/components/claims/RaiseClaimButton";
import ClientPodPanel from "@/components/pods/ClientPodPanel";
import CashReceiptCard from "@/components/shipments/CashReceiptCard";
import { ScheduleChip } from "@/components/shipments/ShipmentJourney";
import { apiUrl } from "@/lib/api";
import { getAccessToken, logout, refreshAccessToken } from "@/lib/auth";
import {
  ClientShipmentDetails,
  createClientShipmentAmendment,
  getClientShipmentLabelAccessUrl,
  getClientShipmentDetails,
  openClientShipmentKycDocument,
  openClientShipmentParcelKycDocument,
  previewClientShipmentAmendment
} from "@/lib/clientDashboard";
import { formatDashboardDate, formatDashboardDateTime } from "@/lib/dateFormat";
import { formatCsbType } from "@/lib/csbType";
import { ShipmentAmendment, ShipmentAmendmentInput } from "@/lib/dpdLabels";
import {
  downloadClientCashReceipt,
  getClientShipmentCashReceipt,
  getPendingShipmentAmendment,
  type CashReceiptDraft
} from "@/lib/shipmentPayments";
import { StaticQrPaymentDialog } from "@/components/payments/StaticQrPaymentDialog";
import { cashReceiptReadEvent } from "@/lib/documentCentre";
import { paymentVerificationBadge } from "@/lib/paymentPresentation";
import {
  getClientShipmentCancellation,
  requestClientShipmentCancellation,
  ShipmentCancellationRequestError,
  type ShipmentCancellation
} from "@/lib/shipmentCancellations";

async function loadCurrentUser() {
  let token = getAccessToken() ?? await refreshAccessToken();
  if (!token) return null;

  let response = await fetch(apiUrl("/api/v1/auth/me"), {
    headers: { Authorization: `Bearer ${token}` }
  });

  if (response.status === 401) {
    token = await refreshAccessToken();
    if (!token) return null;

    response = await fetch(apiUrl("/api/v1/auth/me"), {
      headers: { Authorization: `Bearer ${token}` }
    });
  }

  const data = await response.json();
  return data.success ? data.user as ClientShellUser : null;
}

function formatDateTime(value?: string | null) {
  return formatDashboardDateTime(value);
}

function formatLabel(value?: string | null) {
  if (!value) return "Not available";
  return value.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatMoneyMinor(value: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2
  }).format(value / 100);
}

function getDestination(shipment: ClientShipmentDetails) {
  const consignee = shipment.shipmentDraft.consignee;
  return [
    consignee.addressLine1,
    consignee.addressLine2,
    consignee.townOrCity,
    consignee.county,
    consignee.postcode,
    consignee.countryName || consignee.countryCode
  ].filter(Boolean).join(", ");
}

type HoldCategory = "PAYMENT" | "CUSTOMS" | "DOCUMENTATION" | "OPERATIONAL";

const holdCategoryCopy: Record<HoldCategory, {
  label: string;
  action: string;
  charges: string;
}> = {
  PAYMENT: {
    label: "Payment hold",
    action: "Payment is due. Contact Swiftline to settle it.",
    charges: "Payment is due — contact Swiftline."
  },
  CUSTOMS: {
    label: "Customs hold",
    action: "Provide any information Swiftline Customs has asked for.",
    charges: "No payment requested by Swiftline."
  },
  DOCUMENTATION: {
    label: "Documentation hold",
    action: "Upload the documents requested for this shipment.",
    charges: "No payment requested by Swiftline."
  },
  OPERATIONAL: {
    label: "Operational hold",
    action: "Swiftline Operations is reviewing the hold. No action needed from you yet.",
    charges: "No payment requested by Swiftline."
  }
};

/**
 * The category is stored on newer holds and derived from the reason for older
 * ones, matching the server so an existing shipment does not show a blank badge
 * simply because it was held before categories existed.
 */
function resolveHoldCategory(event: { holdCategory?: string | null; holdReason?: string | null }): HoldCategory {
  if (event.holdCategory && event.holdCategory in holdCategoryCopy) {
    return event.holdCategory as HoldCategory;
  }
  switch (event.holdReason) {
    case "payment_issue":
      return "PAYMENT";
    case "customs_query":
      return "CUSTOMS";
    case "missing_documents":
      return "DOCUMENTATION";
    default:
      return "OPERATIONAL";
  }
}

function getShipmentStatus(shipment: ClientShipmentDetails) {
  if (shipment.currentEvent?.statusLabel) return shipment.currentEvent.statusLabel;
  if (shipment.dpdShipment?.status === "LABEL_RECEIVED") return "Shipment Booked";
  if (shipment.dpdShipment?.status === "DPD_CREATED") return "Documents Being Finalized";
  if (shipment.dpdShipment?.status === "DPD_STATUS_UNKNOWN") return "Carrier Confirmation Pending";
  if (shipment.dpdShipment?.status === "DPD_CREATING") return "Booking In Progress";
  if (shipment.dpdShipment?.status === "DPD_REJECTED") return "Booking Failed";
  if (shipment.dpdShipment?.status) return formatLabel(shipment.dpdShipment.status);
  return "Ready for Booking";
}

function getTrackingEvents(shipment: ClientShipmentDetails) {
  if (shipment.trackingJourney?.milestones.length) {
    return shipment.trackingJourney.milestones.map((milestone) => ({
      label: milestone.label,
      value: milestone.reachedAt ? formatDashboardDate(milestone.reachedAt) : "Pending",
      done: Boolean(milestone.reachedAt)
    }));
  }
  const orderedStatuses = [
    "SHIPMENT_BOOKED",
    "PARCEL_COLLECTED",
    "WAREHOUSE_SCAN_IN",
    "ORIGIN_HUB_PROCESSED",
    "READY_FOR_EXPORT",
    "ORIGIN_HUB_DISPATCHED",
    "DESTINATION_ARRIVED",
    "IMPORT_CUSTOMS_CLEARANCE",
    "IMPORT_CUSTOMS_CLEARED",
    "DELIVERY_PARTNER_TRANSFERRED",
    "DELIVERY_HUB_ARRIVED",
    "OUT_FOR_DELIVERY",
    "DELIVERED"
  ];
  const sourceEvents = [...shipment.events].reverse();
  const eventsByStatus = new Map(sourceEvents.map((event) => [event.status, event]));
  const events: Array<{ label: string; value: string; done: boolean }> = [];

  if (shipment.dpdShipment && !eventsByStatus.has("SHIPMENT_BOOKED")) {
    events.push({
      label: "Shipment Booked",
      value: `${formatDashboardDate(shipment.dpdShipment.createdAt)} · Shipment booked with Swiftline and awaiting collection.`,
      done: true
    });
  }

  const cancelledEvent = eventsByStatus.get("SHIPMENT_CANCELLED");
  if (cancelledEvent) {
    for (const status of orderedStatuses) {
      const event = eventsByStatus.get(status);
      if (!event) continue;
      events.push({
        label: event.statusLabel ?? formatLabel(status),
        value: `${formatDashboardDate(event.eventAt)} - ${event.note || "Shipment progress updated."}`,
        done: true
      });
    }
    events.push({
      label: cancelledEvent.statusLabel ?? "Shipment Cancelled",
      value: `${formatDashboardDate(cancelledEvent.eventAt)} - ${cancelledEvent.note}`,
      done: true
    });
    return events;
  }

  for (const status of orderedStatuses) {
    if (status === "SHIPMENT_BOOKED" && shipment.dpdShipment && !eventsByStatus.has(status)) continue;
    const event = eventsByStatus.get(status);
    events.push({
      label: event?.statusLabel ?? formatLabel(status),
      value: event
        ? `${formatDashboardDate(event.eventAt)} • ${event.note || "Shipment progress updated."}`
        : "Pending",
      done: Boolean(event)
    });
  }

  return events;
}

function hasMovedPastParcelCollected(shipment: ClientShipmentDetails | null) {
  const blockedStatuses = new Set([
    "WAREHOUSE_SCAN_IN",
    "EXPORT_CUSTOMS_CLEARED",
    "FLIGHT_ASSIGNED",
    "FLIGHT_DEPARTED",
    "DESTINATION_ARRIVED",
    "IMPORT_CUSTOMS_CLEARANCE",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "RETURNED",
    "LOST",
    "DAMAGED"
  ]);

  return Boolean(shipment?.events.some((event) => blockedStatuses.has(event.status)));
}

function hasBeenCollected(shipment: ClientShipmentDetails | null) {
  const collectedOrLater = new Set([
    "PARCEL_COLLECTED", "WAREHOUSE_SCAN_IN", "ORIGIN_HUB_PROCESSED", "READY_FOR_EXPORT",
    "ORIGIN_HUB_DISPATCHED", "EXPORT_CUSTOMS_CLEARED", "FLIGHT_ASSIGNED", "FLIGHT_DEPARTED",
    "DESTINATION_ARRIVED", "IMPORT_CUSTOMS_CLEARANCE", "IMPORT_CUSTOMS_CLEARED",
    "DELIVERY_PARTNER_TRANSFERRED", "DELIVERY_HUB_ARRIVED", "OUT_FOR_DELIVERY", "DELIVERED",
    "RETURNED", "LOST", "DAMAGED"
  ]);
  return Boolean(shipment?.events.some((event) => collectedOrLater.has(event.status)));
}

export default function ClientShipmentDetailsPage() {
  const params = useParams<{ draftId: string }>();
  const loadPendingAmendment = useCallback(
    () => getPendingShipmentAmendment({ audience: "client", shipmentDraftId: params.draftId }),
    [params.draftId]
  );
  const router = useRouter();
  const [user, setUser] = useState<ClientShellUser | null>(null);
  const [shipment, setShipment] = useState<ClientShipmentDetails | null>(null);
  const [cashReceipt, setCashReceipt] = useState<CashReceiptDraft | null>(null);
  const [cashReceiptDownloading, setCashReceiptDownloading] = useState(false);
  const [cancellation, setCancellation] = useState<ShipmentCancellation | null>(null);
  const [cancellationCanRequest, setCancellationCanRequest] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [amendmentBusy, setAmendmentBusy] = useState(false);
  const [amendmentQr, setAmendmentQr] = useState<ShipmentAmendment | null>(null);
  const amendmentQrResult = useRef<((submitted: AmendmentPaymentResult) => void) | null>(null);
  const [cancellationBusy, setCancellationBusy] = useState(false);
  const [cancellationError, setCancellationError] = useState("");

  const totalWeight = useMemo(() => (
    shipment?.shipmentDraft.parcelList.reduce((total, parcel) => total + (Number(parcel.weightKg) || 0), 0) ?? 0
  ), [shipment]);
  const kycDocuments = useMemo(
    () => shipment ? collectShipmentKycDocuments({
      documents: shipment.shipmentDraft.kycDocuments,
      parcels: shipment.shipmentDraft.parcelList,
      kycUseForAllParcels: shipment.shipmentDraft.kycUseForAllParcels
    }) : [],
    [shipment]
  );

  /** Deep links from holds land on this section; scroll to it once it exists. */
  const scrollToSupportingDocuments = useCallback(() => {
    document.getElementById("supporting-documents")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    if (loading || !shipment || window.location.hash !== "#supporting-documents") return;
    // The documents panel mounts with the shipment, so wait one paint before
    // scrolling- the browser's own hash jump runs before that element exists.
    const timer = window.setTimeout(scrollToSupportingDocuments, 80);
    return () => window.clearTimeout(timer);
  }, [loading, shipment, scrollToSupportingDocuments]);

  useEffect(() => {
    let mounted = true;

    async function loadShipment() {
      setLoading(true);
      setError("");

      try {
        const currentUser = await loadCurrentUser();
        if (!currentUser) {
          await logout();
          router.replace("/");
          return;
        }

        if (currentUser.role !== "client") {
          router.replace("/dashboard");
          return;
        }

        const [data, cancellationData, cashReceiptData] = await Promise.all([
          getClientShipmentDetails(params.draftId),
          getClientShipmentCancellation(params.draftId),
          getClientShipmentCashReceipt(params.draftId).catch(() => ({ receipt: null }))
        ]);
        if (!mounted) return;

        setUser(currentUser);
        setShipment(data.shipment);
        setCashReceipt(cashReceiptData.receipt);
        setCancellation(cancellationData.cancellation);
        setCancellationCanRequest(cancellationData.canRequest);
      } catch (caughtError) {
        if (!mounted) return;
        setError(caughtError instanceof Error ? caughtError.message : "Unable to load shipment.");
      } finally {
        if (mounted) setLoading(false);
      }
    }

    void loadShipment();

    return () => {
      mounted = false;
    };
  }, [params.draftId, router]);

  async function handleAmendment(input: ShipmentAmendmentInput) {
    setAmendmentBusy(true);
    setError("");

    try {
      const result = await createClientShipmentAmendment(params.draftId, input);
      return result.amendment;
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "Unable to apply amendment.");
      throw caughtError;
    } finally {
      setAmendmentBusy(false);
    }
  }

  async function handleAmendmentPreview(input: ShipmentAmendmentInput) {
    const result = await previewClientShipmentAmendment(params.draftId, input);
    return {
      pricingImpact: result.pricingImpact,
      fundingPreview: result.fundingPreview
    };
  }

  async function handleCashReceiptDownload() {
    if (!cashReceipt) return;
    setCashReceiptDownloading(true);
    try {
      await downloadClientCashReceipt({
        receiptId: cashReceipt.id,
        businessAccountId: cashReceipt.businessAccountId,
        receiptNumber: cashReceipt.receiptNumber
      });
      window.dispatchEvent(new Event(cashReceiptReadEvent));
    } catch (caughtError) {
      toast.error(caughtError instanceof Error ? caughtError.message : "Cash receipt could not be downloaded.");
    } finally {
      setCashReceiptDownloading(false);
    }
  }

  function handleSecureAmendmentPayment(amendment: ShipmentAmendment): Promise<AmendmentPaymentResult> {
    setError("");
    setAmendmentQr(amendment);
    return new Promise((resolve) => {
      amendmentQrResult.current = resolve;
    });
  }

  function finishAmendmentQr(submitted: AmendmentPaymentResult) {
    setAmendmentQr(null);
    const resolve = amendmentQrResult.current;
    amendmentQrResult.current = null;
    resolve?.(submitted);
  }

  async function handleCancellation(reason: string) {
    setCancellationBusy(true);
    setCancellationError("");
    try {
      const result = await requestClientShipmentCancellation(params.draftId, reason);
      setCancellation(result.cancellation);
    } catch (caughtError) {
      if (caughtError instanceof ShipmentCancellationRequestError && caughtError.status === 423) {
        toast.error(caughtError.message);
        return;
      }

      setCancellationError(caughtError instanceof Error ? caughtError.message : "Unable to request cancellation.");
    } finally {
      setCancellationBusy(false);
    }
  }

  if (!loading && !user) return <ClientDashboardLoading />;

  const activeHold = shipment?.currentEvent?.status === "ON_HOLD"
    ? {
      category: resolveHoldCategory(shipment.currentEvent),
      event: shipment.currentEvent
    }
    : null;
  const paymentBadge = paymentVerificationBadge(shipment?.paymentStatus);

  return (
      <>
      <div className="mx-auto max-w-8xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="mt-3 text-2xl font-semibold text-slate-950">Shipment Details</h1>
            <p className="mt-1 text-sm font-medium text-slate-600">
              AWB / Tracking No.: {shipment?.dpdShipment?.swiftlineTrackingNumber || "AWB Pending"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {/* Renders itself only when this shipment can actually be claimed
                for; it asks the server rather than reading status here. */}
            <RaiseClaimButton shipmentDraftId={params.draftId} />
            {shipment?.dpdShipment ? (
              <StatusPill
                label={getShipmentStatus(shipment)}
                tone={shipment.dpdShipment.status === "LABEL_RECEIVED" ? "success" : "neutral"}
              />
            ) : (
              <StatusPill label="Ready for Booking" tone="neutral" />
            )}
            {paymentBadge ? <StatusPill label={paymentBadge.label} tone={paymentBadge.tone} /> : null}
          </div>
        </div>

        {loading ? (
          <section className="flex min-h-[60vh] items-center justify-center">
            <div className="text-center">
              <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-blue-900" />
              <p className="text-sm font-semibold text-slate-600">Loading shipment details...</p>
            </div>
          </section>
        ) : error ? (
          <section className="flex min-h-[60vh] items-center justify-center px-4">
            <div
              role="alert"
              className="max-w-md rounded-xl border border-red-200 bg-red-50 px-6 py-5 text-center text-sm font-semibold text-red-700"
            >
              {error}
            </div>
          </section>
        ) : !shipment ? (
          <section className="flex min-h-[60vh] items-center justify-center px-4">
            <div className="max-w-md rounded-xl border border-slate-200 bg-white px-6 py-5 text-center text-sm font-semibold text-slate-600">
              Shipment not found.
            </div>
          </section>
        ) : (
          <>
            {shipment.dpdShipment?.status === "DPD_CREATED" || shipment.dpdShipment?.status === "DPD_STATUS_UNKNOWN" ? (
              <section className="border border-amber-300 bg-amber-50 px-5 py-4">
                <h2 className="font-semibold text-amber-950">Swiftline Operations is reviewing this booking</h2>
                <p className="mt-1 text-sm text-amber-800">Do not submit it again. Your account allocation remains protected while carrier documents are finalized.</p>
              </section>
            ) : null}

            {/* The hold note sits at the very top of the detail page: it is the
                reason the shipment stopped, in the operator's own words, with
                the action that clears it. Everything below is context. */}
            {activeHold ? (
              <section className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3" aria-label="Hold details">
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_auto] md:items-center">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-amber-950">
                      {holdCategoryCopy[activeHold.category].label}
                    </h2>
                    <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-amber-900">
                      {activeHold.event.holdReason ? (
                        <span className="font-semibold">{formatLabel(activeHold.event.holdReason)}</span>
                      ) : null}
                      {activeHold.event.note ? ` — ${activeHold.event.note}` : null}
                    </p>
                    {activeHold.event.location ? (
                      <p className="mt-0.5 text-[11px] text-amber-700">At {activeHold.event.location}</p>
                    ) : null}
                  </div>

                  <div className="min-w-0 space-y-0.5 text-xs leading-5">
                    <p className="text-amber-900">
                      <span className="font-semibold">Action: </span>
                      {holdCategoryCopy[activeHold.category].action}
                    </p>
                    <p className={activeHold.category === "PAYMENT" ? "font-semibold text-rose-700" : "text-amber-800"}>
                      <span className="font-semibold">Charges: </span>
                      {holdCategoryCopy[activeHold.category].charges}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Link
                      href="/client/holds"
                      className="inline-flex h-9 items-center rounded-lg border border-[#0D1282]/30 bg-white px-3 text-xs font-semibold text-[#0D1282] shadow-sm transition hover:bg-slate-50"
                    >
                      All holds
                    </Link>
                    <button
                      type="button"
                      onClick={scrollToSupportingDocuments}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0D1282] px-3 text-xs font-semibold text-white transition hover:bg-[#0D1282]/90"
                    >
                      <FiFileText aria-hidden="true" className="h-3.5 w-3.5" />
                      {activeHold.category === "DOCUMENTATION"
                        ? "Upload documents"
                        : "Supporting documents"}
                    </button>
                  </div>
                </div>
              </section>
            ) : null}

            <ClientPodPanel shipmentId={params.draftId} />

            <section className="border border-slate-200 bg-white rounded-2xl">
              <div className="grid gap-0 lg:grid-cols-3">
                <DetailPanel title="Shipment" icon={<FiTruck aria-hidden="true" className="h-4 w-4" />}>
                  <DetailRow label="AWB / Tracking No." value={shipment.dpdShipment?.swiftlineTrackingNumber || "AWB Pending"} />
                  <DetailRow label="Customer Reference" value={shipment.bookingConfirmation?.customerReference || "Not provided"} />
                  <DetailRow label="Current Status" value={getShipmentStatus(shipment)} />
                  {/* The promised date, on the page a customer opens to ask
                      exactly that. Absent when the lane has no route, rather
                      than showing a date nothing supports. */}
                  <DetailRow
                    label="Estimated Delivery"
                    value={shipment.deliveryEstimate
                      ? formatDateTime(
                        shipment.deliveryEstimate.deliveredAt
                        ?? shipment.deliveryEstimate.estimatedDeliveryAt
                      )
                      : "Not available"}
                  />
                  <DetailRow label="Updated" value={formatDateTime(shipment.shipmentDraft.updatedAt)} />
                  {shipment.deliveryEstimate ? (
                    <div className="pt-1">
                      <ScheduleChip estimate={shipment.deliveryEstimate} />
                    </div>
                  ) : null}
                </DetailPanel>

                <DetailPanel title="Booking" icon={<FiFileText aria-hidden="true" className="h-4 w-4" />}>
                  <DetailRow label="Swiftline Tax Invoice No." value={shipment.taxInvoiceNumber || "Tax Invoice Pending"} />
                  <DetailRow label="Booked At" value={formatDateTime(shipment.dpdShipment?.createdAt)} />
                </DetailPanel>

                <DetailPanel title="Parcels" icon={<FiPackage aria-hidden="true" className="h-4 w-4" />}>
                  <DetailRow label="Parcel Count" value={String(shipment.shipmentDraft.parcelCount || shipment.shipmentDraft.parcelList.length)} />
                  <DetailRow label="Total Weight" value={`${totalWeight.toFixed(2)} kg`} />
                  <DetailRow label="Service" value={shipment.shipmentDraft.serviceType === "CARGO" ? "Cargo" : shipment.shipmentDraft.serviceType === "COURIER" ? "Courier" : formatLabel(shipment.shipmentDraft.serviceCode)} />
                  <DetailRow label="Shipment Type" value={formatCsbType(shipment.shipmentDraft.csbType)} />
                </DetailPanel>
              </div>
            </section>

            {shipment.bookingConfirmation ? (
              <section className="border border-slate-200 bg-white rounded-2xl ">
                <div className="border-b border-slate-200 px-5 py-4">
                  <h2 className="text-base font-semibold text-slate-950">Booking Confirmation</h2>
                  <p className="mt-1 text-sm text-slate-600">Locked shipment, pricing, and account allocation recorded at booking.</p>
                </div>
                <dl className="grid sm:grid-cols-2 xl:grid-cols-5">
                  <ConfirmationValue label="Customer Reference" value={shipment.bookingConfirmation.customerReference || "Not provided"} />
                  <ConfirmationValue label="Base Charge" value={formatMoneyMinor(shipment.bookingConfirmation.baseAmountMinor)} />
                  <ConfirmationValue label="GST" value={shipment.bookingConfirmation.gstAmountMinor === 0 ? "-" : formatMoneyMinor(shipment.bookingConfirmation.gstAmountMinor)} />
                  <ConfirmationValue label="Total" value={formatMoneyMinor(shipment.bookingConfirmation.totalAmountMinor)} emphasis />
                  {shipment.bookingConfirmation.creditAmountMinor === 0 ? (
                    <ConfirmationValue label="Paid before booking" value={formatMoneyMinor(shipment.bookingConfirmation.totalAmountMinor)} />
                  ) : null}
                </dl>
              </section>
            ) : null}

            {shipment.dpdShipment && shipment.labels.length ? (
              <ShipmentLabelsPanel
                labels={shipment.labels}
                swiftlineTrackingNumber={shipment.dpdShipment.swiftlineTrackingNumber}
                getAccessUrl={(labelId, disposition) => getClientShipmentLabelAccessUrl(params.draftId, labelId, disposition)}
              />
            ) : null}

            {shipment.dpdShipment ? (
              <>
                <ShipmentInvoiceHistory draftId={params.draftId} audience="client" />
                <div className="mt-4"><CustomsInvoiceCard draftId={params.draftId} audience="client" /></div>
                <ShipmentManifestPanel draftId={params.draftId} audience="client" />
              </>
            ) : null}

            {cashReceipt ? (
              <CashReceiptCard receipt={cashReceipt} downloading={cashReceiptDownloading} onDownload={() => void handleCashReceiptDownload()} />
            ) : null}

            <div id="shipment-cancellation">
            <ShipmentCancellationPanel
              cancellation={cancellation}
              canRequest={cancellationCanRequest && Boolean(shipment.dpdShipment) && !hasBeenCollected(shipment)}
              blockedReason={
                !cancellationCanRequest
                  ? "Your business-account role cannot request shipment cancellation."
                  : shipment.dpdShipment
                    ? "Cancellation is no longer available because the parcel has been collected. Contact your assigned branch."
                  : "Shipment must be booked before cancellation can be requested."
              }
              audience="client"
              busy={cancellationBusy}
              error={cancellationError}
              onRequest={handleCancellation}
            />
            </div>

            <div id="shipment-amendments">
            <ShipmentAmendmentPanel
              key={shipment.shipmentDraft.updatedAt ?? shipment.shipmentDraft.id}
              address={shipment.shipmentDraft.consignee}
              parcelList={shipment.shipmentDraft.parcelList}
              serviceType={shipment.shipmentDraft.serviceType ?? "COURIER"}
              csbType={shipment.shipmentDraft.csbType}
              canAmend={
                Boolean(shipment.dpdShipment)
                && !hasMovedPastParcelCollected(shipment)
                && cancellation?.status !== "REQUESTED"
                && cancellation?.status !== "COMPLETED"
              }
              blockedReason={
                cancellation?.status === "REQUESTED"
                  ? "Amendments are paused while the cancellation request is under review."
                  : cancellation?.status === "COMPLETED"
                    ? "Cancelled shipments cannot be amended."
                    : shipment.dpdShipment
                  ? "Amendments are blocked after Parcel Collected."
                  : "Shipment must be booked before amendments can be applied."
              }
              busy={amendmentBusy}
              paymentRequired
              onPreview={handleAmendmentPreview}
              onSubmit={handleAmendment}
              onSecurePayment={handleSecureAmendmentPayment}
              onLoadPendingAmendment={loadPendingAmendment}
            />
            </div>

            <HubReceiptPanel receipt={shipment.hubReceipt} />
            <ParcelActivityPanel
              activities={shipment.parcelActivities}
              progress={shipment.parcelProgress}
            />

            <section className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_560px]">
              <div className="border border-slate-200 bg-white p-5 rounded-2xl">
                <div className="flex items-center gap-2 text-slate-500">
                  <FiMapPin aria-hidden="true" className="h-4 w-4" />
                  <h2 className="text-sm font-semibold uppercase tracking-wide">Destination</h2>
                </div>
                <p className="mt-4 text-lg font-semibold text-slate-950">
                  {shipment.shipmentDraft.consignee.companyName || shipment.shipmentDraft.consignee.contactName || "Consignee"}
                </p>
                <p className="mt-2 text-sm leading-6 text-slate-600">{getDestination(shipment) || "Not available"}</p>
                <div className="mt-5 grid gap-4 md:grid-cols-2">
                  <DetailRow label="Contact" value={shipment.shipmentDraft.consignee.contactName} />
                  <DetailRow label="Email" value={shipment.shipmentDraft.consignee.email} />
                  <DetailRow
                    label="Mobile"
                    value={`${shipment.shipmentDraft.consignee.mobileCountryCode ?? ""} ${shipment.shipmentDraft.consignee.mobileNumber ?? ""}`.trim()}
                  />
                  <DetailRow label="Instructions" value={shipment.shipmentDraft.consignee.deliveryInstructions} />
                </div>
                <ShipmentKycDocumentsPanel
                  documents={kycDocuments}
                  onOpen={(document) => document.sequence
                    ? openClientShipmentParcelKycDocument(params.draftId, document.sequence, document.type)
                    : openClientShipmentKycDocument(params.draftId, document.type)}
                />
              </div>

              <div id="supporting-documents" className="scroll-mt-24">
                <ShipmentSupportingDocuments draftId={params.draftId} />
              </div>

              <div className="border border-slate-200 bg-white p-5 rounded-2xl">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Shipment Timeline</h2>
                <div className="mt-5 space-y-4">
                  {getTrackingEvents(shipment).map((event) => (
                    <TimelineItem key={event.label} done={event.done} label={event.label} value={event.value} />
                  ))}
                </div>
              </div>
            </section>

            <section className="border border-slate-200 bg-white rounded-2xl">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Parcel Details</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Parcel</th>
                      <th className="px-5 py-3">Contents</th>
                      <th className="px-5 py-3">Weight</th>
                      <th className="px-5 py-3">Dimensions</th>
                      <th className="px-5 py-3">Reference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shipment.shipmentDraft.parcelList.map((parcel) => (
                      <tr key={parcel.sequence}>
                        <td className="px-5 py-3 font-semibold text-slate-950">#{parcel.sequence}</td>
                        {/* Per-item goods with their HSN codes. Parcels booked
                            before HSN capture show the description alone. */}
                        <td className="px-5 py-3 text-slate-700">
                          {parcel.items?.length ? (
                            <ul className="space-y-1">
                              {parcel.items.map((item, itemIndex) => (
                                <li key={itemIndex}>
                                  {item.description}
                                  {item.hsnCode ? (
                                    <span className="ml-2 text-xs text-slate-500">HSN {item.hsnCode}</span>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            parcel.contentsDescription || "Not available"
                          )}
                        </td>
                        <td className="px-5 py-3 text-slate-700">{parcel.weightKg} kg</td>
                        <td className="px-5 py-3 text-slate-700">
                          {[parcel.lengthCm, parcel.widthCm, parcel.heightCm].filter(Boolean).join(" x ") || "Not available"}
                        </td>
                        <td className="px-5 py-3 text-slate-700">{parcel.shipmentReference1 || parcel.shipmentReference2 || "Not available"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
      <StaticQrPaymentDialog
        open={Boolean(amendmentQr)}
        onClose={() => finishAmendmentQr("CANCELLED")}
        audience="client"
        shipmentDraftId={params.draftId}
        pricingHash=""
        amendmentId={amendmentQr?.id}
        amendmentAmountMinor={amendmentQr?.paymentAmountMinor}
        onWalletSecured={() => {
          finishAmendmentQr("WALLET_SECURED");
          void getClientShipmentDetails(params.draftId).then(data => setShipment(data.shipment)).catch(() => toast.error("Refresh the shipment to see its payment status."));
        }}
        onSubmitted={() => {
          finishAmendmentQr("REFERENCE_SUBMITTED");
          void getClientShipmentDetails(params.draftId)
            .then((data) => setShipment(data.shipment))
            .catch((caughtError) => toast.error(caughtError instanceof Error ? caughtError.message : "Shipment payment status could not be refreshed."));
        }}
      />
      </>
  );
}

function ConfirmationValue({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <div className={`min-w-0 border-b border-slate-200 px-5 py-4 sm:border-r xl:border-b-0 ${emphasis ? "bg-blue-950 text-white" : ""}`}>
      <dt className={`text-xs font-semibold uppercase ${emphasis ? "text-blue-100" : "text-slate-500"}`}>{label}</dt>
      <dd className="mt-2 wrap-break-words font-semibold">{value}</dd>
    </div>
  );
}

function StatusPill({ label, tone }: { label: string; tone: "success" | "neutral" | "warning" }) {
  const classes = tone === "success"
    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
    : tone === "warning"
      ? "border-amber-200 bg-amber-50 text-amber-700"
      : "border-slate-200 bg-slate-50 text-slate-700";

  return <span className={`border px-3 py-1 text-xs rounded-4xl font-semibold uppercase tracking-wide ${classes}`}>{label}</span>;
}

function DetailPanel({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-slate-200 p-5 lg:border-b-0 lg:border-r lg:last:border-r-0">
      <div className="flex items-center gap-2 text-slate-500">
        {icon}
        <h2 className="text-sm font-semibold uppercase tracking-wide">{title}</h2>
      </div>
      <dl className="mt-5 space-y-4">{children}</dl>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value?: string | number | null }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="mt-1 wrap-break text-sm p-3 rounded bg-slate-50 font-medium text-slate-800">{value || "Not available"}</dd>
    </div>
  );
}

function TimelineItem({ done, label, value }: { done: boolean; label: string; value: string }) {
  return (
    <div className="flex gap-3">
      <div className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center border ${done ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-50 text-slate-400"}`}>
        {done ? <FiCheckCircle aria-hidden="true" className="h-4 w-4" /> : <FiClock aria-hidden="true" className="h-4 w-4" />}
      </div>
      <div>
        <p className="text-sm font-semibold text-slate-950">{label}</p>
        <p className="mt-0.5 text-xs font-medium text-slate-500">{value}</p>
      </div>
    </div>
  );
}
