import mongoose from "mongoose";
import { isHistoricalWalletBooking, assertHistoricalRefundNotStarted } from "./walletCutover.service.js";
import { WalletReservation } from "../../models/walletReservation.model.js";
import { settleWalletReservation, walletRefundSplit, refundWallet } from "./wallet.service.js";
import { ShipmentDirectPayment } from "../../models/shipmentDirectPayment.model.js";
import { ShipmentAmendment } from "../../models/shipmentAmendment.model.js";
import { ShipmentQrPayment } from "../../models/shipmentQrPayment.model.js";
import { CashReceipt } from "../../models/cashReceipt.model.js";
import type { AmendmentBillingAdjustment } from "../amendmentBilling.service.js";
import { refundCapturedShipmentDirectPayment } from "./shipmentDirectPayments.service.js";
import { fetchRazorpayRefund } from "../razorpay/client.js";
import { recordAudit } from "../audit/recordAudit.js";

export class AmendmentPaymentError extends Error {
  constructor(public readonly statusCode: number, message: string, public readonly code = "AMENDMENT_PAYMENT_ERROR") {
    super(message);
  }
}

export async function secureAmendmentDirectPayment(input: {
  amendmentId: mongoose.Types.ObjectId;
  paymentIntentId: mongoose.Types.ObjectId;
}) {
  const session = await mongoose.startSession();
  try {
    let result: InstanceType<typeof ShipmentAmendment> | null = null;
    let refundRejectedCapture = false;
    await session.withTransaction(async () => {
      refundRejectedCapture = false;
      const amendment = await ShipmentAmendment.findById(input.amendmentId).session(session).exec();
      if (!amendment) throw new AmendmentPaymentError(404, "Amendment not found.");
      const amountMinor = storedDeltaMinor(amendment);
      if (amountMinor <= 0 || amendment.paymentAmountMinor !== amountMinor) {
        throw new AmendmentPaymentError(409, "This amendment does not require an additional payment.");
      }
      // A checkout can finish after staff rejects an unpaid request. Preserve
      // that rejection and return the captured money through the same refund.
      if (amendment.status === "REJECTED") {
        const captured = await ShipmentDirectPayment.findOne({
          _id: input.paymentIntentId,
          shipmentDraftId: amendment.shipmentDraftId,
          businessAccountId: amendment.businessAccountId,
          branchId: amendment.branchId,
          amendmentId: amendment._id,
          paymentPurpose: "SHIPMENT_AMENDMENT",
          amountMinor,
          currency: "INR",
          status: { $in: ["CAPTURED", "REFUND_PENDING", "REFUNDED"] }
        }).session(session).exec();
        if (!captured) throw new AmendmentPaymentError(409, "The rejected amendment payment could not be reconciled.");
        refundRejectedCapture = true;
        result = amendment;
        return;
      }
      if (
        ["APPROVED", "APPLIED"].includes(amendment.status)
        && amendment.paymentStatus === "COMPLETED"
        && amendment.paymentSource === "DIRECT_RAZORPAY"
        && String(amendment.paymentReferenceId) === String(input.paymentIntentId)
      ) {
        result = amendment;
        return;
      }
      if (
        amendment.status === "PAYMENT_SECURED"
        && amendment.paymentStatus === "SECURED"
        && amendment.paymentSource === "DIRECT_RAZORPAY"
        && String(amendment.paymentReferenceId) === String(input.paymentIntentId)
      ) {
        const securedPayment = await ShipmentDirectPayment.findOne({
          _id: input.paymentIntentId,
          amendmentId: amendment._id,
          paymentPurpose: "SHIPMENT_AMENDMENT",
          status: "ALLOCATED",
          amountMinor
        }).session(session).exec();
        if (!securedPayment) throw new AmendmentPaymentError(409, "The amendment payment is not available for approval.");
        result = amendment;
        return;
      }
      if (amendment.status !== "AWAITING_PAYMENT" || amendment.paymentStatus !== "AWAITING_PAYMENT") {
        throw new AmendmentPaymentError(409, "This amendment is no longer awaiting payment.");
      }
      if (amendment.paymentReferenceId && String(amendment.paymentReferenceId) !== String(input.paymentIntentId)) {
        throw new AmendmentPaymentError(409, "A different payment attempt is attached to this amendment.");
      }

      const payment = await ShipmentDirectPayment.findOne({
        _id: input.paymentIntentId,
        shipmentDraftId: amendment.shipmentDraftId,
        businessAccountId: amendment.businessAccountId,
        branchId: amendment.branchId,
        amendmentId: amendment._id,
        paymentPurpose: "SHIPMENT_AMENDMENT",
        amountMinor,
        currency: "INR",
        status: { $in: ["CAPTURED", "ALLOCATED"] }
      }).session(session).exec();
      if (!payment) throw new AmendmentPaymentError(402, "Razorpay must confirm the additional amount before approval.");
      if (payment.status === "CAPTURED") {
        const allocated = await ShipmentDirectPayment.findOneAndUpdate(
          { _id: payment._id, status: "CAPTURED", amendmentId: amendment._id },
          { $set: { status: "ALLOCATED", allocatedAt: new Date() } },
          { returnDocument: "after", runValidators: true, session }
        ).exec();
        if (!allocated) throw new AmendmentPaymentError(409, "The Razorpay payment changed while it was being secured.");
      }
      amendment.status = "PAYMENT_SECURED";
      amendment.paymentStatus = "SECURED";
      amendment.paymentSource = "DIRECT_RAZORPAY";
      amendment.paymentReferenceId = payment._id as mongoose.Types.ObjectId;
      amendment.paymentSecuredAt = new Date();
      await amendment.save({ session });
      result = amendment;
    });
    if (refundRejectedCapture) {
      const refund = await refundCapturedShipmentDirectPayment({
        paymentIntentId: input.paymentIntentId,
        reason: "Payment captured after the amendment was rejected."
      });
      if (refund?.status !== "REFUNDED") {
        throw new AmendmentPaymentError(502, "The rejected amendment payment refund is pending reconciliation.");
      }
      await ShipmentAmendment.updateOne({ _id: input.amendmentId, status: "REJECTED" }, {
        $set: { paymentStatus: "RELEASED", paymentSource: "DIRECT_RAZORPAY", paymentReferenceId: input.paymentIntentId }
      }).exec();
      return ShipmentAmendment.findById(input.amendmentId).orFail().exec();
    }
    if (!result) throw new AmendmentPaymentError(409, "Amendment payment could not be secured.");
    return result;
  } finally {
    await session.endSession();
  }
}

