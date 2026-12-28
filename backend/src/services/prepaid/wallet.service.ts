import mongoose from "mongoose";
import { currentWalletFlags, operatorPaymentsActive, walletAccountEligible } from "../operatorPaymentPolicy.service.js";
import { PrepaidAccount } from "../../models/prepaidAccount.model.js";
import {
  PrepaidTransaction,
  type PrepaidTransactionType,
  type PrepaidTransactionReferenceType,
} from "../../models/prepaidTransaction.model.js";
import { WalletReservation } from "../../models/walletReservation.model.js";
import { WalletTopUp } from "../../models/walletTopUp.model.js";
import { WalletRecovery } from "../../models/walletRecovery.model.js";
import { WalletRecoveryPayment } from "../../models/walletRecoveryPayment.model.js";
import { ShipmentFunding } from "../../models/shipmentFunding.model.js";
import { BusinessAccount } from "../../models/businessAccount.model.js";
import { walletFreshStartDate } from "./walletCutover.service.js";
import { currentWalletPolicyKey } from "./walletCutoverPolicy.js";
import {
  getTenantIdForWrite,
} from "../tenantScope.service.js";

export class WalletError extends Error {
  constructor(
    message: string,
    public statusCode = 409,
    public code = "WALLET_CONFLICT",
  ) {
    super(message);
  }
}

function paymentSupportLabel() {
  return operatorPaymentsActive() ? "your operator" : "Swiftline";
}

function assertTransaction(session: mongoose.ClientSession) {
  if (!session.inTransaction())
    throw new WalletError(
      "Wallet operations require a database transaction.",
      500,
    );
}

export function assertWalletAmount(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new WalletError(
      "Enter a valid positive amount.",
      400,
      "WALLET_AMOUNT_INVALID",
    );
}

export function verifiedWalletAvailableMinor(wallet: {
  cashBalanceMinor: number;
  provisionalBalanceMinor: number;
  reservedBalanceMinor: number;
  reservedProvisionalBalanceMinor: number;
}) {
  return Math.max(
    wallet.cashBalanceMinor - wallet.provisionalBalanceMinor
      - (wallet.reservedBalanceMinor - wallet.reservedProvisionalBalanceMinor),
    0,
  );
}

export function assertWalletSpendingEnabled() {
  if (
    !currentWalletFlags().spendingEnabled ||
    !currentWalletFlags().referenceRegistryReady
  ) {
    throw new WalletError(
      "Wallet payments are not available right now.",
      423,
      "WALLET_DISABLED",
    );
  }
}

/** Historical nonzero balances require a separately reviewed opening reconciliation. */
export async function loadWallet(
  businessAccountId: mongoose.Types.ObjectId,
  session: mongoose.ClientSession,
  allowInactive = false,
) {
  assertTransaction(session);
  const startedAt = await walletFreshStartDate(session);
  const account = await BusinessAccount.findOne({
    _id: businessAccountId,
    accountKind: { $ne: "INDIVIDUAL_SENTINEL" },
  })
    .select("_id status suspension.mode kycReview.overallStatus")
    .session(session)
    .lean()
    .exec();
  if (!account) throw new WalletError("Business account not found.", 404);
  if (!allowInactive && !walletAccountEligible(account))
    throw new WalletError("This account cannot use the wallet.", 403);
  let wallet = await PrepaidAccount.findOne({ businessAccountId })
    .session(session)
    .exec();
  if (!wallet) {
    if (
      await PrepaidTransaction.exists({ businessAccountId }).session(session)
    ) {
      throw new WalletError(
        "This wallet requires an opening balance review before activation.",
        409,
        "WALLET_OPENING_REVIEW_REQUIRED",
      );
    }
    const created = await PrepaidAccount.create(
      [
        {
          businessAccountId,
          walletPolicyVersion: 1,
          walletStartedAt: startedAt,
        },
      ],
      { session },
    );
    wallet = created[0] ?? null;
  }
  if (!wallet) throw new WalletError("Wallet could not be loaded.");
  if (wallet.walletStartedAt && !startedAt)
    throw new WalletError(
      "The wallet launch marker is missing. Contact Swiftline before processing payments.",
    );
  if (wallet.walletPolicyVersion !== 1) {
    const history = await PrepaidTransaction.exists({
      businessAccountId,
    }).session(session);
    if (
      wallet.cashBalanceMinor !== 0 ||
      wallet.reservedBalanceMinor !== 0 ||
      history
    ) {
      throw new WalletError(
        "This wallet requires an opening balance review before activation.",
        409,
        "WALLET_OPENING_REVIEW_REQUIRED",
      );
    }
    wallet.walletPolicyVersion = 1;
    wallet.walletStartedAt = startedAt;
    await wallet.save({ session });
  }
  return wallet;
}

