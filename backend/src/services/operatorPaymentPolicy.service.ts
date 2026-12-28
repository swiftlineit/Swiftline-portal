import { env } from "../config/env.js";
import { getTenantContext } from "./tenantScope.service.js";
import { isOperatorBusinessAccountBookable } from "./operatorShipmentPolicy.service.js";

export const operatorWalletPolicyKey = "operator-static-qr-wallet-v1";

export type OperatorPaymentPolicy = {
  policyKey: typeof operatorWalletPolicyKey;
  activatedAt: Date;
  topUpsEnabled: boolean;
  spendingEnabled: boolean;
};

/** Only authenticated tenant context can opt an operator into prepaid funding. */
export function operatorPaymentsActive(): boolean {
  const context = getTenantContext();
  const policy = context?.operatorPayments;
  return (
    context?.kind === "OPERATOR" &&
    policy?.policyKey === operatorWalletPolicyKey &&
    policy.activatedAt instanceof Date &&
    Number.isFinite(policy.activatedAt.getTime())
  );
}

/** Operator approval is its usable lifecycle state; Swiftline requires activation. */
export function walletAccountEligible(account: {
  status: string;
  kycReview?: { overallStatus?: string | null } | null;
}): boolean {
  if (getTenantContext()?.kind === "OPERATOR") {
    return operatorPaymentsActive() && isOperatorBusinessAccountBookable({
      status: account.status,
      kycStatus: account.kycReview?.overallStatus,
    });
  }
  return account.status === "active";
}

/** Operator enablement is independent of the Swiftline wallet flags. */
export function currentWalletFlags() {
  const context = getTenantContext();
  if (context?.kind === "OPERATOR") {
    const active = operatorPaymentsActive();
    return {
      referenceRegistryReady: active,
      topUpsEnabled: active && context.operatorPayments!.topUpsEnabled,
      spendingEnabled: active && context.operatorPayments!.spendingEnabled,
    };
  }
  return {
    referenceRegistryReady: env.WALLET_REFERENCE_REGISTRY_READY,
    topUpsEnabled: env.WALLET_TOPUPS_ENABLED,
    spendingEnabled: env.WALLET_SPENDING_ENABLED,
  };
}
