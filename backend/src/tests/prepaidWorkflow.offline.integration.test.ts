import { rejectShipmentAmendment } from "../controllers/shipmentAmendment.controller.js";
import { updateShipmentDraft } from "../controllers/shipmentDraft.controller.js";
import { validateAddress, confirmValidatedAddress } from "../controllers/address.controller.js";
import { walletRouter } from "../routes/wallet.routes.js";
import { inspectWalletPreparation, applyWalletPreparation } from "../scripts/prepareStaticQrWallet.js";
import { secureWalletShipmentFunding, secureMixedWalletQrShipmentFunding, isShipmentFundingRecordCompleted, releaseShipmentFunding } from "../services/prepaid/shipmentFunding.service.js";
import { WalletTopUp } from "../models/walletTopUp.model.js";
import { WalletReservation } from "../models/walletReservation.model.js";
import { WalletRecovery } from "../models/walletRecovery.model.js";
import { WalletRecoveryPayment } from "../models/walletRecoveryPayment.model.js";
import { QrPaymentReference } from "../models/qrPaymentReference.model.js";
import { PrepaidAccount } from "../models/prepaidAccount.model.js";
import { PrepaidTransaction } from "../models/prepaidTransaction.model.js";
import { BranchPaymentQr } from "../models/branchPaymentQr.model.js";
import { submitWalletTopUp, reviewWalletTopUp } from "../services/prepaid/walletTopUp.service.js";
import { reserveWallet, settleWalletReservation, walletSummary, walletRefundSplit, refundWallet } from "../services/prepaid/wallet.service.js";
import { applyWalletFundsToRecovery, recordOfflineRecoveryPayment } from "../services/prepaid/walletRecovery.service.js";
import { claimQrReference } from "../services/prepaid/qrPaymentReference.service.js";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { normalizeQrPaymentReference } from "../utils/qrPaymentReference.js";
import type { Request, Response as ExpressResponse } from "express";
import { env } from "../config/env.js";
import { AuditLog } from "../models/auditLog.model.js";
import { Tenant } from "../models/tenant.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { BusinessAccountMember } from "../models/businessAccountMember.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { ShipmentFunding } from "../models/shipmentFunding.model.js";
import { ShipmentCharge } from "../models/shipmentCharge.model.js";
import { ShipmentDirectPayment } from "../models/shipmentDirectPayment.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { ShipmentCancellation } from "../models/shipmentCancellation.model.js";
import { ShipmentEvent } from "../models/shipmentEvent.model.js";
import { CashReceipt } from "../models/cashReceipt.model.js";
import { User } from "../models/user.model.js";
import { Branch } from "../models/branch.model.js";
import { CountryRateCard } from "../models/countryRateCard.model.js";
import { DpdShipment } from "../models/dpdShipment.model.js";
import { LabelDocument } from "../models/labelDocument.model.js";
import { EmailOutbox } from "../models/emailOutbox.model.js";
import { runWithTenantContext } from "../services/tenantScope.service.js";
import {
  createShipmentDirectPayment,
  recordCapturedShipmentDirectPayment,
  reconcileShipmentDirectPayment,
  refundCapturedShipmentDirectPayment,
  refundUnallocatedShipmentDirectPayment
} from "../services/prepaid/shipmentDirectPayments.service.js";
import {
  applyAmendmentPaymentMovement,
  prepareAmendmentRefund,
  recordManualAmendmentRefund
} from "../services/prepaid/amendmentFunding.service.js";
import type { AmendmentBillingAdjustment } from "../services/amendmentBilling.service.js";
import { ensureCancellationGatewayRefund } from "../services/prepaid/cancellationRefunds.service.js";
import {
  listShipmentRefundPayouts,
  recordShipmentRefundPayout
} from "../services/prepaid/shipmentRefundPayouts.service.js";
import {
  createShipmentQrPaymentSubmission,
  listShipmentQrPayments,
  reviewShipmentQrPayment
} from "../services/prepaid/shipmentQrPayments.service.js";
import { cancelShipmentDirectly, getShipmentCancellationPreview, approveShipmentCancellation } from "../services/shipmentCancellation.service.js";
import { reserveShipmentBookingCharge } from "../services/shipmentBookingBilling.service.js";
import { createLabelForShipmentDraft } from "../services/dpdShipment.service.js";
import { saveCashReceiptDraft, finalizeCashReceiptForBooking } from "../services/prepaid/cashReceipts.service.js";
import { createStandaloneCashReceipt } from "../services/prepaid/standaloneCashReceipts.service.js";
import { serializeCashReceipt } from "../controllers/cashReceipt.controller.js";
import { createStandaloneCashReceiptHandler, downloadStandaloneCashReceiptPdf, exportStandaloneCashReceipts, listStandaloneCashReceipts } from "../controllers/standaloneCashReceipt.controller.js";
import { buildPricingHash } from "../services/shipmentCostEstimate.service.js";
import { buildPricingInputFromDraft, calculateShipmentPricingEstimate } from "../services/shipmentPricing.service.js";
import { ensureShipmentInvoiceForDraft, serializeShipmentInvoice } from "../services/shipmentInvoice.service.js";
import { createShipmentInvoicePdf } from "../services/shipmentInvoicePdf.service.js";
import type { ShipmentPricingEstimate } from "../services/shipmentPricing.service.js";
import { listAccountLedger } from "../services/prepaid/accountLedger.service.js";
import { attachLedgerShipments } from "../services/prepaid/ledgerReferences.service.js";
import { deleteObject } from "../services/storage/storage.service.js";
import { bulkReviewRefundPayouts } from "../controllers/refundPayout.controller.js";
import { walletFreshStartCollection, walletFreshStartId, walletFreshStartKey } from "../services/prepaid/walletCutoverPolicy.js";
import { isHistoricalWalletBooking, assertHistoricalRefundNotStarted } from "../services/prepaid/walletCutover.service.js";

const databaseName = `sl_payments_offline_${Date.now()}`;
let rootId = new mongoose.Types.ObjectId();
const connected = process.env.PREPAID_CONNECTED_TEST === "1";
const staffId = new mongoose.Types.ObjectId();
const branchId = new mongoose.Types.ObjectId();
const root = <T>(work: () => T) => runWithTenantContext({ tenantId: rootId, kind: "SWIFTLINE" }, work);
const fetchBefore = globalThis.fetch;
const providerRefunds = new Map<string, Record<string, unknown>>();
const providerPayments = new Map<string, {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
}>();
let nextRefundPending = false;
let providerCaptureCount = 0;

function responseRecorder() {
  let status = 200;
  let body: any;
  const response = {
    status(value: number) { status = value; return response; },
    json(value: unknown) { body = value; return response; },
    setHeader() { return response; },
    send(value: unknown) { body = value; return response; }
  } as unknown as ExpressResponse;
  return { response, status: () => status, body: () => body };
}

before(async () => {
  assert.equal(env.NODE_ENV, "test");
  if (!connected) assert.equal(new URL(env.MONGODB_URI).hostname, "127.0.0.1", "Use the offline environment preload.");
  assert.equal(env.RAZORPAY_KEY_ID, "rzp_test_offline");
  await mongoose.connect(env.MONGODB_URI, { ...(!connected ? { dbName: databaseName } : {}), serverSelectionTimeoutMS: 15000, autoIndex: false, autoCreate: false });
  if (connected) {
    const existing = await Tenant.collection.findOne({ kind: "SWIFTLINE" });
    assert.ok(existing, "Connected database must already contain the Swiftline tenant.");
    rootId = existing._id;
  }
  if (!connected) {
    for (const model of Object.values(mongoose.models)) await model.createCollection();
    for (const model of [ShipmentFunding, ShipmentDirectPayment, ShipmentAmendment, ShipmentCancellation, CashReceipt, ShipmentCharge, WalletTopUp, WalletReservation, WalletRecovery, WalletRecoveryPayment, QrPaymentReference, PrepaidAccount, PrepaidTransaction, ShipmentQrPayment, BranchPaymentQr]) {
      await model.createIndexes();
    }
    await Tenant.create({ _id: rootId, kind: "SWIFTLINE", status: "ACTIVE", companyName: "Offline Swiftline", slug: "swiftline" });
  }
  await User.collection.insertOne({ _id: staffId, name: "Offline Operations User", role: "operations", userStatus: "active", email: "payments-staff@example.test" } as never);
  globalThis.fetch = async (resource, init) => {
    const url = String(resource);
    assert.ok(url.startsWith("https://api.razorpay.com/v1/"), `Forbidden provider request: ${url}`);
    const json = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/orders")) {
      return new Response(JSON.stringify({ id: `order_offline_${crypto.randomUUID()}`, amount: json.amount, currency: json.currency, status: "created" }));
    }
    const capture = url.match(/\/payments\/([^/]+)\/capture$/);
    if (capture) {
      const entity = providerPayments.get(capture[1]!);
      if (!entity) throw new Error(`Unknown offline payment: ${capture[1]}`);
      entity.status = "captured";
      providerCaptureCount += 1;
      return new Response(JSON.stringify(entity));
    }
    const paymentLookup = url.match(/\/payments\/([^/]+)$/);
    if (paymentLookup) {
      const entity = providerPayments.get(paymentLookup[1]!);
      if (!entity) throw new Error(`Unknown offline payment: ${paymentLookup[1]}`);
      return new Response(JSON.stringify(entity));
    }
    const refundLookup = url.match(/\/refunds\/([^/]+)$/);
    if (refundLookup && providerRefunds.has(refundLookup[1]!)) {
      return new Response(JSON.stringify(providerRefunds.get(refundLookup[1]!)!));
    }
    const refund = url.match(/\/payments\/([^/]+)\/refund$/);
    if (refund) {
      const key = new Headers(init?.headers).get("X-Refund-Idempotency") ?? "";
      const entity = {
        id: `rfnd_${key}`,
        payment_id: refund[1],
        amount: json.amount,
        currency: "INR",
        status: nextRefundPending ? "pending" : "processed"
      };
      nextRefundPending = false;
      providerRefunds.set(entity.id!, entity);
      return new Response(JSON.stringify(entity));
    }
    throw new Error(`Unexpected offline Razorpay request: ${url}`);
  };
});

