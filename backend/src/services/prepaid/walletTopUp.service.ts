import mongoose from "mongoose";
import { currentWalletFlags, walletAccountEligible } from "../operatorPaymentPolicy.service.js";
import { walletFreshStartDate } from "./walletCutover.service.js";
import { currentWalletPolicyKey } from "./walletCutoverPolicy.js";
import { BusinessAccount } from "../../models/businessAccount.model.js";
import { PrepaidAccount } from "../../models/prepaidAccount.model.js";
import { env } from "../../config/env.js";
import { WalletTopUp } from "../../models/walletTopUp.model.js";
import { WalletReservation } from "../../models/walletReservation.model.js";
import { DpdShipment } from "../../models/dpdShipment.model.js";
import { BranchPaymentQr } from "../../models/branchPaymentQr.model.js";
import {
  ShipmentQrPayment,
  normalizeQrPaymentReference,
} from "../../models/shipmentQrPayment.model.js";
import { AuditLog } from "../../models/auditLog.model.js";
import { getTenantContext } from "../tenantScope.service.js";
import {
  notifyBusinessFinancialMembers,
  notifyBranchOperationsStaff,
} from "../portalNotification.service.js";
import {
  claimQrReference,
  releaseQrReference,
} from "./qrPaymentReference.service.js";
import {
  assertWalletAmount,
  moveWallet,
  loadWallet,
  settleWalletReservation,
  WalletError,
} from "./wallet.service.js";
import { createTopUpSpendRecoveries } from "./walletRecovery.service.js";

export async function submitWalletTopUp(input: {
  qrVersion?: number;
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  qrAccountId: mongoose.Types.ObjectId;
  amountMinor: number;
  utr: string;
  idempotencyKey: string;
  actor: mongoose.Types.ObjectId;
}) {
  if (
    !currentWalletFlags().topUpsEnabled ||
    !currentWalletFlags().referenceRegistryReady
  ) {
    throw new WalletError(
      "Wallet top-ups are not available right now.",
      423,
      "WALLET_DISABLED",
    );
  }
  assertWalletAmount(input.amountMinor);
  if (input.amountMinor > env.WALLET_MAX_TOPUP_MINOR)
    throw new WalletError(
      "This amount exceeds the permitted top-up limit.",
      400,
    );
  const normalizedReference = normalizeQrPaymentReference(input.utr);
  if (normalizedReference.length < 4)
    throw new WalletError("Enter the UTR shown by your payment app.", 400);
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const prior = await WalletTopUp.findOne({
        idempotencyKey: input.idempotencyKey,
      })
        .session(session)
        .exec();
      if (prior) {
        const startedAt = await walletFreshStartDate(session);
        if (startedAt && prior.walletLaunchKey !== currentWalletPolicyKey())
          throw new WalletError(
            "This request belongs to the retired wallet. Submit a new transfer reference for the current wallet.",
          );
        if (
          String(prior.businessAccountId) !== String(input.businessAccountId) ||
          prior.amountMinor !== input.amountMinor ||
          prior.normalizedReference !== normalizedReference ||
          String(prior.qrAccountId) !== String(input.qrAccountId)
        ) {
          throw new WalletError(
            "This request was already used for another top-up.",
          );
        }
        return prior;
      }
      const wallet = await loadWallet(input.businessAccountId, session);
      if (wallet.status !== "ACTIVE")
        throw new WalletError("This wallet cannot accept top-ups.", 403);
      const qr = await BranchPaymentQr.findOne({
        _id: input.qrAccountId,
        branchId: input.branchId,
        isActive: true,
        ...(getTenantContext()?.kind === "OPERATOR" ? { version: input.qrVersion } : {}),
      })
        .session(session)
        .exec();
      if (!qr)
        throw new WalletError(
          "The selected payment QR is no longer available. Refresh and try again.",
        );
      if (getTenantContext()?.kind === "OPERATOR" && (!Number.isInteger(input.qrVersion) || !qr.image?.storageKey)) {
        throw new WalletError("Refresh the receiving QR account before submitting this transfer.", 409);
      }
      // Defensive lookup also covers pre-registry data during a controlled rollout.
      if (
        await ShipmentQrPayment.exists({
          normalizedReference,
          status: { $in: ["SUBMITTED", "APPROVED"] },
        }).session(session)
      ) {
        throw new WalletError(
          "That UTR already belongs to a shipment payment.",
        );
      }
      const id = new mongoose.Types.ObjectId();
      await claimQrReference(input.utr, `WALLET_TOPUP:${id}`, session);
      const [topUp] = await WalletTopUp.create(
        [
          {
            ...input,
            _id: id,
            walletPolicyVersion: 2,
            availableMinor: input.amountMinor,
            reservedMinor: 0,
            spentMinor: 0,
            recoveredMinor: 0,
            submittedBy: input.actor,
            walletLaunchKey: (await walletFreshStartDate(session))
              ? currentWalletPolicyKey()
              : null,
            normalizedReference,
            currency: "INR",
            payeeSnapshot: {
              payeeName: qr.payeeName,
              upiId: qr.upiId,
              slot: qr.slot,
              version: qr.version,
            },
          },
        ],
        { session },
      );
      if (!topUp) throw new WalletError("Top-up request could not be saved.");
      await moveWallet({
        businessAccountId: input.businessAccountId,
        branchId: input.branchId,
        amountMinor: input.amountMinor,
        cashDelta: input.amountMinor,
        heldDelta: 0,
        provisionalDelta: input.amountMinor,
        key: `WALLET:TOPUP:SUBMITTED:${topUp._id}`,
        type: "TOP_UP_SUBMITTED",
        referenceType: "WALLET_TOP_UP",
        referenceId: topUp._id as mongoose.Types.ObjectId,
        actor: input.actor,
        session,
        description: `Wallet top-up submitted and awaiting bank verification. UTR ${topUp.utr}`,
      });
      await notifyBranchOperationsStaff(
        input.branchId,
        {
          type: "STATIC_QR_PAYMENT_SUBMITTED",
          title: "Wallet top-up awaiting verification",
          message: `Wallet top-up of INR ${(input.amountMinor / 100).toFixed(2)} submitted with UTR ${input.utr}.`,
          href: "/dashboard/payments/wallet-topups",
          idempotencyKey: `WALLET_TOPUP_SUBMITTED:${id}`,
          businessAccountId: input.businessAccountId,
        },
        session,
      );
      return topUp;
    });
  } finally {
    await session.endSession();
  }
}