type Movement = {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId?: mongoose.Types.ObjectId;
  amountMinor: number;
  cashDelta: number;
  heldDelta: number;
  key: string;
  type: PrepaidTransactionType;
  referenceType: PrepaidTransactionReferenceType;
  referenceId: mongoose.Types.ObjectId;
  actor: mongoose.Types.ObjectId;
  description: string;
  provisionalDelta?: number;
  reservedProvisionalDelta?: number;
  topUpAllocations?: Array<{ topUpId: mongoose.Types.ObjectId; amountMinor: number }>;
  session: mongoose.ClientSession;
};

/** Balance and immutable event always commit together; never call outside a transaction. */
export async function moveWallet(input: Movement) {
  assertTransaction(input.session);
  assertWalletAmount(input.amountMinor);
  const prior = await PrepaidTransaction.findOne({ idempotencyKey: input.key })
    .session(input.session)
    .exec();
  if (prior) {
    if (
      String(prior.businessAccountId) !== String(input.businessAccountId) ||
      prior.amountMinor !== input.amountMinor ||
      prior.transactionType !== input.type ||
      String(prior.referenceId) !== String(input.referenceId)
    ) {
      throw new WalletError(
        "This wallet operation was already used for another payment.",
      );
    }
    return prior;
  }
  const wallet = await loadWallet(
    input.businessAccountId,
    input.session,
    input.cashDelta >= 0 && input.heldDelta <= 0,
  );
  // Refunds/releases must remain possible during a spending pause or wallet suspension.
  if (
    (input.cashDelta < 0 || input.heldDelta > 0) &&
    wallet.status !== "ACTIVE"
  )
    throw new WalletError("This wallet is not active.", 403);
  const cash = wallet.cashBalanceMinor + input.cashDelta;
  const held = wallet.reservedBalanceMinor + input.heldDelta;
  const provisional = wallet.provisionalBalanceMinor + (input.provisionalDelta ?? 0);
  const reservedProvisional = wallet.reservedProvisionalBalanceMinor + (input.reservedProvisionalDelta ?? 0);
  if (
    !Number.isSafeInteger(cash) ||
    !Number.isSafeInteger(held) ||
    held < 0 ||
    cash < held ||
    provisional < 0 ||
    provisional > cash ||
    reservedProvisional < 0 ||
    reservedProvisional > held ||
    reservedProvisional > provisional
  ) {
    throw new WalletError(
      "Insufficient available wallet funds. Add funds before paying.",
      402,
      "WALLET_INSUFFICIENT_FUNDS",
    );
  }
  const updated = await PrepaidAccount.updateOne(
    {
      _id: wallet._id,
      version: wallet.version,
      cashBalanceMinor: wallet.cashBalanceMinor,
      reservedBalanceMinor: wallet.reservedBalanceMinor,
    },
    {
      $set: {
        cashBalanceMinor: cash,
        reservedBalanceMinor: held,
        provisionalBalanceMinor: provisional,
        reservedProvisionalBalanceMinor: reservedProvisional
      },
      $inc: { version: 1 },
    },
    { session: input.session, runValidators: true },
  ).exec();
  if (updated.modifiedCount !== 1)
    throw new WalletError("Wallet balance changed. Refresh and retry.");
  const [event] = await PrepaidTransaction.create(
    [
      {
        businessAccountId: input.businessAccountId,
        branchId: input.branchId,
        shipmentDraftId: input.shipmentDraftId ?? null,
        walletPolicyVersion: 1,
        walletLaunchKey: (await walletFreshStartDate(input.session))
          ? currentWalletPolicyKey()
          : null,
        transactionType: input.type,
        direction:
          input.cashDelta > 0
            ? "CREDIT"
            : input.cashDelta < 0
              ? "DEBIT"
              : "NONE",
        amountMinor: input.amountMinor,
        currency: "INR",
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        idempotencyKey: input.key,
        paymentSource: "BUSINESS_WALLET",
        cashBalanceBeforeMinor: wallet.cashBalanceMinor,
        cashBalanceAfterMinor: cash,
        reservedBalanceBeforeMinor: wallet.reservedBalanceMinor,
        reservedBalanceAfterMinor: held,
        provisionalBalanceBeforeMinor: wallet.provisionalBalanceMinor,
        provisionalBalanceAfterMinor: provisional,
        reservedProvisionalBeforeMinor: wallet.reservedProvisionalBalanceMinor,
        reservedProvisionalAfterMinor: reservedProvisional,
        topUpAllocations: input.topUpAllocations ?? [],
        description: input.description,
        createdBy: input.actor,
      },
    ],
    { session: input.session },
  );
  return event;
}