after(async () => {
  globalThis.fetch = fetchBefore;
  if (mongoose.connection.readyState) {
    if (connected) {
      const labels = await LabelDocument.collection.find({}).toArray();
      for (const label of labels) if (label.storageKey) await deleteObject(label.storageKey);
      await mongoose.disconnect();
      return;
    }
    const labels = await LabelDocument.collection.find({}).toArray();
    for (const label of labels) if (label.storageKey) await deleteObject(label.storageKey);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

async function bookingFixture(
  customerType: "BUSINESS" | "INDIVIDUAL" = "BUSINESS",
  gstTreatment: "INCLUDED" | "EXCLUDED" = "INCLUDED"
) {
  await Branch.collection.updateOne({ _id: branchId }, { $setOnInsert: {
    tenantId: rootId,
    name: "Payments QA Delhi",
    code: "DEL",
    labelCode: "DEL",
    status: "ACTIVE",
    address: { address: "1 Offline Road", city: "Delhi", stateOrProvince: "Delhi", postalCode: "110001", countryName: "India" },
    contact: { email: "payments-branch@example.test", phone: "9876543210", countryCode: "+91" },
    gstin: "07AAACS1234A1Z1"
  } }, { upsert: true });

  const businessAccountId = new mongoose.Types.ObjectId();
  await BusinessAccount.collection.insertOne({
    _id: businessAccountId,
    tenantId: rootId,
    accountId: `PAY-${businessAccountId}`,
    status: "active",
    accountKind: customerType === "INDIVIDUAL" ? "INDIVIDUAL_SENTINEL" : "BUSINESS",
    company: {
      companyName: "Payments QA Business",
      registrationIdKey: String(businessAccountId),
      stateOrProvince: "Delhi",
      registeredAddress: "1 Offline Road",
      city: "Delhi",
      postalCode: "110001",
      addressCountry: "India"
    },
    contact: {
      firstName: "Payments QA",
      lastName: "Sender",
      email: `qa-${businessAccountId}@example.test`,
      countryCode: "+91",
      mobileNumber: String(BigInt("0x" + String(businessAccountId).slice(-10))).slice(-10).padStart(10, "9")
    },
    assignedBranch: branchId,
    privateRateCardVersion: 1,
    privateRateCardReady: true
  } as never);

  await CountryRateCard.create({
    ...(customerType === "INDIVIDUAL" ? { band: "BAND_D" } : { businessAccountId }),
    countryCode: "US",
    countryName: "United States",
    service: "COURIER",
    fromKg: 0,
    toKg: 10,
    chargesPerKg: 100,
    gstTreatment,
    gstRatePercent: gstTreatment === "INCLUDED" ? 18 : 0,
    maxBoxKg: 30,
    createdBy: staffId
  });

  const draft = new ShipmentDraft({ businessAccountId, branchId, customerType, createdBy: staffId });
  await ShipmentDraft.collection.insertOne({
    ...draft.toObject(),
    tenantId: rootId,
    creationSource: "MANUAL",
    bookingState: "EDITABLE",
    status: "READY_FOR_DPD",
    serviceType: "COURIER",
    serviceCode: "EXP",
    csbType: "CSB_IV",
    parcelCount: 1,
    shipperDeclarationAcceptedAt: new Date(),
    shipperDeclarationVersion: "v1",
    addressValidationStatus: "VALIDATED",
    consigneeEnteredAddress: {
      companyName: "Offline Receiver",
      contactName: "Alex Smith",
      email: "offline-receiver@example.test",
      mobileCountryCode: "+1",
      mobileNumber: "2025550123",
      countryCode: "US",
      countryName: "United States",
      postcode: "10001",
      addressLine1: "1 Offline Street",
      townOrCity: "New York",
      county: "New York",
      stateCode: "NY"
    },
    consignorAddress: {
      companyName: "Offline Sender",
      contactName: "Ravi Kumar",
      email: "offline-sender@example.test",
      mobileCountryCode: "+91",
      mobileNumber: "9876543210",
      countryCode: "IN",
      countryName: "India",
      postcode: "110001",
      addressLine1: "10 Offline Road",
      townOrCity: "Delhi",
      county: "Delhi",
      aadhaarNumber: "234567890124"
    },
    parcelList: [{
      sequence: 1,
      weightKg: 1,
      lengthCm: 10,
      widthCm: 10,
      heightCm: 10,
      shipmentContentType: "PARCEL",
      shipmentReference1: "PAYMENTS-TEST",
      contentsDescription: "Cotton shirts",
      items: [{ description: "Cotton shirts", hsnCode: "", unitType: "Pcs", quantity: 1, unitRate: 500 }]
    }]
  } as never);

  const loadedDraft = await ShipmentDraft.findById(draft._id).orFail();
  const pricing = await calculateShipmentPricingEstimate(buildPricingInputFromDraft(loadedDraft));
  return {
    draft: loadedDraft,
    businessAccountId,
    pricing,
    pricingHash: buildPricingHash(pricing),
    amountMinor: Math.round(pricing.totalAmount * 100),
    createdBy: staffId,
    bookingAttemptId: crypto.randomUUID()
  };
}

async function capturedDirectPayment(fixture: Awaited<ReturnType<typeof bookingFixture>>, amountMinor = fixture.amountMinor) {
  const created = await createShipmentDirectPayment({
    businessAccountId: fixture.businessAccountId,
    branchId,
    shipmentDraftId: fixture.draft._id as mongoose.Types.ObjectId,
    amountMinor,
    pricingHash: fixture.pricingHash,
    pricingRevision: 0,
    idempotencyKey: crypto.randomUUID()
  });
  await recordCapturedShipmentDirectPayment({
    paymentIntentId: created.payment._id as mongoose.Types.ObjectId,
    razorpayPaymentId: `pay_${created.payment._id}`,
    expectedOrderId: created.payment.razorpayOrderId,
    expectedAmountMinor: created.payment.amountMinor,
    expectedCurrency: "INR"
  });
  return created.payment;
}

async function createDirectPaymentIntentWithoutBooking(amountMinor = 12_500) {
  const shipmentDraftId = new mongoose.Types.ObjectId();
  const payment = await createShipmentDirectPayment({
    businessAccountId: new mongoose.Types.ObjectId(),
    branchId: new mongoose.Types.ObjectId(),
    shipmentDraftId,
    amountMinor,
    pricingHash: crypto.randomBytes(16).toString("hex"),
    pricingRevision: 0,
    idempotencyKey: crypto.randomUUID()
  });
  return { payment: payment.payment, shipmentDraftId };
}

async function bookDirect(fixture: Awaited<ReturnType<typeof bookingFixture>>, payment: Awaited<ReturnType<typeof capturedDirectPayment>>) {
  return createLabelForShipmentDraft(String(fixture.draft._id), staffId, {
    actor: "admin",
    paymentSource: "DIRECT_RAZORPAY",
    fundingReferenceId: String(payment._id),
    acceptedPricingHash: fixture.pricingHash,
    skipDpdLabel: true
  });
}

function zeroAdjustment(deltaAmountMinor: number, previousAmountMinor: number): AmendmentBillingAdjustment {
  const amendedAmountMinor = previousAmountMinor + deltaAmountMinor;
  return {
    previousAmountMinor,
    amendedAmountMinor,
    deltaAmountMinor,
    advanceUsedMinor: 0,
    creditUsedMinor: 0,
    creditReducedMinor: 0,
    advanceRefundedMinor: deltaAmountMinor < 0 ? -deltaAmountMinor : 0,
    advanceCreditedMinor: 0,
    advanceAppliedMinor: 0,
    creditOutstandingMinor: 0,
    settledAmountMinor: Math.max(amendedAmountMinor, 0)
  };
}

test("GST excluded rate books the unchanged payment total and freezes a zero-tax invoice", () => root(async () => {
  const f = await bookingFixture("BUSINESS", "EXCLUDED");
  assert.equal(f.pricing.gstExcludedByRateCard, true);
  assert.equal(f.pricing.baseAmount, 100);
  assert.equal(f.pricing.gstAmount, 0);
  assert.equal(f.amountMinor, 10_000);
  const payment = await capturedDirectPayment(f);
  await bookDirect(f, payment);
  const dpd = await DpdShipment.findOne({ shipmentDraftId: f.draft._id }).orFail();
  const charge = await ShipmentCharge.findOne({ shipmentDraftId: f.draft._id }).orFail();
  assert.equal(charge.customerChargeMinor, f.amountMinor);
  const input = { shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, dpdShipmentId: dpd._id as mongoose.Types.ObjectId, userId: staffId };
  const issued = await ensureShipmentInvoiceForDraft(input);
  const invoice = serializeShipmentInvoice(issued);
  assert.equal(invoice.taxTreatment, "NO_GST");
  assert.equal(invoice.gstRatePercent, 0);
  assert.equal(invoice.totalTaxAmountMinor, 0);
  assert.equal(invoice.cgstAmountMinor + invoice.sgstAmountMinor + invoice.igstAmountMinor, 0);
  assert.equal(invoice.taxableValueMinor, f.amountMinor);
  assert.equal(invoice.totalAmountMinor, f.amountMinor);
  assert.equal(invoice.paymentStatus, "PAID");
  assert.equal((invoice.pricingSnapshot as ShipmentPricingEstimate).gstExcludedByRateCard, true);
  const document = createShipmentInvoicePdf(invoice);
  const chunks: Buffer[] = [];
  const pdf = await new Promise<Buffer>((resolve, reject) => {
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
    document.end();
  });
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");

  // A later card edit affects fresh pricing, never an already issued invoice.
  await CountryRateCard.updateMany({ businessAccountId: f.businessAccountId }, { $set: { gstTreatment: "INCLUDED", gstRatePercent: 18 } });
  const live = await calculateShipmentPricingEstimate(buildPricingInputFromDraft(f.draft));
  assert.ok(live.gstAmount > 0);
  assert.equal(live.totalAmount, f.pricing.totalAmount);
  const reopened = serializeShipmentInvoice(await ensureShipmentInvoiceForDraft(input));
  assert.equal(reopened.totalTaxAmountMinor, 0);
  assert.equal(reopened.taxableValueMinor, f.amountMinor);
  assert.equal(reopened.totalAmountMinor, f.amountMinor);
  assert.equal(reopened.revision, invoice.revision);
}));

test("QR payment submission atomically stores and links an amendment payment", () => root(async () => {
  const f = await bookingFixture();
  const amendmentId = new mongoose.Types.ObjectId();
  const amountMinor = 5_000;
  await ShipmentAmendment.create({
    _id: amendmentId,
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    dpdShipmentId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId,
    branchId,
    requestedBy: staffId,
    actorRole: "client",
    status: "AWAITING_PAYMENT",
    paymentStatus: "PENDING_VERIFICATION",
    paymentSource: "STATIC_QR",
    paymentAmountMinor: amountMinor,
    reason: "Increase parcel weight",
    requestedChanges: { parcelList: [] },
    previousSnapshot: { snapshot: "before" },
    fundingPreview: { deltaAmountMinor: amountMinor }
  });
  const input = {
    audience: "CLIENT" as const,
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    amendmentId,
    branchId,
    businessAccountId: f.businessAccountId,
    amountMinor,
    amountPaidMinor: amountMinor,
    pricingHash: f.pricingHash,
    utr: "UTR-ATOMIC-AMENDMENT",
    idempotencyKey: `atomic-amendment-${String(amendmentId)}`,
    submittedBy: staffId
  };

  const payment = await createShipmentQrPaymentSubmission(input);
  const amendment = await ShipmentAmendment.findById(amendmentId).orFail();
  assert.equal(String(amendment.paymentReferenceId), String(payment._id));
  assert.equal(amendment.paymentStatus, "PENDING_VERIFICATION");

  const retry = await createShipmentQrPaymentSubmission(input);
  assert.equal(String(retry._id), String(payment._id));
  assert.equal(await ShipmentQrPayment.countDocuments({ idempotencyKey: input.idempotencyKey }), 1);
}));

test("QR payment submission rolls back its record when linking the amendment fails", () => root(async () => {
  const f = await bookingFixture();
  const amendmentId = new mongoose.Types.ObjectId();
  const amountMinor = 5_000;
  await ShipmentAmendment.create({
    _id: amendmentId,
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    dpdShipmentId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId,
    branchId,
    requestedBy: staffId,
    actorRole: "client",
    status: "AWAITING_PAYMENT",
    paymentStatus: "PENDING_VERIFICATION",
    paymentSource: "STATIC_QR",
    paymentAmountMinor: amountMinor,
    reason: "Increase parcel weight",
    requestedChanges: { parcelList: [] },
    previousSnapshot: { snapshot: "before" },
    fundingPreview: { deltaAmountMinor: amountMinor }
  });
  const input = {
    audience: "CLIENT" as const,
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    amendmentId,
    branchId,
    businessAccountId: f.businessAccountId,
    amountMinor,
    amountPaidMinor: amountMinor,
    pricingHash: f.pricingHash,
    utr: "UTR-ROLLBACK-AMENDMENT",
    idempotencyKey: `rollback-amendment-${String(amendmentId)}`,
    submittedBy: staffId
  };
  const originalUpdateOne = ShipmentAmendment.updateOne;
  try {
    ShipmentAmendment.updateOne = () => { throw new Error("intentional amendment-link failure"); };
    await assert.rejects(createShipmentQrPaymentSubmission(input), /intentional amendment-link failure/);
  } finally {
    ShipmentAmendment.updateOne = originalUpdateOne;
  }

  assert.equal(await ShipmentQrPayment.countDocuments({ idempotencyKey: input.idempotencyKey }), 0);
  const amendment = await ShipmentAmendment.findById(amendmentId).orFail();
  assert.equal(amendment.paymentReferenceId ?? null, null);
}));

test("submitted amendment QR payment appears in verification queue and unlocks billing after review", () => root(async () => {
  const f = await bookingFixture();
  const amendmentId = new mongoose.Types.ObjectId();
  const paymentId = new mongoose.Types.ObjectId();
  const amountMinor = 5_000;
  await ShipmentAmendment.create({
    _id: amendmentId,
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    dpdShipmentId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId,
    branchId,
    requestedBy: staffId,
    actorRole: "client",
    status: "AWAITING_PAYMENT",
    paymentStatus: "PENDING_VERIFICATION",
    paymentSource: "STATIC_QR",
    paymentAmountMinor: amountMinor,
    paymentReferenceId: paymentId,
    reason: "Increase parcel weight",
    requestedChanges: { parcelList: [] },
    previousSnapshot: { snapshot: "before" },
    fundingPreview: { deltaAmountMinor: amountMinor }
  });
  await ShipmentQrPayment.create({
    _id: paymentId,
    tenantId: rootId,
    audience: "CLIENT",
    paymentPurpose: "SHIPMENT_AMENDMENT",
    targetKey: `AMENDMENT:${String(amendmentId)}`,
    businessAccountId: f.businessAccountId,
    branchId,
    shipmentDraftId: f.draft._id,
    amendmentId,
    publicReference: String(f.draft._id),
    customerName: "Payments QA",
    customerEmail: "payments-qa@example.test",
    amountMinor,
    amountPaidMinor: amountMinor,
    currency: "INR",
    pricingHash: f.pricingHash,
    pricingRevision: 0,
    utr: "UTR-VERIFIED-AMENDMENT",
    normalizedReference: "UTRVERIFIEDAMENDMENT",
    status: "SUBMITTED",
    attemptNumber: 1,
    isActive: true,
    idempotencyKey: `test-amendment-${String(amendmentId)}`,
    submittedBy: staffId,
    submittedAt: new Date()
  });

  const queuedPayments = await listShipmentQrPayments({
    status: "SUBMITTED",
    branchIds: [String(branchId)]
  });
  const queuedAmendmentPayment = queuedPayments.find((payment) => payment.id === String(paymentId));
  assert.ok(queuedAmendmentPayment, "Submitted amendment UTR should appear in the shared QR verification queue.");
  assert.equal(queuedAmendmentPayment.paymentPurpose, "SHIPMENT_AMENDMENT");
  assert.equal(queuedAmendmentPayment.amendmentId, String(amendmentId));

  await reviewShipmentQrPayment({
    paymentId,
    decision: "APPROVE",
    userId: staffId,
    allowedBranchIds: [String(branchId)]
  });

  const session = await mongoose.startSession();
  try {
    let movement: Awaited<ReturnType<typeof applyAmendmentPaymentMovement>> | undefined;
    await session.withTransaction(async () => {
      movement = await applyAmendmentPaymentMovement({
        amendmentId,
        adjustment: zeroAdjustment(amountMinor, f.amountMinor),
        createdBy: staffId,
        session
      });
    });
    assert.equal(movement?.paymentStatus, "COMPLETED");
    assert.equal((await ShipmentQrPayment.findById(paymentId).orFail()).status, "APPROVED");
  } finally {
    await session.endSession();
  }
}));

test("amendment reduction requires a verified refund and allows a corrected payout after rejection", () => root(async () => {
  const f = await bookingFixture();
  await ShipmentDraft.updateOne({ _id: f.draft._id }, { $set: { allocatedTrackingNumber: "SWF-REFUND-QA-001" } });
  const amountMinor = 10_000;
  const amendment = await ShipmentAmendment.create({
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    dpdShipmentId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId,
    branchId,
    requestedBy: staffId,
    actorRole: "admin",
    status: "REQUESTED",
    paymentStatus: "NOT_REQUIRED",
    refundStatus: "NOT_REQUIRED",
    reason: "Reduce parcel weight",
    requestedChanges: { parcelList: [] },
    previousSnapshot: { snapshot: "before" },
    fundingPreview: { deltaAmountMinor: -amountMinor }
  });
  const idempotencyKey = `AMENDMENT_REFUND:${String(amendment._id)}:${amountMinor}`;
  const firstPayout = await recordShipmentRefundPayout({
    purpose: "AMENDMENT",
    amendmentId: amendment._id as mongoose.Types.ObjectId,
    amountMinor,
    method: "UPI",
    reference: "UTR-REFUND-INITIAL",
    recordedBy: staffId,
    idempotencyKey
  });
  assert.equal(firstPayout.status, "PENDING_VERIFICATION");
  const queuedRefunds = await listShipmentRefundPayouts({ status: "PENDING_VERIFICATION", branchIds: [String(branchId)] });
  const queuedAmendmentRefund = queuedRefunds.find((payout) => payout.id === String(firstPayout._id));
  assert.equal(queuedAmendmentRefund?.businessAccountName, "Payments QA Business");
  assert.equal(queuedAmendmentRefund?.shipmentNumber, "SWF-REFUND-QA-001");

  const rejectRecorder = responseRecorder();
  await bulkReviewRefundPayouts({
    user: { _id: staffId, role: "admin" },
    body: {
      payoutIds: [String(firstPayout._id), String(new mongoose.Types.ObjectId())],
      decision: "REJECT",
      rejectionReason: "Reference does not match the bank record."
    },
    params: {}
  } as unknown as Request, rejectRecorder.response);
  assert.equal(rejectRecorder.status(), 200);
  assert.deepEqual(rejectRecorder.body().succeeded, [String(firstPayout._id)]);
  assert.equal(rejectRecorder.body().failed.length, 1);
  const correctedPayout = await recordShipmentRefundPayout({
    purpose: "AMENDMENT",
    amendmentId: amendment._id as mongoose.Types.ObjectId,
    amountMinor,
    method: "UPI",
    reference: "UTR-REFUND-CORRECTED",
    recordedBy: staffId,
    idempotencyKey
  });
  assert.notEqual(String(correctedPayout._id), String(firstPayout._id));
  assert.equal(correctedPayout.status, "PENDING_VERIFICATION");

  const verifyRecorder = responseRecorder();
  await bulkReviewRefundPayouts({
    user: { _id: staffId, role: "admin" },
    body: { payoutIds: [String(correctedPayout._id)], decision: "APPROVE" },
    params: {}
  } as unknown as Request, verifyRecorder.response);
  assert.equal(verifyRecorder.status(), 200);
  assert.deepEqual(verifyRecorder.body().succeeded, [String(correctedPayout._id)]);
  const verifiedAmendment = await ShipmentAmendment.findById(amendment._id).orFail();
  assert.equal(verifiedAmendment.refundStatus, "REFUND_VERIFIED");

  const session = await mongoose.startSession();
  try {
    let movement: Awaited<ReturnType<typeof applyAmendmentPaymentMovement>> | undefined;
    await session.withTransaction(async () => {
      movement = await applyAmendmentPaymentMovement({
        amendmentId: amendment._id as mongoose.Types.ObjectId,
        adjustment: zeroAdjustment(-amountMinor, f.amountMinor),
        createdBy: staffId,
        session
      });
    });
    assert.equal(movement?.refundStatus, "REFUND_VERIFIED");
  } finally {
    await session.endSession();
  }
}));

test("direct payment order is verified and captured without booking a shipment", () => root(async () => {
  const { payment, shipmentDraftId } = await createDirectPaymentIntentWithoutBooking();
  const gatewayPaymentId = `pay_offline_${crypto.randomUUID()}`;
  providerPayments.set(gatewayPaymentId, {
    id: gatewayPaymentId,
    order_id: payment.razorpayOrderId,
    amount: payment.amountMinor,
    currency: "INR",
    status: "authorized"
  });
  const capturesBefore = providerCaptureCount;

  const result = await reconcileShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    razorpayPaymentId: gatewayPaymentId,
    razorpaySignature: "offline-signature"
  });

  assert.equal(result.captured, true);
  if (!result.captured) return;
  assert.equal(result.payment.status, "CAPTURED");
  assert.equal(providerCaptureCount, capturesBefore + 1);
  assert.equal(await ShipmentFunding.findOne({ source: "DIRECT_RAZORPAY", sourceReferenceId: payment._id }).exec(), null);
  assert.equal(await DpdShipment.findOne({ shipmentDraftId }).exec(), null);
}));

test("captured unallocated direct payment can be refunded without creating a shipment", () => root(async () => {
  const { payment, shipmentDraftId } = await createDirectPaymentIntentWithoutBooking();
  const gatewayPaymentId = `pay_offline_${crypto.randomUUID()}`;
  await recordCapturedShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    razorpayPaymentId: gatewayPaymentId,
    expectedOrderId: payment.razorpayOrderId,
    expectedAmountMinor: payment.amountMinor,
    expectedCurrency: "INR"
  });

  const refunded = await refundUnallocatedShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    shipmentDraftId,
    reason: "DPD became unavailable before booking."
  });

  assert.equal(refunded?.status, "REFUNDED");
  assert.equal(refunded?.razorpayRefundAmountMinor, payment.amountMinor);
  assert.equal(await DpdShipment.findOne({ shipmentDraftId }).exec(), null);
}));

