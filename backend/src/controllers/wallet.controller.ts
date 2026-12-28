import type { Request, Response } from "express";
import { operatorPaymentsActive, walletAccountEligible } from "../services/operatorPaymentPolicy.service.js";
import { renderWalletAcknowledgementPdf } from "../services/prepaid/walletAcknowledgementPdf.service.js";
import { loadOperatorBrandLogo } from "../services/operatorBranding.service.js";
import mongoose from "mongoose";
import { z } from "zod";
import {
  canAccessBranch,
  allowedBranchIds,
} from "../middleware/branchAccess.middleware.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { Tenant } from "../models/tenant.model.js";
import {
  BusinessAccountMember,
  financialRoles,
  shipmentBookingRoles,
} from "../models/businessAccountMember.model.js";
import { WalletTopUp } from "../models/walletTopUp.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { DpdShipment } from "../models/dpdShipment.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { PrepaidAccount } from "../models/prepaidAccount.model.js";
import { PrepaidTransaction } from "../models/prepaidTransaction.model.js";
import { WalletRecovery } from "../models/walletRecovery.model.js";
import { WalletReservation } from "../models/walletReservation.model.js";
import { walletFreshStartDate } from "../services/prepaid/walletCutover.service.js";
import { currentWalletPolicyKey } from "../services/prepaid/walletCutoverPolicy.js";
import { getTenantContext } from "../services/tenantScope.service.js";
import { getBranchPaymentQrOptions } from "../services/prepaid/shipmentQrPayments.service.js";
import {
  reviewWalletTopUp,
  submitWalletTopUp,
} from "../services/prepaid/walletTopUp.service.js";
import { applyWalletFundsToRecovery, recordOfflineRecoveryPayment } from "../services/prepaid/walletRecovery.service.js";
import {
  reserveWallet,
  verifiedWalletAvailableMinor,
  walletSummary,
  WalletError,
} from "../services/prepaid/wallet.service.js";

function actor(request: Request) {
  const user = (
    request as Request & { user?: { _id?: unknown; role?: string } }
  ).user;
  if (!user?._id || !mongoose.isValidObjectId(String(user._id)))
    throw new WalletError("Unauthorized", 401);
  if (getTenantContext()?.kind === "OPERATOR" && !operatorPaymentsActive())
    throw new WalletError("Wallet not found.", 404);
  return { id: new mongoose.Types.ObjectId(String(user._id)), role: user.role };
}

export async function accountAccess(
  request: Request,
  id: string,
  booking = false,
  bookingBranchId?: mongoose.Types.ObjectId,
) {
  const user = actor(request);
  if (!mongoose.isValidObjectId(id))
    throw new WalletError("Business account not found.", 404);
  const account = await BusinessAccount.findOne({
    _id: id,
    accountKind: { $ne: "INDIVIDUAL_SENTINEL" },
  })
    .select("_id assignedBranch company.companyName contact.firstName contact.lastName status suspension.mode kycReview.overallStatus")
    .lean()
    .exec();
  if (!account || !account.assignedBranch)
    throw new WalletError("Business account not found.", 404);
  if (user.role === "client") {
    const member = await BusinessAccountMember.findOne({
      user: user.id,
      businessAccount: account._id,
      status: "active",
      role: { $in: booking ? shipmentBookingRoles : financialRoles },
    })
      .lean()
      .exec();
    if (
      !member ||
      (member.assignedBranches.length &&
        !["account_owner", "account_admin"].includes(member.role) &&
        !member.assignedBranches.some(
          (id) =>
            String(id) === String(bookingBranchId ?? account.assignedBranch),
        ))
    )
      throw new WalletError("Business account not found.", 404);
    if (
      account.status === "suspended" &&
      account.suspension?.mode === "SECURITY_LOCK"
    )
      throw new WalletError("Account access is suspended.", 403);
  } else if (
    !canAccessBranch(request, bookingBranchId ?? account.assignedBranch)
  )
    throw new WalletError("Business account not found.", 404);
  return { account, user };
}

