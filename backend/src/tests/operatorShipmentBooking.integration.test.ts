import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyOperatorWalletFreshStart } from "../scripts/operatorWalletFreshStart.js";
import { BranchPaymentQr } from "../models/branchPaymentQr.model.js";
import { ShipmentFunding } from "../models/shipmentFunding.model.js";
import { WalletRecovery } from "../models/walletRecovery.model.js";
import { createShipmentQrPaymentSubmission, reviewShipmentQrPayment } from "../services/prepaid/shipmentQrPayments.service.js";
import { submitWalletTopUp, reviewWalletTopUp } from "../services/prepaid/walletTopUp.service.js";
import { walletSummary } from "../services/prepaid/wallet.service.js";
import { applyWalletFundsToRecovery } from "../services/prepaid/walletRecovery.service.js";
import { canAccessShipmentLabel } from "../services/prepaid/shipmentLabelAccessPolicy.service.js";
import { secureWalletAmendmentPayment } from "../controllers/wallet.controller.js";
import { after, before, test } from "node:test";
import { PassThrough } from "node:stream";
import type { Request, Response } from "express";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { createOperatorShipment, updateOperatorShipmentTracking } from "../controllers/operatorShipment.controller.js";
import { approveOperatorShipmentAmendment, createOperatorShipmentAmendment } from "../controllers/operatorShipmentAmendment.controller.js";
import {
  approveOperatorShipmentCancellation,
  requestOperatorShipmentCancellation
} from "../controllers/operatorShipmentCancellation.controller.js";
import { createAdminShipmentManifest } from "../controllers/shipmentManifest.controller.js";
import { getAdminShipmentDetails } from "../controllers/dpdShipment.controller.js";
import { downloadShipmentInvoicePdf, getShipmentInvoice } from "../controllers/shipmentInvoice.controller.js";
import {
  downloadCustomsInvoicePdf,
  downloadCustomsInvoiceWorkbook,
  getCustomsInvoice
} from "../controllers/customsInvoice.controller.js";
import { AuditLog } from "../models/auditLog.model.js";
import { BalanceReservation } from "../models/balanceReservation.model.js";
import { BookingPause } from "../models/bookingPause.model.js";
import { Branch } from "../models/branch.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { BusinessAccountMember } from "../models/businessAccountMember.model.js";
import { BusinessCreditAccount } from "../models/businessCreditAccount.model.js";
import { CreditBillingStatement } from "../models/creditBillingStatement.model.js";
import { CreditLedgerEntry } from "../models/creditLedgerEntry.model.js";
import { CountryRateCard } from "../models/countryRateCard.model.js";
import { CancellationFeeInvoice } from "../models/cancellationFeeInvoice.model.js";
import { DpdShipment } from "../models/dpdShipment.model.js";
import { EmailOutbox } from "../models/emailOutbox.model.js";
import { LabelDocument } from "../models/labelDocument.model.js";
import { OperatorShipmentTrackingCounter } from "../models/operatorShipmentTrackingCounter.model.js";
import { PortalNotification } from "../models/portalNotification.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentCharge } from "../models/shipmentCharge.model.js";
import { ShipmentCancellation } from "../models/shipmentCancellation.model.js";
import { ShipmentCreditNote } from "../models/shipmentCreditNote.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { ShipmentEvent } from "../models/shipmentEvent.model.js";
import { ShipmentInvoice } from "../models/shipmentInvoice.model.js";
import { ShipmentInvoiceCounter } from "../models/shipmentInvoiceCounter.model.js";
import { ShipmentManifest } from "../models/shipmentManifest.model.js";
import { ShipmentProfitability } from "../models/shipmentProfitability.model.js";
import { Tenant } from "../models/tenant.model.js";
import { TenantMembership } from "../models/tenantMembership.model.js";
import { User } from "../models/user.model.js";
import { localStorageDriver } from "../services/storage/localDriver.js";
import { runWithTenantContext } from "../services/tenantScope.service.js";
import { buildPricingHash } from "../services/shipmentCostEstimate.service.js";
import { buildPricingInputFromDraft, calculateShipmentPricingEstimate } from "../services/shipmentPricing.service.js";
import { getStates } from "../services/reference/geography.service.js";

