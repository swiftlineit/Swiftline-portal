import { apiUrl } from "@/lib/api";
import { getAccessToken, refreshAccessToken } from "@/lib/auth";
import type { ShipmentAmendment } from "@/lib/dpdLabels";

export type ShipmentPaymentAudience = "client" | "staff";
export type ShipmentPaymentSource = "DIRECT_RAZORPAY" | "CASH_RECEIPT" | "STATIC_QR" | "BUSINESS_WALLET_QR";

export type BranchPaymentQrAccount = {
  version?: number;
  id: string;
  slot: "PRIMARY" | "BACKUP";
  payeeName: string;
  upiId: string;
  instructions: string;
  image: {
    fileName: string;
    mimeType: string;
    uploadedAt: string;
    dataUrl: string;
  } | null;
};

export type ShipmentQrPayment = {
  id: string;
  shipmentDraftId: string;
  paymentPurpose: "SHIPMENT_BOOKING" | "SHIPMENT_AMENDMENT";
  amendmentId: string | null;
  amountMinor: number;
  amountPaidMinor: number;
  walletAmountMinor: number;
  shipmentTotalMinor: number;
  currency: string;
  pricingHash: string;
  utr: string;
  status: "SUBMITTED" | "APPROVED" | "REJECTED" | "SUPERSEDED" | "CANCELLED";
  attemptNumber: number;
  submittedAt: string;
  rejectionReason: string;
};

export class ShipmentPaymentApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "ShipmentPaymentApiError";
  }
}
export type CashReceiptDraft = {
  id: string;
  businessAccountId: string;
  accountId: string;
  receiptNumber: string;
  status: "DRAFT" | "FINALIZED" | "REVERSED";
  totalReceivedMinor: number;
  pricingHash: string;
  customerName: string;
  receiptDate: string;
  destination: string;
  service: string;
  pieces: number;
  weightKg: number;
  cashCustodyReference: string;
  customerReference: string;
  createdByName: string;
  issuedAt: string | null;
};

export async function getPendingShipmentAmendment(input: {
  audience: ShipmentPaymentAudience;
  shipmentDraftId: string;
}) {
  const path = input.audience === "client"
    ? `/api/v1/client/shipments/${encodeURIComponent(input.shipmentDraftId)}/amendments/pending`
    : `/api/v1/shipment-amendments/draft/${encodeURIComponent(input.shipmentDraftId)}/pending`;
  const response = await authenticatedFetch(path);
  const payload = await json<{ success: true; amendment: ShipmentAmendment | null }>(response, "Unable to check pending shipment amendments.");
  return payload.amendment;
}

async function authenticatedFetch(path: string, init: RequestInit = {}) {
  let token = getAccessToken() ?? await refreshAccessToken();
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  const send = () => fetch(apiUrl(path), {
    ...init,
    headers: {
      ...Object.fromEntries(new Headers(init.headers).entries()),
      Authorization: `Bearer ${token}`
    }
  });
  let response = await send();
  if (response.status === 401) {
    token = await refreshAccessToken();
    if (!token) throw new Error("Your session has expired. Please sign in again.");
    response = await send();
  }
  return response;
}

async function json<T>(response: Response, fallback: string): Promise<T> {
  const payload = await response.json().catch(() => ({})) as { success?: boolean; message?: string };
  if (!response.ok || !payload.success) throw new ShipmentPaymentApiError(payload.message || fallback, response.status);
  return payload as T;
}

function route(audience: ShipmentPaymentAudience, shipmentDraftId: string) {
  const prefix = audience === "client" ? "/api/v1/client/dpd-labels/drafts" : "/api/v1/shipment-drafts";
  return `${prefix}/${encodeURIComponent(shipmentDraftId)}`;
}

export function clearShipmentPaymentIdempotencyKey(shipmentDraftId: string, pricingHash: string) {
  window.sessionStorage.removeItem(`swiftline-shipment-payment:${shipmentDraftId}:${pricingHash}`);
}

/**
 * A QR reference is one payment attempt, not one draft price. A fresh key lets
 * a retry after a failed booking submit a corrected reference, while the
 * backend still returns the existing active attempt when the UTR is unchanged.
 */
export function createQrPaymentSubmissionKey() {
  return `shipment-qr-${crypto.randomUUID()}`;
}

export async function getShipmentQrPaymentOptions(input: {
  audience: ShipmentPaymentAudience;
  shipmentDraftId: string;
  useWallet?: boolean;
}) {
  const response = await authenticatedFetch(`${route(input.audience, input.shipmentDraftId)}/qr-payment${input.useWallet ? "?wallet=1" : ""}`);
  return json<{
    success: true;
    qrAccounts: BranchPaymentQrAccount[];
    amountMinor: number;
    walletAmountMinor: number;
    shipmentTotalMinor: number;
    currency: string;
    pricingHash: string;
    payment: ShipmentQrPayment | null;
  }>(response, "Static QR payment details could not be loaded.");
}