test("wallet reservations are closed and direct payments fund a complete booking", () => root(async () => {
  const f = await bookingFixture();
  await assert.rejects(
    reserveShipmentBookingCharge({ draft: f.draft, createdBy: staffId, bookingAttemptId: f.bookingAttemptId }),
    /Wallet funding is no longer available/i
  );

  const payment = await capturedDirectPayment(f);
  const booked = await bookDirect(f, payment);
  assert.equal(booked.shipmentInvoice.paymentStatus, "PAID");
  assert.equal(booked.shipmentInvoice.creditOutstandingMinor, 0);
  assert.equal(booked.dpdShipment.dpdShipmentId, "");
  assert.ok(await LabelDocument.countDocuments({ dpdShipmentId: booked.dpdShipment._id, labelType: "SWIFTLINE" }));
  assert.equal(await DpdShipment.countDocuments({ shipmentDraftId: f.draft._id, labelType: "DPD" }), 0);

  const completed = await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }).orFail();
  assert.equal(completed.status, "COMPLETED");
  assert.equal((await ShipmentDirectPayment.findById(payment._id))?.status, "ALLOCATED");

  const ledger = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId });
  const directRows = ledger.transactions.filter((row) => row.transactionType === "RAZORPAY_BOOKING_PAYMENT");
  assert.equal(directRows.length, 1);
  assert.equal(directRows[0]?.amountMinor, f.amountMinor);
  assert.equal(directRows[0]?.shipmentDraftId, String(f.draft._id));
  assert.ok(directRows[0]?.documents?.some((document) => document.kind === "INVOICE" && document.draftId === String(f.draft._id)));
  assert.equal(directRows[0]?.cashBalanceAfterMinor, undefined);
  assert.equal(ledger.transactions.some((row) => row.paymentSource === "WALLET"), false);
}));

test("a staff cash receipt funds a business booking and appears in the payments ledger", () => root(async () => {
  const f = await bookingFixture();
  const clientId = new mongoose.Types.ObjectId();
  await User.collection.insertOne({ _id: clientId, name: "Offline Payments Client", role: "client", userStatus: "active", email: `client-${clientId}@example.test` } as never);
  await BusinessAccountMember.collection.insertOne({ user: clientId, businessAccount: f.businessAccountId, role: "account_owner", status: "active", assignedBranches: [branchId], tenantId: rootId } as never);

  const draft = await saveCashReceiptDraft({
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    staffUserId: staffId,
    acceptedPricingHash: f.pricingHash,
    totalReceivedMinor: f.amountMinor,
    customerName: "Payments QA Business",
    receiptDate: new Date(),
    cashCustodyReference: "PAYMENTS-CASH-001"
  });
  const finalized = await finalizeCashReceiptForBooking({
    cashReceiptId: draft._id as mongoose.Types.ObjectId,
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    staffUserId: staffId,
    acceptedPricingHash: f.pricingHash
  });
  assert.equal(finalized.status, "FINALIZED");
  assert.ok(await EmailOutbox.countDocuments({ recipientUserId: clientId, "attachmentRefs.refId": draft._id }));

  const booked = await createLabelForShipmentDraft(String(f.draft._id), staffId, {
    actor: "admin",
    paymentSource: "CASH_RECEIPT",
    fundingReferenceId: String(draft._id),
    acceptedPricingHash: f.pricingHash,
    skipDpdLabel: true
  });
  assert.equal(booked.shipmentInvoice.paymentStatus, "PAID");
  assert.equal(booked.shipmentInvoice.creditOutstandingMinor, 0);

  // Historical standalone receipts must not leak into a business account ledger.
  await CashReceipt.collection.insertOne({
    tenantId: rootId,
    businessAccountId: f.businessAccountId,
    branchId,
    receiptNumber: "STANDALONE-LEGACY",
    receiptType: "STANDALONE",
    status: "FINALIZED",
    issuedAt: new Date(),
    totalReceivedMinor: 99_900
  } as never);

  const ledger = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId });
  const cashRows = ledger.transactions.filter((row) => row.transactionType === "SHIPMENT_CASH_RECEIPT");
  assert.equal(cashRows.length, 1);
  assert.equal(cashRows[0]?.amountMinor, f.amountMinor);
  assert.ok(cashRows[0]?.documents?.some((document) => document.kind === "CASH_RECEIPT" && document.receiptId === String(draft._id)));
  assert.ok(cashRows[0]?.documents?.some((document) => document.kind === "INVOICE" && document.draftId === String(f.draft._id)));
  assert.equal(ledger.transactions.some((row) => row.reference === "STANDALONE-LEGACY"), false);
  assert.equal(ledger.transactions.some((row) => row.transactionType === "STANDALONE_CASH_RECEIPT"), false);

  const foreignReceipt = await CashReceipt.collection.insertOne({
    tenantId: rootId,
    businessAccountId: new mongoose.Types.ObjectId(),
    branchId,
    receiptNumber: "FOREIGN-CR",
    receiptType: "SHIPMENT",
    status: "FINALIZED",
    issuedAt: new Date(),
    totalReceivedMinor: 1000
  } as never);
  const attached = await attachLedgerShipments([{ shipmentDraftId: f.draft._id, cashReceiptId: foreignReceipt.insertedId }], f.businessAccountId);
  assert.equal(attached[0]?.documents?.some((document) => document.kind === "CASH_RECEIPT"), false);

  const { getBusinessAccountCashReceiptPdf } = await import("../controllers/adminPrepaid.controller.js");
  const documentRequest = {
    user: { _id: staffId, role: "admin" },
    params: { businessAccountId: String(f.businessAccountId), receiptId: String(draft._id) }
  } as unknown as Request;
  const documentResponse = responseRecorder();
  await getBusinessAccountCashReceiptPdf(documentRequest, documentResponse.response);
  assert.equal(documentResponse.status(), 200);
  assert.ok(Buffer.isBuffer(documentResponse.body()));

  const deniedResponse = responseRecorder();
  const deniedRequest = {
    ...documentRequest,
    params: { businessAccountId: String(f.businessAccountId), receiptId: String(foreignReceipt.insertedId) }
  } as unknown as Request;
  await getBusinessAccountCashReceiptPdf(deniedRequest, deniedResponse.response);
  assert.equal(deniedResponse.status(), 404);
}));

test("standalone cash receipts support manual entry with an editable phone number", () => root(async () => {
  // Booking fixtures ensure the test branch exists without coupling this test
  // to an account-based receipt.
  await bookingFixture();
  const input = {
    idempotencyKey: `manual-receipt-${crypto.randomUUID()}`,
    branchId,
    staffUserId: staffId,
    customerName: "Walk-in Customer",
    mobileNumber: "+91 98765 43210",
    receiptDate: new Date("2026-11-27T12:00:00+05:30"),
    amountMinor: 12_345,
    paymentReference: "CASH-MANUAL-1"
  };

  const first = await createStandaloneCashReceipt(input);
  assert.equal(first.created, true);
  assert.equal(first.receipt.customerType, "INDIVIDUAL");
  assert.equal(first.receipt.businessAccountId ?? null, null);
  assert.equal(first.receipt.accountIdSnapshot, "");
  assert.equal(first.receipt.businessMobileNumberSnapshot, "+91 98765 43210");
  assert.equal(first.receipt.documentLabel, "CASH_RECEIPT");

  const duplicate = await createStandaloneCashReceipt(input);
  assert.equal(duplicate.created, false);
  assert.equal(String(duplicate.receipt._id), String(first.receipt._id));

  // The phone is part of the receipt snapshot, so a retry with a different
  // phone must not silently return the earlier receipt.
  await assert.rejects(
    () => createStandaloneCashReceipt({ ...input, mobileNumber: "+91 11111 11111" }),
    /already used for different details/
  );
  await assert.rejects(
    () => createStandaloneCashReceipt({ ...input, documentLabel: "RECEIVING_RECEIPT" }),
    /already used for different details/
  );
  const explicitCashRetry = await createStandaloneCashReceipt({ ...input, documentLabel: "CASH_RECEIPT" });
  assert.equal(explicitCashRetry.created, false);
  await CashReceipt.collection.updateOne({ _id: first.receipt._id }, { $unset: { documentLabel: "" } });
  const legacyRetry = await createStandaloneCashReceipt(input);
  assert.equal(legacyRetry.created, false);
  assert.equal(serializeCashReceipt(legacyRetry.receipt).documentLabel, "CASH_RECEIPT");
}));

test("standalone receiving receipts persist their label across retries, listing, export and PDF downloads", () => root(async () => {
  await bookingFixture();
  const input = {
    idempotencyKey: `receiving-receipt-${crypto.randomUUID()}`,
    documentLabel: "RECEIVING_RECEIPT" as const,
    branchId, staffUserId: staffId, customerName: "Receiving Customer",
    receiptDate: new Date("2026-12-16T12:00:00+05:30"),
    amountMinor: 12_345, paymentReference: "CASH-RECEIVING-1"
  };
  const request = {
    user: { _id: staffId, role: "admin" }, query: { from: "2026-12-16", to: "2026-12-16" },
    body: { documentLabel: input.documentLabel, branchId: String(branchId), customerName: input.customerName,
      receiptDate: "2026-12-16", amountMinor: input.amountMinor, paymentReference: input.paymentReference },
    header: (name: string) => name === "Idempotency-Key" ? input.idempotencyKey : undefined,
    params: {}
  } as unknown as Request;
  const created = responseRecorder();
  await createStandaloneCashReceiptHandler(request, created.response);
  assert.equal(created.status(), 201);
  const stored = await CashReceipt.findById(created.body().receipt.id).orFail().exec();
  assert.equal(stored.documentLabel, "RECEIVING_RECEIPT");
  assert.equal(serializeCashReceipt(stored).documentLabel, "RECEIVING_RECEIPT");
  const duplicate = await createStandaloneCashReceipt(input);
  assert.equal(duplicate.created, false);
  assert.equal(String(duplicate.receipt._id), String(stored._id));
  await assert.rejects(() => createStandaloneCashReceipt({ ...input, documentLabel: "CASH_RECEIPT" }), /already used for different details/);

  const audit = await AuditLog.findOne({ entityId: stored._id, action: "STANDALONE_CASH_RECEIPT_CREATED" }).lean().exec();
  assert.equal(audit?.metadata?.documentLabel, "RECEIVING_RECEIPT");
  request.params.receiptId = String(stored._id);
  const listed = responseRecorder();
  await listStandaloneCashReceipts(request, listed.response);
  assert.ok(listed.body().receipts.some((item: { id: string; documentLabel: string }) => item.id === String(stored._id) && item.documentLabel === "RECEIVING_RECEIPT"));
  const exported = responseRecorder();
  await exportStandaloneCashReceipts(request, exported.response);
  assert.match(exported.body(), /Receiving Receipt/);
  const downloaded = responseRecorder();
  await downloadStandaloneCashReceiptPdf(request, downloaded.response);
  assert.equal(downloaded.status(), 200);
  assert.equal(downloaded.body().subarray(0, 5).toString(), "%PDF-");

  const branchDenied = responseRecorder();
  await downloadStandaloneCashReceiptPdf({ ...request, user: { _id: staffId, role: "operations", assignedBranches: [] } } as unknown as Request, branchDenied.response);
  assert.equal(branchDenied.status(), 404);
  const tenantDenied = responseRecorder();
  await runWithTenantContext({ tenantId: new mongoose.Types.ObjectId(), kind: "SWIFTLINE" }, () => downloadStandaloneCashReceiptPdf(request, tenantDenied.response));
  assert.equal(tenantDenied.status(), 404);

  const rejected = responseRecorder();
  await createStandaloneCashReceiptHandler({ ...request, body: { ...request.body, documentLabel: "INVALID" } } as Request, rejected.response);
  assert.equal(rejected.status(), 400);
  assert.ok(rejected.body().errors.documentLabel);
}));

