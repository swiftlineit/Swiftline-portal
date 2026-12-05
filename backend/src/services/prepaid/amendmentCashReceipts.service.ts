import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { BusinessAccount } from "../../models/businessAccount.model.js";
import { CashAllocationEvent } from "../../models/cashAllocationEvent.model.js";
import { CashReceipt } from "../../models/cashReceipt.model.js";
import { ShipmentAmendment } from "../../models/shipmentAmendment.model.js";
import { ShipmentDraft } from "../../models/shipmentDraft.model.js";
import { User } from "../../models/user.model.js";
import { recordAudit } from "../audit/recordAudit.js";
import { notifyBusinessFinancialMembers } from "../portalNotification.service.js";

export function amendmentPaymentPricingHash(amendment: InstanceType<typeof ShipmentAmendment>) {
  return createHash("sha256").update(JSON.stringify({
    amendmentId: String(amendment._id),
    paymentAmountMinor: amendment.paymentAmountMinor,
    pricingImpact: amendment.pricingImpact
  })).digest("hex");
}

function staffDisplayName(user: { name?: string; firstName?: string; lastName?: string; email?: string }) {
  return user.name?.trim()
    || [user.firstName, user.lastName].filter(Boolean).join(" ").trim()
    || user.email?.trim()
    || "Swiftline staff";
}

async function amendmentReceiptContext(input: {
  amendmentId: mongoose.Types.ObjectId;
  staffUserId: mongoose.Types.ObjectId;
  acceptedPricingHash: string;
}) {
  const [amendment, user] = await Promise.all([
    ShipmentAmendment.findById(input.amendmentId).exec(),
    User.findById(input.staffUserId).select("name firstName lastName email role userStatus").lean().exec()
  ]);
  if (!amendment) throw new Error("Amendment not found.");
  if (!user || user.userStatus !== "active" || !["admin", "operations"].includes(user.role)) {
    throw new Error("Only an active admin or operations user can record cash received.");
  }
  if (amendment.status !== "AWAITING_PAYMENT" || amendment.paymentAmountMinor <= 0) {
    throw new Error("This amendment is not awaiting payment.");
  }
  if (!["AWAITING_PAYMENT", "PENDING_VERIFICATION"].includes(amendment.paymentStatus)) {
    throw new Error("This amendment payment is already secured.");
  }
  if (amendment.paymentSource === "STATIC_QR" || amendment.paymentStatus === "PENDING_VERIFICATION") {
    throw new Error("A QR payment is already awaiting verification for this amendment.");
  }
  if (amendment.paymentSource && amendment.paymentSource !== "CASH_RECEIPT") {
    throw new Error("A different payment method is already attached to this amendment.");
  }
  const pricingHash = amendmentPaymentPricingHash(amendment);
  if (pricingHash !== input.acceptedPricingHash) {
    throw new Error("The amendment changed. Refresh it before recording cash.");
  }

  const [draft, account] = await Promise.all([
    ShipmentDraft.findById(amendment.shipmentDraftId).exec(),
    BusinessAccount.findById(amendment.businessAccountId)
      .select("accountId company.companyName company.gstin company.registeredAddress company.addressLine2 company.city company.stateOrProvince company.postalCode company.addressCountry contact.firstName contact.lastName contact.countryCode contact.mobileNumber")
      .lean()
      .exec()
  ]);
  if (!draft || !account) throw new Error("The amendment customer or shipment could not be found.");
  const customerName = account.company?.companyName?.trim()
    || [account.contact?.firstName, account.contact?.lastName].filter(Boolean).join(" ").trim()
    || account.accountId;
  const address = [
    account.company?.registeredAddress,
    account.company?.addressLine2,
    account.company?.city,
    account.company?.stateOrProvince,
    account.company?.postalCode,
    account.company?.addressCountry
  ].filter((part): part is string => Boolean(part?.trim())).map((part) => part.trim()).join(", ");

  return {
    amendment,
    draft,
    account,
    pricingHash,
    staffName: staffDisplayName(user),
    customerName,
    address,
    mobileNumber: [account.contact?.countryCode, account.contact?.mobileNumber]
      .filter((part): part is string => Boolean(part?.trim()))
      .map((part) => part.trim())
      .join(" "),
    destination: [
      draft.consigneeEnteredAddress.addressLine1,
      draft.consigneeEnteredAddress.addressLine2,
      draft.consigneeEnteredAddress.townOrCity,
      draft.consigneeEnteredAddress.postcode,
      draft.consigneeEnteredAddress.countryName || draft.consigneeEnteredAddress.countryCode
    ].filter(Boolean).join(", ")
  };
}