export async function submitShipmentQrPayment(input: {
  audience: ShipmentPaymentAudience;
  shipmentDraftId: string;
  acceptedPricingHash: string;
  utr: string;
  amountPaidMinor: number;
  useWallet?: boolean;
}) {
  const idempotencyKey = createQrPaymentSubmissionKey();
  const response = await authenticatedFetch(`${route(input.audience, input.shipmentDraftId)}/qr-payment`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey
    },
    body: JSON.stringify({
      utr: input.utr,
      amountPaidMinor: input.amountPaidMinor,
      useWallet: input.useWallet === true,
      acceptedPricingHash: input.acceptedPricingHash
    })
  });
  return json<{ success: true; message: string; payment: ShipmentQrPayment }>(response, "The QR payment reference could not be submitted.");
}

function amendmentRoute(audience: ShipmentPaymentAudience, amendmentId: string) {
  const prefix = audience === "client" ? "/api/v1/client/shipment-amendments" : "/api/v1/shipment-amendments";
  return `${prefix}/${encodeURIComponent(amendmentId)}`;
}

export async function getAmendmentQrPaymentOptions(input: {
  audience: ShipmentPaymentAudience;
  amendmentId: string;
}) {
  const response = await authenticatedFetch(`${amendmentRoute(input.audience, input.amendmentId)}/qr-payment`);
  return json<{
    success: true;
    qrAccounts: BranchPaymentQrAccount[];
    amountMinor: number;
    currency: string;
    pricingHash: string;
    payment: ShipmentQrPayment | null;
  }>(response, "Amendment QR payment details could not be loaded.");
}

export async function submitAmendmentQrPayment(input: {
  audience: ShipmentPaymentAudience;
  amendmentId: string;
  acceptedPricingHash: string;
  utr: string;
  amountPaidMinor: number;
}) {
  const response = await authenticatedFetch(`${amendmentRoute(input.audience, input.amendmentId)}/qr-payment`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": createQrPaymentSubmissionKey()
    },
    body: JSON.stringify({
      utr: input.utr,
      amountPaidMinor: input.amountPaidMinor,
      acceptedPricingHash: input.acceptedPricingHash
    })
  });
  return json<{ success: true; message: string; payment: ShipmentQrPayment }>(response, "The amendment QR reference could not be submitted.");
}

export async function saveStaffCashReceiptDraft(input: {
  shipmentDraftId: string;
  acceptedPricingHash: string;
  totalReceivedMinor: number;
  customerName: string;
  receiptDate: string;
  cashCustodyReference: string;
  customerReference?: string;
}) {
  const response = await authenticatedFetch(`${route("staff", input.shipmentDraftId)}/cash-receipt`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  return json<{ success: true; receipt: CashReceiptDraft }>(response, "Cash receipt draft could not be saved.");
}

export async function getStaffCashReceiptDraft(shipmentDraftId: string) {
  const response = await authenticatedFetch(`${route("staff", shipmentDraftId)}/cash-receipt`);
  return json<{
    success: true;
    receipt: CashReceiptDraft | null;
    defaults: { customerName: string; receiptDate: string; recordedByName: string };
  }>(response, "Cash receipt details could not be loaded.");
}

export async function getStaffAmendmentCashReceipt(amendmentId: string) {
  const response = await authenticatedFetch(`${amendmentRoute("staff", amendmentId)}/cash-receipt`);
  return json<{
    success: true;
    receipt: CashReceiptDraft | null;
    amountMinor: number;
    acceptedPricingHash: string;
    defaults: { customerName: string; receiptDate: string; recordedByName: string };
  }>(response, "Amendment cash receipt details could not be loaded.");
}

export async function saveStaffAmendmentCashReceipt(input: {
  amendmentId: string;
  acceptedPricingHash: string;
  totalReceivedMinor: number;
  customerName: string;
  receiptDate: string;
  cashCustodyReference: string;
  customerReference?: string;
  note?: string;
}) {
  const response = await authenticatedFetch(`${amendmentRoute("staff", input.amendmentId)}/cash-receipt`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  return json<{ success: true; receipt: CashReceiptDraft }>(response, "Amendment cash receipt could not be saved.");
}

export async function finalizeStaffAmendmentCashReceipt(amendmentId: string) {
  const response = await authenticatedFetch(`${amendmentRoute("staff", amendmentId)}/cash-receipt/finalize`, { method: "POST" });
  return json<{ success: true; receipt: CashReceiptDraft }>(response, "Amendment cash receipt could not be finalized.");
}

export async function getClientShipmentCashReceipt(shipmentDraftId: string) {
  const response = await authenticatedFetch(`/api/v1/client/shipments/${encodeURIComponent(shipmentDraftId)}/cash-receipt`);
  return json<{ success: true; receipt: CashReceiptDraft | null }>(response, "Shipment cash receipt could not be loaded.");
}

export async function downloadClientCashReceipt(input: { receiptId: string; businessAccountId: string; receiptNumber: string }) {
  const query = new URLSearchParams({ businessAccountId: input.businessAccountId });
  const response = await authenticatedFetch(`/api/v1/client/documents/cash-receipts/${encodeURIComponent(input.receiptId)}/pdf?${query.toString()}`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(payload.message || "Cash receipt PDF could not be downloaded.");
  }
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `CASH-RECEIPT-${input.receiptNumber}.pdf`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export async function downloadStaffCashReceiptDraft(shipmentDraftId: string) {
  const response = await authenticatedFetch(`${route("staff", shipmentDraftId)}/cash-receipt/pdf`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(payload.message || "Cash receipt PDF could not be downloaded.");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `cash-receipt-draft-${shipmentDraftId}.pdf`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