test("direct payment refunds are cumulative, idempotent and reject over-refunds", () => root(async () => {
  const f = await bookingFixture();
  const payment = await capturedDirectPayment(f, 10_000);

  const first = await refundCapturedShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    reason: "First partial refund",
    amountMinor: 4_000
  });
  assert.equal(first?.status, "SETTLED");
  assert.equal(first?.razorpayRefundAmountMinor, 4_000);

  const second = await refundCapturedShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    reason: "Second partial refund",
    amountMinor: 3_000
  });
  assert.equal(second?.status, "SETTLED");
  assert.equal(second?.razorpayRefundAmountMinor, 7_000);
  assert.equal(await ShipmentDirectPayment.countDocuments({ _id: payment._id, razorpayRefundAmountMinor: 7_000 }), 1);

  const full = await refundCapturedShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    reason: "Final refund",
    amountMinor: 3_000
  });
  assert.equal(full?.status, "REFUNDED");
  assert.equal(full?.razorpayRefundAmountMinor, 10_000);
  assert.ok(full?.razorpayRefundedAt);

  const repeatedFull = await refundCapturedShipmentDirectPayment({
    paymentIntentId: payment._id as mongoose.Types.ObjectId,
    reason: "Repeat full refund",
    amountMinor: 1
  });
  assert.equal(String(repeatedFull?._id), String(payment._id));
  assert.equal(repeatedFull?.razorpayRefundAmountMinor, 10_000);
}));

test("a pending gateway refund blocks approval and a completed refund unlocks the amendment", () => root(async () => {
  const f = await bookingFixture();
  const payment = await capturedDirectPayment(f);
  await bookDirect(f, payment);

  const amendment = await ShipmentAmendment.create({
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    dpdShipmentId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId,
    branchId,
    requestedBy: staffId,
    actorRole: "admin",
    status: "REQUESTED",
    paymentStatus: "NOT_REQUIRED",
    refundStatus: "NOT_REQUIRED",
    reason: "Reduce shipment value",
    requestedChanges: { parcelList: [] },
    previousSnapshot: { snapshot: "before" },
    fundingPreview: { deltaAmountMinor: -5_000 }
  });

  nextRefundPending = true;
  const prepared = await prepareAmendmentRefund({
    amendmentId: amendment._id as mongoose.Types.ObjectId,
    amountMinor: 5_000,
    reason: "Amendment reduction",
    performedBy: staffId
  });
  assert.equal(prepared.refundStatus, "REFUND_PENDING");

  const session = await mongoose.startSession();
  try {
    await assert.rejects(
      applyAmendmentPaymentMovement({
        amendmentId: amendment._id as mongoose.Types.ObjectId,
        adjustment: zeroAdjustment(-5_000, f.amountMinor),
        createdBy: staffId,
        session
      }),
      /still processing/i
    );

    await ShipmentDirectPayment.updateOne(
      { _id: payment._id },
      { $set: { status: "REFUNDED", razorpayRefundedAt: new Date() } }
    );
    const reconciled = await ShipmentAmendment.findById(amendment._id).orFail();
    reconciled.refundStatus = "REFUNDED";
    reconciled.refundCompletedAt = new Date();
    await reconciled.save();

    const movement = await applyAmendmentPaymentMovement({
      amendmentId: amendment._id as mongoose.Types.ObjectId,
      adjustment: zeroAdjustment(-5_000, f.amountMinor),
      createdBy: staffId,
      session
    });
    assert.equal(movement.refundStatus, "REFUNDED");
  } finally {
    await session.endSession();
  }
}));

test("manual refund fallback is required when no gateway payment can cover a reduction", () => root(async () => {
  const f = await bookingFixture();
  const amendment = await ShipmentAmendment.create({
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    dpdShipmentId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId,
    branchId,
    requestedBy: staffId,
    actorRole: "admin",
    status: "REQUESTED",
    paymentStatus: "NOT_REQUIRED",
    refundStatus: "NOT_REQUIRED",
    reason: "Cash reduction",
    requestedChanges: { parcelList: [] },
    previousSnapshot: { snapshot: "before" },
    fundingPreview: { deltaAmountMinor: -2_500 }
  });

  await assert.rejects(
    prepareAmendmentRefund({
      amendmentId: amendment._id as mongoose.Types.ObjectId,
      amountMinor: 2_500,
      reason: "Manual refund fallback",
      performedBy: staffId
    }),
    /Record a manual refund before approval/i
  );

  const session = await mongoose.startSession();
  try {
    const recorded = await recordManualAmendmentRefund({
      amendmentId: amendment._id as mongoose.Types.ObjectId,
      reference: "CASH-REFUND-001",
      note: "Paid at counter",
      createdBy: staffId,
      session
    });
    assert.equal(recorded.refundStatus, "CASH_REFUND_RECORDED");
    const movement = await applyAmendmentPaymentMovement({
      amendmentId: amendment._id as mongoose.Types.ObjectId,
      adjustment: zeroAdjustment(-2_500, f.amountMinor),
      createdBy: staffId,
      session
    });
    assert.equal(movement.refundStatus, "CASH_REFUND_RECORDED");
  } finally {
    await session.endSession();
  }
}));

test("a cancellation refunds the original direct payment and never credits a wallet", () => root(async () => {
  const f = await bookingFixture();
  const payment = await capturedDirectPayment(f);
  await bookDirect(f, payment);

  const cancellation = await ShipmentCancellation.create({
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    dpdShipmentId: new mongoose.Types.ObjectId(),
    shipmentInvoiceId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId,
    branchId,
    requestedBy: staffId,
    requesterType: "ADMIN",
    requesterRole: "operations",
    reason: "Customer cancelled the shipment",
    shipmentStatusAtRequest: "BOOKED",
    originalAmountMinor: f.amountMinor,
    requestedFeeBaseMinor: f.amountMinor - 5_000,
    refundableAmountMinor: 5_000,
    taxTreatment: "NO_GST"
  });

  const result = await ensureCancellationGatewayRefund({
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    cancellationId: cancellation._id as mongoose.Types.ObjectId,
    amountMinor: 5_000
  });
  assert.equal(result, "COMPLETED");
  const updated = await ShipmentDirectPayment.findById(payment._id).orFail();
  assert.equal(updated.status, "REFUNDED");
  assert.equal(updated.razorpayRefundAmountMinor, 5_000);
  assert.equal(cancellation.paymentRefundStatus, "NOT_REQUIRED");
}));

test("legacy wallet cancellations require a manual refund before the invoice is voided", () => root(async () => {
  const f = await bookingFixture();
  const payment = await capturedDirectPayment(f);
  await bookDirect(f, payment);
  await ShipmentFunding.updateOne(
    { shipmentDraftId: f.draft._id, status: "COMPLETED" },
    { $set: { source: "BUSINESS_WALLET", sourceReferenceId: null } }
  );
  await ShipmentEvent.create({
    tenantId: rootId,
    shipmentDraftId: f.draft._id,
    status: "SHIPMENT_BOOKED",
    createdBy: staffId,
    eventAt: new Date()
  });

  const preview = await getShipmentCancellationPreview(f.draft._id as mongoose.Types.ObjectId, 0);
  assert.ok(preview.refundableAmountMinor > 0);
  assert.equal(preview.manualRefundSource, true);
  assert.equal(preview.manualRefundRequired, true);

  const directCancellation = {
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    requestedBy: staffId,
    requesterRole: "admin" as const,
    reason: "Cancel legacy wallet shipment",
    feeBaseMinor: 0,
    feeReason: "",
    carrierReference: ""
  };
  await assert.rejects(
    cancelShipmentDirectly(directCancellation),
    /Record the offline refund payout before completing this cancellation/i
  );
  assert.equal(await ShipmentCancellation.countDocuments({ shipmentDraftId: f.draft._id, status: "REQUESTED" }), 0);

  const result = await cancelShipmentDirectly({
    ...directCancellation,
    refundPayout: { method: "UPI", reference: "UPI-LEGACY-WALLET-001", note: "Paid to customer by UPI" }
  });
  assert.equal(result.completed, false);
  assert.equal(result.cancellation.status, "AWAITING_REFUND_VERIFICATION");
  assert.equal(result.cancellation.paymentRefundStatus, "PENDING_VERIFICATION");
  assert.equal(result.cancellation.paymentRefundAmountMinor, preview.refundableAmountMinor);
  assert.equal(result.cancellation.paymentRefundReference, "UPI-LEGACY-WALLET-001");

  const audit = await AuditLog.collection.findOne({
    action: "SHIPMENT_REFUND_PAYOUT_RECORDED",
    "metadata.cancellationId": result.cancellation._id
  });
  assert.equal(audit?.metadata?.method, "UPI");
  assert.equal(audit?.metadata?.amountMinor, preview.refundableAmountMinor);
}));

test("client ledger access is scoped to the account and rejects missing authorization", () => root(async () => {
  const f = await bookingFixture();
  const payment = await capturedDirectPayment(f);
  await bookDirect(f, payment);
  const clientId = new mongoose.Types.ObjectId();

  const denied = responseRecorder();
  const { getClientAccountLedger } = await import("../controllers/prepaid.controller.js");
  await getClientAccountLedger({ user: { _id: clientId }, query: { businessAccountId: String(f.businessAccountId) } } as unknown as Request, denied.response);
  assert.equal(denied.status(), 404);

  await BusinessAccountMember.collection.insertOne({ user: clientId, businessAccount: f.businessAccountId, role: "account_owner", status: "active", tenantId: rootId } as never);
  const allowed = responseRecorder();
  await getClientAccountLedger({ user: { _id: clientId }, query: { businessAccountId: String(f.businessAccountId) } } as unknown as Request, allowed.response);
  assert.equal(allowed.status(), 200);
  assert.equal(allowed.body()?.transactions[0]?.transactionType, "RAZORPAY_BOOKING_PAYMENT");
  assert.equal(allowed.body()?.transactions.some((row: { paymentSource: string }) => row.paymentSource === "WALLET"), false);
}));

// These cases share the isolated booking fixtures and prohibit live carrier/payment calls.
async function walletCase(work: () => Promise<void>) {
  assert.equal(connected, false, "Wallet tests require the isolated local runner.");
  const prior = [env.WALLET_TOPUPS_ENABLED, env.WALLET_SPENDING_ENABLED, env.WALLET_REFERENCE_REGISTRY_READY];
  env.WALLET_TOPUPS_ENABLED = env.WALLET_SPENDING_ENABLED = env.WALLET_REFERENCE_REGISTRY_READY = true;
  try { await root(work); } finally {
    [env.WALLET_TOPUPS_ENABLED, env.WALLET_SPENDING_ENABLED, env.WALLET_REFERENCE_REGISTRY_READY] = prior as [boolean, boolean, boolean];
  }
}
async function walletTransaction<T>(work: (session: mongoose.ClientSession) => Promise<T>) {
  const session = await mongoose.startSession();
  try { return await session.withTransaction(() => work(session)); } finally { await session.endSession(); }
}
async function submittedWalletTopUp(f: Awaited<ReturnType<typeof bookingFixture>>, amountMinor = 100_000) {
  const qr = await BranchPaymentQr.findOne({ branchId, slot: "PRIMARY" }) ?? await BranchPaymentQr.create({ branchId, slot: "PRIMARY", payeeName: "Swiftline Test", upiId: "offline@test", isActive: true });
  return submitWalletTopUp({ businessAccountId: f.businessAccountId, branchId, qrAccountId: qr._id as mongoose.Types.ObjectId,
    amountMinor, utr: `UTR${new mongoose.Types.ObjectId()}`, idempotencyKey: crypto.randomUUID(), actor: staffId });
}
async function fundedWallet(f: Awaited<ReturnType<typeof bookingFixture>>, amountMinor = 100_000) {
  const topUp = await submittedWalletTopUp(f, amountMinor);
  await reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" });
  return topUp;
}
function walletHold(f: Awaited<ReturnType<typeof bookingFixture>>, amountMinor: number, session: mongoose.ClientSession, shipmentDraftId = f.draft._id as mongoose.Types.ObjectId) {
  return reserveWallet({ businessAccountId: f.businessAccountId, branchId, shipmentDraftId, amountMinor, actor: staffId, session });
}

async function bookMixedWalletQr(f: Awaited<ReturnType<typeof bookingFixture>>, walletAmountMinor: number) {
  const qrAmountMinor = f.amountMinor - walletAmountMinor;
  const payment = await createShipmentQrPaymentSubmission({
    audience: "CLIENT",
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    branchId,
    businessAccountId: f.businessAccountId,
    amountMinor: qrAmountMinor,
    amountPaidMinor: qrAmountMinor,
    walletAmountMinor,
    shipmentTotalMinor: f.amountMinor,
    pricingHash: f.pricingHash,
    pricingRevision: f.draft.__v ?? 0,
    utr: `MIX${new mongoose.Types.ObjectId()}`,
    idempotencyKey: crypto.randomUUID(),
    submittedBy: staffId,
  });
  await createLabelForShipmentDraft(String(f.draft._id), staffId, {
    actor: "admin",
    paymentSource: "BUSINESS_WALLET_QR",
    fundingReferenceId: String(payment._id),
    acceptedPricingHash: f.pricingHash,
    skipDpdLabel: true,
  });
  return payment;
}

test("WALLET new submitted funds are provisional and spendable; approval only verifies once", () => walletCase(async () => {
  const f = await bookingFixture(); const topUp = await submittedWalletTopUp(f);
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 100_000);
  assert.equal((await walletSummary(f.businessAccountId)).pendingVerificationMinor, 100_000);
  const reservation = await walletTransaction(session => walletHold(f, 100, session));
  await walletTransaction(session => settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "RELEASE", staffId, session));
  env.WALLET_REFERENCE_REGISTRY_READY = false;
  await assert.rejects(reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" }), /reference protection is ready/);
  env.WALLET_REFERENCE_REGISTRY_READY = true;
  await Promise.all([1, 2].map(() => reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" })));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 100_000);
  assert.equal((await walletSummary(f.businessAccountId)).pendingVerificationMinor, 0);
  assert.equal(await PrepaidTransaction.countDocuments({ businessAccountId: f.businessAccountId, transactionType: "TOP_UP_SUBMITTED" }), 1);
  assert.equal(await PrepaidTransaction.countDocuments({ businessAccountId: f.businessAccountId, transactionType: "TOP_UP_VERIFIED" }), 1);
  await assert.rejects(reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "REJECT", rejectionReason: "wrong" }), /already been reviewed/);
}));

