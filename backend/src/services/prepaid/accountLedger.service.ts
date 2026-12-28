import mongoose from "mongoose";
import { PrepaidTransaction } from "../../models/prepaidTransaction.model.js";
import { ShipmentDirectPayment } from "../../models/shipmentDirectPayment.model.js";
import { ShipmentQrPayment } from "../../models/shipmentQrPayment.model.js";
import { CashReceipt } from "../../models/cashReceipt.model.js";
import { CashAllocationEvent } from "../../models/cashAllocationEvent.model.js";
import { CreditPayment } from "../../models/creditPayment.model.js";
import { CounterPayment } from "../../models/counterPayment.model.js";
import { ShipmentRefundPayout } from "../../models/shipmentRefundPayout.model.js";
import { WalletRecoveryPayment } from "../../models/walletRecoveryPayment.model.js";
import { WalletTopUp } from "../../models/walletTopUp.model.js";
import { walletFreshStartDate } from "./walletCutover.service.js";
import { currentWalletPolicyKey } from "./walletCutoverPolicy.js";
import { attachLedgerShipments, type LedgerDocument } from "./ledgerReferences.service.js";
import { getDataAccessTenantId, getTenantContext } from "../tenantScope.service.js";
import { OperatorCounterPayment } from "../../models/operatorCounterPayment.model.js";
import { ShipmentDraft } from "../../models/shipmentDraft.model.js";

export type AccountLedgerRow = {
  _id: string; createdAt: Date; transactionType: string; direction: "CREDIT" | "DEBIT" | "NONE";
  amountMinor: number; currency: string; paymentSource: string; status: string; reference: string;
  description: string; shipmentDraftId?: unknown; shipmentNumber?: string | null;
  referenceType?: string; referenceId?: unknown;
  cashReceiptId?: unknown; documents?: LedgerDocument[];
  cashBalanceAfterMinor?: number; reservedBalanceAfterMinor?: number;
};

/**
 * Read-only payments activity for one business account.
 *
 * Includes QR verification status, receipted cash and current wallet movements.
 * Historical booking payments remain visible without affecting current funds, and
 * public/counter shipments never carry a business-account id, so neither leaks
 * into an account's payment history.
 */
