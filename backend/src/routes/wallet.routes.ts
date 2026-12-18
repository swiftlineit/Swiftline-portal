import { Router } from "express";
import { attachUser, requireRole } from "../middleware/auth.middleware.js";
import {
  getWalletAccount,
  submitWalletTopUpRequest,
  getWalletTopUpAcknowledgement,
  getWalletBookingAvailability,
  getWalletVerificationQueue,
  reviewWalletTopUpRequest,
  secureWalletAmendmentPayment,
  getWalletReconciliation,
  listWalletRecoveries,
  settleWalletRecoveryOffline,
  applyWalletRecoveryFromBalance,
} from "../controllers/wallet.controller.js";

export const walletRouter = Router();
walletRouter.use(
  attachUser,
  requireRole("client", "admin", "operations", "finance"),
);

walletRouter.get("/accounts/:businessAccountId", getWalletAccount);
walletRouter.post(
  "/accounts/:businessAccountId/top-ups",
  submitWalletTopUpRequest,
);
walletRouter.get(
  "/accounts/:businessAccountId/top-ups/:id/receipt",
  getWalletTopUpAcknowledgement,
);
walletRouter.get(
  "/booking/:id",
  requireRole("client", "admin", "operations"),
  getWalletBookingAvailability,
);
walletRouter.get(
  "/verification",
  requireRole("admin", "operations"),
  getWalletVerificationQueue,
);
walletRouter.post(
  "/verification/:id/review",
  requireRole("admin", "operations"),
  reviewWalletTopUpRequest,
);
walletRouter.get("/verification/recoveries", requireRole("admin", "operations"), listWalletRecoveries);
walletRouter.post("/verification/recoveries/:id/apply-wallet", requireRole("admin", "operations"), applyWalletRecoveryFromBalance);
walletRouter.post("/verification/recoveries/:id/settle", requireRole("admin", "operations"), settleWalletRecoveryOffline);
walletRouter.post(
  "/amendments/:id/secure",
  requireRole("client", "admin", "operations"),
  secureWalletAmendmentPayment,
);
walletRouter.get(
  "/accounts/:businessAccountId/reconciliation",
  requireRole("admin"),
  getWalletReconciliation,
);