test("WALLET rejection adds nothing, branch and tenant isolation hold, UTR cannot fund another purpose", () => walletCase(async () => {
  const f = await bookingFixture(); const topUp = await submittedWalletTopUp(f);
  await assert.rejects(reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: [String(new mongoose.Types.ObjectId())], decision: "APPROVE" }), /outside your branch/);
  await runWithTenantContext({ tenantId: new mongoose.Types.ObjectId(), kind: "SWIFTLINE" }, async () => assert.equal(await WalletTopUp.findById(topUp._id), null));
  await assert.rejects(walletTransaction(session => claimQrReference(topUp.utr, "SHIPMENT_QR:another", session)), /already been submitted/);
  await reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "REJECT", rejectionReason: "No bank transfer received" });
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
  assert.equal((await walletSummary(f.businessAccountId)).pendingVerificationMinor, 0);
  assert.equal(await WalletRecovery.countDocuments({ businessAccountId: f.businessAccountId, status: { $ne: "RESOLVED" } }), 0);
  assert.equal(await QrPaymentReference.countDocuments({ normalizedReference: topUp.normalizedReference }), 0);
}));

test("WALLET rejected spent top-up stays locked until staff explicitly applies verified wallet funds", () => walletCase(async () => {
  const f = await bookingFixture();
  const walletAmountMinor = Math.max(1, Math.floor(f.amountMinor / 2));
  const topUp = await submittedWalletTopUp(f, walletAmountMinor);
  const payment = await bookMixedWalletQr(f, walletAmountMinor);
  const fundingBeforeReview = await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }).orFail();
  assert.equal(fundingBeforeReview.status, "PENDING_VERIFICATION");
  assert.equal(fundingBeforeReview.walletAmountMinor, walletAmountMinor);
  assert.equal(fundingBeforeReview.qrAmountMinor, payment.amountMinor);

  await reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "REJECT", rejectionReason: "No matching bank transfer" });
  let recovery = await WalletRecovery.findOne({ shipmentDraftId: f.draft._id, sourceType: "WALLET_TOP_UP" }).orFail();
  assert.equal(recovery.amountMinor, walletAmountMinor);
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, true);
  assert.equal((await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }))?.status, "REVIEW_REQUIRED");
  const hold = await ShipmentEvent.findOne({ shipmentDraftId: f.draft._id, status: "ON_HOLD" }).sort({ eventAt: -1 }).orFail();
  assert.equal(hold.holdReason, "payment_issue");
  assert.match(hold.note, /contact Swiftline/i);

  await reviewShipmentQrPayment({ paymentId: payment._id as mongoose.Types.ObjectId, decision: "APPROVE", userId: staffId, allowedBranchIds: null });
  assert.equal((await ShipmentQrPayment.findById(payment._id))?.status, "APPROVED");
  assert.equal((await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }))?.status, "REVIEW_REQUIRED", "verified QR funds must not hide the rejected wallet portion");

  const replacement = await submittedWalletTopUp(f, walletAmountMinor);
  await reviewWalletTopUp({ id: replacement._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" });
  recovery = await WalletRecovery.findById(recovery._id).orFail();
  assert.equal(recovery.status, "OPEN", "top-up approval must not automatically settle a recovery");
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, walletAmountMinor);
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, true);

  const idempotencyKey = crypto.randomUUID();
  const applyRequest = {
    params: { id: String(recovery._id) },
    body: { amountMinor: walletAmountMinor, idempotencyKey, walletConfirmed: true },
    user: { _id: staffId, role: "admin" },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const applied = await walletRoute("/verification/recoveries/:id/apply-wallet", applyRequest);
    assert.equal(applied.status(), 200, JSON.stringify(applied.body()));
  }
  recovery = await WalletRecovery.findById(recovery._id).orFail();
  assert.equal(recovery.status, "RESOLVED");
  assert.equal(await WalletRecoveryPayment.countDocuments({ recoveryId: recovery._id, idempotencyKey: `WALLET_RECOVERY_FUNDS:${idempotencyKey}` }), 1);
  await assert.rejects(applyWalletFundsToRecovery({
    recoveryId: recovery._id as mongoose.Types.ObjectId,
    branchIds: [String(new mongoose.Types.ObjectId())],
    amountMinor: walletAmountMinor,
    idempotencyKey,
    actor: staffId,
  }), /Open payment recovery not found/, "an idempotent replay cannot disclose another branch's payment");
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, false);
  assert.equal((await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }))?.status, "COMPLETED");
  assert.equal((await ShipmentCharge.findOne({ shipmentDraftId: f.draft._id }))?.customerChargeStatus, "COMPLETED");
  const invoice = await mongoose.connection.collection("shipmentinvoices").findOne({ tenantId: rootId, shipmentDraftId: f.draft._id });
  assert.equal(invoice?.paymentStatus, "PAID");
  assert.ok(await ShipmentEvent.exists({ shipmentDraftId: f.draft._id, status: "RELEASED_FROM_HOLD" }));
  assert.ok(await WalletRecoveryPayment.exists({ recoveryId: recovery._id, method: "BUSINESS_WALLET", amountMinor: walletAmountMinor }));
}));

test("WALLET rejecting a provisional share preserves approved wallet funding and holds only its spent share", () => walletCase(async () => {
  const f = await bookingFixture();
  const approvedMinor = Math.floor(f.amountMinor * 0.55);
  const provisionalMinor = f.amountMinor - approvedMinor;
  await fundedWallet(f, approvedMinor);
  const pending = await submittedWalletTopUp(f, provisionalMinor);
  await createLabelForShipmentDraft(String(f.draft._id), staffId, {
    actor: "admin",
    paymentSource: "BUSINESS_WALLET",
    acceptedPricingHash: f.pricingHash,
    skipDpdLabel: true,
  });
  const reservation = await WalletReservation.findOne({ shipmentDraftId: f.draft._id }).orFail();
  assert.equal(reservation.amountMinor, f.amountMinor);
  assert.equal(reservation.provisionalAllocations?.reduce((sum, item) => sum + item.amountMinor, 0), provisionalMinor);

  await reviewWalletTopUp({ id: pending._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "REJECT", rejectionReason: "Transfer not received" });
  const recovery = await WalletRecovery.findOne({ shipmentDraftId: f.draft._id, sourceType: "WALLET_TOP_UP" }).orFail();
  assert.equal(recovery.amountMinor, provisionalMinor, "only the rejected provisional share is recoverable");
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, true);

  const replacement = await submittedWalletTopUp(f, provisionalMinor);
  await reviewWalletTopUp({ id: replacement._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" });
  assert.equal((await WalletRecovery.findById(recovery._id))?.status, "OPEN", "new funds must not be applied automatically");
  const settled = await walletRoute("/verification/recoveries/:id/apply-wallet", {
    params: { id: String(recovery._id) },
    body: { amountMinor: provisionalMinor, idempotencyKey: crypto.randomUUID(), walletConfirmed: true },
    user: { _id: staffId, role: "admin" },
  });
  assert.equal(settled.status(), 200, JSON.stringify(settled.body()));
  assert.equal((await WalletRecovery.findById(recovery._id))?.status, "RESOLVED");
  assert.equal((await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }))?.status, "COMPLETED");
  assert.deepEqual(await walletRefundSplit(f.draft._id as mongoose.Types.ObjectId, f.amountMinor), {
    walletMinor: f.amountMinor,
    externalMinor: 0,
  });
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
}));

test("WALLET mixed QR rejection needs an explicit wallet recovery action and refunds the verified total to wallet", () => walletCase(async () => {
  const f = await bookingFixture();
  const walletAmountMinor = Math.max(1, Math.floor(f.amountMinor / 2));
  const topUp = await submittedWalletTopUp(f, walletAmountMinor);
  const payment = await bookMixedWalletQr(f, walletAmountMinor);
  await reviewShipmentQrPayment({ paymentId: payment._id as mongoose.Types.ObjectId, decision: "REJECT", rejectionReason: "Reference not present in bank statement", userId: staffId, allowedBranchIds: null });
  const recovery = await WalletRecovery.findOne({ shipmentDraftId: f.draft._id, sourceType: "SHIPMENT_QR_PAYMENT" }).orFail();
  assert.equal(recovery.amountMinor, payment.amountMinor);
  assert.equal(await WalletRecovery.countDocuments({ shipmentDraftId: f.draft._id, sourceType: "WALLET_TOP_UP" }), 0);
  assert.equal((await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }))?.status, "REVIEW_REQUIRED");
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, true);
  await reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" });
  assert.equal((await WalletRecovery.findById(recovery._id))?.status, "OPEN", "verifying the already-spent wallet share must not settle the rejected QR share");
  const replacement = await submittedWalletTopUp(f, payment.amountMinor);
  await reviewWalletTopUp({ id: replacement._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" });
  assert.equal((await WalletRecovery.findById(recovery._id))?.status, "OPEN", "approved replacement funds remain in the wallet until staff applies them");
  const applied = await walletRoute("/verification/recoveries/:id/apply-wallet", {
    params: { id: String(recovery._id) },
    body: { amountMinor: payment.amountMinor, idempotencyKey: crypto.randomUUID(), walletConfirmed: true },
    user: { _id: staffId, role: "admin" },
  });
  assert.equal(applied.status(), 200, JSON.stringify(applied.body()));
  assert.equal((await WalletRecovery.findById(recovery._id))?.status, "RESOLVED");
  assert.equal((await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }))?.status, "COMPLETED");
  assert.equal((await ShipmentQrPayment.findById(payment._id))?.status, "REJECTED");
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, false);

  await ShipmentEvent.create({ shipmentDraftId: f.draft._id, status: "SHIPMENT_BOOKED", createdBy: staffId, eventAt: new Date() });
  const preview = await getShipmentCancellationPreview(f.draft._id as mongoose.Types.ObjectId, 0);
  assert.equal(preview.walletRefundableMinor, f.amountMinor);
  assert.equal(preview.manualRefundRequired, false, "wallet-paid recovery must not ask staff to record an external refund");
  const beforeCancel = (await walletSummary(f.businessAccountId)).availableMinor;
  const cancelled = await cancelShipmentDirectly({
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    requestedBy: staffId,
    requesterRole: "admin",
    reason: "Mixed wallet cancellation refund check",
    feeBaseMinor: 0,
    feeReason: "",
    carrierReference: "",
  });
  assert.equal(cancelled.completed, true, cancelled.message);
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, beforeCancel + f.amountMinor);
}));

test("WALLET rejection and a later wallet refund cancel each other without leaving spendable funds", () => walletCase(async () => {
  const f = await bookingFixture();
  const topUp = await submittedWalletTopUp(f, 10_000);
  const reservation = await walletTransaction(session => walletHold(f, 10_000, session));
  await walletTransaction(session => settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
  const refund = { businessAccountId: f.businessAccountId, branchId, shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    amountMinor: 10_000, referenceId: new mongoose.Types.ObjectId(), purpose: "CANCELLATION" as const, actor: staffId };
  await walletTransaction(session => refundWallet({ ...refund, session }));
  assert.equal((await walletSummary(f.businessAccountId)).pendingVerificationMinor, 10_000);
  assert.equal((await WalletTopUp.findById(topUp._id))?.availableMinor, 10_000);
  await reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "REJECT", rejectionReason: "Transfer not received" });
  assert.equal((await walletSummary(f.businessAccountId)).totalMinor, 0);
  assert.equal(await WalletRecovery.countDocuments({ businessAccountId: f.businessAccountId, status: { $ne: "RESOLVED" } }), 0);
}));

test("WALLET refund offsets an existing rejected-top-up recovery instead of adding cash", () => walletCase(async () => {
  const f = await bookingFixture();
  const topUp = await submittedWalletTopUp(f, 10_000);
  const reservation = await walletTransaction(session => walletHold(f, 10_000, session));
  await walletTransaction(session => settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
  await reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "REJECT", rejectionReason: "Transfer not received" });
  const recovery = await WalletRecovery.findOne({ shipmentDraftId: f.draft._id }).orFail();
  const refund = { businessAccountId: f.businessAccountId, branchId, shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    amountMinor: 10_000, referenceId: new mongoose.Types.ObjectId(), purpose: "CANCELLATION" as const, actor: staffId };
  for (let attempt = 0; attempt < 2; attempt++) await walletTransaction(session => refundWallet({ ...refund, session }));
  assert.equal((await WalletRecovery.findById(recovery._id))?.status, "RESOLVED");
  assert.equal((await walletSummary(f.businessAccountId)).totalMinor, 0);
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, false);
  assert.equal(await PrepaidTransaction.countDocuments({ shipmentDraftId: f.draft._id, transactionType: "WALLET_REFUND_APPLIED_TO_RECOVERY" }), 1);
  assert.equal(await WalletRecoveryPayment.countDocuments({ recoveryId: recovery._id, method: "SHIPMENT_REFUND_OFFSET" }), 1);
}));

test("WALLET staff can record audited offline recovery settlement once", () => walletCase(async () => {
  const f = await bookingFixture();
  const topUp = await submittedWalletTopUp(f, 10_000);
  const reservation = await walletTransaction(session => walletHold(f, 10_000, session));
  await walletTransaction(session => settleWalletReservation(reservation._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
  await reviewWalletTopUp({ id: topUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "REJECT", rejectionReason: "Transfer not received" });
  const recovery = await WalletRecovery.findOne({ shipmentDraftId: f.draft._id }).orFail();
  const payment = await recordOfflineRecoveryPayment({ recoveryId: recovery._id as mongoose.Types.ObjectId, branchIds: null, amountMinor: 10_000,
    method: "UPI", reference: "OFFLINE-RECOVERY-12345", actor: staffId });
  assert.equal(payment.amountMinor, 10_000);
  assert.equal((await WalletRecovery.findById(recovery._id))?.status, "RESOLVED");
  assert.equal((await walletSummary(f.businessAccountId)).spendingLocked, false);
  await assert.rejects(recordOfflineRecoveryPayment({ recoveryId: recovery._id as mongoose.Types.ObjectId, branchIds: null, amountMinor: 10_000,
    method: "UPI", reference: "OFFLINE-RECOVERY-12346", actor: staffId }), /amount still due/);
}));

test("WALLET old approval-first requests remain unspendable until staff approval", () => walletCase(async () => {
  const f = await bookingFixture();
  const qr = await BranchPaymentQr.findOne({ branchId, slot: "PRIMARY" }) ?? await BranchPaymentQr.create({ branchId, slot: "PRIMARY", payeeName: "Swiftline Test", upiId: "offline@test", isActive: true });
  const legacyUtr = `OLD${new mongoose.Types.ObjectId()}`;
  const [legacy] = await WalletTopUp.create([{
    businessAccountId: f.businessAccountId, branchId, qrAccountId: qr._id, amountMinor: 10_000,
    utr: legacyUtr, normalizedReference: normalizeQrPaymentReference(legacyUtr),
    payeeSnapshot: { payeeName: "Swiftline Test", upiId: "offline@test", slot: "PRIMARY", version: 1 },
    status: "SUBMITTED", walletPolicyVersion: 0, availableMinor: 0, reservedMinor: 0, spentMinor: 0, recoveredMinor: 0,
    idempotencyKey: crypto.randomUUID(), submittedBy: staffId,
  }]);
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
  await reviewWalletTopUp({ id: legacy!._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" });
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 10_000);
}));

test("WALLET concurrent spending cannot overdraw; release and completion are idempotent", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, 10_000);
  const results = await Promise.allSettled([1, 2].map(() => walletTransaction(session => walletHold(f, 7_000, session, new mongoose.Types.ObjectId()))));
  assert.equal(results.filter(row => row.status === "fulfilled").length, 1);
  const held = await WalletReservation.findOne({ businessAccountId: f.businessAccountId, status: "HELD" }).orFail();
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 3_000);
  for (let i=0;i<2;i++) await walletTransaction(session => settleWalletReservation(held._id as mongoose.Types.ObjectId, "RELEASE", staffId, session));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 10_000);
  const hold = await walletTransaction(session => walletHold(f, 4_000, session));
  for (let i=0;i<2;i++) await walletTransaction(session => settleWalletReservation(hold._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 6_000);
  await assert.rejects(walletTransaction(session => settleWalletReservation(hold._id as mongoose.Types.ObjectId, "RELEASE", staffId, session)), /no longer held/);
}));