const databasePrefix = "sl_operator_booking_";
const databaseName = `${databasePrefix}${Date.now()}`;
const generatedKeys = new Set<string>();
const realFetch = globalThis.fetch.bind(globalThis);
const carrierCalls: string[] = [];
const previousStorageDriver = env.STORAGE_DRIVER;
let tenant: InstanceType<typeof Tenant> | null = null;

const consignor = {
  companyName: "Delhi Exports Pvt Ltd",
  contactName: "Ravi Sharma",
  email: "ravi@delhiexports.example",
  mobileCountryCode: "+91",
  mobileNumber: "9876543210",
  aadhaarNumber: "234567890124",
  countryCode: "IN",
  countryName: "India",
  postcode: "110001",
  addressLine1: "12 Connaught Place",
  townOrCity: "New Delhi",
  county: "Delhi"
};

function kycDocument(type: "aadhaar" | "pan") {
  return {
    type,
    documentLabel: type === "aadhaar" ? "Aadhaar Card" : "PAN Card",
    originalName: `${type}.pdf`,
    storageKey: `shipments/operator-booking-test/kyc/${type}.pdf`,
    mimeType: "application/pdf",
    size: 1024,
    uploadedAt: new Date()
  };
}

function responseRecorder() {
  let statusCode = 200;
  let body: unknown;
  const headers: Record<string, string> = {};
  const response = {
    status(code: number) { statusCode = code; return this; },
    json(value: unknown) { body = value; return this; },
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; return this; },
    send(value: unknown) { body = value; return this; }
  } as unknown as Response;
  return {
    response,
    status: () => statusCode,
    body: () => body,
    header: (name: string) => headers[name.toLowerCase()]
  };
}

