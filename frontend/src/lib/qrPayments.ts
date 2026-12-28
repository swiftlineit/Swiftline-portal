import { apiUrl } from "@/lib/api";
import { getAccessToken, refreshAccessToken } from "@/lib/auth";

export type QrVerificationPayment = {
  id: string;
  audience: "CLIENT" | "STAFF" | "PUBLIC";
  paymentPurpose: "SHIPMENT_BOOKING" | "SHIPMENT_AMENDMENT";
  amendmentId: string | null;
  publicReference: string;
  customerName: string;
  customerEmail: string;
  branchId: string;
  shipmentDraftId: string;
  trackingNumber: string;
  consigneeName: string;
  destination: string;
  amountMinor: number;
  amountPaidMinor: number;
  currency: string;
  utr: string;
  status: "SUBMITTED" | "APPROVED" | "REJECTED" | "SUPERSEDED" | "CANCELLED";
  attemptNumber: number;
  submittedAt: string;
  reviewedAt: string | null;
  rejectionReason: string;
};

export type BranchQrConfiguration = {
  id: string;
  branchId: string;
  slot: "PRIMARY" | "BACKUP";
  isActive: boolean;
  payeeName: string;
  upiId: string;
  instructions: string;
  image: { fileName: string; mimeType: string; uploadedAt: string; dataUrl: string } | null;
  updatedAt: string;
};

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
  if (!response.ok || !payload.success) throw new Error(payload.message || fallback);
  return payload as T;
}

export function listQrPaymentVerification(status = "SUBMITTED", page = 1, limit = 20) {
  return authenticatedFetch(`/api/v1/payment-verification?status=${encodeURIComponent(status)}&page=${page}&limit=${limit}`)
    .then((response) => json<{
      success: true;
      payments: QrVerificationPayment[];
      counts: { SUBMITTED: number; APPROVED: number; REJECTED: number };
    }>(response, "Payment verification queue could not be loaded."));
}

export function reviewQrPayment(input: {
  paymentId: string;
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
  internalNotes?: string;
}) {
  return authenticatedFetch(`/api/v1/payment-verification/${encodeURIComponent(input.paymentId)}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      decision: input.decision,
      rejectionReason: input.rejectionReason,
      internalNotes: input.internalNotes
    })
  }).then((response) => json<{ success: true; message: string }>(response, "The payment could not be reviewed."));
}

export function bulkReviewQrPayments(input: {
  paymentIds: string[];
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
  internalNotes?: string;
}) {
  return authenticatedFetch("/api/v1/payment-verification/bulk-review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      paymentIds: input.paymentIds,
      decision: input.decision,
      rejectionReason: input.rejectionReason,
      internalNotes: input.internalNotes
    })
  }).then((response) => json<{
    success: true;
    message: string;
    succeeded: string[];
    failed: Array<{ id: string; message: string }>;
  }>(response, "The selected payments could not be reviewed."));
}

function branchQrPath(branchId: string, operatorSlug?: string) {
  return operatorSlug
    ? `/api/v1/operators/${encodeURIComponent(operatorSlug)}/payments/branches/${encodeURIComponent(branchId)}/qr`
    : `/api/v1/branches/${encodeURIComponent(branchId)}/payment-qr`;
}

export function listBranchQrConfiguration(branchId: string, operatorSlug?: string) {
  return authenticatedFetch(branchQrPath(branchId, operatorSlug))
    .then((response) => json<{ success: true; accounts: BranchQrConfiguration[] }>(response, "Branch QR details could not be loaded."));
}

export function saveBranchQrConfiguration(input: {
  operatorSlug?: string;
  branchId: string;
  slot: "PRIMARY" | "BACKUP";
  isActive: boolean;
  payeeName: string;
  upiId: string;
  instructions: string;
}) {
  return authenticatedFetch(`${branchQrPath(input.branchId, input.operatorSlug)}/${input.slot}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      isActive: input.isActive,
      payeeName: input.payeeName,
      upiId: input.upiId,
      instructions: input.instructions
    })
  }).then((response) => json<{ success: true; accounts: BranchQrConfiguration[] }>(response, "The QR account could not be saved."));
}

export function uploadBranchQrImage(input: { branchId: string; slot: "PRIMARY" | "BACKUP"; file: File; operatorSlug?: string }) {
  const body = new FormData();
  body.append("images", input.file);
  return authenticatedFetch(`${branchQrPath(input.branchId, input.operatorSlug)}/${input.slot}/image`, {
    method: "POST",
    body
  }).then((response) => json<{ success: true; accounts: BranchQrConfiguration[] }>(response, "The QR image could not be uploaded."));
}