test("WALLET transaction failure rolls back holds and historical funds require review", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f);
  await assert.rejects(walletTransaction(async session => { await walletHold(f, 5_000, session); throw new Error("rollback test"); }), /rollback test/);
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 100_000);
  assert.equal(await WalletReservation.countDocuments({ businessAccountId: f.businessAccountId }), 0);
  const historical = await bookingFixture(); await PrepaidAccount.create({ businessAccountId: historical.businessAccountId, cashBalanceMinor: 50_000 });
  assert.equal((await walletSummary(historical.businessAccountId)).openingReviewRequired, true);
  assert.equal((await walletSummary(historical.businessAccountId)).openingBalanceMinor, 50_000);
  await assert.rejects(walletTransaction(session => walletHold(historical, 100, session)), /opening balance review/);
}));

test("WALLET no-carrier booking completes funding and debits once on retry", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, f.amountMinor * 3);
  for (let i=0;i<2;i++) await createLabelForShipmentDraft(String(f.draft._id), staffId, { actor: "admin", paymentSource: "BUSINESS_WALLET", acceptedPricingHash: f.pricingHash, skipDpdLabel: true });
  const funding = await ShipmentFunding.findOne({ shipmentDraftId: f.draft._id }).orFail();
  assert.equal(funding.status, "COMPLETED"); assert.equal(funding.walletPolicyVersion, 1);
  const invoice = await mongoose.connection.collection("shipmentinvoices").findOne({ tenantId: rootId, shipmentDraftId: f.draft._id });
  assert.equal(invoice?.paymentStatus, "PAID");
  const ledger = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId, walletOnly: true });
  assert.ok(ledger.transactions.some(row => row.transactionType === "SHIPMENT_PAYMENT_COMPLETED" && row.documents?.some(document => document.kind === "INVOICE")));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, f.amountMinor * 2);
}));

test("WALLET refunds cap contributions, mixed payments split and ledger includes documents", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, 10_000);
  const hold = await walletTransaction(session => walletHold(f, 4_000, session));
  await walletTransaction(session => settleWalletReservation(hold._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
  assert.deepEqual(await walletRefundSplit(f.draft._id as mongoose.Types.ObjectId, 7_000), { walletMinor: 4_000, externalMinor: 3_000 });
  const refund = { businessAccountId: f.businessAccountId, branchId, shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    amountMinor: 3_000, referenceId: new mongoose.Types.ObjectId(), purpose: "AMENDMENT" as const, actor: staffId };
  for (let i=0;i<2;i++) await walletTransaction(session => refundWallet({ ...refund, session }));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 9_000);
  assert.deepEqual(await walletRefundSplit(f.draft._id as mongoose.Types.ObjectId, 7_000), { walletMinor: 1_000, externalMinor: 6_000 });
  await assert.rejects(walletTransaction(session => refundWallet({ ...refund, referenceId: new mongoose.Types.ObjectId(), amountMinor: 1_001, session })), /exceeds/);
  const ledger = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId, walletOnly: true });
  assert.ok(ledger.transactions.length >= 4); assert.ok(ledger.transactions.every(row => row.paymentSource === "BUSINESS_WALLET"));
  assert.ok(ledger.transactions.some(row => row.documents?.some(doc => doc.kind === "WALLET_TOP_UP")));
}));

test("WALLET pending funding cannot unlock labels and definite booking failure releases funds", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, f.amountMinor * 2);
  const funding = await secureWalletShipmentFunding(f);
  assert.equal(funding.status, "SECURED");
  assert.equal(await isShipmentFundingRecordCompleted(f.draft._id as mongoose.Types.ObjectId), false);
  await releaseShipmentFunding({ shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, createdBy: staffId, reason: "Known booking failure" });
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, f.amountMinor * 2);
}));

test("WALLET amendment hold settles only after approval; reduction credits only the difference", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, f.amountMinor * 3);
  await createLabelForShipmentDraft(String(f.draft._id), staffId, { actor: "admin", paymentSource: "BUSINESS_WALLET", acceptedPricingHash: f.pricingHash, skipDpdLabel: true });
  const shipment = await DpdShipment.findOne({ shipmentDraftId: f.draft._id }).orFail();
  const amendment = await ShipmentAmendment.create({ shipmentDraftId: f.draft._id, dpdShipmentId: shipment._id,
    businessAccountId: f.businessAccountId, branchId, requestedBy: staffId, actorRole: "client",
    status: "AWAITING_PAYMENT", paymentStatus: "AWAITING_PAYMENT", paymentAmountMinor: 5_000, reason: "Increase weight", previousSnapshot: { status: "READY_FOR_DPD" }, requestedChanges: { parcelCount: 1 } });
  await assert.rejects(walletTransaction(session => applyAmendmentPaymentMovement({ amendmentId: amendment._id as mongoose.Types.ObjectId,
    adjustment: zeroAdjustment(5_000, f.amountMinor), createdBy: staffId, session })), /verified amendment payment/);
  for (let attempt = 0; attempt < 2; attempt++) {
    const secured = await walletRoute("/amendments/:id/secure", { params: { id: String(amendment._id) }, user: { _id: staffId, role: "admin" } });
    assert.equal(secured.status(), 200, JSON.stringify(secured.body()));
  }
  const hold = await WalletReservation.findOne({ amendmentId: amendment._id }).orFail();
  await walletTransaction(session => applyAmendmentPaymentMovement({ amendmentId: amendment._id as mongoose.Types.ObjectId,
    adjustment: zeroAdjustment(5_000, f.amountMinor), createdBy: staffId, session }));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, f.amountMinor * 2 - 5_000);
  assert.equal((await WalletReservation.findById(hold._id))?.status, "COMPLETED");
  await ShipmentAmendment.updateOne({ _id: amendment._id }, { $set: { status: "APPROVED", paymentStatus: "COMPLETED" } });
  const reduction = await ShipmentAmendment.create({ shipmentDraftId: f.draft._id, dpdShipmentId: shipment._id,
    businessAccountId: f.businessAccountId, branchId, requestedBy: staffId, actorRole: "client", reason: "Reduce weight", previousSnapshot: { status: "READY_FOR_DPD" }, requestedChanges: { parcelCount: 1 } });
  for (let i=0;i<2;i++) await walletTransaction(session => applyAmendmentPaymentMovement({ amendmentId: reduction._id as mongoose.Types.ObjectId,
    adjustment: zeroAdjustment(-2_000, f.amountMinor + 5_000), createdBy: staffId, session }));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, f.amountMinor * 2 - 3_000);
}));

test("WALLET cancellation returns refundable amount once without an external payout", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, f.amountMinor * 2);
  await createLabelForShipmentDraft(String(f.draft._id), staffId, { actor: "admin", paymentSource: "BUSINESS_WALLET", acceptedPricingHash: f.pricingHash, skipDpdLabel: true });
  await ShipmentEvent.create({ shipmentDraftId: f.draft._id, status: "SHIPMENT_BOOKED", createdBy: staffId, eventAt: new Date() });
  const preview = await getShipmentCancellationPreview(f.draft._id as mongoose.Types.ObjectId, 0);
  assert.equal(preview.manualRefundRequired, false);
  const request = { shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, requestedBy: staffId, requesterRole: "admin" as const,
    reason: "Wallet cancellation test", feeBaseMinor: 0, feeReason: "", carrierReference: "" };
  for (let i=0;i<2;i++) {
    const result = await cancelShipmentDirectly(request);
    assert.equal(result.completed, true); assert.equal(result.cancellation.paymentRefundStatus, "CREDITED_TO_WALLET");
  }
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, f.amountMinor * 2);
}));

/** Invoke the real route middleware without opening a listening socket. */
async function walletRoute(path: string, request: Record<string, unknown>) {
  const layer = walletRouter.stack.find((entry: any) => entry.route?.path === path);
  assert.ok(layer?.route);
  const recorded = responseRecorder();
  async function next(index = 0): Promise<void> {
    const step = layer!.route!.stack[index];
    if (step) await step.handle(request as unknown as Request, recorded.response, () => next(index + 1));
  }
  await next();
  return recorded;
}

test("WALLET account readiness explains historical review without activating or changing funds", () => walletCase(async () => {
  const f = await bookingFixture();
  const wallet = await PrepaidAccount.create({ businessAccountId: f.businessAccountId, cashBalanceMinor: 437_400 });
  const before = wallet.toObject();
  const request = { params: { businessAccountId: String(f.businessAccountId) }, query: {}, user: { _id: staffId, role: "admin" } };
  const response = await walletRoute("/accounts/:businessAccountId", request);
  assert.equal(response.status(), 200);
  const result = response.body() as any;
  assert.equal(result.wallet.topUpsEnabled, false);
  assert.equal(result.wallet.openingBalanceMinor, 437_400);
  assert.match(result.wallet.topUpUnavailableReason, /Historical wallet activity/);
  assert.deepEqual((await PrepaidAccount.findById(wallet._id).orFail()).toObject(), before);
  assert.equal(await WalletTopUp.countDocuments({ businessAccountId: f.businessAccountId }), 0);
}));

test("WALLET account readiness distinguishes paused top-ups from missing branch QR", () => walletCase(async () => {
  const f = await bookingFixture();
  // Isolate the QR lookup from the shared branch used by funded-wallet cases.
  await BusinessAccount.updateOne({ _id: f.businessAccountId }, { $set: { assignedBranch: new mongoose.Types.ObjectId() } });
  const request = { params: { businessAccountId: String(f.businessAccountId) }, query: {}, user: { _id: staffId, role: "admin" } };
  env.WALLET_TOPUPS_ENABLED = false;
  const paused = await walletRoute("/accounts/:businessAccountId", request);
  assert.match((paused.body() as any).wallet.topUpUnavailableReason, /not been enabled/);
  env.WALLET_TOPUPS_ENABLED = true;
  const result = await walletRoute("/accounts/:businessAccountId", request);
  assert.equal(result.status(), 200);
  assert.equal((result.body() as any).wallet.topUpsEnabled, false);
  assert.match((result.body() as any).wallet.topUpUnavailableReason, /No active payment QR/);
}));

test("WALLET route permissions block anonymous, other clients, finance approval and wrong branches", () => walletCase(async () => {
  const f = await bookingFixture();
  const params = { businessAccountId: String(f.businessAccountId) };
  assert.equal((await walletRoute("/accounts/:businessAccountId", { params })).status(), 401);
  assert.equal((await walletRoute("/accounts/:businessAccountId", { params, user: { _id: new mongoose.Types.ObjectId(), role: "client" } })).status(), 404);
  assert.equal((await walletRoute("/accounts/:businessAccountId", { params, user: { _id: staffId, role: "operations", assignedBranches: [] } })).status(), 404);
  assert.equal((await walletRoute("/verification/:id/review", { params: { id: String(new mongoose.Types.ObjectId()) }, user: { _id: staffId, role: "finance" } })).status(), 403);
  const topUp = await submittedWalletTopUp(f);
  assert.equal((await walletRoute("/verification/:id/review", { params: { id: String(topUp._id) }, user: { _id: staffId, role: "admin" }, body: { decision: "APPROVE" } })).status(), 400);
  const queue = await walletRoute("/verification", { query: { status: "SUBMITTED", page: "1" }, user: { _id: staffId, role: "operations", assignedBranches: [String(branchId)] } });
  assert.equal(queue.status(), 200);
  const expectedCounts = Object.fromEntries(await Promise.all((["SUBMITTED", "APPROVED", "REJECTED"] as const).map(async status => [status, await WalletTopUp.countDocuments({ status, branchId })])));
  assert.deepEqual((queue.body() as any).counts, expectedCounts);
  assert.equal((queue.body() as any).total, expectedCounts.SUBMITTED);
  const hiddenQueue = await walletRoute("/verification", { query: { status: "SUBMITTED" }, user: { _id: staffId, role: "operations", assignedBranches: [String(new mongoose.Types.ObjectId())] } });
  assert.equal(hiddenQueue.status(), 200);
  assert.deepEqual((hiddenQueue.body() as any).counts, { SUBMITTED: 0, APPROVED: 0, REJECTED: 0 });
}));

test("WALLET declaration saves preserve confirmed addresses; postal edits require new validation", () => walletCase(async () => {
  const f = await bookingFixture();
  // Use the actual JSON fields a browser sends, not a spread of a subdocument.
  const address = f.draft.toObject().consigneeEnteredAddress;
  assert.ok(address.addressLine1 && address.postcode);
  await ShipmentDraft.updateOne({ _id: f.draft._id }, { $set: {
    consigneeValidatedAddress: address,
    addressValidationResult: { manualConfirmation: { confirmed: true, confirmedBy: String(staffId) } },
  } });
  const save = async (body: unknown) => {
    const recorded = responseRecorder();
    await updateShipmentDraft({ params: { id: String(f.draft._id) }, body,
      user: { _id: staffId, role: "admin" } } as unknown as Request, recorded.response);
    assert.equal(recorded.status(), 200, JSON.stringify(recorded.body()));
    return ShipmentDraft.findById(f.draft._id).orFail();
  };
  const unchanged = await save({ consigneeEnteredAddress: { ...address }, shipperDeclarationAccepted: true });
  assert.equal(unchanged.addressValidationStatus, "VALIDATED");
  assert.ok(unchanged.consigneeValidatedAddress);
  assert.deepEqual(unchanged.addressValidationResult.manualConfirmation, { confirmed: true, confirmedBy: String(staffId) });
  const contact = await save({ consigneeEnteredAddress: { email: "updated@example.test" } });
  assert.equal(contact.addressValidationStatus, "VALIDATED");
  assert.equal(contact.consigneeEnteredAddress.addressLine1, address.addressLine1.toUpperCase());
  assert.equal(contact.consigneeEnteredAddress.mobileNumber, address.mobileNumber);
  const changed = await save({ consigneeEnteredAddress: { addressLine1: "2 New Street" } });
  assert.equal(changed.addressValidationStatus, "NOT_VALIDATED");
  assert.equal(changed.consigneeValidatedAddress, null);
  const cannotConfirm = responseRecorder();
  await confirmValidatedAddress({ body: { shipmentDraftId: String(f.draft._id), decision: "KEEP_ENTERED" },
    user: { _id: staffId, role: "admin" } } as unknown as Request, cannotConfirm.response);
  assert.equal(cannotConfirm.status(), 409, "a genuine postal edit must still require validation");
}));