export async function reviewWalletTopUp(input: {
  id: mongoose.Types.ObjectId;
  actor: mongoose.Types.ObjectId;
  branchIds: string[] | null;
  decision: "APPROVE" | "REJECT";
  rejectionReason?: string;
}) {
  // Reviews remain possible if new submissions/spending are paused.
  if (input.decision === "APPROVE" && !currentWalletFlags().referenceRegistryReady) {
    throw new WalletError(
      "Wallet verification is paused until payment reference protection is ready.",
      423,
    );
  }
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const topUp = await WalletTopUp.findOne({
        _id: input.id,
        ...(input.branchIds !== null
          ? { branchId: { $in: input.branchIds } }
          : {}),
      })
        .session(session)
        .exec();
      if (!topUp)
        throw new WalletError(
          "Top-up not found or outside your branch access.",
          404,
        );
      const startedAt = await walletFreshStartDate(session);
      if (startedAt && topUp.walletLaunchKey !== currentWalletPolicyKey())
        throw new WalletError(
          "This top-up belongs to the retired wallet and cannot change the new wallet balance.",
        );
      const next = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";
      if (topUp.status === next) return topUp;
      if (topUp.status !== "SUBMITTED")
        throw new WalletError("This top-up has already been reviewed.");
      if (
        next === "REJECTED" &&
        (input.rejectionReason?.trim().length ?? 0) < 3
      )
        throw new WalletError("Enter a rejection reason.", 400);
      if (next === "APPROVED") {
        const account = await BusinessAccount.findOne({
          _id: topUp.businessAccountId,
        })
          .session(session)
          .lean()
          .exec();
        if (!account || !walletAccountEligible(account))
          throw new WalletError(
            "This business account cannot accept new wallet funds.",
            403,
          );
        const wallet = await PrepaidAccount.findOne({
          businessAccountId: topUp.businessAccountId,
        })
          .session(session)
          .lean()
          .exec();
        if (wallet && wallet.status !== "ACTIVE")
          throw new WalletError("This wallet cannot accept top-ups.", 403);
        await claimQrReference(topUp.utr, `WALLET_TOPUP:${topUp._id}`, session);
        if (topUp.walletPolicyVersion === 2) {
          const provisionalMinor = topUp.availableMinor + topUp.reservedMinor;
          if (provisionalMinor > 0) {
            await moveWallet({
              businessAccountId: topUp.businessAccountId,
              branchId: topUp.branchId,
              amountMinor: provisionalMinor,
              cashDelta: 0,
              heldDelta: 0,
              provisionalDelta: -provisionalMinor,
              reservedProvisionalDelta: -topUp.reservedMinor,
              key: `WALLET:TOPUP:VERIFIED:${topUp._id}`,
              type: "TOP_UP_VERIFIED",
              referenceType: "WALLET_TOP_UP",
              referenceId: topUp._id as mongoose.Types.ObjectId,
              actor: input.actor,
              session,
              description: `Staff verified wallet top-up UTR ${topUp.utr}. Provisional funds are now confirmed.`,
            });
          }
        } else {
          // Requests created before immediate provisional funding retain their
          // original approval-first behavior.
          await moveWallet({
            businessAccountId: topUp.businessAccountId,
            branchId: topUp.branchId,
            amountMinor: topUp.amountMinor,
            cashDelta: topUp.amountMinor,
            heldDelta: 0,
            key: `WALLET:TOPUP:${topUp._id}`,
            type: "TOP_UP_SUCCESS",
            referenceType: "WALLET_TOP_UP",
            referenceId: topUp._id as mongoose.Types.ObjectId,
            actor: input.actor,
            session,
            description: `Staff-verified wallet top-up. UTR ${topUp.utr}`,
          });
          topUp.availableMinor = topUp.amountMinor;
        }
      } else {
        if (topUp.walletPolicyVersion === 2) {
          // A mixed-payment booking can be live while its wallet reservation is
          // still HELD pending QR verification. If a shipment already exists,
          // capture that wallet share before reversing the rejected top-up so
          // the recovery amount and shipment hold reflect the booked service.
          const activeShipmentReservations = await WalletReservation.find({
            businessAccountId: topUp.businessAccountId,
            status: "HELD",
            amendmentId: null,
            "provisionalAllocations.topUpId": topUp._id,
          }).session(session).exec();
          for (const reservation of activeShipmentReservations) {
            if (!await DpdShipment.exists({ shipmentDraftId: reservation.shipmentDraftId }).session(session)) continue;
            await settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "COMPLETE", input.actor, session);
          }
          if (activeShipmentReservations.length) {
            const refreshed = await WalletTopUp.findById(topUp._id).session(session).orFail();
            topUp.availableMinor = refreshed.availableMinor;
            topUp.reservedMinor = refreshed.reservedMinor;
            topUp.spentMinor = refreshed.spentMinor;
          }
          if (topUp.reservedMinor > 0) {
            throw new WalletError("This top-up is being used by an active booking or amendment. Retry rejection after that payment finishes.", 409);
          }
          if (topUp.availableMinor > 0) {
            await moveWallet({
              businessAccountId: topUp.businessAccountId,
              branchId: topUp.branchId,
              amountMinor: topUp.availableMinor,
              cashDelta: -topUp.availableMinor,
              heldDelta: 0,
              provisionalDelta: -topUp.availableMinor,
              key: `WALLET:TOPUP:REVERSED:${topUp._id}`,
              type: "TOP_UP_REVERSED",
              referenceType: "WALLET_TOP_UP",
              referenceId: topUp._id as mongoose.Types.ObjectId,
              actor: input.actor,
              session,
              description: `Unspent provisional top-up reversed after bank verification failed. UTR ${topUp.utr}`,
            });
            topUp.availableMinor = 0;
          }
          await createTopUpSpendRecoveries({ topUp, actor: input.actor, session });
        }
        await releaseQrReference(
          topUp.utr,
          `WALLET_TOPUP:${topUp._id}`,
          session,
        );
      }
      topUp.status = next;
      topUp.reviewedBy = input.actor;
      topUp.reviewedAt = new Date();
      topUp.rejectionReason =
        next === "REJECTED" ? input.rejectionReason!.trim() : "";
      await topUp.save({ session });
      await AuditLog.create(
        [
          {
            action:
              next === "APPROVED"
                ? "WALLET_TOPUP_APPROVED"
                : "WALLET_TOPUP_REJECTED",
            entityType: "WALLET_TOP_UP",
            entityId: topUp._id,
            performedBy: input.actor,
            businessAccountId: topUp.businessAccountId,
            metadata: {
              amountMinor: topUp.amountMinor,
              utr: topUp.utr,
              submittedBy: topUp.submittedBy,
              reason: topUp.rejectionReason,
              availableMinor: topUp.availableMinor,
              spentMinor: topUp.spentMinor,
            },
          },
        ],
        { session },
      );
      await notifyBusinessFinancialMembers(
        topUp.businessAccountId,
        {
          type:
            next === "APPROVED"
              ? "STATIC_QR_PAYMENT_APPROVED"
              : "STATIC_QR_PAYMENT_REJECTED",
          title:
            next === "APPROVED"
              ? "Wallet funds added"
              : "Wallet top-up rejected",
          message:
            next === "APPROVED"
              ? `INR ${(topUp.amountMinor / 100).toFixed(2)} top-up verified. Any open shipment payment recovery must be settled separately by Swiftline staff.`
              : topUp.rejectionReason,
          href: "/client/payments",
          idempotencyKey: `WALLET_TOPUP_${next}:${topUp._id}`,
        },
        session,
      );
      return topUp;
    });
  } finally {
    await session.endSession();
  }
}