function streamingResponseRecorder() {
  let statusCode = 200;
  let body: unknown;
  const headers = new Map<string, string | number | readonly string[]>();
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  const complete = new Promise<void>((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
  const response = stream as unknown as Response;
  response.status = (code: number) => {
    statusCode = code;
    return response;
  };
  response.json = (value: unknown) => {
    body = value;
    stream.end();
    return response;
  };
  response.setHeader = (name, value) => {
    headers.set(name.toLowerCase(), value);
    return response;
  };
  stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  return {
    response,
    status: () => statusCode,
    body: () => body,
    header: (name: string) => headers.get(name.toLowerCase()),
    bytes: () => Buffer.concat(chunks),
    complete
  };
}

before(async () => {
  env.STORAGE_DRIVER = "local";
  globalThis.fetch = (async (input: Parameters<typeof realFetch>[0], init?: Parameters<typeof realFetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const normalizedUrl = url.toLowerCase();
    const configuredAlsBase = (env.ALS_API_BASE_URL ?? "").trim().replace(/\/+$/, "").toLowerCase();
    if (
      normalizedUrl.includes("airportlinkservices")
      || (configuredAlsBase !== "" && normalizedUrl.startsWith(configuredAlsBase))
      || /:\/\/[^/]*dpd/i.test(normalizedUrl)
    ) {
      carrierCalls.push(url);
      throw new Error("Operator internal-label booking must not call a carrier.");
    }
    return realFetch(input, init);
  }) as typeof globalThis.fetch;

  await mongoose.connect(env.MONGODB_URI, {
    dbName: databaseName,
    family: 4,
    retryWrites: false,
    autoIndex: false,
    autoCreate: false
  });
  assert.equal(mongoose.connection.name, databaseName);
});

after(async () => {
  globalThis.fetch = realFetch;
  env.STORAGE_DRIVER = previousStorageDriver;

  try {
    if (mongoose.connection.readyState !== 0) {
      assert.equal(mongoose.connection.name, databaseName, "cleanup may only drop this test's isolated database");
      try {
        if (tenant) {
          await runWithTenantContext({ tenantId: tenant._id, kind: "OPERATOR" }, async () => {
            const labels = await LabelDocument.find({}).select("storageKey").lean().exec();
            labels.forEach((label) => generatedKeys.add(label.storageKey));
          });
        }
      } finally {
        for (const key of generatedKeys) {
          await localStorageDriver.deleteObject(key).catch(() => undefined);
        }
        assert.ok(mongoose.connection.name.startsWith(databasePrefix));
        await mongoose.connection.dropDatabase();
      }
    }
  } finally {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  }

  assert.deepEqual(carrierCalls, [], "no operator booking request may call a carrier");
});

test("operator Payments blocks pre-launch credit and keeps funded booking workflows tenant-local", async () => {
  const userId = new mongoose.Types.ObjectId();

  const operatorTenant = await Tenant.create({
    kind: "OPERATOR",
    status: "ACTIVE",
    companyName: "Operator Booking Test",
    slug: "operator-booking-test",
    createdBy: userId
  });
  tenant = operatorTenant;

  const context = {
    tenantId: operatorTenant._id as mongoose.Types.ObjectId,
    kind: "OPERATOR" as const
  };

  const { draft, account, ownerId, swiftlineAdminId } = await runWithTenantContext(context, async () => {
    const branch = await Branch.create({
      name: "Operator Booking Test Branch",
      code: `OBK-${Date.now()}`,
      labelCode: "OBK",
      status: "ACTIVE",
      gstin: "09BIQPK8904E1ZW",
      invoiceSacCode: "996812",
      baseCurrency: "INR",
      address: {
        countryCode: "IN",
        countryName: "India",
        city: "Delhi",
        stateOrProvince: "Delhi",
        postalCode: "110001",
        address: "Operator Test Branch"
      },
      contact: { email: "branch@example.test", phone: "+91 9999999999" },
      operations: { supportedServices: [], shipmentCoverage: ["INTERNATIONAL"], operatingCountries: ["GB"], workingDays: [] },
      createdBy: userId
    });

    const suffix = String(Date.now());
    const account = await BusinessAccount.create({
      accountId: `OP-BOOK-${suffix}`,
      status: "active",
      rateCardBand: null,
      privateRateCardVersion: 1,
      privateRateCardReady: true,
      contact: {
        title: "mr.", firstName: "Operator", lastName: "Client",
        email: `operator-client-${suffix}@example.test`, mobileType: "mobile",
        countryCode: "+91", mobileNumber: `9${suffix.slice(-9)}`, jobTitle: "Owner",
        department: "Operations", shipmentTypes: ["international_courier"]
      },
      company: {
        registrationCountry: "India", registrationId: `OPBOOK${suffix}`, companyType: "pvt_ltd",
        companyName: "Operator Booking Client", registeredAddress: "Client Address",
        city: "Delhi", stateOrProvince: "Delhi", postalCode: "110002",
        addressCountry: "India", gstin: "09BIQPK8904E1ZD", operatingCountries: ["United Kingdom"],
        industry: "Testing", monthlyShipmentVolume: "1-10",
        requestedCreditLimit: { currency: "INR", amount: 0 }
      },
      kycReview: { overallStatus: "verified", checks: {} },
      assignedBranch: branch._id,
      createdBy: userId
    });

    const suffixForUsers = String(Date.now());
    const owner = await User.create({ email: `operator-booking-owner-${suffixForUsers}@example.test`, role: "client", userStatus: "active" });
    const unusedBooker = await User.create({ email: `operator-booking-user-${suffixForUsers}@example.test`, role: "client", userStatus: "active" });
    const swiftlineAdmin = await User.create({ email: `swiftline-booking-admin-${suffixForUsers}@example.test`, role: "admin", userStatus: "active" });
    await User.create({ _id: userId, email: `operator-booking-staff-${suffixForUsers}@example.test`, role: "client", userStatus: "active" });
    await TenantMembership.create([
      { tenantId: operatorTenant._id, userId, role: "OPERATOR_ADMIN", status: "ACTIVE" },
      { tenantId: operatorTenant._id, userId: owner._id, role: "CLIENT", status: "ACTIVE" },
      { tenantId: operatorTenant._id, userId: unusedBooker._id, role: "CLIENT", status: "ACTIVE" }
    ]);
    await BusinessAccountMember.create([
      { businessAccount: account._id, user: owner._id, role: "account_owner", status: "active", invitedBy: userId },
      { businessAccount: account._id, user: unusedBooker._id, role: "booking_user", status: "active", invitedBy: userId }
    ]);

    await CountryRateCard.create({
      businessAccountId: account._id,
      countryCode: "GB",
      countryName: "United Kingdom",
      service: "COURIER",
      fromKg: 0.01,
      toKg: 25,
      chargesPerKg: 420,
      maxBoxKg: 25,
      gstTreatment: "INCLUDED",
      gstRatePercent: 18,
      gstApplyToAllRates: true,
      createdBy: userId
    });

    await BusinessCreditAccount.create({
      businessAccountId: account._id,
      status: "ACTIVE",
      approvedCreditLimitMinor: 2_000_000,
      paymentTermsDays: 30,
      billingCycle: "MONTHLY"
    });

    const validUkState = getStates("GB")[0]?.name;
    assert.ok(validUkState, "GB reference states must be available for this test");
    const draft = await ShipmentDraft.create({
      creationSource: "MANUAL",
      businessAccountId: account._id,
      branchId: branch._id,
      sender: { name: branch.name, code: branch.code },
      consignorAddress: consignor,
      kycDocuments: { aadhaar: kycDocument("aadhaar"), pan: kycDocument("pan") },
      consigneeEnteredAddress: {
        companyName: "Operator Client Receiver",
        contactName: "Asha Patel",
        email: "asha@example.test",
        mobileCountryCode: "+44",
        mobileNumber: "7123456789",
        countryCode: "GB",
        countryName: "United Kingdom",
        postcode: "SW1A 2AA",
        addressLine1: "10 Downing Street",
        townOrCity: "London",
        county: validUkState
      },
      consigneeValidatedAddress: {
        companyName: "Operator Client Receiver",
        contactName: "Asha Patel",
        email: "asha@example.test",
        mobileCountryCode: "+44",
        mobileNumber: "7123456789",
        countryCode: "GB",
        countryName: "United Kingdom",
        postcode: "SW1A 2AA",
        addressLine1: "10 Downing Street",
        townOrCity: "London",
        county: validUkState
      },
      addressValidationStatus: "VALIDATED",
      addressValidationResult: { outcome: "VALID" },
      parcelList: [{
        sequence: 1,
        weightKg: 5,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 10,
        shipmentContentType: "PARCEL",
        items: [{ description: "Books", hsnCode: "49019900", unitType: "Pkt", quantity: 1, unitRate: 500 }],
        contentsDescription: "Books",
        shipmentReference1: "OP-BOOK-BOX-1"
      }],
      serviceType: "COURIER",
      status: "READY_FOR_DPD",
      bookingState: "EDITABLE",
      createdBy: userId
    });

    return { draft, account, ownerId: owner._id, swiftlineAdminId: swiftlineAdmin._id };
  });

  const inactivePricing = await runWithTenantContext(context, () => calculateShipmentPricingEstimate(buildPricingInputFromDraft(draft)));
  const inactiveAttempt = await runWithTenantContext(context, async () => {
    const request = {
      params: { id: String(draft._id) },
      body: { acceptedPricingHash: buildPricingHash(inactivePricing) },
      user: { _id: userId },
      operatorContext: {
        tenantId: context.tenantId,
        slug: "operator-booking-test",
        role: "OPERATOR_ADMIN",
        assignedBranches: [],
        accessMode: "MEMBER"
      }
    } as unknown as Request;
    const recorded = responseRecorder();
    await createOperatorShipment(request, recorded.response);
    return recorded;
  });
  assert.equal(inactiveAttempt.status(), 402, JSON.stringify(inactiveAttempt.body()));
  assert.equal((inactiveAttempt.body() as { code?: string }).code, "OPERATOR_PAYMENTS_NOT_ACTIVE");
  assert.equal(await DpdShipment.countDocuments({ tenantId: operatorTenant._id }), 0);
  assert.equal(await ShipmentInvoice.countDocuments({ tenantId: operatorTenant._id }), 0);
  assert.equal(await CreditLedgerEntry.countDocuments({ tenantId: operatorTenant._id }), 0);

  const operatorRequestContext = {
    tenantId: context.tenantId,
    kind: "OPERATOR" as const,
    slug: "operator-booking-test",
    role: "OPERATOR_ADMIN" as const,
    assignedBranches: [],
    accessMode: "MEMBER" as const
  };
  // Exercise the activated QR and wallet booking, amendment, cancellation and recovery flows.
  for (const model of Object.values(mongoose.models)) { await model.createCollection(); await model.createIndexes(); }
  await applyOperatorWalletFreshStart({ tenantId: operatorTenant._id, actorId: userId, writersPaused: true, testBalancesConfirmed: true, changeId: "operator-offline-prepaid-launch", backupReference: "disposable-test-database" });
  const activeTenant = await Tenant.findById(operatorTenant._id).orFail().lean().exec();
  const prepaidContext = { ...context, operatorPayments: activeTenant.operatorPayments };
  const prepaidOperator = { ...operatorRequestContext, paymentPolicy: activeTenant.operatorPayments };
  await runWithTenantContext(prepaidContext, async () => {
    const qr = await BranchPaymentQr.create({ branchId: draft.branchId, slot: "PRIMARY", payeeName: "Operator test bank", upiId: "operator@bank", version: 1, image: { storageKey: "offline-operator-qr.png" } });
    const topUp = await submitWalletTopUp({ businessAccountId: account._id, branchId: draft.branchId, qrAccountId: qr._id, qrVersion: 1, amountMinor: 1000000, utr: "OP-BOOKING-TOPUP-001", idempotencyKey: "op-booking-wallet-topup", actor: ownerId });
    const creditEventsBefore = await CreditLedgerEntry.countDocuments({ businessAccountId: account._id });
    const makeDraft = async (reference: string) => {
      const value = draft.toObject();
      value._id = new mongoose.Types.ObjectId();
      value.parcelList = value.parcelList.map((parcel) => ({ ...parcel, shipmentReference1: reference }));
      return ShipmentDraft.create(value);
    };
    const staffDraft = await makeDraft("OP-PREPAID-STAFF");
    const staffPrice = await calculateShipmentPricingEstimate(buildPricingInputFromDraft(staffDraft));
    const staffRequest = { params: { id: String(staffDraft._id) }, body: { acceptedPricingHash: buildPricingHash(staffPrice), paymentSource: "BUSINESS_WALLET" }, user: { _id: userId }, operatorContext: prepaidOperator } as unknown as Request;
    const staffBooking = responseRecorder();
    await createOperatorShipment(staffRequest, staffBooking.response);
    assert.equal(staffBooking.status(), 201, JSON.stringify(staffBooking.body()));
    const afterStaff = (await walletSummary(account._id)).availableMinor;
    assert.equal(afterStaff, 1000000 - Math.round(staffPrice.totalAmount * 100));
    const staffRetry = responseRecorder();
    await createOperatorShipment(staffRequest, staffRetry.response);
    assert.equal(staffRetry.status(), 200, JSON.stringify(staffRetry.body()));
    assert.equal((await walletSummary(account._id)).availableMinor, afterStaff);
    assert.equal(await DpdShipment.countDocuments({ shipmentDraftId: staffDraft._id }), 1);

    const clientDraft = await makeDraft("OP-PREPAID-CLIENT");
    const clientPrice = await calculateShipmentPricingEstimate(buildPricingInputFromDraft(clientDraft));
    const clientTotal = Math.round(clientPrice.totalAmount * 100);
    const payment = await createShipmentQrPaymentSubmission({ audience: "CLIENT", shipmentDraftId: clientDraft._id, businessAccountId: account._id, branchId: draft.branchId,
      amountMinor: clientTotal, amountPaidMinor: clientTotal, pricingHash: buildPricingHash(clientPrice), utr: "OP-CLIENT-QR-001", idempotencyKey: "op-client-qr-booking", submittedBy: ownerId, qrAccountId: qr._id, qrVersion: 1 });
    const clientBooking = responseRecorder();
    await createOperatorShipment({ params: { id: String(clientDraft._id) }, body: { acceptedPricingHash: buildPricingHash(clientPrice), paymentSource: "STATIC_QR", fundingReferenceId: String(payment._id) },
      user: { _id: ownerId }, operatorContext: { ...prepaidOperator, role: "CLIENT" } } as unknown as Request, clientBooking.response);
    assert.equal(clientBooking.status(), 201, JSON.stringify(clientBooking.body()));
    assert.equal((await ShipmentFunding.findOne({ shipmentDraftId: clientDraft._id }).orFail().exec()).status, "PENDING_VERIFICATION");
    const labelInput = { shipment: { shipmentDraftId: clientDraft._id, labelPaymentPolicy: "PAYMENT_REQUIRED" }, label: {} };
    assert.equal(await canAccessShipmentLabel(labelInput), true);
    await reviewShipmentQrPayment({ paymentId: payment._id, decision: "REJECT", rejectionReason: "No matching bank entry", userId, allowedBranchIds: null });
    assert.equal(await canAccessShipmentLabel(labelInput), false);
    assert.equal((await walletSummary(account._id)).spendingLocked, true);
    const heldTracking = responseRecorder();
    await updateOperatorShipmentTracking({ params: { id: String(clientDraft._id) }, body: { status: "IN_TRANSIT" }, user: { _id: userId }, operatorContext: prepaidOperator } as unknown as Request, heldTracking.response);
    assert.equal(heldTracking.status(), 402, "a rejected QR payment blocks dispatch tracking until recovery is resolved");
    await reviewWalletTopUp({ id: topUp!._id, actor: userId, branchIds: null, decision: "APPROVE" });
    assert.equal((await walletSummary(account._id)).spendingLocked, true, "top-up approval must not silently settle a recovery");
    const recovery = await WalletRecovery.findOne({ shipmentDraftId: clientDraft._id, status: "OPEN" }).orFail().exec();
    await applyWalletFundsToRecovery({ recoveryId: recovery._id, branchIds: null, amountMinor: clientTotal, idempotencyKey: randomUUID(), actor: userId });
    assert.equal(await canAccessShipmentLabel(labelInput), true);
    assert.equal((await walletSummary(account._id)).spendingLocked, false);

    const increase = responseRecorder();
    await createOperatorShipmentAmendment({ params: { id: String(staffDraft._id) }, body: { reason: "Verified test parcel weight increase", changes: { parcelList: staffDraft.toObject().parcelList.map((parcel) => ({ ...parcel, weightKg: 6 })) } },
      user: { _id: ownerId }, operatorContext: { ...prepaidOperator, role: "CLIENT" } } as unknown as Request, increase.response);
    assert.equal(increase.status(), 200, JSON.stringify(increase.body()));
    const increaseId = String((increase.body() as { amendment: { _id: mongoose.Types.ObjectId } }).amendment._id);
    const amendment = await ShipmentAmendment.findById(increaseId).orFail().exec();
    assert.equal(amendment.status, "AWAITING_PAYMENT");
    const secure = responseRecorder();
    await secureWalletAmendmentPayment({ params: { id: increaseId }, user: { _id: ownerId, role: "client" } } as unknown as Request, secure.response);
    assert.equal(secure.status(), 200, JSON.stringify(secure.body()));
    assert.equal((await walletSummary(account._id)).heldMinor, amendment.paymentAmountMinor);
    const approve = responseRecorder();
    await approveOperatorShipmentAmendment({ params: { id: increaseId }, body: { note: "Verified operator amendment" }, user: { _id: userId }, operatorContext: prepaidOperator } as unknown as Request, approve.response);
    assert.equal(approve.status(), 200, JSON.stringify(approve.body()));
    assert.equal((await walletSummary(account._id)).heldMinor, 0);
    assert.equal(await CreditLedgerEntry.countDocuments({ businessAccountId: account._id }), creditEventsBefore);

    const walletBeforeCancel = (await walletSummary(account._id)).availableMinor;
    const cancel = responseRecorder();
    await requestOperatorShipmentCancellation({ params: { draftId: String(staffDraft._id) }, body: { reason: "Prepaid test cancellation" }, user: { _id: ownerId }, operatorContext: { ...prepaidOperator, role: "CLIENT" } } as unknown as Request, cancel.response);
    assert.equal(cancel.status(), 201, JSON.stringify(cancel.body()));
    const cancelId = (cancel.body() as { cancellation: { id: string } }).cancellation.id;
    const approvedCancel = responseRecorder();
    await approveOperatorShipmentCancellation({ params: { id: cancelId }, body: { feeBaseMinor: 0, feeReason: "", settlementConfirmed: true }, user: { _id: userId }, operatorContext: prepaidOperator } as unknown as Request, approvedCancel.response);
    assert.equal(approvedCancel.status(), 200, JSON.stringify(approvedCancel.body()));
    const finalInvoice = await ShipmentInvoice.findOne({ shipmentDraftId: staffDraft._id }).orFail().exec();
    assert.equal(finalInvoice.paymentStatus, "VOID");
    assert.equal((await walletSummary(account._id)).availableMinor, walletBeforeCancel + finalInvoice.totalAmountMinor);
    assert.equal(await PortalNotification.countDocuments({ recipientUserId: swiftlineAdminId }), 0);
  });

  assert.deepEqual(carrierCalls, []);
});
