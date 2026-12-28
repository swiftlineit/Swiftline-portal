import { currentWalletFlags, operatorPaymentsActive } from "../operatorPaymentPolicy.service.js";
import mongoose from "mongoose";
import { AuditLog } from "../../models/auditLog.model.js";
import { DpdShipment } from "../../models/dpdShipment.model.js";
import { PrepaidAccount } from "../../models/prepaidAccount.model.js";
import { ShipmentDraft } from "../../models/shipmentDraft.model.js";
import { ShipmentFunding } from "../../models/shipmentFunding.model.js";
import { ShipmentCharge } from "../../models/shipmentCharge.model.js";
import { ShipmentInvoice } from "../../models/shipmentInvoice.model.js";
import { ShipmentQrPayment } from "../../models/shipmentQrPayment.model.js";
import { ShipmentEvent } from "../../models/shipmentEvent.model.js";
import { WalletReservation } from "../../models/walletReservation.model.js";
import { WalletRecovery } from "../../models/walletRecovery.model.js";
import { WalletRecoveryPayment, type WalletRecoveryMethod } from "../../models/walletRecoveryPayment.model.js";
import { WalletTopUp } from "../../models/walletTopUp.model.js";
import { PrepaidTransaction } from "../../models/prepaidTransaction.model.js";
import { loadWallet, moveWallet, settleWalletReservation, verifiedWalletAvailableMinor, WalletError } from "./wallet.service.js";
import { claimQrReference } from "./qrPaymentReference.service.js";
import { normalizeQrPaymentReference } from "../../models/shipmentQrPayment.model.js";

export const paymentRecoveryClientReason = "Payment verification was unsuccessful. Please contact Swiftline for help.";
const currentPaymentRecoveryReason = () => operatorPaymentsActive()
  ? "Payment verification was unsuccessful. Please contact your operator for help."
  : paymentRecoveryClientReason;

function assertTransaction(session: mongoose.ClientSession) {
  if (!session.inTransaction()) throw new WalletError("Payment recovery requires a database transaction.", 500);
}

