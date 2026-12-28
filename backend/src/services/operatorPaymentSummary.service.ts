import mongoose from "mongoose";
import { PrepaidAccount } from "../models/prepaidAccount.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { WalletTopUp } from "../models/walletTopUp.model.js";
import { WalletRecovery } from "../models/walletRecovery.model.js";
import { ShipmentRefundPayout } from "../models/shipmentRefundPayout.model.js";

export async function summarizeOperatorPayments(input: {
  tenantId: mongoose.Types.ObjectId;
  financialAccountIds: mongoose.Types.ObjectId[];
  paymentScope: Record<string, unknown>;
  financialAccess: boolean;
}) {
  const scope = { ...input.paymentScope, tenantId: input.tenantId };
  const [wallets, qr, topUps, refunds, recoveries] = await Promise.all([
    PrepaidAccount.find({
      tenantId: input.tenantId,
      businessAccountId: { $in: input.financialAccountIds },
    })
      .select("cashBalanceMinor reservedBalanceMinor spendingLockedAt status")
      .lean()
      .exec(),
    ShipmentQrPayment.countDocuments({ ...scope, status: "SUBMITTED" }),
    WalletTopUp.countDocuments({ ...scope, status: "SUBMITTED" }),
    ShipmentRefundPayout.countDocuments({
      ...scope,
      status: "PENDING_VERIFICATION",
    }),
    WalletRecovery.countDocuments({ ...scope, status: { $ne: "RESOLVED" } }),
  ]);
  return {
    walletAvailableMinor: input.financialAccess
      ? wallets.reduce(
          (sum, wallet) =>
            sum +
            (wallet.status === "ACTIVE" && !wallet.spendingLockedAt
              ? Math.max(
                  0,
                  wallet.cashBalanceMinor - wallet.reservedBalanceMinor,
                )
              : 0),
          0,
        )
      : null,
    walletHeldMinor: input.financialAccess
      ? wallets.reduce((sum, wallet) => sum + wallet.reservedBalanceMinor, 0)
      : null,
    pendingQrPayments: qr,
    pendingTopUps: topUps,
    pendingRefunds: refunds,
    openRecoveries: recoveries,
  };
}
