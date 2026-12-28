import { Router, type RequestHandler } from "express";
import mongoose from "mongoose";
import {
  getOperatorContext,
  requireOperatorRole,
  withOperatorTenantUpload,
} from "../middleware/operatorContext.middleware.js";
import { requireBranchAccess } from "../middleware/branchAccess.middleware.js";
import { branchUpload } from "../middleware/branchUpload.middleware.js";
import { Branch } from "../models/branch.model.js";
import { operatorPaymentsActive } from "../services/operatorPaymentPolicy.service.js";
import {
  listBranchPaymentQrConfiguration,
  saveBranchPaymentQrConfiguration,
  uploadBranchPaymentQrImage,
} from "../controllers/branchPaymentQr.controller.js";
import * as wallet from "../controllers/wallet.controller.js";
import * as qr from "../controllers/shipmentQrPayment.controller.js";
import {
  listPaymentVerificationQueue,
  reviewPayment,
} from "../controllers/paymentVerification.controller.js";
import {
  listOperatorPaymentAccounts,
  getOperatorPaymentLedger,
} from "../controllers/operatorPayment.controller.js";
import {
  listRefundVerificationQueue,
  reviewRefundPayout,
} from "../controllers/refundPayout.controller.js";

/** The global user identity cannot grant operator payment permissions. */
export const withOperatorPaymentRole =
  (handler: RequestHandler): RequestHandler =>
  (request, response, next) => {
    const context = getOperatorContext(request);
    const identity = (request as typeof request & { user?: { role?: string } })
      .user;
    if (!context || !identity)
      return response
        .status(401)
        .json({ success: false, message: "Unauthorized" });
    identity.role = {
      OPERATOR_ADMIN: "admin",
      OPERATIONS: "operations",
      FINANCE: "finance",
      CLIENT: "client",
    }[context.role];
    return handler(request, response, next);
  };

export const operatorPaymentRouter = Router({ mergeParams: true });
const staff = requireOperatorRole("OPERATOR_ADMIN", "OPERATIONS", "FINANCE");
const reviewers = requireOperatorRole("OPERATOR_ADMIN", "OPERATIONS");
const bookers = requireOperatorRole("OPERATOR_ADMIN", "OPERATIONS", "CLIENT");
operatorPaymentRouter.use((_request, response, next) => {
  response.setHeader("Cache-Control", "private, no-store");
  next();
});
const scopedBranch: RequestHandler = async (request, response, next) => {
  const id = String(request.params.branchId ?? "");
  const context = getOperatorContext(request);
  if (
    !context ||
    !mongoose.isValidObjectId(id) ||
    !(await Branch.exists({ _id: id, tenantId: context.tenantId }))
  ) {
    return response
      .status(404)
      .json({ success: false, message: "Branch not found." });
  }
  return requireBranchAccess(request, response, next);
};

// Administrators can prepare collection accounts before the wallet launch.
operatorPaymentRouter.get(
  "/branches/:branchId/qr",
  staff,
  scopedBranch,
  listBranchPaymentQrConfiguration,
);
operatorPaymentRouter.put(
  "/branches/:branchId/qr/:slot",
  requireOperatorRole("OPERATOR_ADMIN"),
  scopedBranch,
  saveBranchPaymentQrConfiguration,
);
operatorPaymentRouter.post(
  "/branches/:branchId/qr/:slot/image",
  requireOperatorRole("OPERATOR_ADMIN"),
  scopedBranch,
  withOperatorTenantUpload(branchUpload, uploadBranchPaymentQrImage),
);

