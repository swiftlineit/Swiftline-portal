import { apiUrl } from "./api";
import { getAccessToken, refreshAccessToken } from "./auth";
import type { BranchPaymentQrAccount } from "./shipmentPayments";

export type WalletSummary = {
  currency: string;
  totalMinor: number;
  heldMinor: number;
  availableMinor: number;
  status: string;
  openingReviewRequired: boolean;
  openingBalanceMinor?: number | null;
  spendingLocked?: boolean;
  spendingLockReason?: string;
  topUpUnavailableReason?: string | null;
  topUpsEnabled: boolean;
  spendingEnabled: boolean;
};
export type WalletTopUp = {
  _id: string;
  businessAccountId: string;
  businessAccountName?: string;
  amountMinor: number;
  walletPolicyVersion?: number;
  utr: string;
  status: "SUBMITTED" | "APPROVED" | "REJECTED";
  rejectionReason: string;
  createdAt: string;
  payeeSnapshot: { payeeName: string; upiId: string };
};
export type WalletContext = {
  success: true;
  wallet: WalletSummary;
  topUps: WalletTopUp[];
  qrAccounts: BranchPaymentQrAccount[];
  pagination: { page: number; totalPages: number; total: number };
};
export type WalletTopUpCounts = Record<WalletTopUp["status"], number>;

export const walletBalanceChangedEvent = "swiftline:wallet-balance-changed";
const walletBalanceStorageKey = "swiftline:wallet-balance-changed";

export function notifyWalletBalanceChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(walletBalanceChangedEvent));
  // Notify other tabs in the same browser. Other devices are refreshed by the
  // dashboard's short polling interval.
  try {
    window.localStorage.setItem(walletBalanceStorageKey, `${Date.now()}:${crypto.randomUUID()}`);
  } catch {
    // Storage may be disabled; same-tab updates and server polling still work.
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let token = getAccessToken() ?? (await refreshAccessToken());
  if (!token) throw new Error("Your session has expired. Sign in again.");
  const send = () =>
    fetch(apiUrl(path), {
      ...init,
      cache: "no-store",
      headers: {
        ...Object.fromEntries(new Headers(init.headers).entries()),
        Authorization: `Bearer ${token}`,
      },
    });
  let response = await send();
  if (response.status === 401) {
    token = await refreshAccessToken();
    if (!token) throw new Error("Your session has expired. Sign in again.");
    response = await send();
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success)
    throw new Error(result.message || "Wallet request could not be completed.");
  return result as T;
}

export const getWallet = (id: string, page = 1) =>
  request<WalletContext>(
    `/api/v1/wallet/accounts/${encodeURIComponent(id)}?page=${page}`,
  );
export const getWalletBookingContext = (id: string) =>
  request<{ success: true; enabled: boolean; availableMinor?: number }>(
    `/api/v1/wallet/booking/${encodeURIComponent(id)}`,
  );
export const secureWalletAmendment = (id: string) =>
  request(`/api/v1/wallet/amendments/${encodeURIComponent(id)}/secure`, {
    method: "POST",
  }).then((result) => {
    notifyWalletBalanceChanged();
    return result;
  });
export function submitWalletTopUp(
  id: string,
  input: { amountMinor: number; utr: string; qrAccountId: string },
  key: string,
) {
  return request(`/api/v1/wallet/accounts/${encodeURIComponent(id)}/top-ups`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(input),
  }).then((result) => {
    notifyWalletBalanceChanged();
    return result;
  });
}
export function listWalletTopUps(status: string, page: number) {
  return request<{
    success: true;
    topUps: WalletTopUp[];
    totalPages: number;
    total: number;
    page: number;
    counts: WalletTopUpCounts;
  }>(
    `/api/v1/wallet/verification?status=${encodeURIComponent(status)}&page=${page}`,
  );
}
export function reviewWalletTopUp(
  id: string,
  decision: "APPROVE" | "REJECT",
  rejectionReason?: string,
) {
  return request(
    `/api/v1/wallet/verification/${encodeURIComponent(id)}/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision,
        rejectionReason,
        bankConfirmed: decision === "APPROVE",
      }),
    },
  ).then((result) => {
    notifyWalletBalanceChanged();
    return result;
  });
}

export type WalletRecovery = {
  id: string;
  businessAccountId: string;
  businessAccountName: string;
  branchId: string;
  shipmentDraftId: string;
  amendmentId: string | null;
  shipmentReference: string;
  sourceType: "WALLET_TOP_UP" | "SHIPMENT_QR_PAYMENT";
  sourceReference: string;
  amountMinor: number;
  recoveredMinor: number;
  outstandingMinor: number;
  status: "OPEN" | "PARTIAL" | "RESOLVED";
  reason: string;
  verifiedWalletAvailableMinor: number;
  createdAt: string;
};

export async function listWalletRecoveries(page = 1) {
  return request<{
    success: true;
    recoveries: WalletRecovery[];
    total: number;
    page: number;
    totalPages: number;
  }>(`/api/v1/wallet/verification/recoveries?page=${page}`);
}

export function applyWalletRecoveryFromBalance(
  id: string,
  input: { amountMinor: number; idempotencyKey: string },
) {
  return request(`/api/v1/wallet/verification/recoveries/${encodeURIComponent(id)}/apply-wallet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, walletConfirmed: true }),
  }).then((result) => {
    notifyWalletBalanceChanged();
    return result;
  });
}

export function settleWalletRecoveryOffline(
  id: string,
  input: { amountMinor: number; method: "CASH" | "UPI" | "BANK_TRANSFER"; reference: string },
) {
  return request(`/api/v1/wallet/verification/recoveries/${encodeURIComponent(id)}/settle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, bankConfirmed: true }),
  });
}
