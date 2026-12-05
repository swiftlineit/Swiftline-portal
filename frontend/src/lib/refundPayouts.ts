"use client";

import { apiUrl } from "@/lib/api";
import { getAccessToken, refreshAccessToken } from "@/lib/auth";

export type RefundPayout = {
  id: string;
  purpose: "CANCELLATION" | "AMENDMENT";
  targetKey: string;
  shipmentDraftId: string;
  cancellationId: string | null;
  amendmentId: string | null;
  branchId: string;
  businessAccountName?: string;
  shipmentNumber?: string;
  amountMinor: number;
  currency: string;
  method: "CASH" | "UPI" | "BANK_TRANSFER" | "CARD" | "CHEQUE";
  reference: string;
  note: string;
  status: "PENDING_VERIFICATION" | "VERIFIED" | "REJECTED" | "CANCELLED";
  recordedAt: string;
  verifiedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string;
};

async function authenticatedFetch(path: string, init: RequestInit = {}) {
  let token = getAccessToken() ?? await refreshAccessToken();
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  const send = () => fetch(apiUrl(path), {
    ...init,
    headers: {
      ...Object.fromEntries(new Headers(init.headers).entries()),
      Authorization: `Bearer ${token}`,
    },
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

export function listRefundPayouts(status = "PENDING_VERIFICATION", page = 1, limit = 20) {
  return authenticatedFetch(`/api/v1/refund-verification?status=${encodeURIComponent(status)}&page=${page}&limit=${limit}`)
    .then((response) => json<{
      success: true;
      payouts: RefundPayout[];
      counts: { PENDING_VERIFICATION: number; VERIFIED: number; REJECTED: number };
    }>(response, "Refund verification queue could not be loaded."));
}

export function reviewRefundPayout(input: {
  payoutId: string;
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
}) {
  return authenticatedFetch(`/api/v1/refund-verification/${encodeURIComponent(input.payoutId)}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }).then((response) => json<{ success: true; message: string; payout: RefundPayout }>(
    response,
    "The refund payout could not be reviewed.",
  ));
}

export function bulkReviewRefundPayouts(input: {
  payoutIds: string[];
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
}) {
  return authenticatedFetch("/api/v1/refund-verification/bulk-review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  }).then((response) => json<{
    success: true;
    message: string;
    succeeded: string[];
    failed: Array<{ id: string; message: string }>;
  }>(response, "The selected refunds could not be reviewed."));
}