export async function listAccountLedger(input: {
  tenantId: mongoose.Types.ObjectId; businessAccountId: mongoose.Types.ObjectId;
  page?: number; limit?: number; from?: Date; to?: Date; walletOnly?: boolean;
}) {
  const authorizedTenantId = await getDataAccessTenantId();
  if (!authorizedTenantId || String(authorizedTenantId) !== String(input.tenantId)) throw new Error("Account ledger tenant access could not be verified.");
  const scope = { tenantId: input.tenantId, businessAccountId: input.businessAccountId };
  const startedAt = await walletFreshStartDate();
  const historicalPaymentTypes = ["LABEL_CHARGE_COMPLETED", "LABEL_CHARGE_REVERSED", "SHIPMENT_PAYMENT_COMPLETED",
    "AMENDMENT_PAYMENT_COMPLETED", "AMENDMENT_ADJUSTMENT_CREDITED", "SHIPMENT_CANCELLATION_REFUND"];
  const directMatch = { ...scope, capturedAt: { $type: "date" }, status: { $in: ["CAPTURED", "ALLOCATED", "SETTLED", "REVIEW_REQUIRED", "REFUND_PENDING", "REFUNDED"] } };
  const pipeline: mongoose.PipelineStage[] = [
    { $match: directMatch },
    { $project: { _id: { $concat: ["razorpay:", { $toString: "$_id" }] }, createdAt: "$capturedAt", transactionType: { $cond: [{ $eq: ["$paymentPurpose", "SHIPMENT_AMENDMENT"] }, "RAZORPAY_AMENDMENT_PAYMENT", "RAZORPAY_BOOKING_PAYMENT"] }, direction: { $literal: "CREDIT" }, amountMinor: 1, currency: 1, shipmentDraftId: 1, reference: "$razorpayPaymentId", paymentSource: { $literal: "RAZORPAY" }, status: 1, description: { $literal: "Online payment received and applied to this shipment." } } },
    { $unionWith: { coll: ShipmentDirectPayment.collection.name, pipeline: [
      { $match: { ...scope, status: "REFUNDED", razorpayRefundedAt: { $type: "date" }, razorpayRefundAmountMinor: { $gt: 0 } } },
      { $project: { _id: { $concat: ["refund:", { $toString: "$_id" }] }, createdAt: "$razorpayRefundedAt", transactionType: { $literal: "RAZORPAY_REFUND" }, direction: { $literal: "DEBIT" }, amountMinor: "$razorpayRefundAmountMinor", currency: 1, shipmentDraftId: 1, reference: "$razorpayRefundId", paymentSource: { $literal: "RAZORPAY" }, status: 1, description: { $literal: "Refund returned to the original payment method." } } }
    ] } },
    { $unionWith: { coll: ShipmentQrPayment.collection.name, pipeline: [
      { $match: { ...scope, status: { $in: ["SUBMITTED", "APPROVED"] } } },
      { $project: { _id: { $concat: ["qr:", { $toString: "$_id" }] }, createdAt: "$submittedAt", transactionType: { $literal: "STATIC_QR_PAYMENT" }, direction: { $literal: "CREDIT" }, amountMinor: "$amountMinor", currency: 1, shipmentDraftId: 1, reference: "$utr", paymentSource: { $literal: "STATIC_QR" }, status: { $cond: [{ $eq: ["$status", "SUBMITTED"] }, "PENDING_VERIFICATION", { $literal: "COMPLETED" }] }, description: { $cond: [{ $eq: ["$status", "SUBMITTED"] }, "Static QR payment submitted and awaiting bank verification.", { $literal: "Static QR payment verified by operations." }] } } }
    ] } },
    { $unionWith: { coll: CashReceipt.collection.name, pipeline: [
      { $match: { ...scope, status: "FINALIZED", receiptType: { $ne: "STANDALONE" } } },
      { $project: { _id: { $concat: ["cash:", { $toString: "$_id" }] }, createdAt: "$issuedAt", transactionType: { $literal: "SHIPMENT_CASH_RECEIPT" }, direction: { $literal: "CREDIT" }, amountMinor: "$totalReceivedMinor", currency: 1, shipmentDraftId: 1, cashReceiptId: "$_id", reference: "$receiptNumber", paymentSource: { $literal: "CASH" }, status: 1, description: { $literal: "Cash received by Swiftline for this shipment." } } }
    ] } },
    { $unionWith: { coll: CashAllocationEvent.collection.name, pipeline: [
      { $match: { ...scope, eventType: "REFUNDED" } },
      { $project: { _id: { $concat: ["cash-refund:", { $toString: "$_id" }] }, createdAt: 1, transactionType: { $literal: "CASH_REFUND" }, direction: { $literal: "DEBIT" }, amountMinor: 1, currency: { $literal: "INR" }, shipmentDraftId: 1, cashReceiptId: "$cashReceiptId", reference: "$idempotencyKey", paymentSource: { $literal: "CASH" }, status: { $literal: "RECORDED" }, description: "$reason" } }
    ] } },
    { $unionWith: { coll: WalletRecoveryPayment.collection.name, pipeline: [
      { $match: { ...scope, method: { $in: ["CASH", "UPI", "BANK_TRANSFER"] } } },
      { $project: { _id: { $concat: ["wallet-recovery:", { $toString: "$_id" }] }, createdAt: 1,
        transactionType: { $literal: "WALLET_PAYMENT_RECOVERY_RECEIVED" }, direction: { $literal: "CREDIT" }, amountMinor: 1,
        currency: 1, shipmentDraftId: 1, reference: 1, paymentSource: "$method", status: { $literal: "RECORDED" },
        description: { $literal: "Offline payment received and applied to an outstanding shipment payment." } } },
    ] } },
    { $unionWith: { coll: PrepaidTransaction.collection.name, pipeline: [
      { $match: { ...scope, walletPolicyVersion: 1, ...(startedAt ? { walletLaunchKey: currentWalletPolicyKey() } : {}) } },
      { $project: { _id: { $concat: ["wallet:", { $toString: "$_id" }] }, createdAt: 1, transactionType: 1,
        direction: 1, amountMinor: 1, currency: 1, shipmentDraftId: 1, referenceType: 1, referenceId: 1,
        description: 1, reference: "$idempotencyKey", cashBalanceAfterMinor: 1, reservedBalanceAfterMinor: 1,
        paymentSource: { $literal: "BUSINESS_WALLET" }, status: { $literal: "RECORDED" } } }
    ] } },
    { $unionWith: { coll: PrepaidTransaction.collection.name, pipeline: [
      { $match: { ...scope, transactionType: { $in: historicalPaymentTypes }, amountMinor: { $gt: 0 },
        $or: [{ walletPolicyVersion: { $ne: 1 } }, ...(startedAt ? [{ walletPolicyVersion: 1, walletLaunchKey: { $ne: currentWalletPolicyKey() } }] : [])] } },
      // Historical funding, top-ups and reset adjustments are deliberately not
      // carried into the new wallet view or its running balance.
      { $project: { _id: { $concat: ["historical-wallet:", { $toString: "$_id" }] }, createdAt: 1,
        transactionType: { $concat: ["HISTORICAL_", "$transactionType"] }, direction: 1, amountMinor: 1, currency: 1,
        shipmentDraftId: 1, referenceType: 1, referenceId: 1, description: 1, reference: "$idempotencyKey",
        paymentSource: { $literal: "HISTORICAL_WALLET" }, status: { $literal: "RECORDED" } } },
    ] } },
    { $unionWith: { coll: CreditPayment.collection.name, pipeline: [
      { $match: { ...scope, status: "VERIFIED" } },
      { $unwind: { path: "$allocations", includeArrayIndex: "statementIndex" } },
      { $unwind: { path: "$allocations.invoiceAllocations", includeArrayIndex: "invoiceIndex" } },
      { $match: { "allocations.invoiceAllocations.sourceType": "SHIPMENT_INVOICE", "allocations.invoiceAllocations.amountMinor": { $gt: 0 } } },
      { $lookup: { from: "shipmentinvoices", localField: "allocations.invoiceAllocations.shipmentInvoiceId", foreignField: "_id", as: "invoice" } },
      { $unwind: "$invoice" },
      { $match: { "invoice.tenantId": input.tenantId, "invoice.businessAccountId": input.businessAccountId } },
      { $project: { _id: { $concat: ["historical-payment:", { $toString: "$_id" }, ":", { $toString: "$statementIndex" }, ":", { $toString: "$invoiceIndex" }] },
        createdAt: { $ifNull: ["$verifiedAt", "$createdAt"] }, transactionType: { $literal: "HISTORICAL_SHIPMENT_PAYMENT" }, direction: { $literal: "CREDIT" },
        amountMinor: "$allocations.invoiceAllocations.amountMinor", currency: 1, shipmentDraftId: "$invoice.shipmentDraftId",
        paymentSource: "$method", status: { $literal: "VERIFIED" }, reference: { $ifNull: ["$externalReference", "$internalReference"] },
        description: { $literal: "Previously verified payment applied to this shipment invoice." } } },
    ] } },
    { $unionWith: { coll: CounterPayment.collection.name, pipeline: [
      { $match: { direction: "REFUNDED" } },
      // CounterPayment predates tenant ownership; scope through its parent before
      // projecting any payout details. Never trust the counter record alone.
      { $lookup: { from: "shipmentdrafts", localField: "shipmentDraftId", foreignField: "_id", as: "draft" } },
      { $match: { "draft.tenantId": input.tenantId, "draft.businessAccountId": input.businessAccountId } },
      { $project: { _id: { $concat: ["manual-refund:", { $toString: "$_id" }] }, createdAt: "$recordedAt",
        transactionType: { $literal: "MANUAL_SHIPMENT_REFUND" }, direction: { $literal: "DEBIT" }, amountMinor: 1,
        currency: { $literal: "INR" }, shipmentDraftId: 1, paymentSource: "$method", status: { $literal: "RECORDED" }, reference: 1,
        description: { $literal: "Shipment refund paid outside the wallet and recorded by staff." } } },
    ] } },
    { $unionWith: { coll: ShipmentRefundPayout.collection.name, pipeline: [
      // Cancellation payouts already have a counter/cash event above. Amendment
      // payouts use their verified record directly, without inventing wallet cash.
      { $match: { ...scope, purpose: "AMENDMENT", status: "VERIFIED" } },
      { $project: { _id: { $concat: ["amendment-payout:", { $toString: "$_id" }] }, createdAt: "$verifiedAt",
        transactionType: { $literal: "MANUAL_SHIPMENT_REFUND" }, direction: { $literal: "DEBIT" }, amountMinor: 1,
        currency: 1, shipmentDraftId: 1, paymentSource: "$method", status: { $literal: "VERIFIED" }, reference: 1,
        description: { $literal: "Amendment reduction paid outside the wallet and verified by staff." } } },
    ] } },
    ...(getTenantContext()?.kind === "OPERATOR" ? [{ $unionWith: {
      coll: OperatorCounterPayment.collection.name,
      pipeline: [
        { $match: { tenantId: input.tenantId } },
        { $lookup: { from: ShipmentDraft.collection.name, localField: "shipmentDraftId", foreignField: "_id", pipeline: [{ $match: scope }], as: "ownedDraft" } },
        { $match: { "ownedDraft.0": { $exists: true } } },
        { $project: {
          _id: { $concat: ["operator-counter:", { $toString: "$_id" }] }, createdAt: "$recordedAt",
          transactionType: { $cond: [{ $eq: ["$direction", "REFUNDED"] }, "OPERATOR_COUNTER_REFUND", "OPERATOR_COUNTER_COLLECTION"] },
          direction: { $cond: [{ $eq: ["$direction", "REFUNDED"] }, "DEBIT", "CREDIT"] },
          amountMinor: 1, currency: { $literal: "INR" }, shipmentDraftId: 1, reference: 1,
          paymentSource: "$method", status: { $literal: "RECORDED" }, description: "$note",
        } },
      ],
    } }] : []),
    ...(input.walletOnly ? [{ $match: { paymentSource: "BUSINESS_WALLET" } }] : []),
    ...(input.from || input.to ? [{ $match: { createdAt: { ...(input.from ? { $gte: input.from } : {}), ...(input.to ? { $lte: input.to } : {}) } } }] : []),
    { $sort: { createdAt: -1, _id: -1 } }
  ];
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const page = Math.max(input.page ?? 1, 1);
  // The generic model aggregate guard rejects unions. This specific read model
  // checks the active tenant above and repeats the same owner in every branch.
  const [result] = await ShipmentDirectPayment.collection.aggregate<{ rows: AccountLedgerRow[]; count: Array<{ total: number }> }>([
    ...pipeline,
    { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], count: [{ $count: "total" }] } }
  ]).toArray();
  const total = result?.count[0]?.total ?? 0;
  const rows = result?.rows ?? [];
  const topUpIds = rows
    .filter((row) => row.transactionType === "TOP_UP_SUBMITTED" && row.referenceType === "WALLET_TOP_UP" && mongoose.isValidObjectId(row.referenceId))
    .map((row) => new mongoose.Types.ObjectId(String(row.referenceId)));
  if (topUpIds.length) {
    const topUps = await WalletTopUp.find({ _id: { $in: topUpIds }, businessAccountId: input.businessAccountId })
      .select("_id utr status").lean().exec();
    const topUpById = new Map(topUps.map((topUp) => [String(topUp._id), topUp]));
    for (const row of rows) {
      if (row.transactionType !== "TOP_UP_SUBMITTED" || !row.referenceId) continue;
      const topUp = topUpById.get(String(row.referenceId));
      if (!topUp) continue;
      row.reference = topUp.utr;
      row.status = topUp.status === "SUBMITTED" ? "PENDING_VERIFICATION" : topUp.status;
    }
  }
  return {
    transactions: await attachLedgerShipments(rows, input.businessAccountId),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
  };
}