export async function reserveWallet(input: {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  amendmentId?: mongoose.Types.ObjectId;
  amountMinor: number;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  assertTransaction(input.session);
  assertWalletSpendingEnabled();
  assertWalletAmount(input.amountMinor);
  const launchKey = (await walletFreshStartDate(input.session))
    ? currentWalletPolicyKey()
    : null;
  const targetKey = input.amendmentId
    ? `AMENDMENT:${input.amendmentId}`
    : `SHIPMENT:${input.shipmentDraftId}`;
  let reservation = await WalletReservation.findOne({ targetKey })
    .session(input.session)
    .exec();
  if (
    reservation &&
    (String(reservation.businessAccountId) !==
      String(input.businessAccountId) ||
      String(reservation.branchId) !== String(input.branchId) ||
      String(reservation.shipmentDraftId) !== String(input.shipmentDraftId))
  )
    throw new WalletError(
      "This reservation belongs to a different booking account or branch. Create a new draft.",
    );
  if (reservation && reservation.status !== "RELEASED") {
    if ((reservation.walletLaunchKey ?? null) !== launchKey)
      throw new WalletError(
        "This reservation belongs to the retired wallet. Review its original booking before retrying.",
      );
    if (
      reservation.amountMinor !== input.amountMinor ||
      String(reservation.businessAccountId) !== String(input.businessAccountId)
    ) {
      throw new WalletError(
        "A different wallet payment is already attached to this request.",
      );
    }
    return reservation;
  }
  const wallet = await loadWallet(input.businessAccountId, input.session);
  if (wallet.spendingLockedAt || await WalletRecovery.exists({ businessAccountId: input.businessAccountId, status: { $ne: "RESOLVED" } }).session(input.session)) {
    throw new WalletError(
      `Wallet spending is paused while ${paymentSupportLabel()} reviews an outstanding payment. Add funds or contact ${paymentSupportLabel()} for help.`,
      423,
      "WALLET_RECOVERY_LOCKED",
    );
  }
  const availableMinor = wallet.cashBalanceMinor - wallet.reservedBalanceMinor;
  if (availableMinor < input.amountMinor) {
    throw new WalletError("Insufficient available wallet funds. Add funds before paying.", 402, "WALLET_INSUFFICIENT_FUNDS");
  }
  const verifiedAvailableMinor = verifiedWalletAvailableMinor(wallet);
  const provisionalNeeded = Math.max(input.amountMinor - verifiedAvailableMinor, 0);
  const provisionalAllocations: Array<{ topUpId: mongoose.Types.ObjectId; amountMinor: number }> = [];
  let remainingProvisional = provisionalNeeded;
  if (remainingProvisional > 0) {
    const lots = await WalletTopUp.find({
      businessAccountId: input.businessAccountId,
      status: "SUBMITTED",
      walletPolicyVersion: 2,
      availableMinor: { $gt: 0 },
      ...(launchKey ? { walletLaunchKey: launchKey } : {}),
    }).sort({ createdAt: 1, _id: 1 }).session(input.session).exec();
    for (const lot of lots) {
      if (!remainingProvisional) break;
      const amountMinor = Math.min(lot.availableMinor, remainingProvisional);
      const updated = await WalletTopUp.updateOne(
        { _id: lot._id, status: "SUBMITTED", walletPolicyVersion: 2, availableMinor: { $gte: amountMinor } },
        { $inc: { availableMinor: -amountMinor, reservedMinor: amountMinor } },
        { session: input.session, runValidators: true },
      ).exec();
      if (updated.modifiedCount !== 1) throw new WalletError("Pending wallet funds changed. Refresh and try again.");
      provisionalAllocations.push({ topUpId: lot._id as mongoose.Types.ObjectId, amountMinor });
      remainingProvisional -= amountMinor;
    }
    if (remainingProvisional > 0) throw new WalletError("Pending wallet funds changed. Refresh and try again.");
  }
  if (reservation) {
    reservation.status = "HELD";
    reservation.amountMinor = input.amountMinor;
    reservation.attempt += 1;
    reservation.walletLaunchKey = launchKey;
    reservation.provisionalAllocations = provisionalAllocations;
    await reservation.save({ session: input.session });
  } else {
    const { session, actor, ...fields } = input;
    const created = await WalletReservation.create(
      [{ ...fields, createdBy: actor, targetKey, walletLaunchKey: launchKey }],
      { session },
    );
    reservation = created[0] ?? null;
    if (reservation) reservation.provisionalAllocations = provisionalAllocations;
  }
  if (!reservation)
    throw new WalletError("Wallet reservation could not be created.");
  await moveWallet({
    ...input,
    cashDelta: 0,
    heldDelta: input.amountMinor,
    key: `WALLET:HOLD:${reservation._id}:${reservation.attempt}`,
    type: input.amendmentId
      ? "AMENDMENT_PAYMENT_RESERVED"
      : "SHIPMENT_PAYMENT_RESERVED",
    referenceType: "WALLET_RESERVATION",
    referenceId: reservation._id as mongoose.Types.ObjectId,
    description: input.amendmentId
      ? "Funds held for amendment review."
      : "Funds held while booking is processed.",
    reservedProvisionalDelta: provisionalNeeded,
    topUpAllocations: provisionalAllocations,
  });
  if (reservation && !reservation.isNew) await reservation.save({ session: input.session });
  return reservation;
}

export async function settleWalletReservation(
  id: mongoose.Types.ObjectId,
  action: "COMPLETE" | "RELEASE",
  actor: mongoose.Types.ObjectId,
  session: mongoose.ClientSession,
) {
  assertTransaction(session);
  const reservation = await WalletReservation.findById(id)
    .session(session)
    .exec();
  if (!reservation) throw new WalletError("Wallet reservation not found.");
  const status = action === "COMPLETE" ? "COMPLETED" : "RELEASED";
  if (reservation.status === status) return reservation;
  if (reservation.status !== "HELD")
    throw new WalletError("Wallet reservation is no longer held.");
  const launchKey = (await walletFreshStartDate(session))
    ? currentWalletPolicyKey()
    : null;
  if ((reservation.walletLaunchKey ?? null) !== launchKey)
    throw new WalletError(
      "A reservation from the retired wallet cannot debit or release new wallet funds.",
    );
  let provisionalCompletedMinor = 0;
  for (const allocation of reservation.provisionalAllocations ?? []) {
    const lot = await WalletTopUp.findById(allocation.topUpId).session(session).exec();
    if (!lot || lot.reservedMinor < allocation.amountMinor) {
      throw new WalletError(`The reserved top-up allocation could not be verified. Contact ${paymentSupportLabel()}.`);
    }
    const isPending = lot.status === "SUBMITTED" && lot.walletPolicyVersion === 2;
    await WalletTopUp.updateOne(
      { _id: lot._id, reservedMinor: { $gte: allocation.amountMinor } },
      action === "COMPLETE"
        ? { $inc: { reservedMinor: -allocation.amountMinor, spentMinor: allocation.amountMinor } }
        : { $inc: { reservedMinor: -allocation.amountMinor, availableMinor: allocation.amountMinor } },
      { session, runValidators: true },
    ).exec();
    if (isPending) provisionalCompletedMinor += allocation.amountMinor;
  }
  await moveWallet({
    businessAccountId: reservation.businessAccountId,
    branchId: reservation.branchId,
    shipmentDraftId: reservation.shipmentDraftId,
    amountMinor: reservation.amountMinor,
    cashDelta: action === "COMPLETE" ? -reservation.amountMinor : 0,
    heldDelta: -reservation.amountMinor,
    provisionalDelta: action === "COMPLETE" ? -provisionalCompletedMinor : 0,
    reservedProvisionalDelta: -provisionalCompletedMinor,
    topUpAllocations: reservation.provisionalAllocations ?? [],
    key: `WALLET:${action}:${id}:${reservation.attempt}`,
    type: reservation.amendmentId
      ? action === "COMPLETE"
        ? "AMENDMENT_PAYMENT_COMPLETED"
        : "AMENDMENT_PAYMENT_RELEASED"
      : action === "COMPLETE"
        ? "SHIPMENT_PAYMENT_COMPLETED"
        : "SHIPMENT_PAYMENT_RELEASED",
    referenceType: "WALLET_RESERVATION",
    referenceId: id,
    actor,
    session,
    description:
      action === "COMPLETE"
        ? "Wallet payment completed."
        : "Held wallet funds released.",
  });
  reservation.status = status;
  await reservation.save({ session });
  return reservation;
}

/** Refund wallet contributions first; any remainder follows the original external payout flow. */
export async function walletRefundSplit(
  shipmentDraftId: mongoose.Types.ObjectId,
  amountMinor: number,
  session?: mongoose.ClientSession,
) {
  const startedAt = await walletFreshStartDate(session);
  const reservations = await WalletReservation.find({
    shipmentDraftId,
    status: "COMPLETED",
    ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}),
  })
    .session(session ?? null)
    .lean()
    .exec();
  // A completed wallet funding record can outlive a HELD reservation when an
  // older mixed-payment booking missed the completion dispatcher. Count that
  // exact linked hold for refund planning; refundWallet finalizes it atomically.
  const completedWalletFunding = await ShipmentFunding.findOne({
    shipmentDraftId,
    source: "BUSINESS_WALLET",
    walletPolicyVersion: 1,
    status: "COMPLETED",
  }).session(session ?? null).lean().exec();
  if (completedWalletFunding?.sourceReferenceId) {
    const held = await WalletReservation.findOne({
      _id: completedWalletFunding.sourceReferenceId,
      shipmentDraftId,
      businessAccountId: completedWalletFunding.businessAccountId,
      branchId: completedWalletFunding.branchId,
      amountMinor: completedWalletFunding.walletAmountMinor || completedWalletFunding.amountMinor,
      status: "HELD",
      ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}),
    }).session(session ?? null).lean().exec();
    if (held) reservations.push(held);
  }
  const reservationTopUpIds = [...new Set(reservations.flatMap((row) => (row.provisionalAllocations ?? []).map((item) => String(item.topUpId))))]
    .map((id) => new mongoose.Types.ObjectId(id));
  const [topUps, recoveryPayments, openTopUpRecoveries, refunds] = await Promise.all([
    reservationTopUpIds.length
      ? WalletTopUp.find({ _id: { $in: reservationTopUpIds } }).select("_id status").session(session ?? null).lean().exec()
      : Promise.resolve([]),
    WalletRecoveryPayment.find({
      shipmentDraftId,
      method: { $in: ["APPROVED_TOP_UP", "BUSINESS_WALLET"] },
    }).session(session ?? null).lean().exec(),
    WalletRecovery.find({
      shipmentDraftId,
      sourceType: "WALLET_TOP_UP",
      status: { $ne: "RESOLVED" },
    }).session(session ?? null).lean().exec(),
    PrepaidTransaction.find({
    shipmentDraftId,
    walletPolicyVersion: 1,
    ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}),
    transactionType: {
      $in: ["AMENDMENT_ADJUSTMENT_CREDITED", "SHIPMENT_CANCELLATION_REFUND", "WALLET_REFUND_APPLIED_TO_RECOVERY"],
    },
    }).session(session ?? null).lean().exec(),
  ]);
  const topUpById = new Map(topUps.map((row) => [String(row._id), row]));
  const rejectedProvisionalMinor = reservations.reduce((sum, row) => sum + (row.provisionalAllocations ?? [])
    .filter((allocation) => topUpById.get(String(allocation.topUpId))?.status === "REJECTED")
    .reduce((allocationSum, allocation) => allocationSum + allocation.amountMinor, 0), 0);
  const offsettableRejectedMinor = Math.min(
    rejectedProvisionalMinor,
    openTopUpRecoveries.reduce((sum, recovery) => sum + Math.max(recovery.amountMinor - recovery.recoveredMinor, 0), 0),
  );
  const paid = Math.max(reservations.reduce((sum, row) => sum + row.amountMinor, 0) - rejectedProvisionalMinor, 0)
    + offsettableRejectedMinor
    + recoveryPayments.reduce((sum, payment) => sum + payment.amountMinor, 0);
  const returned = refunds.reduce((sum, row) => sum + row.amountMinor, 0);
  const walletMinor = Math.min(Math.max(paid - returned, 0), amountMinor);
  return { walletMinor, externalMinor: amountMinor - walletMinor };
}