function handler(fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (request: Request, response: Response) => {
    try {
      response.setHeader("Cache-Control", "private, no-store");
      await fn(request, response);
    } catch (error) {
      const details = error as { statusCode?: number; code?: string | number };
      const validation = error instanceof z.ZodError;
      const status = validation
        ? 400
        : details.code === 11000
          ? 409
          : (details.statusCode ?? 500);
      if (status === 500) console.error("Wallet request failed", error);
      response.status(status).json({
        success: false,
        code: details.code,
        message: validation
          ? error.issues[0]?.message
          : details.code === 11000
            ? "That payment reference has already been submitted. Refresh its status."
            : status === 500
              ? "Wallet request could not be completed. Refresh its status before retrying."
              : (error as Error).message,
      });
    }
  };
}

const topUpSchema = z.object({
  qrVersion: z.number().int().nonnegative().optional(),
  amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  qrAccountId: z
    .string()
    .refine(mongoose.isValidObjectId, "Select a payment QR."),
  utr: z.string().trim().min(4).max(120),
});

export const getWalletAccount = handler(async (request, response) => {
  const { account } = await accountAccess(
    request,
    String(request.params.businessAccountId),
  );
  const page = z.coerce
    .number()
    .int()
    .min(1)
    .max(100000)
    .parse(request.query.page ?? 1);
  const startedAt = await walletFreshStartDate();
  const topUpFilter = {
    businessAccountId: account._id,
    ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}),
  };
  const [wallet, topUps, qrAccounts, total] = await Promise.all([
    walletSummary(account._id),
    WalletTopUp.find(topUpFilter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * 5)
      .limit(5)
      .lean()
      .exec(),
    getBranchPaymentQrOptions(account.assignedBranch!),
    WalletTopUp.countDocuments(topUpFilter),
  ]);
  // Explain the first actionable blocker; changing deployment flags cannot
  // approve historical money or override account/payment permissions.
  const topUpUnavailableReason = wallet.openingReviewRequired
    ? "Historical wallet activity must be reconciled before this wallet can accept top-ups. Your account and branch QR do not override this review."
    : !walletAccountEligible(account)
      ? getTenantContext()?.kind === "OPERATOR"
        ? "Your business account must be approved with verified KYC before adding wallet funds."
        : "Your business account must be active before adding wallet funds."
      : wallet.status !== "ACTIVE"
      ? `This wallet is paused. Contact ${operatorPaymentsActive() ? "your operator" : "Swiftline"} to review its status.`
        : !wallet.topUpsEnabled
          ? `Wallet top-ups have not been enabled by ${operatorPaymentsActive() ? "your operator" : "Swiftline"} yet.`
          : !qrAccounts.length
            ? `No active payment QR is available for this account's assigned branch. Contact ${operatorPaymentsActive() ? "your operator" : "Swiftline"}.`
            : null;
  response.json({
    success: true,
    wallet: {
      ...wallet,
      topUpsEnabled: !topUpUnavailableReason,
      topUpUnavailableReason: getTenantContext()?.kind === "OPERATOR" ? topUpUnavailableReason?.replace(/\bSwiftline\b/g, "your operator") ?? null : topUpUnavailableReason,
    },
    topUps,
    qrAccounts,
    pagination: {
      page,
      totalPages: Math.max(1, Math.ceil(total / 5)),
      total,
    },
  });
});

export const submitWalletTopUpRequest = handler(async (request, response) => {
  const { account, user } = await accountAccess(
    request,
    String(request.params.businessAccountId),
  );
  if (!walletAccountEligible(account))
    throw new WalletError("This account cannot add wallet funds.", 403);
  const body = topUpSchema.parse(request.body);
  const key = request.header("Idempotency-Key")?.trim();
  if (!key || key.length > 160)
    throw new WalletError("A valid request reference is required.", 400);
  const topUp = await submitWalletTopUp({
    ...body,
    businessAccountId: account._id,
    branchId: account.assignedBranch!,
    qrAccountId: new mongoose.Types.ObjectId(body.qrAccountId),
    actor: user.id,
    idempotencyKey: key,
  });
  response.status(201).json({ success: true, topUp });
});

