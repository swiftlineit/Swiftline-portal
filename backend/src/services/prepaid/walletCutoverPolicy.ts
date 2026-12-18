import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";

// This identifies one approved launch, independently of the older prepaid reset.
// Never change it to rerun the cutover: later deposits must survive every retry.
export const walletFreshStartKey = "swiftline-static-qr-wallet-fresh-start-v1";
export const walletFreshStartCollection = "walletcutovers";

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