function receiptFields(context: Awaited<ReturnType<typeof amendmentReceiptContext>>, input: {
  totalReceivedMinor: number;
  customerName: string;
  receiptDate: Date;
  cashCustodyReference: string;
  customerReference?: string;
  note?: string;
  staffUserId: mongoose.Types.ObjectId;
}) {
  return {
    receiptPurpose: "SHIPMENT_AMENDMENT" as const,
    amendmentId: context.amendment._id as mongoose.Types.ObjectId,
    pricingHash: context.pricingHash,
    pricingRevision: 0,
    totalReceivedMinor: input.totalReceivedMinor,
    allocations: [{
      allocationType: "AMENDMENT" as const,
      targetId: context.amendment._id as mongoose.Types.ObjectId,
      amountMinor: context.amendment.paymentAmountMinor,
      reference: "Shipment amendment"
    }],
    unappliedAmountMinor: 0,
    customerNameSnapshot: input.customerName,
    businessMobileNumberSnapshot: context.mobileNumber,
    gstinSnapshot: context.account.company?.gstin?.trim().toUpperCase() || "",
    addressSnapshot: context.address,
    receiptDate: input.receiptDate,
    accountIdSnapshot: context.account.accountId,
    destinationSnapshot: context.destination,
    serviceSnapshot: context.draft.serviceType === "CARGO" ? "Cargo" : "Courier",
    piecesSnapshot: Math.max(context.draft.parcelList.length || context.draft.parcelCount || 1, 1),
    weightKgSnapshot: context.draft.parcelList.reduce((sum, parcel) => sum + (parcel.weightKg || 0), 0),
    customerReference: input.customerReference?.trim() ?? "",
    cashCustodyReference: input.cashCustodyReference.trim(),
    note: input.note?.trim() ?? "",
    createdBy: input.staffUserId,
    createdByNameSnapshot: context.staffName
  };
}

export async function getAmendmentCashReceipt(amendmentId: mongoose.Types.ObjectId) {
  return CashReceipt.findOne({ amendmentId, receiptPurpose: "SHIPMENT_AMENDMENT", status: { $in: ["DRAFT", "FINALIZED"] } })
    .sort({ issuedAt: -1, updatedAt: -1 })
    .exec();
}

export async function saveAmendmentCashReceipt(input: {
  amendmentId: mongoose.Types.ObjectId;
  staffUserId: mongoose.Types.ObjectId;
  acceptedPricingHash: string;
  totalReceivedMinor: number;
  customerName: string;
  receiptDate: Date;
  cashCustodyReference: string;
  customerReference?: string;
  note?: string;
}) {
  if (!Number.isInteger(input.totalReceivedMinor) || input.totalReceivedMinor <= 0) {
    throw new Error("Cash received must be a positive amount.");
  }
  if (!input.customerName.trim()) throw new Error("Enter the customer name for the receipt.");
  if (!input.cashCustodyReference.trim()) throw new Error("Cash custody reference is required.");
  if (!Number.isFinite(input.receiptDate.getTime())) throw new Error("Enter a valid receipt date.");
  const context = await amendmentReceiptContext(input);
  if (input.totalReceivedMinor !== context.amendment.paymentAmountMinor) {
    throw new Error("Cash received must match the full amendment charge.");
  }

  const fields = receiptFields(context, input);
  const existing = await getAmendmentCashReceipt(input.amendmentId);
  if (existing?.status === "FINALIZED") {
    if (existing.pricingHash !== context.pricingHash || existing.totalReceivedMinor !== input.totalReceivedMinor) {
      throw new Error("A different finalized cash receipt already secures this amendment.");
    }
    return existing;
  }
  if (existing) {
    const updated = await CashReceipt.findOneAndUpdate(
      { _id: existing._id, status: "DRAFT", version: existing.version },
      { $set: fields, $inc: { version: 1 } },
      { returnDocument: "after", runValidators: true }
    ).exec();
    if (!updated) throw new Error("The cash receipt changed while it was being saved. Reload and try again.");
    return updated;
  }

  const receiptId = new mongoose.Types.ObjectId();
  const dateKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).replaceAll("-", "");
  const [receipt] = await CashReceipt.create([{
    _id: receiptId,
    receiptNumber: `CR-${dateKey}-${receiptId.toString().slice(-8).toUpperCase()}`,
    receiptType: "SHIPMENT",
    status: "DRAFT",
    customerType: context.draft.customerType,
    businessAccountId: context.amendment.businessAccountId,
    branchId: context.amendment.branchId,
    shipmentDraftId: context.amendment.shipmentDraftId,
    activeShipmentKey: null,
    activeReceiptKey: `AMENDMENT:${String(context.amendment._id)}`,
    currency: "INR",
    version: 0,
    ...fields
  }]);
  if (!receipt) throw new Error("Cash receipt could not be created.");
  return receipt;
}

/** Finalizing the receipt secures only the amendment. No booking funding or
 * invoice rows are touched; the existing approval transaction applies billing
 * after this payment is secured. */