export async function refundWallet(input: {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  amountMinor: number;
  referenceId: mongoose.Types.ObjectId;
  purpose: "AMENDMENT" | "CANCELLATION";
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  assertTransaction(input.session);
  if (!input.amountMinor) return;
  const completedWalletFunding = await ShipmentFunding.findOne({
    shipmentDraftId: input.shipmentDraftId,
    businessAccountId: input.businessAccountId,
    source: "BUSINESS_WALLET",
    walletPolicyVersion: 1,
    status: "COMPLETED",
  }).session(input.session).exec();
  if (completedWalletFunding?.sourceReferenceId) {
    const held = await WalletReservation.findOne({
      _id: completedWalletFunding.sourceReferenceId,
      shipmentDraftId: input.shipmentDraftId,
      businessAccountId: input.businessAccountId,
      branchId: input.branchId,
      amountMinor: completedWalletFunding.walletAmountMinor || completedWalletFunding.amountMinor,
      status: "HELD",
    }).session(input.session).exec();
    if (held) await settleWalletReservation(held._id as mongoose.Types.ObjectId, "COMPLETE", input.actor, input.session);
  }
  const key = `WALLET:REFUND:${input.purpose}:${input.referenceId}`;
  const prior = await PrepaidTransaction.find({
    idempotencyKey: { $in: [key, `${key}:CREDIT`, `${key}:OFFSET`] },
  })
    .session(input.session)
    .exec();
  if (prior.length) {
    const priorAmount = prior.reduce((sum, row) => sum + row.amountMinor, 0);
    if (
      priorAmount !== input.amountMinor ||
      prior.some((row) => String(row.businessAccountId) !== String(input.businessAccountId) || String(row.shipmentDraftId) !== String(input.shipmentDraftId))
    )
      throw new WalletError("A different wallet refund already exists.");
    return;
  }
  if (
    await WalletReservation.exists({
      shipmentDraftId: input.shipmentDraftId,
      status: "COMPLETED",
      businessAccountId: { $ne: input.businessAccountId },
    }).session(input.session)
  ) {
    throw new WalletError(
      "Wallet refunds must return to the business account that funded the shipment.",
    );
  }
  const split = await walletRefundSplit(
    input.shipmentDraftId,
    input.amountMinor,
    input.session,
  );
  if (split.walletMinor !== input.amountMinor)
    throw new WalletError(
      "The refund exceeds the remaining wallet-funded amount.",
    );
  const { applyWalletRefundRecoveryOffsets } = await import("./walletRecovery.service.js");
  const allocation = await applyWalletRefundRecoveryOffsets({
    businessAccountId: input.businessAccountId,
    shipmentDraftId: input.shipmentDraftId,
    amountMinor: input.amountMinor,
    purpose: input.purpose,
    referenceId: input.referenceId,
    actor: input.actor,
    session: input.session,
  });
  const walletCreditMinor = input.amountMinor - allocation.offsetMinor;
  const referenceType = input.purpose === "AMENDMENT" ? "SHIPMENT_AMENDMENT" : "SHIPMENT_CANCELLATION";
  if (walletCreditMinor > 0) {
    await moveWallet({
      ...input,
      amountMinor: walletCreditMinor,
      cashDelta: walletCreditMinor,
      heldDelta: 0,
      provisionalDelta: allocation.provisionalMinor,
      topUpAllocations: allocation.allocations,
      key: allocation.offsetMinor ? `${key}:CREDIT` : key,
      type: input.purpose === "AMENDMENT" ? "AMENDMENT_ADJUSTMENT_CREDITED" : "SHIPMENT_CANCELLATION_REFUND",
      referenceType,
      description: input.purpose === "AMENDMENT"
        ? "Amendment reduction returned to wallet."
        : "Cancellation refund returned to wallet.",
    });
  }
  if (allocation.offsetMinor > 0) {
    await moveWallet({
      ...input,
      amountMinor: allocation.offsetMinor,
      cashDelta: 0,
      heldDelta: 0,
      key: walletCreditMinor > 0 ? `${key}:OFFSET` : key,
      type: "WALLET_REFUND_APPLIED_TO_RECOVERY",
      referenceType: "WALLET_RECOVERY",
      referenceId: allocation.recoveryId ?? input.referenceId,
      description: "Shipment refund applied to an outstanding payment recovery instead of increasing available wallet funds.",
    });
  }
}

export async function walletSummary(
  businessAccountId: mongoose.Types.ObjectId,
) {
  const tenantId = await getTenantIdForWrite();
  const wallet = await PrepaidAccount.findOne({ tenantId, businessAccountId })
    .lean()
    .exec();
  const openingReviewRequired = Boolean(
    wallet?.walletPolicyVersion !== 1 &&
    (wallet?.cashBalanceMinor ||
      wallet?.reservedBalanceMinor ||
      (await PrepaidTransaction.exists({ businessAccountId }))),
  );
  const recoveryLocked = Boolean(wallet?.spendingLockedAt)
    || Boolean(await WalletRecovery.exists({ businessAccountId, status: { $ne: "RESOLVED" } }));
  return {
    currency: "INR",
    totalMinor: openingReviewRequired ? 0 : (wallet?.cashBalanceMinor ?? 0),
    heldMinor: openingReviewRequired ? 0 : (wallet?.reservedBalanceMinor ?? 0),
    availableMinor: openingReviewRequired
      ? 0
      : (wallet?.cashBalanceMinor ?? 0) - (wallet?.reservedBalanceMinor ?? 0),
    pendingVerificationMinor: openingReviewRequired ? 0 : (wallet?.provisionalBalanceMinor ?? 0),
    spendingLocked: recoveryLocked,
    spendingLockReason: recoveryLocked ? (wallet?.spendingLockReason || `Wallet spending is paused while ${paymentSupportLabel()} reviews an outstanding payment.`) : "",
    status: wallet?.status ?? "ACTIVE",
    openingReviewRequired,
    // Expose the recorded balance only to the existing financial-account reader.
    // It is historical money awaiting review, never a spendable opening balance.
    openingBalanceMinor: openingReviewRequired
      ? (wallet?.cashBalanceMinor ?? null)
      : null,
    topUpsEnabled:
      currentWalletFlags().topUpsEnabled && currentWalletFlags().referenceRegistryReady,
    spendingEnabled:
      currentWalletFlags().spendingEnabled && currentWalletFlags().referenceRegistryReady && !recoveryLocked,
  };
}