test("WALLET address validation and manual confirmation preserve contacts through realistic draft saves", () => walletCase(async () => {
  const f = await bookingFixture();
  const address = f.draft.toObject().consigneeEnteredAddress;
  const request = (body: unknown) => ({ params: { id: String(f.draft._id) }, body, user: { _id: staffId, role: "admin" } }) as unknown as Request;
  const validation = responseRecorder();
  await validateAddress(request({ shipmentDraftId: String(f.draft._id), address }), validation.response);
  assert.equal(validation.status(), 200, JSON.stringify(validation.body()));
  let stored = await ShipmentDraft.findById(f.draft._id).orFail();
  assert.equal(stored.consigneeEnteredAddress.contactName, address.contactName?.toUpperCase());
  assert.equal(stored.consigneeValidatedAddress?.mobileNumber, address.mobileNumber);
  assert.equal(stored.consigneeValidatedAddress?.stateCode, address.stateCode);

  // A provider result awaiting the user's decision must survive the full PATCH
  // performed when the confirmation button flushes pending form changes.
  await ShipmentDraft.updateOne({ _id: f.draft._id }, { $set: { addressValidationStatus: "INCOMPLETE", consigneeValidatedAddress: null } });
  const saved = responseRecorder();
  await updateShipmentDraft(request({ consigneeEnteredAddress: address, shipperDeclarationAccepted: true }), saved.response);
  assert.equal(saved.status(), 200);
  assert.equal((await ShipmentDraft.findById(f.draft._id))?.addressValidationStatus, "INCOMPLETE");
  const confirmed = responseRecorder();
  await confirmValidatedAddress(request({ shipmentDraftId: String(f.draft._id), decision: "KEEP_ENTERED" }), confirmed.response);
  assert.equal(confirmed.status(), 200, JSON.stringify(confirmed.body()));
  stored = await ShipmentDraft.findById(f.draft._id).orFail();
  assert.equal(stored.addressValidationStatus, "VALIDATED");
  assert.equal(stored.consigneeValidatedAddress?.email, address.email);
  assert.equal(stored.consigneeValidatedAddress?.countryCode, "US");
  assert.equal((stored.addressValidationResult.manualConfirmation as { confirmed: boolean }).confirmed, true);

  const declarationSave = responseRecorder();
  await updateShipmentDraft(request({ consigneeEnteredAddress: address, shipperDeclarationAccepted: true }), declarationSave.response);
  assert.equal(declarationSave.status(), 200);
  assert.equal((await ShipmentDraft.findById(f.draft._id))?.addressValidationStatus, "VALIDATED");
  const auditRows = await AuditLog.find({ entityId: f.draft._id, action: "SHIPMENT_DRAFT_UPDATED" }).lean();
  for (const row of auditRows) {
    const fields = row.metadata?.changedFields as Array<{ fieldName: string; originalValue: unknown; newValue: unknown }> | undefined;
    for (const field of fields ?? []) if (field.fieldName.startsWith("consigneeEnteredAddress.")) {
      assert.equal(String(field.originalValue ?? "").toUpperCase(), String(field.newValue ?? "").toUpperCase(), "an unchanged field must retain its real previous value in the audit");
    }
  }
}));

test("WALLET rejecting a secured amendment releases the hold through the real controller", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f);
  const amendment = await ShipmentAmendment.create({ shipmentDraftId: f.draft._id, dpdShipmentId: new mongoose.Types.ObjectId(),
    businessAccountId: f.businessAccountId, branchId, requestedBy: staffId, actorRole: "client", reason: "Weight correction",
    previousSnapshot: { status: "READY_FOR_DPD" }, requestedChanges: { parcelCount: 1 }, paymentAmountMinor: 5_000 });
  const hold = await walletTransaction(session => reserveWallet({ businessAccountId: f.businessAccountId, branchId,
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, amendmentId: amendment._id as mongoose.Types.ObjectId, amountMinor: 5_000, actor: staffId, session }));
  await ShipmentAmendment.updateOne({ _id: amendment._id }, { $set: { status: "PAYMENT_SECURED", paymentStatus: "SECURED", paymentSource: "BUSINESS_WALLET", paymentReferenceId: hold._id } });
  const recorded = responseRecorder();
  await rejectShipmentAmendment({ params: { id: String(amendment._id) }, body: { note: "Reject correction" }, user: { _id: staffId, role: "admin" } } as unknown as Request, recorded.response);
  assert.equal(recorded.status(), 200, JSON.stringify(recorded.body()));
  assert.equal((await WalletReservation.findById(hold._id))?.status, "RELEASED");
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 100_000);
}));

test("WALLET additive preparation is idempotent and refuses conflicting bank reference owners", () => walletCase(async () => {
  const f = await bookingFixture(); const topUp = await fundedWallet(f);
  const before = (await walletSummary(f.businessAccountId)).availableMinor;
  assert.deepEqual((await inspectWalletPreparation()).conflicts, []);
  await applyWalletPreparation(); await applyWalletPreparation();
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, before);
  const duplicateId = new mongoose.Types.ObjectId();
  await WalletTopUp.collection.insertOne({ ...topUp.toObject(), _id: duplicateId, idempotencyKey: crypto.randomUUID() });
  assert.ok((await inspectWalletPreparation()).conflicts.length > 0);
  await assert.rejects(applyWalletPreparation(), /Resolve the preparation conflicts/);
  await WalletTopUp.collection.deleteOne({ _id: duplicateId });
}));

test("WALLET shipment QR service cannot reuse a wallet UTR and request keys reject changed contents", () => walletCase(async () => {
  const f = await bookingFixture(); const topUp = await submittedWalletTopUp(f);
  const same = { businessAccountId: f.businessAccountId, branchId, qrAccountId: topUp.qrAccountId,
    amountMinor: topUp.amountMinor, utr: topUp.utr, actor: staffId, idempotencyKey: topUp.idempotencyKey };
  const retry = await submitWalletTopUp(same);
  assert.equal(String(retry._id), String(topUp._id));
  await assert.rejects(submitWalletTopUp({ ...same, amountMinor: same.amountMinor + 100 }), /already used/);
  await assert.rejects(createShipmentQrPaymentSubmission({ audience: "CLIENT", shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
    businessAccountId: f.businessAccountId, branchId, amountMinor: f.amountMinor, amountPaidMinor: f.amountMinor,
    pricingHash: f.pricingHash, utr: topUp.utr, idempotencyKey: crypto.randomUUID(), submittedBy: staffId }), /already been submitted/);
  assert.equal(await ShipmentQrPayment.countDocuments({ shipmentDraftId: f.draft._id }), 0);
}));

test("WALLET pausing new activity preserves completion, release and refunds of existing holds", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, 10_000);
  const hold = await walletTransaction(session => walletHold(f, 4_000, session));
  env.WALLET_SPENDING_ENABLED = false;
  await assert.rejects(walletTransaction(session => walletHold(f, 100, session, new mongoose.Types.ObjectId())), /not available/);
  await walletTransaction(session => settleWalletReservation(hold._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
  await walletTransaction(session => refundWallet({ businessAccountId: f.businessAccountId, branchId,
    shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, amountMinor: 4_000, referenceId: new mongoose.Types.ObjectId(),
    purpose: "CANCELLATION", actor: staffId, session }));
  assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 10_000);
}));

test("WALLET missing shared UTR unique index fails closed even when readiness is configured", () => walletCase(async () => {
  const f = await bookingFixture();
  await QrPaymentReference.collection.dropIndex("tenant_bank_reference_once");
  try {
    await assert.rejects(submittedWalletTopUp(f), /verification is temporarily unavailable/);
    assert.equal(await WalletTopUp.countDocuments({ businessAccountId: f.businessAccountId }), 0);
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
  } finally { await QrPaymentReference.createIndexes(); }
}));

/** The migration has its own isolated database tests. Install its exact marker
 * here without resetting unrelated shared workflow fixtures. */
async function withFreshWalletBoundary(f: Awaited<ReturnType<typeof bookingFixture>>, work: () => Promise<void>) {
  const activatedAt = new Date();
  await DpdShipment.collection.updateOne({ shipmentDraftId: f.draft._id, tenantId: rootId }, { $set: { createdAt: new Date(activatedAt.getTime() - 1000) } });
  await WalletReservation.collection.updateMany({ businessAccountId: f.businessAccountId }, { $set: { createdAt: new Date(activatedAt.getTime() - 1000) } });
  const collection = mongoose.connection.collection(walletFreshStartCollection);
  const id = walletFreshStartId(rootId);
  assert.equal(await collection.countDocuments({ _id: id }), 0);
  await collection.insertOne({ _id: id, tenantId: rootId, policyKey: walletFreshStartKey, activatedAt });
  try { await work(); } finally { await collection.deleteOne({ _id: id }); }
}

test("WALLET CUTOVER historical booking payments stay visible without restoring old funds", () => walletCase(async () => {
  const f = await bookingFixture(); const originalTopUp = await fundedWallet(f, f.amountMinor * 2);
  await createLabelForShipmentDraft(String(f.draft._id), staffId, { actor: "admin", paymentSource: "BUSINESS_WALLET", acceptedPricingHash: f.pricingHash, skipDpdLabel: true });
  await withFreshWalletBoundary(f, async () => {
    await PrepaidAccount.updateOne({ businessAccountId: f.businessAccountId }, { $set: { cashBalanceMinor: 0, reservedBalanceMinor: 0, walletPolicyVersion: 1 } });
    const summary = await walletSummary(f.businessAccountId);
    assert.equal(summary.availableMinor, 0); assert.equal(summary.openingReviewRequired, false);
    await assert.rejects(reviewWalletTopUp({ id: originalTopUp._id as mongoose.Types.ObjectId, actor: staffId, branchIds: null, decision: "APPROVE" }), /retired wallet/);
    const params = { businessAccountId: String(f.businessAccountId) };
    const retiredHistory = await walletRoute("/accounts/:businessAccountId", { params, query: {}, user: { _id: staffId, role: "admin" } });
    assert.equal((retiredHistory.body() as any).topUps.length, 0);
    const reconciled = await walletRoute("/accounts/:businessAccountId/reconciliation", { params, user: { _id: staffId, role: "admin" } });
    assert.equal((reconciled.body() as any).reconciliation.matches, true);
    const history = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId });
    assert.ok(history.transactions.some(row => row.transactionType === "HISTORICAL_SHIPMENT_PAYMENT_COMPLETED" && row.documents?.some(document => document.kind === "INVOICE")));
    assert.ok(!history.transactions.some(row => row.transactionType === "TOP_UP_SUCCESS"));
    assert.equal((await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId, walletOnly: true })).pagination.total, 0);
    assert.deepEqual(await walletRefundSplit(f.draft._id as mongoose.Types.ObjectId, 1000), { walletMinor: 0, externalMinor: 1000 });
    await fundedWallet(f, 5000);
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 5000);
    const hold = await walletTransaction(session => reserveWallet({ businessAccountId: f.businessAccountId, branchId,
      shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, amendmentId: new mongoose.Types.ObjectId(), amountMinor: 500, actor: staffId, session }));
    await walletTransaction(session => settleWalletReservation(hold._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
    assert.deepEqual(await walletRefundSplit(f.draft._id as mongoose.Types.ObjectId, 1000), { walletMinor: 500, externalMinor: 500 });
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 4500);
  });
}));

test("WALLET CUTOVER older online bookings refund through verified UPI without a gateway call", () => walletCase(async () => {
  const f = await bookingFixture(); const payment = await capturedDirectPayment(f); await bookDirect(f, payment);
  await ShipmentEvent.create({ shipmentDraftId: f.draft._id, status: "SHIPMENT_BOOKED", createdBy: staffId, eventAt: new Date() });
  const refundsBefore = providerRefunds.size;
  await withFreshWalletBoundary(f, async () => {
    const preview = await getShipmentCancellationPreview(f.draft._id as mongoose.Types.ObjectId, 0);
    assert.equal(preview.manualRefundRequired, true);
    const result = await cancelShipmentDirectly({ shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, requestedBy: staffId, requesterRole: "admin",
      reason: "Historical QR payout test", feeBaseMinor: 0, feeReason: "", carrierReference: "",
      refundPayout: { method: "UPI", reference: "HISTORICAL-UPI-001", note: "Bank transfer recorded for independent verification" } });
    assert.equal(result.completed, false);
    assert.equal(result.cancellation.status, "AWAITING_REFUND_VERIFICATION");
    const payoutId = String(result.cancellation.refundPayoutId);
    for (let attempt = 0; attempt < 2; attempt++) {
      const recorded = responseRecorder();
      await bulkReviewRefundPayouts({ user: { _id: staffId, role: "admin" }, body: { payoutIds: [payoutId], decision: "APPROVE" }, params: {} } as unknown as Request, recorded.response);
      assert.equal(recorded.status(), 200); assert.deepEqual(recorded.body().failed, [], JSON.stringify(recorded.body()));
    }
    const cancellation = await ShipmentCancellation.findById(result.cancellation._id).orFail();
    assert.equal(cancellation.status, "COMPLETED"); assert.equal(cancellation.paymentRefundStatus, "MANUAL_REFUNDED");
    assert.equal((await ShipmentDirectPayment.findById(payment._id))?.status, "ALLOCATED");
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
    const ledger = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId });
    assert.equal(ledger.transactions.filter(row => row.transactionType === "MANUAL_SHIPMENT_REFUND").length, 1);
    assert.equal(providerRefunds.size, refundsBefore);
  });
}));

test("WALLET CUTOVER pending gateway refunds cannot become duplicate manual payouts", () => walletCase(async () => {
  const f = await bookingFixture(); const payment = await capturedDirectPayment(f); await bookDirect(f, payment);
  await ShipmentDirectPayment.updateOne({ _id: payment._id }, { $set: { status: "REFUND_PENDING", razorpayRefundAmountMinor: f.amountMinor, razorpayRefundId: "rf_existing_pending" } });
  await ShipmentEvent.create({ shipmentDraftId: f.draft._id, status: "SHIPMENT_BOOKED", createdBy: staffId, eventAt: new Date() });
  const refundsBefore = providerRefunds.size;
  await withFreshWalletBoundary(f, async () => {
    await assert.rejects(assertHistoricalRefundNotStarted(f.draft._id as mongoose.Types.ObjectId), /earlier online refund/);
    await assert.rejects(cancelShipmentDirectly({ shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, requestedBy: staffId, requesterRole: "admin",
      reason: "Do not duplicate old refund", feeBaseMinor: 0, feeReason: "", carrierReference: "",
      refundPayout: { method: "BANK_TRANSFER", reference: "SHOULD-NOT-BE-RECORDED" } }), /earlier online refund/);
    assert.equal(await mongoose.connection.collection("shipmentrefundpayouts").countDocuments({ shipmentDraftId: f.draft._id }), 0);
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
    assert.equal(providerRefunds.size, refundsBefore);
  });
}));