function storedDeltaMinor(amendment: InstanceType<typeof ShipmentAmendment>) {
  const preview = amendment.fundingPreview as { deltaAmountMinor?: unknown } | null;
  const delta = preview?.deltaAmountMinor;
  if (typeof delta !== "number" || !Number.isInteger(delta)) {
    throw new AmendmentPaymentError(409, "The amendment payment amount is unavailable. Submit the amendment again.");
  }
  return delta;
}

function settledRefundStatus(payment: InstanceType<typeof ShipmentDirectPayment>) {
  return payment.paymentPurpose === "SHIPMENT_AMENDMENT" ? "ALLOCATED" as const : "SETTLED" as const;
}

/**
 * Starts a gateway refund for an approved reduction. When no captured gateway
 * payment remains, the caller must record a manual refund instead.
 */
export async function prepareAmendmentRefund(input: {
  amendmentId: mongoose.Types.ObjectId;
  amountMinor: number;
  reason: string;
  performedBy: mongoose.Types.ObjectId;
}) {
  const amendment = await ShipmentAmendment.findById(input.amendmentId).exec();
  if (!amendment) throw new AmendmentPaymentError(404, "Amendment not found.");
  if (input.amountMinor <= 0) return amendment;
  if (["REFUNDED", "CASH_REFUND_RECORDED"].includes(amendment.refundStatus)) return amendment;
  if (await isHistoricalWalletBooking(amendment.shipmentDraftId)) {
    await assertHistoricalRefundNotStarted(amendment.shipmentDraftId);
    throw new AmendmentPaymentError(409, "Record the outgoing UPI/bank refund and verify it in Payment verification before approving this historical shipment reduction.", "MANUAL_REFUND_REQUIRED");
  }

  const payment = await ShipmentDirectPayment.findOne({
    shipmentDraftId: amendment.shipmentDraftId,
    businessAccountId: amendment.businessAccountId,
    branchId: amendment.branchId,
    paymentPurpose: { $in: ["SHIPMENT_BOOKING", "SHIPMENT_AMENDMENT"] },
    status: { $in: ["CAPTURED", "SETTLED", "ALLOCATED", "REFUND_PENDING"] },
    razorpayPaymentId: { $ne: "" },
    $expr: { $lt: ["$razorpayRefundAmountMinor", "$amountMinor"] }
  }).sort({ createdAt: -1 }).exec();

  if (!payment) {
    throw new AmendmentPaymentError(
      409,
      "No captured online payment can cover this reduction. Record a manual refund before approval.",
      "MANUAL_REFUND_REQUIRED"
    );
  }

  const targetRefundMinor = (payment.razorpayRefundAmountMinor ?? 0) + input.amountMinor;
  const refunded = await refundCapturedShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    amountMinor: input.amountMinor,
    reason: input.reason
  });
  const completed = Boolean(refunded?.razorpayRefundId)
    && (refunded?.razorpayRefundAmountMinor ?? 0) >= targetRefundMinor
    && refunded?.status !== "REFUND_PENDING";

  amendment.refundReferenceId = payment._id as mongoose.Types.ObjectId;
  amendment.refundRequestedAt = new Date();
  amendment.refundStatus = completed ? "REFUNDED" : "REFUND_PENDING";
  amendment.refundMetadata = {
    amountMinor: input.amountMinor,
    cumulativeRefundAmountMinor: refunded?.razorpayRefundAmountMinor ?? targetRefundMinor,
    razorpayRefundId: refunded?.razorpayRefundId ?? "",
    providerStatus: refunded?.status ?? "REFUND_PENDING"
  };
  await amendment.save();
  await recordAudit({
    action: "SHIPMENT_AMENDMENT_REFUND_RECORDED",
    entityType: "SHIPMENT_AMENDMENT",
    entityId: amendment._id as mongoose.Types.ObjectId,
    businessAccountId: amendment.businessAccountId,
    performedBy: input.performedBy,
    metadata: {
      method: "RAZORPAY",
      amountMinor: input.amountMinor,
      refundStatus: amendment.refundStatus,
      reason: input.reason
    }
  });
  return amendment;
}

