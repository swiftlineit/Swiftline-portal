import { requestJson } from "@/lib/shipmentsList";
import type { WalletContext } from "@/lib/wallet";
import type { ShipmentQrPayment } from "@/lib/shipmentPayments";
import type { BranchQrConfiguration } from "@/lib/qrPayments";

export const operatorPaymentPath = (slug: string, path: string) =>
  `/api/v1/operators/${encodeURIComponent(slug)}/payments/${path}`;
export async function operatorPaymentRequest<T>(
  slug: string,
  path: string,
  body?: unknown,
  key?: string,
) {
  const result = await requestJson<T>(
    operatorPaymentPath(slug, path),
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(key ? { "Idempotency-Key": key } : {}),
          },
          body: JSON.stringify(body),
        },
  );
  if (body !== undefined && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("operator-wallet-updated", { detail: { slug } }));
  }
  return result;
}
export const getOperatorWallet = (slug: string, id: string, page = 1) =>
  operatorPaymentRequest<WalletContext>(
    slug,
    `wallet/accounts/${encodeURIComponent(id)}?page=${page}`,
  );
export const getOperatorQrConfiguration = (slug: string, branchId: string) =>
  operatorPaymentRequest<{ success: true; accounts: BranchQrConfiguration[] }>(
    slug,
    `branches/${encodeURIComponent(branchId)}/qr`,
  );
export type OperatorPaymentQr = {
  id: string;
  slot: "PRIMARY" | "BACKUP";
  payeeName: string;
  upiId: string;
  version: number;
  image: { dataUrl: string } | null;
};
export type OperatorQrOptions = {
  success: true;
  qrAccounts: OperatorPaymentQr[];
  pricingHash: string;
  amountMinor: number;
  walletAmountMinor?: number;
  payment?: ShipmentQrPayment | null;
};
export const getOperatorQrOptions = (
  slug: string,
  target: "shipments" | "amendments",
  id: string,
  mixed = false,
) =>
  operatorPaymentRequest<OperatorQrOptions>(
    slug,
    `${target}/${encodeURIComponent(id)}/qr${mixed ? "?wallet=1" : ""}`,
  );
export const submitOperatorQr = (
  slug: string,
  target: "shipments" | "amendments",
  id: string,
  input: {
    utr: string;
    amountPaidMinor: number;
    acceptedPricingHash: string;
    qrAccountId: string;
    qrVersion: number;
    useWallet?: boolean;
  },
  key: string,
) =>
  operatorPaymentRequest<{ success: true; payment: ShipmentQrPayment }>(
    slug,
    `${target}/${encodeURIComponent(id)}/qr`,
    input,
    key,
  );