test("WALLET CUTOVER boundary is tenant-scoped and cannot classify another tenant's booking", () => walletCase(async () => {
  const f = await bookingFixture(); const payment = await capturedDirectPayment(f); await bookDirect(f, payment);
  await withFreshWalletBoundary(f, async () => {
    assert.equal(await isHistoricalWalletBooking(f.draft._id as mongoose.Types.ObjectId), true);
    assert.equal(await runWithTenantContext({ tenantId: new mongoose.Types.ObjectId(), kind: "OPERATOR" }, () => isHistoricalWalletBooking(f.draft._id as mongoose.Types.ObjectId)), false);
    assert.equal(await runWithTenantContext({ tenantId: new mongoose.Types.ObjectId(), kind: "SWIFTLINE" }, () => isHistoricalWalletBooking(f.draft._id as mongoose.Types.ObjectId)), false);
    await mongoose.connection.collection(walletFreshStartCollection).updateOne({ _id: walletFreshStartId(rootId) }, { $set: { tenantId: new mongoose.Types.ObjectId() } });
    await assert.rejects(isHistoricalWalletBooking(f.draft._id as mongoose.Types.ObjectId), /launch boundary/);
  });
}));


test("WALLET CUTOVER verified legacy invoice payments remain refundable without reopening credit", () => walletCase(async () => {
  const f = await bookingFixture(); const payment = await capturedDirectPayment(f); await bookDirect(f, payment);
  await ShipmentEvent.create({ shipmentDraftId: f.draft._id, status: "SHIPMENT_BOOKED", createdBy: staffId, eventAt: new Date() });
  await ShipmentFunding.deleteOne({ shipmentDraftId: f.draft._id });
  await ShipmentDirectPayment.collection.deleteOne({ _id: payment._id });
  await mongoose.connection.collection("shipmentcharges").updateOne({ shipmentDraftId: f.draft._id }, { $set: { paymentSource: "BUSINESS_ACCOUNT" } });
  const invoice = await mongoose.connection.collection("shipmentinvoices").findOne({ shipmentDraftId: f.draft._id });
  assert.ok(invoice);
  await mongoose.connection.collection("creditpayments").insertOne({ tenantId: rootId, businessAccountId: f.businessAccountId, status: "VERIFIED", method: "BANK_TRANSFER",
    amountMinor: f.amountMinor, currency: "INR", externalReference: "LEGACY-VERIFIED-UTR", createdAt: new Date(2020, 0, 1), verifiedAt: new Date(2020, 0, 1),
    allocations: [{ statementId: new mongoose.Types.ObjectId(), invoiceAllocations: [{ sourceType: "SHIPMENT_INVOICE", shipmentInvoiceId: invoice._id, amountMinor: f.amountMinor }] }] });
  await mongoose.connection.collection("businesscreditaccounts").insertOne({ tenantId: rootId, businessAccountId: f.businessAccountId, status: "CLOSED", customerAdvanceBalanceMinor: 0, approvedCreditLimitMinor: 0 });
  await withFreshWalletBoundary(f, async () => {
    const preview = await getShipmentCancellationPreview(f.draft._id as mongoose.Types.ObjectId, 0);
    assert.equal(preview.legacyCreditOnly, false); assert.equal(preview.manualRefundRequired, true);
    const result = await cancelShipmentDirectly({ shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, requestedBy: staffId, requesterRole: "admin",
      reason: "Refund a genuinely paid historical invoice", feeBaseMinor: 0, feeReason: "", carrierReference: "",
      refundPayout: { method: "BANK_TRANSFER", reference: "PAID-LEGACY-REFUND" } });
    const reviewed = responseRecorder();
    await bulkReviewRefundPayouts({ user: { _id: staffId, role: "admin" }, body: { payoutIds: [String(result.cancellation.refundPayoutId)], decision: "APPROVE" }, params: {} } as unknown as Request, reviewed.response);
    assert.deepEqual(reviewed.body().failed, [], JSON.stringify(reviewed.body()));
    assert.equal((await ShipmentCancellation.findById(result.cancellation._id))?.status, "COMPLETED");
    const credit = await mongoose.connection.collection("businesscreditaccounts").findOne({ businessAccountId: f.businessAccountId });
    assert.equal(credit?.status, "CLOSED"); assert.equal(credit?.customerAdvanceBalanceMinor, 0);
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
    const ledger = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId });
    assert.equal(ledger.transactions.filter(row => row.transactionType === "HISTORICAL_SHIPMENT_PAYMENT").length, 1);
    assert.equal(ledger.transactions.filter(row => row.transactionType === "MANUAL_SHIPMENT_REFUND").length, 1);
  });
}));


test("WALLET CUTOVER an existing gateway refund may reconcile but never start again", () => walletCase(async () => {
  const f = await bookingFixture(); const payment = await capturedDirectPayment(f); await bookDirect(f, payment);
  await ShipmentEvent.create({ shipmentDraftId: f.draft._id, status: "SHIPMENT_BOOKED", createdBy: staffId, eventAt: new Date() });
  nextRefundPending = true;
  const pending = await cancelShipmentDirectly({ shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, requestedBy: staffId, requesterRole: "admin",
    reason: "Earlier gateway refund", feeBaseMinor: 0, feeReason: "", carrierReference: "" });
  assert.equal(pending.completed, false);
  const paymentState = await ShipmentDirectPayment.findById(payment._id).orFail();
  assert.equal(paymentState.status, "REFUND_PENDING"); assert.ok(paymentState.razorpayRefundId);
  const refundsBefore = providerRefunds.size;
  await withFreshWalletBoundary(f, async () => {
    await ShipmentDirectPayment.updateOne({ _id: payment._id }, { $set: { razorpayRefundId: "" } });
    await assert.rejects(ensureCancellationGatewayRefund({ shipmentDraftId: f.draft._id as mongoose.Types.ObjectId,
      cancellationId: pending.cancellation._id as mongoose.Types.ObjectId, amountMinor: f.amountMinor }), /no gateway refund reference/);
    assert.equal(providerRefunds.size, refundsBefore);
    await ShipmentDirectPayment.updateOne({ _id: payment._id }, { $set: { razorpayRefundId: paymentState.razorpayRefundId } });
    providerRefunds.get(paymentState.razorpayRefundId)!.status = "processed";
    const completed = await approveShipmentCancellation({ cancellationId: pending.cancellation._id as mongoose.Types.ObjectId,
      reviewedBy: staffId, feeBaseMinor: 0, feeReason: "", carrierConfirmed: true, settlementConfirmed: true, carrierReference: "", reviewNote: "Reconciled existing refund only" });
    assert.equal(completed.status, "COMPLETED"); assert.equal(completed.paymentRefundStatus, "RAZORPAY_REFUNDED");
    assert.equal(providerRefunds.size, refundsBefore);
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
  });
}));


test("WALLET CUTOVER new wallet bookings and cancellations use only post-launch funds", () => walletCase(async () => {
  const historical = await bookingFixture(); const oldPayment = await capturedDirectPayment(historical); await bookDirect(historical, oldPayment);
  await withFreshWalletBoundary(historical, async () => {
    const fresh = await bookingFixture(); await fundedWallet(fresh, fresh.amountMinor * 2);
    await createLabelForShipmentDraft(String(fresh.draft._id), staffId, { actor: "admin", paymentSource: "BUSINESS_WALLET", acceptedPricingHash: fresh.pricingHash, skipDpdLabel: true });
    assert.equal(await isHistoricalWalletBooking(fresh.draft._id as mongoose.Types.ObjectId), false);
    assert.deepEqual(await walletRefundSplit(fresh.draft._id as mongoose.Types.ObjectId, fresh.amountMinor), { walletMinor: fresh.amountMinor, externalMinor: 0 });
    await ShipmentEvent.create({ shipmentDraftId: fresh.draft._id, status: "SHIPMENT_BOOKED", createdBy: staffId, eventAt: new Date() });
    const preview = await getShipmentCancellationPreview(fresh.draft._id as mongoose.Types.ObjectId, 0);
    assert.equal(preview.manualRefundRequired, false);
    const result = await cancelShipmentDirectly({ shipmentDraftId: fresh.draft._id as mongoose.Types.ObjectId, requestedBy: staffId, requesterRole: "admin",
      reason: "Current wallet refund", feeBaseMinor: 0, feeReason: "", carrierReference: "" });
    assert.equal(result.completed, true); assert.equal(result.cancellation.paymentRefundStatus, "CREDITED_TO_WALLET");
    assert.equal((await walletSummary(fresh.businessAccountId)).availableMinor, fresh.amountMinor * 2);
    const history = await listAccountLedger({ tenantId: rootId, businessAccountId: fresh.businessAccountId, walletOnly: true });
    assert.ok(history.transactions.some(row => row.transactionType === "SHIPMENT_CANCELLATION_REFUND"));
  });
}));


test("WALLET CUTOVER a released prelaunch reservation can safely fund a new attempt", () => walletCase(async () => {
  const f = await bookingFixture(); await fundedWallet(f, 10_000);
  const hold = await walletTransaction(session => walletHold(f, 1_000, session));
  await walletTransaction(session => settleWalletReservation(hold._id as mongoose.Types.ObjectId, "RELEASE", staffId, session));
  // Clock skew must not classify prelaunch events as new money.
  await PrepaidTransaction.collection.updateMany({ businessAccountId: f.businessAccountId }, { $set: { createdAt: new Date(2099, 0, 1) } });
  await withFreshWalletBoundary(f, async () => {
    await WalletReservation.collection.updateOne({ _id: hold._id }, { $set: { createdAt: new Date(2020, 0, 1) } });
    await PrepaidAccount.updateOne({ businessAccountId: f.businessAccountId }, { $set: { cashBalanceMinor: 0, reservedBalanceMinor: 0, walletPolicyVersion: 1 } });
    assert.equal((await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId, walletOnly: true })).pagination.total, 0);
    await fundedWallet(f, 5_000);
    const reused = await walletTransaction(session => walletHold(f, 1_000, session));
    assert.equal(String(reused._id), String(hold._id)); assert.equal(reused.attempt, hold.attempt + 1);
    assert.equal(reused.walletLaunchKey, walletFreshStartKey);
    assert.equal(reused.createdAt.getFullYear(), 2020);
    await walletTransaction(session => settleWalletReservation(reused._id as mongoose.Types.ObjectId, "COMPLETE", staffId, session));
    assert.deepEqual(await walletRefundSplit(f.draft._id as mongoose.Types.ObjectId, 1_000), { walletMinor: 1_000, externalMinor: 0 });
    await walletTransaction(session => refundWallet({ businessAccountId: f.businessAccountId, branchId,
      shipmentDraftId: f.draft._id as mongoose.Types.ObjectId, amountMinor: 1_000,
      referenceId: new mongoose.Types.ObjectId(), purpose: "CANCELLATION", actor: staffId, session }));
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 5_000);
    const history = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId, walletOnly: true });
    assert.equal(history.transactions.filter(row => row.transactionType === "TOP_UP_SUBMITTED").length, 1);
    assert.equal(history.transactions.filter(row => row.transactionType === "TOP_UP_VERIFIED").length, 1);
    assert.equal(history.transactions.filter(row => row.transactionType === "SHIPMENT_PAYMENT_COMPLETED").length, 1);
    const response = await walletRoute("/accounts/:businessAccountId/reconciliation", { params: { businessAccountId: String(f.businessAccountId) }, user: { _id: staffId, role: "admin" } });
    assert.equal((response.body() as any).reconciliation.matches, true);
  });
}));


test("WALLET CUTOVER historical amendment reductions require a verified external payout", () => walletCase(async () => {
  const f = await bookingFixture(); const payment = await capturedDirectPayment(f); await bookDirect(f, payment);
  const shipment = await DpdShipment.findOne({ shipmentDraftId: f.draft._id }).orFail();
  const amendment = await ShipmentAmendment.create({ shipmentDraftId: f.draft._id, dpdShipmentId: shipment._id,
    businessAccountId: f.businessAccountId, branchId, requestedBy: staffId, actorRole: "admin", status: "REQUESTED",
    paymentStatus: "NOT_REQUIRED", refundStatus: "NOT_REQUIRED", reason: "Historical weight reduction",
    requestedChanges: { parcelCount: 1 }, previousSnapshot: { status: "READY_FOR_DPD" }, fundingPreview: { deltaAmountMinor: -1000 } });
  const refundsBefore = providerRefunds.size;
  await withFreshWalletBoundary(f, async () => {
    await assert.rejects(prepareAmendmentRefund({ amendmentId: amendment._id as mongoose.Types.ObjectId,
      amountMinor: 1000, reason: "Historical reduction", performedBy: staffId }), /Record the outgoing/);
    await assert.rejects(walletTransaction(session => applyAmendmentPaymentMovement({ amendmentId: amendment._id as mongoose.Types.ObjectId,
      adjustment: zeroAdjustment(-1000, f.amountMinor), createdBy: staffId, session })), /Record the amendment refund/);
    const payout = await recordShipmentRefundPayout({ purpose: "AMENDMENT", amendmentId: amendment._id as mongoose.Types.ObjectId,
      amountMinor: 1000, method: "UPI", reference: "HISTORICAL-AMENDMENT-UPI", recordedBy: staffId, idempotencyKey: crypto.randomUUID() });
    const response = responseRecorder();
    await bulkReviewRefundPayouts({ user: { _id: staffId, role: "admin" }, body: { payoutIds: [String(payout._id)], decision: "APPROVE" }, params: {} } as unknown as Request, response.response);
    assert.deepEqual(response.body().failed, [], JSON.stringify(response.body()));
    for (let attempt = 0; attempt < 2; attempt++) {
      const movement = await walletTransaction(session => applyAmendmentPaymentMovement({ amendmentId: amendment._id as mongoose.Types.ObjectId,
        adjustment: zeroAdjustment(-1000, f.amountMinor), createdBy: staffId, session }));
      assert.equal(movement.refundStatus, "REFUND_VERIFIED");
    }
    assert.equal((await walletSummary(f.businessAccountId)).availableMinor, 0);
    assert.equal(providerRefunds.size, refundsBefore);
    assert.equal((await ShipmentDirectPayment.findById(payment._id))?.status, "ALLOCATED");
    assert.equal(await mongoose.connection.collection("shipmentrefundpayouts").countDocuments({ amendmentId: amendment._id, status: "VERIFIED" }), 1);
    const ledger = await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId });
    assert.equal(ledger.transactions.filter(row => row.transactionType === "MANUAL_SHIPMENT_REFUND").length, 1);
    assert.equal((await listAccountLedger({ tenantId: rootId, businessAccountId: f.businessAccountId, walletOnly: true })).pagination.total, 0);
  });
}));
