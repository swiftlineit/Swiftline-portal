import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { getTenantContext } from "../tenantScope.service.js";
import { operatorWalletPolicyKey } from "../operatorPaymentPolicy.service.js";

// This identifies one approved launch, independently of the older prepaid reset.
// Never change it to rerun the cutover: later deposits must survive every retry.
export const walletFreshStartKey = "swiftline-static-qr-wallet-fresh-start-v1";
export const walletFreshStartCollection = "walletcutovers";

export function currentWalletPolicyKey() {
  return getTenantContext()?.kind === "OPERATOR" ? operatorWalletPolicyKey : walletFreshStartKey;
}

export function walletFreshStartId(
  tenantId: { toString(): string },
  suffix = "completed",
) {
  return new ObjectId(
    createHash("sha256")
      .update(`${tenantId}:${walletFreshStartKey}:${suffix}`)
      .digest("hex")
      .slice(0, 24),
  );
}