export async function finalizeAmendmentCashReceipt(input: {
  amendmentId: mongoose.Types.ObjectId;
  staffUserId: mongoose.Types.ObjectId;
}) {
  const session = await mongoose.startSession();
  try {
    let finalized: InstanceType<typeof CashReceipt> | null = null;
    await session.withTransaction(async () => {
      const amendment = await ShipmentAmendment.findById(input.amendmentId).session(session).exec();
      if (!amendment || amendment.status !== "AWAITING_PAYMENT") throw new Error("This amendment is not awaiting payment.");
      const receipt = await CashReceipt.findOne({
        amendmentId: amendment._id,
        receiptPurpose: "SHIPMENT_AMENDMENT",
        status: "DRAFT"
      }).session(session).exec();
      if (!receipt) throw new Error("Save the cash receipt before securing the amendment.");
      if (receipt.totalReceivedMinor !== amendment.paymentAmountMinor
        || receipt.allocations.length !== 1
        || receipt.allocations[0]?.allocationType !== "AMENDMENT"
        || String(receipt.allocations[0]?.targetId) !== String(amendment._id)
        || receipt.allocations[0]?.amountMinor !== amendment.paymentAmountMinor) {
        throw new Error("The cash receipt does not match the amendment charge.");
      }
      const paymentStatus = amendment.paymentStatus;
      if (paymentStatus !== "AWAITING_PAYMENT") throw new Error("The amendment payment state changed. Reload and try again.");
      const now = new Date();
      const receiptUpdate = await CashReceipt.updateOne(
        { _id: receipt._id, status: "DRAFT", version: receipt.version },
        {
          $set: {
            status: "FINALIZED",
            cashRecordedBy: input.staffUserId,
            cashRecordedByNameSnapshot: receipt.createdByNameSnapshot,
            issuedAt: now
          },
          $inc: { version: 1 }
        },
        { session, runValidators: true }
      ).exec();
      if (receiptUpdate.modifiedCount !== 1) throw new Error("The cash receipt changed while it was being finalized.");
      const amendmentUpdate = await ShipmentAmendment.updateOne(
        { _id: amendment._id, status: "AWAITING_PAYMENT", paymentStatus: "AWAITING_PAYMENT" },
        {
          $set: {
            status: "PAYMENT_SECURED",
            paymentStatus: "SECURED",
            paymentSource: "CASH_RECEIPT",
            paymentReferenceId: receipt._id,
            paymentSecuredAt: now
          }
        },
        { session, runValidators: true }
      ).exec();
      if (amendmentUpdate.modifiedCount !== 1) throw new Error("The amendment changed while cash was being finalized.");
      await CashAllocationEvent.create([{
        cashReceiptId: receipt._id,
        businessAccountId: amendment.businessAccountId,
        branchId: amendment.branchId,
        eventType: "RECEIPT_FINALIZED",
        amountMinor: amendment.paymentAmountMinor,
        shipmentDraftId: amendment.shipmentDraftId,
        amendmentId: amendment._id,
        creditStatementId: null,
        idempotencyKey: `CASH_AMENDMENT_FINALIZED:${String(amendment._id)}`,
        reason: "Cash secured for shipment amendment review.",
        createdBy: input.staffUserId
      }], { session });
      finalized = await CashReceipt.findById(receipt._id).session(session).exec();
      await recordAudit({
        action: "SHIPMENT_CASH_RECEIPT_RECORDED",
        entityType: "CASH_RECEIPT",
        entityId: receipt._id as mongoose.Types.ObjectId,
        businessAccountId: amendment.businessAccountId,
        performedBy: input.staffUserId,
        performedAt: now,
        metadata: {
          receiptNumber: receipt.receiptNumber,
          receiptPurpose: "SHIPMENT_AMENDMENT",
          amendmentId: amendment._id,
          shipmentDraftId: amendment.shipmentDraftId,
          amountMinor: amendment.paymentAmountMinor
        },
        session
      });
    });
    if (!finalized) throw new Error("Cash receipt could not be finalized.");
    const result = finalized as InstanceType<typeof CashReceipt>;
    if (result.customerType === "BUSINESS" && result.businessAccountId) {
      await notifyBusinessFinancialMembers(result.businessAccountId, {
        type: "CASH_RECEIPT_AVAILABLE",
        title: "Amendment cash receipt available",
        message: `Cash receipt ${result.receiptNumber} secures the amendment charge and is ready for staff review.`,
        href: "/client/documents?documentType=CASH_RECEIPT",
        idempotencyKey: `CASH_RECEIPT_AVAILABLE:${String(result._id)}:CLIENT`,
        businessAccountId: result.businessAccountId,
        metadata: { cashReceiptId: result._id, amendmentId: result.amendmentId, shipmentDraftId: result.shipmentDraftId }
      }).catch((error) => console.error("Amendment cash receipt notification failed.", error));
    }
    return result;
  } finally {
    await session.endSession();
  }
}