/** Refreshes a pending gateway refund before the revised invoice is allowed through. */
export async function reconcileAmendmentRefund(input: {
  amendmentId: mongoose.Types.ObjectId;
  performedBy?: mongoose.Types.ObjectId;
}) {
  const amendment = await ShipmentAmendment.findById(input.amendmentId).exec();
  if (!amendment || amendment.refundStatus !== "REFUND_PENDING" || !amendment.refundReferenceId) return amendment;
  const payment = await ShipmentDirectPayment.findById(amendment.refundReferenceId).exec();
  if (!payment?.razorpayRefundId) return amendment;
  const refund = await fetchRazorpayRefund(payment.razorpayRefundId);
  if (refund.status !== "processed") return amendment;

  const targetRefundMinor = payment.razorpayRefundAmountMinor;
  await ShipmentDirectPayment.updateOne(
    { _id: payment._id, status: "REFUND_PENDING" },
    {
      $set: {
        status: targetRefundMinor >= payment.amountMinor ? "REFUNDED" : settledRefundStatus(payment),
        razorpayRefundedAt: targetRefundMinor >= payment.amountMinor ? new Date() : payment.razorpayRefundedAt ?? null,
        failureDescription: "Gateway refund completed."
      }
    },
    { runValidators: true }
  ).exec();
  amendment.refundStatus = "REFUNDED";
  amendment.refundCompletedAt = new Date();
  amendment.refundMetadata = {
    ...(amendment.refundMetadata ?? {}),
    razorpayRefundId: refund.id,
    providerStatus: refund.status
  };
  await amendment.save();
  if (input.performedBy) {
    await recordAudit({
      action: "SHIPMENT_AMENDMENT_REFUND_RECORDED",
      entityType: "SHIPMENT_AMENDMENT",
      entityId: amendment._id as mongoose.Types.ObjectId,
      businessAccountId: amendment.businessAccountId,
      performedBy: input.performedBy,
      metadata: {
        method: "RAZORPAY",
        amountMinor: payment.razorpayRefundAmountMinor,
        refundStatus: amendment.refundStatus,
        reconciled: true
      }
    });
  }
  return amendment;
}