export const getWalletTopUpAcknowledgement = handler(
  async (request, response) => {
    const { account } = await accountAccess(
      request,
      String(request.params.businessAccountId),
    );
    const id = z
      .string()
      .refine(mongoose.isValidObjectId)
      .parse(request.params.id);
    const topUp = await WalletTopUp.findOne({
      _id: id,
      businessAccountId: account._id,
      status: "APPROVED",
    })
      .lean()
      .exec();
    if (!topUp)
      throw new WalletError("Verified top-up acknowledgement not found.", 404);
    const context = getTenantContext();
    const operatorIssuer = context?.kind === "OPERATOR" ? await Tenant.findOne({ _id: context.tenantId, kind: "OPERATOR", status: "ACTIVE" }).select("companyName branding.logo.storageKey").lean().exec() : null;
    if (context?.kind === "OPERATOR" && !operatorIssuer) throw new WalletError("Operator not found.", 404);
    const issuerLogo = operatorIssuer?.branding?.logo?.storageKey
      ? await loadOperatorBrandLogo(String(operatorIssuer._id), operatorIssuer.branding.logo.storageKey)
      : undefined;
    const pdf = await renderWalletAcknowledgementPdf({
      ...(operatorIssuer ? { issuerName: operatorIssuer.companyName, issuerLogo } : {}),
      reference: String(topUp._id), businessName: account.company?.companyName || (operatorIssuer ? [account.contact?.firstName, account.contact?.lastName].filter(Boolean).join(" ") : "") || "Business account",
      amountMinor: topUp.amountMinor, utr: topUp.utr, payeeName: topUp.payeeSnapshot.payeeName,
      upiId: topUp.payeeSnapshot.upiId, verifiedAt: topUp.reviewedAt,
    });
    response.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="wallet-topup-${id}.pdf"`,
      "Cache-Control": "private, no-store",
    });
    response.send(pdf);
  },
);

export const getWalletBookingAvailability = handler(
  async (request, response) => {
    const id = z
      .string()
      .refine(mongoose.isValidObjectId)
      .parse(request.params.id);
    const draft = await ShipmentDraft.findById(id)
      .select("businessAccountId branchId customerType")
      .lean()
      .exec();
    if (!draft || draft.customerType !== "BUSINESS")
      throw new WalletError("Business shipment not found.", 404);
    const { user, account } = await accountAccess(
      request,
      String(draft.businessAccountId),
      true,
      draft.branchId,
    );
    if (user.role === "client") {
      const membership = await BusinessAccountMember.findOne({
        user: user.id,
        businessAccount: draft.businessAccountId,
        status: "active",
      })
        .lean()
        .exec();
      if (
        !membership ||
        (membership.assignedBranches.length &&
          !["account_owner", "account_admin"].includes(membership.role) &&
          !membership.assignedBranches.some(
            (branch) => String(branch) === String(draft.branchId),
          ))
      )
        throw new WalletError("Shipment not found.", 404);
    } else if (!canAccessBranch(request, draft.branchId))
      throw new WalletError("Shipment not found.", 404);
    const wallet = await walletSummary(draft.businessAccountId);
    // Booking-only client roles may spend, but cannot read the account's finances.
    const membership =
      user.role === "client"
        ? await BusinessAccountMember.findOne({
            user: user.id,
            businessAccount: draft.businessAccountId,
            status: "active",
          })
            .select("role")
            .lean()
            .exec()
        : null;
    const canView =
      user.role !== "client" ||
      Boolean(membership && financialRoles.includes(membership.role));
    response.json({
      success: true,
      enabled:
        walletAccountEligible(account) &&
        wallet.spendingEnabled &&
        !wallet.openingReviewRequired &&
        wallet.status === "ACTIVE",
      ...(canView ? { availableMinor: wallet.availableMinor } : {}),
    });
  },
);

export const getWalletVerificationQueue = handler(async (request, response) => {
  actor(request);
  const branches = allowedBranchIds(request);
  const status = z
    .enum(["SUBMITTED", "APPROVED", "REJECTED", "ALL"])
    .refine((value) => value !== "ALL" || operatorPaymentsActive(), "Select a valid payment status.")
    .parse(request.query.status ?? "SUBMITTED");
  const page = z.coerce
    .number()
    .int()
    .min(1)
    .max(100000)
    .parse(request.query.page ?? 1);
  const startedAt = await walletFreshStartDate();
  const scope = {
    ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}),
    ...(branches === null ? {} : { branchId: { $in: branches } }),
  };
  // All status counts use the same tenant, branch and current-wallet boundary as
  // the table; a badge must never reveal another branch's financial activity.
  const [rows, submitted, approved, rejected] = await Promise.all([
    WalletTopUp.find({ ...scope, ...(status === "ALL" ? {} : { status }) })
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * 20)
      .limit(20)
      .lean()
      .exec(),
    WalletTopUp.countDocuments({ ...scope, status: "SUBMITTED" }),
    WalletTopUp.countDocuments({ ...scope, status: "APPROVED" }),
    WalletTopUp.countDocuments({ ...scope, status: "REJECTED" }),
  ]);
  const counts = {
    SUBMITTED: submitted,
    APPROVED: approved,
    REJECTED: rejected,
  };
  const total = status === "ALL" ? submitted + approved + rejected : counts[status];
  const accounts = await BusinessAccount.find({
    _id: { $in: rows.map((row) => row.businessAccountId) },
  })
    .select("company.companyName contact.firstName contact.lastName accountId")
    .lean()
    .exec();
  const names = new Map(
    accounts.map((account) => [
      String(account._id),
      account.company?.companyName || (getTenantContext()?.kind === "OPERATOR" ? [account.contact?.firstName, account.contact?.lastName].filter(Boolean).join(" ") : "") || account.accountId,
    ]),
  );
  response.json({
    success: true,
    topUps: rows.map((row) => ({
      ...row,
      businessAccountName:
        names.get(String(row.businessAccountId)) ?? "Business account",
    })),
    total,
    counts,
    page,
    totalPages: Math.max(1, Math.ceil(total / 20)),
  });
});

export const reviewWalletTopUpRequest = handler(async (request, response) => {
  const user = actor(request);
  const id = z
    .string()
    .refine(mongoose.isValidObjectId)
    .parse(request.params.id);
  const body = z
    .object({
      decision: z.enum(["APPROVE", "REJECT"]),
      rejectionReason: z.string().trim().max(500).optional(),
      bankConfirmed: z.boolean().optional(),
    })
    .parse(request.body);
  if (body.decision === "APPROVE" && body.bankConfirmed !== true)
    throw new WalletError("Check the bank transaction before approving.", 400);
  const topUp = await reviewWalletTopUp({
    ...body,
    id: new mongoose.Types.ObjectId(id),
    actor: user.id,
    branchIds: allowedBranchIds(request),
  });
  response.json({ success: true, topUp });
});

export const listWalletRecoveries = handler(async (request, response) => {
  actor(request);
  const page = z.coerce.number().int().min(1).max(100000).parse(request.query.page ?? 1);
  const status = z.enum(["OPEN", "PARTIAL", "RESOLVED", "ALL"])
    .refine((value) => value !== "ALL" || operatorPaymentsActive(), "Select a valid recovery status.")
    .optional().parse(request.query.status);
  const branchIds = allowedBranchIds(request);
  const filter = {
    ...(branchIds !== null ? { branchId: { $in: branchIds } } : {}),
    ...(status === "ALL" ? {} : status ? { status } : { status: { $ne: "RESOLVED" as const } }),
  };
  const [rows, total] = await Promise.all([
    WalletRecovery.find(filter).sort({ createdAt: 1, _id: 1 }).skip((page - 1) * 20).limit(20).lean().exec(),
    WalletRecovery.countDocuments(filter),
  ]);
  const [drafts, topUps, qrPayments, accounts] = await Promise.all([
    ShipmentDraft.find({ _id: { $in: rows.map((row) => row.shipmentDraftId) } }).select("_id allocatedTrackingNumber").lean().exec(),
    WalletTopUp.find({ _id: { $in: rows.filter((row) => row.sourceType === "WALLET_TOP_UP").map((row) => row.sourceId) } }).select("_id utr amountMinor").lean().exec(),
    ShipmentQrPayment.find({ _id: { $in: rows.filter((row) => row.sourceType === "SHIPMENT_QR_PAYMENT").map((row) => row.sourceId) } }).select("_id utr amountMinor").lean().exec(),
    BusinessAccount.find({ _id: { $in: rows.map((row) => row.businessAccountId) } }).select("_id company.companyName accountId").lean().exec(),
  ]);
  const wallets = await PrepaidAccount.find({ businessAccountId: { $in: [...new Set(rows.map((row) => String(row.businessAccountId)))].map((id) => new mongoose.Types.ObjectId(id)) } })
    .select("businessAccountId walletPolicyVersion cashBalanceMinor provisionalBalanceMinor reservedBalanceMinor reservedProvisionalBalanceMinor")
    .lean()
    .exec();
  const shipments = await DpdShipment.find({ shipmentDraftId: { $in: drafts.map((row) => row._id) } }).select("shipmentDraftId swiftlineTrackingNumber").lean().exec();
  const draftById = new Map(drafts.map((row) => [String(row._id), row]));
  const shipmentByDraft = new Map(shipments.map((row) => [String(row.shipmentDraftId), row]));
  const topUpById = new Map(topUps.map((row) => [String(row._id), row]));
  const qrById = new Map(qrPayments.map((row) => [String(row._id), row]));
  const accountById = new Map(accounts.map((row) => [String(row._id), row.company?.companyName || row.accountId]));
  const walletAvailableByAccount = new Map(wallets.map((wallet) => [
    String(wallet.businessAccountId),
    wallet.walletPolicyVersion === 1 ? verifiedWalletAvailableMinor(wallet) : 0,
  ]));
  response.json({
    success: true,
    recoveries: rows.map((row) => ({
      id: String(row._id),
      businessAccountId: String(row.businessAccountId),
      businessAccountName: accountById.get(String(row.businessAccountId)) ?? "Business account",
      branchId: String(row.branchId),
      shipmentDraftId: String(row.shipmentDraftId),
      amendmentId: row.amendmentId ? String(row.amendmentId) : null,
      shipmentReference: shipmentByDraft.get(String(row.shipmentDraftId))?.swiftlineTrackingNumber
        || draftById.get(String(row.shipmentDraftId))?.allocatedTrackingNumber
        || String(row.shipmentDraftId),
      sourceType: row.sourceType,
      sourceReference: row.sourceType === "WALLET_TOP_UP"
        ? topUpById.get(String(row.sourceId))?.utr ?? "Wallet top-up"
        : qrById.get(String(row.sourceId))?.utr ?? "Shipment QR payment",
      amountMinor: row.amountMinor,
      recoveredMinor: row.recoveredMinor,
      outstandingMinor: Math.max(0, row.amountMinor - row.recoveredMinor),
      status: row.status,
      reason: row.reason,
      verifiedWalletAvailableMinor: walletAvailableByAccount.get(String(row.businessAccountId)) ?? 0,
      createdAt: row.createdAt,
    })),
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / 20)),
  });
});

export const applyWalletRecoveryFromBalance = handler(async (request, response) => {
  const user = actor(request);
  const id = z.string().refine(mongoose.isValidObjectId).parse(request.params.id);
  const body = z.object({
    amountMinor: z.number().int().positive(),
    idempotencyKey: z.string().uuid(),
    walletConfirmed: z.literal(true),
  }).parse(request.body);
  const payment = await applyWalletFundsToRecovery({
    recoveryId: new mongoose.Types.ObjectId(id),
    branchIds: allowedBranchIds(request),
    amountMinor: body.amountMinor,
    idempotencyKey: body.idempotencyKey,
    actor: user.id,
  });
  response.json({ success: true, payment: { id: String(payment._id), amountMinor: payment.amountMinor } });
});

export const settleWalletRecoveryOffline = handler(async (request, response) => {
  const user = actor(request);
  const id = z.string().refine(mongoose.isValidObjectId).parse(request.params.id);
  const body = z.object({
    amountMinor: z.number().int().positive(),
    method: z.enum(["CASH", "UPI", "BANK_TRANSFER"]),
    reference: z.string().trim().min(4).max(120),
    bankConfirmed: z.boolean(),
  }).parse(request.body);
  if (body.bankConfirmed !== true) throw new WalletError("Confirm the offline payment before recording it.", 400);
  const payment = await recordOfflineRecoveryPayment({
    recoveryId: new mongoose.Types.ObjectId(id),
    branchIds: allowedBranchIds(request),
    amountMinor: body.amountMinor,
    method: body.method,
    reference: body.reference,
    actor: user.id,
  });
  response.json({ success: true, payment: { id: String(payment._id), amountMinor: payment.amountMinor } });
});

export const secureWalletAmendmentPayment = handler(
  async (request, response) => {
    const id = z
      .string()
      .refine(mongoose.isValidObjectId)
      .parse(request.params.id);
    const amendment = await ShipmentAmendment.findById(id).lean().exec();
    if (!amendment) throw new WalletError("Amendment not found.", 404);
    const draft = await ShipmentDraft.findById(amendment.shipmentDraftId)
      .select("customerType")
      .lean()
      .exec();
    if (draft?.customerType !== "BUSINESS")
      throw new WalletError(
        "Wallet amendments are available only for business shipments.",
        400,
      );
    const { user } = await accountAccess(
      request,
      String(amendment.businessAccountId),
      true,
      amendment.branchId,
    );
    if (user.role !== "client" && !canAccessBranch(request, amendment.branchId))
      throw new WalletError("Amendment not found.", 404);
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await ShipmentAmendment.findById(id)
          .session(session)
          .exec();
        if (!current) throw new WalletError("Amendment not found.", 404);
        if (
          current.status === "PAYMENT_SECURED" &&
          current.paymentSource === "BUSINESS_WALLET"
        )
          return;
        if (
          current.status !== "AWAITING_PAYMENT" ||
          current.paymentStatus !== "AWAITING_PAYMENT" ||
          current.paymentAmountMinor <= 0
        )
          throw new WalletError(
            "This amendment cannot accept a wallet payment.",
          );
        const reservation = await reserveWallet({
          businessAccountId: current.businessAccountId,
          branchId: current.branchId,
          shipmentDraftId: current.shipmentDraftId,
          amendmentId: current._id as mongoose.Types.ObjectId,
          amountMinor: current.paymentAmountMinor,
          actor: user.id,
          session,
        });
        current.paymentSource = "BUSINESS_WALLET";
        current.paymentReferenceId = reservation._id as mongoose.Types.ObjectId;
        current.paymentStatus = "SECURED";
        current.status = "PAYMENT_SECURED";
        current.paymentSecuredAt = new Date();
        await current.save({ session });
      });
    } finally {
      await session.endSession();
    }
    response.json({
      success: true,
      message: "Wallet funds held. The amendment is ready for staff review.",
    });
  },
);

export const getWalletReconciliation = handler(async (request, response) => {
  const { account } = await accountAccess(
    request,
    String(request.params.businessAccountId),
  );
  // Snapshot reads avoid reporting a false mismatch during a concurrent booking.
  const session = await mongoose.startSession();
  try {
    const result = await session.withTransaction(async () => {
      const startedAt = await walletFreshStartDate(session);
      const wallet = await PrepaidAccount.findOne({
        businessAccountId: account._id,
      })
        .session(session)
        .lean()
        .exec();
      const events = await PrepaidTransaction.find({
        businessAccountId: account._id,
        walletPolicyVersion: 1,
        ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}),
      })
        .session(session)
        .lean()
        .exec();
      const holds = await WalletReservation.find({
        businessAccountId: account._id,
        status: "HELD",
        ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}),
      })
        .session(session)
        .lean()
        .exec();
      const expectedCashMinor = events.reduce(
        (sum, row) =>
          sum + row.cashBalanceAfterMinor - row.cashBalanceBeforeMinor,
        0,
      );
      const expectedHeldMinor = holds.reduce(
        (sum, row) => sum + row.amountMinor,
        0,
      );
      return {
        expectedCashMinor,
        expectedHeldMinor,
        actualCashMinor: wallet?.cashBalanceMinor ?? 0,
        actualHeldMinor: wallet?.reservedBalanceMinor ?? 0,
        matches:
          expectedCashMinor === (wallet?.cashBalanceMinor ?? 0) &&
          expectedHeldMinor === (wallet?.reservedBalanceMinor ?? 0),
      };
    });
    response.json({ success: true, reconciliation: result });
  } finally {
    await session.endSession();
  }
});