async function addPaymentHold(input: {
  shipmentDraftId: mongoose.Types.ObjectId;
  recoveryId: mongoose.Types.ObjectId;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  const existing = await ShipmentEvent.exists({
    shipmentDraftId: input.shipmentDraftId,
    status: "ON_HOLD",
    source: "SYSTEM",
    sourceReference: `PAYMENT_RECOVERY:${String(input.recoveryId)}`,
  }).session(input.session);
  if (existing) return;
  const shipment = await DpdShipment.findOne({ shipmentDraftId: input.shipmentDraftId })
    .select("_id")
    .session(input.session)
    .lean()
    .exec();
  await ShipmentEvent.create([{
    shipmentDraftId: input.shipmentDraftId,
    dpdShipmentId: shipment?._id ?? null,
    status: "ON_HOLD",
    holdReason: "payment_issue",
    holdCategory: "PAYMENT",
    note: currentPaymentRecoveryReason(),
    source: "SYSTEM",
    sourceReference: `PAYMENT_RECOVERY:${String(input.recoveryId)}`,
    customerVisible: true,
    createdBy: input.actor,
    eventAt: new Date(),
  }], { session: input.session });
}

async function lockWallet(input: {
  businessAccountId: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  const wallet = await PrepaidAccount.findOne({ businessAccountId: input.businessAccountId }).session(input.session).exec();
  if (!wallet) return;
  if (!wallet.spendingLockedAt) {
    wallet.spendingLockedAt = new Date();
    wallet.spendingLockReason = currentPaymentRecoveryReason();
    await wallet.save({ session: input.session });
  }
}

async function markShipmentPaymentReviewRequired(input: {
  shipmentDraftId: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  await ShipmentFunding.updateOne(
    { shipmentDraftId: input.shipmentDraftId, status: { $ne: "RELEASED" } },
    { $set: { status: "REVIEW_REQUIRED", releaseReason: currentPaymentRecoveryReason() }, $inc: { version: 1 } },
    { session: input.session, runValidators: true },
  ).exec();
  await ShipmentCharge.updateOne(
    { shipmentDraftId: input.shipmentDraftId },
    { $set: { customerChargeStatus: "REVIEW_REQUIRED" } },
    { session: input.session, runValidators: true },
  ).exec();
  await ShipmentInvoice.updateOne(
    { shipmentDraftId: input.shipmentDraftId, paymentStatus: { $ne: "VOID" } },
    { $set: { paymentStatus: "PENDING_VERIFICATION" } },
    { session: input.session, runValidators: true },
  ).exec();
}

async function completeRecoveredShipmentIfPaid(input: {
  shipmentDraftId: mongoose.Types.ObjectId;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  const funding = await ShipmentFunding.findOne({ shipmentDraftId: input.shipmentDraftId })
    .session(input.session).exec();
  if (!funding || funding.status === "RELEASED") return;
  if (funding.qrPaymentId) {
    const qrPayment = await ShipmentQrPayment.findOne({ _id: funding.qrPaymentId, shipmentDraftId: input.shipmentDraftId })
      .session(input.session).lean().exec();
    if (!qrPayment) return;
    if (qrPayment.status !== "APPROVED") {
      const qrRecovery = await WalletRecovery.exists({
        shipmentDraftId: input.shipmentDraftId,
        sourceType: "SHIPMENT_QR_PAYMENT",
        sourceId: qrPayment._id,
        status: "RESOLVED",
      }).session(input.session);
      if (!qrRecovery) return;
    }
  }
  const openRecoveries = await WalletRecovery.exists({ shipmentDraftId: input.shipmentDraftId, status: { $ne: "RESOLVED" } })
    .session(input.session);
  if (openRecoveries) return;

  // Repair wallet holds left behind by older mixed wallet + QR bookings. A
  // completed funding record is authoritative, but the held wallet reservation
  // must also be finalized so balances and later refunds agree with it.
  if (funding.source === "BUSINESS_WALLET" && funding.walletPolicyVersion === 1 && funding.sourceReferenceId) {
    const reservation = await WalletReservation.findOne({
      _id: funding.sourceReferenceId,
      shipmentDraftId: input.shipmentDraftId,
      businessAccountId: funding.businessAccountId,
      branchId: funding.branchId,
      amountMinor: funding.walletAmountMinor || funding.amountMinor,
      status: { $in: ["HELD", "COMPLETED"] },
    }).session(input.session).exec();
    if (!reservation) throw new WalletError("The shipment wallet reservation could not be reconciled.", 409);
    if (reservation.status === "HELD") {
      await settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "COMPLETE", input.actor, input.session);
    }
  }
  if (funding.status === "COMPLETED") return;
  if (!["REVIEW_REQUIRED", "PENDING_VERIFICATION"].includes(funding.status)) return;
  const updated = await ShipmentFunding.updateOne(
    { _id: funding._id, status: { $in: ["REVIEW_REQUIRED", "PENDING_VERIFICATION"] }, version: funding.version },
    { $set: { status: "COMPLETED", completedAt: new Date(), releaseReason: "" }, $inc: { version: 1 } },
    { session: input.session, runValidators: true },
  ).exec();
  if (updated.modifiedCount !== 1) throw new WalletError("Shipment funding changed while resolving payment recovery.", 409);
  await ShipmentCharge.updateOne(
    { shipmentDraftId: input.shipmentDraftId },
    { $set: { customerChargeStatus: "COMPLETED" } },
    { session: input.session, runValidators: true },
  ).exec();
  await ShipmentInvoice.updateOne(
    { shipmentDraftId: input.shipmentDraftId, paymentStatus: { $ne: "VOID" } },
    { $set: { paymentStatus: "PAID" } },
    { session: input.session, runValidators: true },
  ).exec();
}

/** Used by QR review so a mixed payment cannot be marked paid while recovery remains open. */
export async function markShipmentPaymentReviewRequiredForRecovery(input: {
  shipmentDraftId: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  await markShipmentPaymentReviewRequired(input);
}

async function clearWalletLockIfSettled(input: {
  businessAccountId: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  const open = await WalletRecovery.exists({ businessAccountId: input.businessAccountId, status: { $ne: "RESOLVED" } }).session(input.session);
  if (open) return;
  await PrepaidAccount.updateOne(
    { businessAccountId: input.businessAccountId, spendingLockedAt: { $ne: null } },
    { $set: { spendingLockedAt: null, spendingLockReason: "" }, $inc: { version: 1 } },
    { session: input.session },
  ).exec();
}

/** Creates one idempotent recovery claim for a rejected payment component. */
async function createRecovery(input: {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  amendmentId?: mongoose.Types.ObjectId | null;
  sourceType: "WALLET_TOP_UP" | "SHIPMENT_QR_PAYMENT";
  sourceId: mongoose.Types.ObjectId;
  amountMinor: number;
  reason: string;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  assertTransaction(input.session);
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) return null;
  const existing = await WalletRecovery.findOne({
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    shipmentDraftId: input.shipmentDraftId,
    amendmentId: input.amendmentId ?? null,
  }).session(input.session).exec();
  let recovery: InstanceType<typeof WalletRecovery>;
  let createdNew = false;
  if (existing) {
    if (existing.amountMinor !== input.amountMinor) throw new WalletError(`An existing payment recovery has a different amount. Contact ${operatorPaymentsActive() ? "your operator" : "Swiftline"}.`, 409);
    recovery = existing;
  } else {
    const [created] = await WalletRecovery.create([{
      businessAccountId: input.businessAccountId,
      branchId: input.branchId,
      shipmentDraftId: input.shipmentDraftId,
      amendmentId: input.amendmentId ?? null,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      amountMinor: input.amountMinor,
      recoveredMinor: 0,
      status: "OPEN",
      reason: input.reason,
      createdBy: input.actor,
    }], { session: input.session });
    if (!created) throw new WalletError("Payment recovery could not be recorded.", 500);
    recovery = created;
    createdNew = true;
  }
  if (createdNew) {
    await AuditLog.create([{
      action: "WALLET_RECOVERY_RECORDED",
      entityType: "WALLET_RECOVERY",
      entityId: recovery._id,
      performedBy: input.actor,
      businessAccountId: input.businessAccountId,
      metadata: {
        shipmentDraftId: input.shipmentDraftId,
        amendmentId: input.amendmentId ?? null,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        amountMinor: input.amountMinor,
      },
    }], { session: input.session });
  }
  await addPaymentHold({ shipmentDraftId: input.shipmentDraftId, recoveryId: recovery._id as mongoose.Types.ObjectId, actor: input.actor, session: input.session });
  await markShipmentPaymentReviewRequired({ shipmentDraftId: input.shipmentDraftId, session: input.session });
  await lockWallet({ businessAccountId: input.businessAccountId, session: input.session });
  return recovery;
}

/** Called in the top-up rejection transaction after unspent funds are reversed. */
export async function createTopUpSpendRecoveries(input: {
  topUp: InstanceType<typeof WalletTopUp>;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  assertTransaction(input.session);
  const reservations = await WalletReservation.find({
    businessAccountId: input.topUp.businessAccountId,
    status: "COMPLETED",
    "provisionalAllocations.topUpId": input.topUp._id,
  }).session(input.session).exec();
  const byTarget = new Map<string, { shipmentDraftId: mongoose.Types.ObjectId; amendmentId: mongoose.Types.ObjectId | null; amountMinor: number; branchId: mongoose.Types.ObjectId }>();
  for (const reservation of reservations) {
    const amountMinor = (reservation.provisionalAllocations ?? [])
      .filter((row) => String(row.topUpId) === String(input.topUp._id))
      .reduce((sum, row) => sum + row.amountMinor, 0);
    if (!amountMinor) continue;
    const key = `${String(reservation.shipmentDraftId)}:${String(reservation.amendmentId ?? "")}`;
    const existing = byTarget.get(key);
    byTarget.set(key, {
      shipmentDraftId: reservation.shipmentDraftId,
      amendmentId: reservation.amendmentId ?? null,
      amountMinor: (existing?.amountMinor ?? 0) + amountMinor,
      branchId: reservation.branchId,
    });
  }
  const refunds = await PrepaidTransaction.find({
    businessAccountId: input.topUp.businessAccountId,
    transactionType: { $in: ["AMENDMENT_ADJUSTMENT_CREDITED", "SHIPMENT_CANCELLATION_REFUND"] },
    "topUpAllocations.topUpId": input.topUp._id,
  }).session(input.session).lean().exec();
  const refundedByTarget = new Map<string, number>();
  for (const refund of refunds) {
    if (!refund.shipmentDraftId) continue;
    const amountMinor = (refund.topUpAllocations ?? [])
      .filter((row) => String(row.topUpId) === String(input.topUp._id))
      .reduce((sum, row) => sum + row.amountMinor, 0);
    const key = `${String(refund.shipmentDraftId)}:${String(refund.referenceType === "SHIPMENT_AMENDMENT" ? refund.referenceId : "")}`;
    refundedByTarget.set(key, (refundedByTarget.get(key) ?? 0) + amountMinor);
  }
  const recoveries = [];
  for (const item of byTarget.values()) {
    const key = `${String(item.shipmentDraftId)}:${String(item.amendmentId ?? "")}`;
    const amountMinor = Math.max(item.amountMinor - (refundedByTarget.get(key) ?? 0), 0);
    if (!amountMinor) continue;
    const recovery = await createRecovery({
      businessAccountId: input.topUp.businessAccountId,
      branchId: item.branchId,
      shipmentDraftId: item.shipmentDraftId,
      amendmentId: item.amendmentId,
      sourceType: "WALLET_TOP_UP",
      sourceId: input.topUp._id as mongoose.Types.ObjectId,
      amountMinor,
      reason: currentPaymentRecoveryReason(),
      actor: input.actor,
      session: input.session,
    });
    if (recovery) recoveries.push(recovery);
  }
  return recoveries;
}

/** A rejected QR remainder is recoverable separately from any approved wallet component. */
export async function createQrPaymentRecovery(input: {
  businessAccountId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  paymentId: mongoose.Types.ObjectId;
  amountMinor: number;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  return createRecovery({
    ...input,
    sourceType: "SHIPMENT_QR_PAYMENT",
    sourceId: input.paymentId,
    reason: currentPaymentRecoveryReason(),
  });
}

async function releaseShipmentHoldIfSettled(input: {
  shipmentDraftId: mongoose.Types.ObjectId;
  recoveryId: mongoose.Types.ObjectId;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  const stillOpen = await WalletRecovery.exists({
    shipmentDraftId: input.shipmentDraftId,
    status: { $ne: "RESOLVED" },
  }).session(input.session);
  if (stillOpen) return;
  await completeRecoveredShipmentIfPaid({ shipmentDraftId: input.shipmentDraftId, actor: input.actor, session: input.session });
  const sourceReference = `PAYMENT_RECOVERY_RELEASE:${String(input.recoveryId)}`;
  if (await ShipmentEvent.exists({ shipmentDraftId: input.shipmentDraftId, status: "RELEASED_FROM_HOLD", sourceReference }).session(input.session)) return;
  const shipment = await DpdShipment.findOne({ shipmentDraftId: input.shipmentDraftId }).select("_id").session(input.session).lean().exec();
  await ShipmentEvent.create([{
    shipmentDraftId: input.shipmentDraftId,
    dpdShipmentId: shipment?._id ?? null,
    status: "RELEASED_FROM_HOLD",
    note: "Payment recovery was settled and this shipment is cleared to continue.",
    source: "SYSTEM",
    sourceReference,
    customerVisible: true,
    createdBy: input.actor,
    eventAt: new Date(),
  }], { session: input.session });
}

async function applyRecoveryPayment(input: {
  recovery: InstanceType<typeof WalletRecovery>;
  amountMinor: number;
  method: WalletRecoveryMethod | "APPROVED_TOP_UP" | "BUSINESS_WALLET" | "SHIPMENT_REFUND_OFFSET";
  reference: string;
  topUp?: InstanceType<typeof WalletTopUp>;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
  idempotencyKey: string;
}) {
  const recovery = input.recovery;
  const existing = await WalletRecoveryPayment.findOne({ idempotencyKey: input.idempotencyKey }).session(input.session).exec();
  if (existing) {
    if (String(existing.recoveryId) !== String(recovery._id) || existing.amountMinor !== input.amountMinor || existing.method !== input.method) {
      throw new WalletError("This recovery payment reference was already used for a different payment.", 409);
    }
    return existing;
  }
  const outstanding = recovery.amountMinor - recovery.recoveredMinor;
  if (input.amountMinor <= 0 || input.amountMinor > outstanding) throw new WalletError("Recovery payment exceeds the amount still due.", 400);
  const nextRecovered = recovery.recoveredMinor + input.amountMinor;
  const nextStatus = nextRecovered === recovery.amountMinor ? "RESOLVED" : "PARTIAL";
  const updated = await WalletRecovery.updateOne(
    { _id: recovery._id, version: recovery.version, recoveredMinor: recovery.recoveredMinor, status: { $ne: "RESOLVED" } },
    { $set: { recoveredMinor: nextRecovered, status: nextStatus }, $inc: { version: 1 } },
    { session: input.session, runValidators: true },
  ).exec();
  if (updated.modifiedCount !== 1) throw new WalletError("Recovery changed while recording payment. Refresh and try again.", 409);
  const [payment] = await WalletRecoveryPayment.create([{
    businessAccountId: recovery.businessAccountId,
    branchId: recovery.branchId,
    recoveryId: recovery._id,
    shipmentDraftId: recovery.shipmentDraftId,
    walletTopUpId: input.topUp?._id ?? null,
    amountMinor: input.amountMinor,
    method: input.method,
    reference: input.reference,
    normalizedReference: input.method === "APPROVED_TOP_UP" || input.method === "BUSINESS_WALLET" || input.method === "SHIPMENT_REFUND_OFFSET" ? "" : normalizeQrPaymentReference(input.reference),
    idempotencyKey: input.idempotencyKey,
    recordedBy: input.actor,
  }], { session: input.session });
  if (!payment) throw new WalletError("Recovery payment could not be recorded.", 500);
  await AuditLog.create([{
    action: "WALLET_RECOVERY_SETTLED",
    entityType: "WALLET_RECOVERY",
    entityId: recovery._id,
    performedBy: input.actor,
    businessAccountId: recovery.businessAccountId,
    metadata: { shipmentDraftId: recovery.shipmentDraftId, amountMinor: input.amountMinor, method: input.method, reference: input.reference, walletTopUpId: input.topUp?._id ?? null },
  }], { session: input.session });
  await releaseShipmentHoldIfSettled({ shipmentDraftId: recovery.shipmentDraftId, recoveryId: recovery._id as mongoose.Types.ObjectId, actor: input.actor, session: input.session });
  return payment;
}

/**
 * Refunds follow the source of provisional wallet funds. A returned amount from
 * a still-pending top-up stays provisional; if its top-up was rejected, it
 * offsets that shipment's open recovery before any remainder reaches the wallet.
 */
export async function applyWalletRefundRecoveryOffsets(input: {
  businessAccountId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  amountMinor: number;
  purpose: "AMENDMENT" | "CANCELLATION";
  referenceId: mongoose.Types.ObjectId;
  actor: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  assertTransaction(input.session);
  const [reservations, recoveryPayments] = await Promise.all([
    WalletReservation.find({
      businessAccountId: input.businessAccountId,
      shipmentDraftId: input.shipmentDraftId,
      status: "COMPLETED",
    }).sort({ createdAt: 1, _id: 1 }).session(input.session).lean().exec(),
    WalletRecoveryPayment.find({
      businessAccountId: input.businessAccountId,
      shipmentDraftId: input.shipmentDraftId,
      method: "APPROVED_TOP_UP",
      walletTopUpId: { $ne: null },
    }).session(input.session).lean().exec(),
  ]);
  const sourceAmounts = new Map<string, { topUpId: mongoose.Types.ObjectId; reservationMinor: number; recoveryMinor: number }>();
  for (const reservation of reservations) {
    for (const allocation of reservation.provisionalAllocations ?? []) {
      const key = String(allocation.topUpId);
      const prior = sourceAmounts.get(key);
      sourceAmounts.set(key, {
        topUpId: allocation.topUpId,
        reservationMinor: (prior?.reservationMinor ?? 0) + allocation.amountMinor,
        recoveryMinor: prior?.recoveryMinor ?? 0,
      });
    }
  }
  for (const payment of recoveryPayments) {
    if (!payment.walletTopUpId) continue;
    const key = String(payment.walletTopUpId);
    const prior = sourceAmounts.get(key);
    sourceAmounts.set(key, {
      topUpId: payment.walletTopUpId,
      reservationMinor: prior?.reservationMinor ?? 0,
      recoveryMinor: (prior?.recoveryMinor ?? 0) + payment.amountMinor,
    });
  }
  if (!sourceAmounts.size) return { offsetMinor: 0, provisionalMinor: 0, allocations: [] as Array<{ topUpId: mongoose.Types.ObjectId; amountMinor: number }>, recoveryId: null as mongoose.Types.ObjectId | null };

  const [priorRefunds, priorOffsets, topUps] = await Promise.all([
    PrepaidTransaction.find({
      businessAccountId: input.businessAccountId,
      shipmentDraftId: input.shipmentDraftId,
      walletPolicyVersion: 1,
      transactionType: { $in: ["AMENDMENT_ADJUSTMENT_CREDITED", "SHIPMENT_CANCELLATION_REFUND"] },
    }).session(input.session).lean().exec(),
    WalletRecoveryPayment.find({ shipmentDraftId: input.shipmentDraftId, method: "SHIPMENT_REFUND_OFFSET" })
      .session(input.session).lean().exec(),
    WalletTopUp.find({ _id: { $in: [...sourceAmounts.values()].map((item) => item.topUpId) } })
      .sort({ createdAt: 1, _id: 1 }).session(input.session).exec(),
  ]);
  const alreadyReturned = new Map<string, number>();
  for (const transaction of priorRefunds) {
    for (const allocation of transaction.topUpAllocations ?? []) {
      const key = String(allocation.topUpId);
      alreadyReturned.set(key, (alreadyReturned.get(key) ?? 0) + allocation.amountMinor);
    }
  }
  for (const payment of priorOffsets) {
    if (!payment.walletTopUpId) continue;
    const key = String(payment.walletTopUpId);
    alreadyReturned.set(key, (alreadyReturned.get(key) ?? 0) + payment.amountMinor);
  }

  let remaining = input.amountMinor;
  let offsetMinor = 0;
  let provisionalMinor = 0;
  let recoveryId: mongoose.Types.ObjectId | null = null;
  const allocations: Array<{ topUpId: mongoose.Types.ObjectId; amountMinor: number }> = [];
  const topUpById = new Map(topUps.map((topUp) => [String(topUp._id), topUp]));
  for (const [key, source] of sourceAmounts) {
    if (!remaining) break;
    const topUp = topUpById.get(key);
    if (!topUp) continue;
    let returnedFromReservation = 0;
    const alreadyReturnedForSource = alreadyReturned.get(key) ?? 0;
    // A rejected provisional lot is not a valid wallet contribution by itself;
    // any replacement wallet payment is tracked separately on its recovery row.
    if (topUp.status !== "REJECTED") {
      returnedFromReservation = Math.min(remaining, Math.max(source.reservationMinor - alreadyReturnedForSource, 0));
    }
    if (returnedFromReservation > 0) {
      if (topUp.spentMinor < returnedFromReservation) {
        throw new WalletError("The source top-up allocation could not be reconciled for this refund.", 409);
      }
      const updated = await WalletTopUp.updateOne(
        { _id: topUp._id, status: topUp.status, spentMinor: { $gte: returnedFromReservation } },
        { $inc: { spentMinor: -returnedFromReservation, availableMinor: returnedFromReservation } },
        { session: input.session, runValidators: true },
      ).exec();
      if (updated.modifiedCount !== 1) throw new WalletError("The source top-up changed during refund processing.", 409);
      if (topUp.status === "SUBMITTED" && topUp.walletPolicyVersion === 2) provisionalMinor += returnedFromReservation;
      allocations.push({ topUpId: source.topUpId, amountMinor: returnedFromReservation });
      remaining -= returnedFromReservation;
      alreadyReturned.set(key, alreadyReturnedForSource + returnedFromReservation);
    }
    const alreadyReturnedForRecovery = alreadyReturned.get(key) ?? 0;
    const returnedFromRecovery = topUp.status === "APPROVED"
      ? Math.min(remaining, Math.max(source.recoveryMinor - Math.max(alreadyReturnedForRecovery - source.reservationMinor, 0), 0))
      : 0;
    if (returnedFromRecovery > 0) {
      const updated = await WalletTopUp.updateOne(
        { _id: topUp._id, status: "APPROVED", recoveredMinor: { $gte: returnedFromRecovery } },
        { $inc: { recoveredMinor: -returnedFromRecovery, availableMinor: returnedFromRecovery } },
        { session: input.session, runValidators: true },
      ).exec();
      if (updated.modifiedCount !== 1) throw new WalletError("The recovered top-up allocation changed during refund processing.", 409);
      allocations.push({ topUpId: source.topUpId, amountMinor: returnedFromRecovery });
      remaining -= returnedFromRecovery;
      alreadyReturned.set(key, alreadyReturnedForRecovery + returnedFromRecovery);
    }
    if (topUp.status === "REJECTED" && source.reservationMinor > 0 && remaining > 0) {
      const recoveries = await WalletRecovery.find({
        businessAccountId: input.businessAccountId,
        shipmentDraftId: input.shipmentDraftId,
        sourceType: "WALLET_TOP_UP",
        sourceId: source.topUpId,
        status: { $ne: "RESOLVED" },
      }).sort({ createdAt: 1, _id: 1 }).session(input.session).exec();
      let toOffset = Math.min(remaining, Math.max(source.reservationMinor - (alreadyReturned.get(key) ?? 0), 0));
      const returned = toOffset;
      for (const recovery of recoveries) {
        if (!toOffset) break;
        const amountMinor = Math.min(toOffset, recovery.amountMinor - recovery.recoveredMinor);
        if (amountMinor <= 0) continue;
        await applyRecoveryPayment({
          recovery,
          amountMinor,
          method: "SHIPMENT_REFUND_OFFSET",
          reference: `${input.purpose}:${String(input.referenceId)}`,
          topUp,
          actor: input.actor,
          session: input.session,
          idempotencyKey: `WALLET_REFUND_OFFSET:${input.purpose}:${String(input.referenceId)}:${String(recovery._id)}`,
        });
        toOffset -= amountMinor;
        offsetMinor += amountMinor;
        recoveryId ??= recovery._id as mongoose.Types.ObjectId;
      }
      if (returned > 0) {
        const updated = await WalletTopUp.updateOne(
          { _id: topUp._id, status: "REJECTED", spentMinor: { $gte: returned } },
          { $inc: { spentMinor: -returned } },
          { session: input.session, runValidators: true },
        ).exec();
        if (updated.modifiedCount !== 1) throw new WalletError("The rejected top-up allocation changed during refund processing.", 409);
        const creditedBack = returned - (returned - toOffset);
        if (creditedBack > 0) allocations.push({ topUpId: source.topUpId, amountMinor: creditedBack });
        remaining -= returned;
      }
    }
  }
  if (offsetMinor > 0) {
    await clearWalletLockIfSettled({ businessAccountId: input.businessAccountId, session: input.session });
  }
  return { offsetMinor, provisionalMinor, allocations, recoveryId };
}

/** Apply verified wallet funds to the recovery explicitly selected by staff. */
export async function applyWalletFundsToRecovery(input: {
  recoveryId: mongoose.Types.ObjectId;
  branchIds: string[] | null;
  amountMinor: number;
  idempotencyKey: string;
  actor: mongoose.Types.ObjectId;
}) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new WalletError("Enter a valid recovery amount.", 400);
  const idempotencyKey = `WALLET_RECOVERY_FUNDS:${input.idempotencyKey}`;
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      // Replays must retain the same branch restriction as the original action.
      const existing = await WalletRecoveryPayment.findOne({
        idempotencyKey,
        ...(input.branchIds !== null ? { branchId: { $in: input.branchIds } } : {}),
      }).session(session).exec();
      if (existing) {
        if (String(existing.recoveryId) !== String(input.recoveryId) || existing.amountMinor !== input.amountMinor || existing.method !== "BUSINESS_WALLET") {
          throw new WalletError("This wallet recovery action was already used for a different payment.", 409);
        }
        return existing;
      }
      const recovery = await WalletRecovery.findOne({
        _id: input.recoveryId,
        ...(input.branchIds !== null ? { branchId: { $in: input.branchIds } } : {}),
        status: { $ne: "RESOLVED" },
      }).session(session).exec();
      if (!recovery) throw new WalletError("Open payment recovery not found.", 404);
      const outstandingMinor = recovery.amountMinor - recovery.recoveredMinor;
      if (input.amountMinor > outstandingMinor) throw new WalletError("The amount exceeds this shipment's outstanding recovery.", 400);
      const wallet = await loadWallet(recovery.businessAccountId, session);
      if (verifiedWalletAvailableMinor(wallet) < input.amountMinor) {
        throw new WalletError("There are not enough verified wallet funds to settle this recovery. Approve a top-up first or record the offline payment.", 402, "RECOVERY_WALLET_FUNDS_INSUFFICIENT");
      }
      const payment = await applyRecoveryPayment({
        recovery,
        amountMinor: input.amountMinor,
        method: "BUSINESS_WALLET",
        reference: "",
        actor: input.actor,
        session,
        idempotencyKey,
      });
      await moveWallet({
        businessAccountId: recovery.businessAccountId,
        branchId: recovery.branchId,
        shipmentDraftId: recovery.shipmentDraftId,
        amountMinor: input.amountMinor,
        cashDelta: -input.amountMinor,
        heldDelta: 0,
        key: `WALLET:RECOVERY_FUNDS:${input.idempotencyKey}`,
        type: "TOP_UP_RECOVERY_APPLIED",
        referenceType: "WALLET_RECOVERY",
        referenceId: recovery._id as mongoose.Types.ObjectId,
        actor: input.actor,
        session,
        description: "Verified business wallet funds applied to an outstanding shipment payment recovery by staff.",
      });
      await clearWalletLockIfSettled({ businessAccountId: recovery.businessAccountId, session });
      return payment;
    });
  } finally {
    await session.endSession();
  }
}

/** Staff confirmation of an offline settlement is branch-scoped by the controller. */
export async function recordOfflineRecoveryPayment(input: {
  recoveryId: mongoose.Types.ObjectId;
  branchIds: string[] | null;
  amountMinor: number;
  method: WalletRecoveryMethod;
  reference: string;
  actor: mongoose.Types.ObjectId;
}) {
  if (!currentWalletFlags().referenceRegistryReady) throw new WalletError("Offline recovery recording is paused until payment reference protection is ready.", 423);
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const recovery = await WalletRecovery.findOne({
        _id: input.recoveryId,
        ...(input.branchIds !== null ? { branchId: { $in: input.branchIds } } : {}),
      }).session(session).exec();
      if (!recovery) throw new WalletError("Payment recovery not found.", 404);
      const normalizedReference = normalizeQrPaymentReference(input.reference);
      if (normalizedReference.length < 4) throw new WalletError("Enter the payment reference or receipt number.", 400);
      const paymentId = new mongoose.Types.ObjectId();
      await claimQrReference(input.reference, `WALLET_RECOVERY:${paymentId}`, session);
      const payment = await applyRecoveryPayment({
        recovery,
        amountMinor: input.amountMinor,
        method: input.method,
        reference: input.reference.trim(),
        actor: input.actor,
        session,
        idempotencyKey: `OFFLINE_RECOVERY:${String(paymentId)}`,
      });
      await clearWalletLockIfSettled({ businessAccountId: recovery.businessAccountId, session });
      return payment;
    });
  } finally {
    await session.endSession();
  }
}