operatorPaymentRouter.use((_request, response, next) => {
  if (!operatorPaymentsActive())
    return response
      .status(423)
      .json({
        success: false,
        code: "OPERATOR_PAYMENTS_NOT_ACTIVATED",
        message: "Operator payments have not been activated yet.",
      });
  return next();
});
operatorPaymentRouter.use(
  withOperatorPaymentRole((_request, _response, next) => next()),
);
operatorPaymentRouter.get("/accounts", listOperatorPaymentAccounts);
operatorPaymentRouter.get(
  "/accounts/:businessAccountId/ledger",
  getOperatorPaymentLedger,
);
operatorPaymentRouter.get("/refunds", staff, listRefundVerificationQueue);
operatorPaymentRouter.post(
  "/refunds/:id/review",
  reviewers,
  (request, response) => {
    if (
      request.body?.decision === "APPROVE" &&
      request.body?.bankConfirmed !== true
    ) {
      return response
        .status(400)
        .json({
          success: false,
          message:
            "Confirm the outgoing bank transaction before approving this refund.",
        });
    }
    return reviewRefundPayout(request, response);
  },
);
const audience =
  (client: RequestHandler, internal: RequestHandler): RequestHandler =>
  (request, response, next) =>
    (getOperatorContext(request)?.role === "CLIENT" ? client : internal)(
      request,
      response,
      next,
    );

operatorPaymentRouter.get(
  "/wallet/accounts/:businessAccountId",
  wallet.getWalletAccount,
);
operatorPaymentRouter.post(
  "/wallet/accounts/:businessAccountId/top-ups",
  requireOperatorRole("CLIENT"),
  wallet.submitWalletTopUpRequest,
);
operatorPaymentRouter.get(
  "/wallet/accounts/:businessAccountId/top-ups/:id/receipt",
  wallet.getWalletTopUpAcknowledgement,
);
operatorPaymentRouter.get(
  "/wallet/booking/:id",
  bookers,
  wallet.getWalletBookingAvailability,
);
operatorPaymentRouter.post(
  "/wallet/amendments/:id/secure",
  bookers,
  wallet.secureWalletAmendmentPayment,
);
operatorPaymentRouter.get(
  "/wallet/verification",
  reviewers,
  wallet.getWalletVerificationQueue,
);
operatorPaymentRouter.post(
  "/wallet/verification/:id/review",
  reviewers,
  wallet.reviewWalletTopUpRequest,
);
operatorPaymentRouter.get(
  "/wallet/recoveries",
  staff,
  wallet.listWalletRecoveries,
);
operatorPaymentRouter.post(
  "/wallet/recoveries/:id/apply-wallet",
  reviewers,
  wallet.applyWalletRecoveryFromBalance,
);
operatorPaymentRouter.post(
  "/wallet/recoveries/:id/settle",
  reviewers,
  wallet.settleWalletRecoveryOffline,
);
operatorPaymentRouter.get(
  "/wallet/accounts/:businessAccountId/reconciliation",
  requireOperatorRole("OPERATOR_ADMIN"),
  wallet.getWalletReconciliation,
);
operatorPaymentRouter.get("/verification", staff, listPaymentVerificationQueue);
operatorPaymentRouter.post(
  "/verification/:id/review",
  reviewers,
  (request, response) => {
    if (
      request.body?.decision === "APPROVE" &&
      request.body?.bankConfirmed !== true
    ) {
      return response
        .status(400)
        .json({
          success: false,
          message: "Confirm the receiving bank transaction before approval.",
        });
    }
    return reviewPayment(request, response);
  },
);
operatorPaymentRouter.get(
  "/shipments/:id/qr",
  bookers,
  audience(qr.getClientShipmentQrPayment, qr.getStaffShipmentQrPayment),
);
operatorPaymentRouter.post(
  "/shipments/:id/qr",
  bookers,
  audience(qr.submitClientShipmentQrPayment, qr.submitStaffShipmentQrPayment),
);
operatorPaymentRouter.get(
  "/amendments/:id/qr",
  bookers,
  audience(qr.getClientAmendmentQrPayment, qr.getStaffAmendmentQrPayment),
);
operatorPaymentRouter.post(
  "/amendments/:id/qr",
  bookers,
  audience(qr.submitClientAmendmentQrPayment, qr.submitStaffAmendmentQrPayment),
);