export async function recordManualAmendmentRefund(input: {
  amendmentId: mongoose.Types.ObjectId;
  reference: string;
  note: string;
  createdBy: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  const amendment = await ShipmentAmendment.findById(input.amendmentId).session(input.session).exec();
  if (!amendment) throw new AmendmentPaymentError(404, "Amendment not found.");
  amendment.refundStatus = "CASH_REFUND_RECORDED";
  amendment.refundCompletedAt = new Date();
  amendment.refundMetadata = {
    method: "CASH",
    reference: input.reference,
    note: input.note,
    recordedBy: String(input.createdBy)
  };
  await amendment.save({ session: input.session });
  await recordAudit({
    action: "SHIPMENT_AMENDMENT_REFUND_RECORDED",
    entityType: "SHIPMENT_AMENDMENT",
    entityId: amendment._id as mongoose.Types.ObjectId,
    businessAccountId: amendment.businessAccountId,
    performedBy: input.createdBy,
    metadata: {
      method: "CASH",
      amountMinor: Math.abs(storedDeltaMinor(amendment)),
      refundStatus: amendment.refundStatus,
      note: input.note
    },
    session: input.session
  });
  return amendment;
}

/**
 * Settles a secured increase or verifies that a reduction has already been
 * refunded. Wallet holds and refunds settle in the amendment transaction.
 */
export async function applyAmendmentPaymentMovement(input: {
  amendmentId: mongoose.Types.ObjectId;
  adjustment: AmendmentBillingAdjustment;
  createdBy: mongoose.Types.ObjectId;
  session: mongoose.ClientSession;
}) {
  const amendment = await ShipmentAmendment.findById(input.amendmentId).session(input.session).exec();
  if (!amendment) throw new AmendmentPaymentError(404, "Amendment not found.");
  const delta = input.adjustment.deltaAmountMinor;

  if (delta > 0) {
    if (
      amendment.status !== "PAYMENT_SECURED"
      || amendment.paymentStatus !== "SECURED"
      || amendment.paymentAmountMinor !== delta
      || !amendment.paymentReferenceId
    ) throw new AmendmentPaymentError(402, "A verified amendment payment is required before approval.");

    if (amendment.paymentSource === "BUSINESS_WALLET") {
      const hold = await WalletReservation.findOne({ _id: amendment.paymentReferenceId,
        businessAccountId: amendment.businessAccountId, shipmentDraftId: amendment.shipmentDraftId,
        amendmentId: amendment._id, amountMinor: delta, status: "HELD" }).session(input.session).exec();
      if (!hold) throw new AmendmentPaymentError(402, "The amendment wallet reservation could not be verified.");
      await settleWalletReservation(hold._id as mongoose.Types.ObjectId, "COMPLETE", input.createdBy, input.session);
    } else if (amendment.paymentSource === "DIRECT_RAZORPAY") {
      const payment = await ShipmentDirectPayment.findOne({
        _id: amendment.paymentReferenceId,
        shipmentDraftId: amendment.shipmentDraftId,
        businessAccountId: amendment.businessAccountId,
        branchId: amendment.branchId,
        amendmentId: amendment._id,
        paymentPurpose: "SHIPMENT_AMENDMENT",
        status: "ALLOCATED",
        amountMinor: delta,
        currency: "INR"
      }).session(input.session).exec();
      if (!payment || String(payment._id) !== String(amendment.paymentReferenceId)) {
        throw new AmendmentPaymentError(402, "The secured amendment payment could not be verified.");
      }
      const settledPayment = await ShipmentDirectPayment.findOneAndUpdate(
        {
          _id: payment._id,
          amendmentId: amendment._id,
          paymentPurpose: "SHIPMENT_AMENDMENT",
          status: "ALLOCATED",
          amountMinor: delta
        },
        { $set: { status: "SETTLED" } },
        { returnDocument: "after", runValidators: true, session: input.session }
      ).exec();
      if (!settledPayment) throw new AmendmentPaymentError(409, "The amendment payment changed while approval was being applied.");
      await ShipmentAmendment.updateOne(
        { _id: amendment._id, paymentStatus: "SECURED", paymentSource: "DIRECT_RAZORPAY" },
        { $set: { paymentStatus: "COMPLETED", paymentCompletedAt: new Date() } },
        { runValidators: true, session: input.session }
      ).exec();
    } else if (amendment.paymentSource === "STATIC_QR") {
      const payment = await ShipmentQrPayment.findOne({
        _id: amendment.paymentReferenceId,
        shipmentDraftId: amendment.shipmentDraftId,
        businessAccountId: amendment.businessAccountId,
        branchId: amendment.branchId,
        amendmentId: amendment._id,
        paymentPurpose: "SHIPMENT_AMENDMENT",
        status: "APPROVED",
        amountMinor: delta,
        amountPaidMinor: delta,
        currency: "INR"
      }).session(input.session).exec();
      if (!payment) throw new AmendmentPaymentError(402, "The verified QR amendment payment could not be found.");
    } else if (amendment.paymentSource === "CASH_RECEIPT") {
      const receipt = await CashReceipt.findOne({
        _id: amendment.paymentReferenceId,
        shipmentDraftId: amendment.shipmentDraftId,
        businessAccountId: amendment.businessAccountId,
        branchId: amendment.branchId,
        amendmentId: amendment._id,
        receiptPurpose: "SHIPMENT_AMENDMENT",
        status: "FINALIZED",
        totalReceivedMinor: delta,
        currency: "INR"
      }).session(input.session).exec();
      const allocation = receipt?.allocations.length === 1 ? receipt.allocations[0] : null;
      if (
        !allocation
        || allocation.allocationType !== "AMENDMENT"
        || String(allocation.targetId) !== String(amendment._id)
        || allocation.amountMinor !== delta
      ) throw new AmendmentPaymentError(402, "The finalized amendment cash receipt could not be verified.");
    } else {
      throw new AmendmentPaymentError(402, "A verified amendment payment is required before approval.");
    }

    return { paymentStatus: "COMPLETED" as const, refundStatus: amendment.refundStatus };
  }

  if (delta < 0) {
    if (amendment.refundStatus === "CREDITED_TO_WALLET") return { paymentStatus: amendment.paymentStatus, refundStatus: amendment.refundStatus };
    const split = await walletRefundSplit(amendment.shipmentDraftId, -delta, input.session);
    if (split.externalMinor === 0 || amendment.refundStatus === "REFUND_VERIFIED") {
      await refundWallet({ businessAccountId: amendment.businessAccountId, branchId: amendment.branchId,
        shipmentDraftId: amendment.shipmentDraftId, amountMinor: split.walletMinor,
        referenceId: amendment._id as mongoose.Types.ObjectId, purpose: "AMENDMENT", actor: input.createdBy, session: input.session });
      if (split.externalMinor === 0 && split.walletMinor > 0) {
        await ShipmentAmendment.updateOne({ _id: amendment._id }, { $set: { refundStatus: "CREDITED_TO_WALLET", refundCompletedAt: new Date() } }, { session: input.session }).exec();
        return { paymentStatus: amendment.paymentStatus, refundStatus: "CREDITED_TO_WALLET" as const };
      }
    }
    if (amendment.refundStatus === "REFUND_PENDING" || amendment.refundStatus === "PENDING_VERIFICATION") {
      throw new AmendmentPaymentError(409, "The amendment refund is still processing. Approval will reopen after it completes.");
    }
    if (!["REFUNDED", "REFUND_VERIFIED", "CASH_REFUND_RECORDED"].includes(amendment.refundStatus)) {
      throw new AmendmentPaymentError(402, "Record the amendment refund before approval.");
    }
  }

  return { paymentStatus: amendment.paymentStatus, refundStatus: amendment.refundStatus };
}
