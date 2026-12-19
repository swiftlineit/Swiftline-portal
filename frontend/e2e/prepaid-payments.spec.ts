import { expect, test, type Page } from "playwright/test";

// Non-payable image fixture for QR layout checks; no bank account is embedded.
const walletQrImage = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="white"/><path fill="black" d="M8 8h28v28H8zM60 8h28v28H60zM8 60h28v28H8zM44 44h12v12H44zM64 48h8v24h-8zM44 72h12v16H44zM76 80h12v8H76z"/><path fill="white" d="M12 12h20v20H12zM64 12h20v20H64zM12 64h20v20H12z"/><path fill="black" d="M16 16h12v12H16zM68 16h12v12H68zM16 68h12v12H16z"/></svg>');

type MockOptions = {
  wallet?: boolean;
  freshStart?: boolean;
  multipleTopUps?: boolean;
  multipleQr?: boolean;
  failTopUpReview?: boolean;
  openingReview?: boolean;
  missingQr?: boolean;
  failFirst?: boolean;
  noFinancialAccess?: boolean;
  populated?: boolean;
  staff?: boolean;
  documentCentre?: boolean;
  recoveries?: boolean;
};

const qaAccount = {
  _id: "offline-account",
  accountId: "BA-QA-001",
  status: "active",
  company: {
    companyName: "QA Exporters",
    registrationCountry: "India",
    registrationId: "ABCDE1234F",
    companyType: "pvt_ltd",
    operatingCountries: ["India"],
    requestedCreditLimit: { currency: "INR", amount: null },
    registeredAddress: "Delhi",
    billingAddress: null
  },
  contact: {
    firstName: "QA",
    lastName: "Client",
    email: "offline@example.test"
  },
  documents: {},
  kycReview: { overallStatus: "verified", checks: {} },
  assignedBranch: { _id: "offline-branch", name: "Delhi", code: "DEL", status: "ACTIVE" },
  depositStatus: "not_required",
  agreementStatus: "not_generated",
  creditLimitStatus: "not_reviewed",
  gstBilling: { requestedTreatment: "GST_APPLICABLE", status: "NOT_REQUIRED", version: 1 },
  createdAt: "2026-10-01T00:00:00.000Z"
};

function paymentRows(populated: boolean, page: number) {
  if (!populated) return [];
  if (page === 1) {
    return [
      {
        _id: "ledger-booking",
        createdAt: "2026-11-21T10:52:00.000Z",
        transactionType: "RAZORPAY_BOOKING_PAYMENT",
        direction: "CREDIT" as const,
        paymentSource: "RAZORPAY",
        status: "ALLOCATED",
        amountMinor: 100_000,
        currency: "INR",
        reference: "pay_qa_booking",
        description: "Online payment captured for booking",
        shipmentDraftId: "qa-shipment",
        shipmentNumber: "SLC-QA-001",
        documents: [{ kind: "INVOICE", draftId: "qa-shipment", invoiceNumber: "INV-QA-001" }]
      },
      {
        _id: "ledger-cash",
        createdAt: "2026-11-21T11:15:00.000Z",
        transactionType: "CASH_RECEIPT_RECORDED",
        direction: "CREDIT" as const,
        paymentSource: "CASH_RECEIPT",
        status: "FINALIZED",
        amountMinor: 42_500,
        currency: "INR",
        reference: "CR-QA-001",
        description: "Cash received before booking",
        documents: [
          { kind: "CASH_RECEIPT", receiptId: "qa-receipt", receiptNumber: "CR-QA-001" },
          { kind: "INVOICE", draftId: "qa-shipment", invoiceNumber: "INV-QA-001" }
        ]
      },
      {
        _id: "ledger-reversal",
        createdAt: "2026-11-21T12:00:00.000Z",
        transactionType: "CASH_REFUND",
        direction: "DEBIT" as const,
        paymentSource: "CASH",
        status: "RECORDED",
        amountMinor: 5_000,
        currency: "INR",
        reference: "cash-refund-qa",
        description: "Cash refunded without a linked document"
      }
    ];
  }
  return [{
    _id: "ledger-refund",
    createdAt: "2026-11-22T09:30:00.000Z",
    transactionType: "RAZORPAY_REFUND",
    direction: "DEBIT" as const,
    paymentSource: "RAZORPAY",
    status: "REFUNDED",
    amountMinor: 25_000,
    currency: "INR",
    reference: "refund_qa",
    description: "Refunded to original payment method",
    shipmentDraftId: "qa-shipment",
    shipmentNumber: "SLC-QA-001"
  }];
}

async function mockPayments(page: Page, options: MockOptions = {}) {
  const errors: string[] = [];
  const forbiddenRequests: string[] = [];
  const clientLedgerRequests: string[] = [];
  const staffLedgerRequests: string[] = [];
  const documentRequests: string[] = [];
  const recoverySettlements: Array<{ id: string; body: Record<string, unknown> }> = [];
  const walletRecoveryApplications: Array<{ id: string; body: Record<string, unknown> }> = [];
  let walletAvailableMinor = 0;
  let clientLedgerCalls = 0;
  const walletTopUps: Array<Record<string, unknown>> = options.staff && options.wallet && !options.freshStart ? [{ _id: "topup-qa", businessAccountId: "offline-account", businessAccountName: "QA Exporters", amountMinor: 100000, walletPolicyVersion: 2, utr: "UTRQA12345", status: "SUBMITTED", createdAt: "2026-12-12T10:00:00Z", payeeSnapshot: { payeeName: "Swiftline Bank", upiId: "swiftline@test" } }] : [];
  if (options.multipleTopUps) walletTopUps.push({ ...walletTopUps[0], _id: "topup-qa-2", utr: "UTRQA67890" });
  const recoveryRows: Array<Record<string, unknown>> = options.recoveries ? [{ id: "recovery-qa", businessAccountId: "offline-account", businessAccountName: "QA Exporters", branchId: "offline-branch", shipmentDraftId: "qa-shipment", amendmentId: null, shipmentReference: "SLC-QA-009", sourceType: "WALLET_TOP_UP", sourceReference: "UTRREJECTED123", amountMinor: 100000, recoveredMinor: 0, outstandingMinor: 100000, status: "OPEN", reason: "Payment verification was unsuccessful. Please contact Swiftline for help.", verifiedWalletAvailableMinor: 100000, createdAt: "2026-12-17T10:00:00Z" }] : [];
  const reviewedWalletIds: string[] = [];
  const freshStartRows = [{ _id: "previous-booking-payment", createdAt: "2026-11-21T10:52:00Z", transactionType: "HISTORICAL_SHIPMENT_PAYMENT_COMPLETED", direction: "DEBIT", amountMinor: 200000, currency: "INR", paymentSource: "HISTORICAL_WALLET", status: "RECORDED", reference: "old-booking-payment", description: "Previously paid shipment", shipmentDraftId: "qa-shipment", shipmentNumber: "SLC-QA-001", documents: [{ kind: "INVOICE", draftId: "qa-shipment", invoiceNumber: "INV-HISTORY-001" }] }];
  let cashReceiptUnreadCount = options.documentCentre ? 1 : 0;

  page.on("pageerror", (error) => errors.push(error.message));

  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["127.0.0.1", "localhost"].includes(url.hostname) && url.port !== "5000"
      ? route.continue()
      : route.abort("blockedbyclient");
  });

  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (payload: unknown, status = 200) => route.fulfill({ status, json: payload });

    const removedEndpoint =
      path.endsWith("/client/prepaid-topups") ||
      path.endsWith("/client/prepaid-transactions") ||
      path.endsWith("/client/prepaid-account") ||
      path.endsWith("/client/payment-terms") ||
      path.includes("/client/credit") ||
      path.includes("/client/credit-statements") ||
      (path.includes("/prepaid-accounts/") && path.endsWith("/ledger")) ||
      path.endsWith("/cash-receipts");

    if (removedEndpoint) {
      forbiddenRequests.push(path);
      return json({ success: false, message: "Removed payments endpoint must not be used." }, 410);
    }

    if (path === "/api/v1/wallet/accounts/offline-account") return json({ success: true, wallet: { currency: "INR", totalMinor: walletAvailableMinor, heldMinor: 0, availableMinor: walletAvailableMinor, status: "ACTIVE", openingReviewRequired: Boolean(options.openingReview), openingBalanceMinor: options.openingReview ? 437400 : null, topUpUnavailableReason: options.openingReview ? "Historical wallet activity must be reconciled before this wallet can accept top-ups." : options.missingQr ? "No active payment QR is available for this account's assigned branch." : null, topUpsEnabled: Boolean(options.wallet) && !options.openingReview && !options.missingQr, spendingEnabled: Boolean(options.wallet) }, topUps: walletTopUps, qrAccounts: options.missingQr ? [] : [...(options.multipleQr ? [{ id: "qa-secondary", slot: "SECONDARY", payeeName: "Secondary Bank", upiId: "secondary@test", instructions: "Scan and pay", image: { dataUrl: walletQrImage } }] : []), { id: "qa-qr", slot: "PRIMARY", payeeName: "Swiftline Bank", upiId: "swiftline@test", instructions: "Scan and pay", image: { dataUrl: walletQrImage } }], pagination: { page: 1, totalPages: 1, total: walletTopUps.length } });
    if (path === "/api/v1/wallet/accounts/offline-account/top-ups" && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(route.request().headers()["idempotency-key"]).toBeTruthy();
      walletAvailableMinor += Number(body.amountMinor);
      walletTopUps.push({ ...body, _id: "topup-qa", walletPolicyVersion: 2, status: "SUBMITTED", createdAt: "2026-12-12T10:00:00Z", payeeSnapshot: { payeeName: "Swiftline Bank", upiId: "swiftline@test" } });
      return json({ success: true });
    }
    if (path === "/api/v1/wallet/verification/recoveries" && route.request().method() === "GET") {
      const openRows = recoveryRows.filter(row => row.status !== "RESOLVED");
      return json({ success: true, recoveries: openRows, total: openRows.length, page: 1, totalPages: 1 });
    }
    if (/^\/api\/v1\/wallet\/verification\/recoveries\/[^/]+\/apply-wallet$/.test(path) && route.request().method() === "POST") {
      const recoveryId = path.split("/").at(-2)!;
      const body = route.request().postDataJSON() as Record<string, unknown>;
      walletRecoveryApplications.push({ id: recoveryId, body });
      expect(body.walletConfirmed).toBe(true);
      const recovery = recoveryRows.find(row => row.id === recoveryId);
      if (!recovery) return json({ success: false, message: "Recovery not found." }, 404);
      recovery.recoveredMinor = Number(recovery.recoveredMinor) + Number(body.amountMinor);
      recovery.outstandingMinor = Math.max(0, Number(recovery.amountMinor) - Number(recovery.recoveredMinor));
      recovery.status = recovery.outstandingMinor === 0 ? "RESOLVED" : "PARTIAL";
      return json({ success: true, payment: { id: "wallet-recovery-payment-qa", amountMinor: body.amountMinor } });
    }
    if (/^\/api\/v1\/wallet\/verification\/recoveries\/[^/]+\/settle$/.test(path) && route.request().method() === "POST") {
      const recoveryId = path.split("/").at(-2)!;
      const body = route.request().postDataJSON() as Record<string, unknown>;
      recoverySettlements.push({ id: recoveryId, body });
      expect(body.bankConfirmed).toBe(true);
      const recovery = recoveryRows.find(row => row.id === recoveryId);
      if (!recovery) return json({ success: false, message: "Recovery not found." }, 404);
      recovery.recoveredMinor = Number(recovery.recoveredMinor) + Number(body.amountMinor);
      recovery.outstandingMinor = Math.max(0, Number(recovery.amountMinor) - Number(recovery.recoveredMinor));
      recovery.status = recovery.outstandingMinor === 0 ? "RESOLVED" : "PARTIAL";
      return json({ success: true, payment: { id: "recovery-payment-qa", amountMinor: body.amountMinor } });
    }
    if (path === "/api/v1/payment-verification") return json({ success: true, payments: [], counts: { SUBMITTED: 0, APPROVED: 0, REJECTED: 0 } });
    if (path === "/api/v1/refund-verification") return json({ success: true, payouts: [], counts: { PENDING_VERIFICATION: 0, VERIFIED: 0, REJECTED: 0 } });
    if (path === "/api/v1/wallet/verification") {
      const rows = walletTopUps.filter(row => row.status === (url.searchParams.get("status") || "SUBMITTED"));
      return json({ success: true, topUps: rows, totalPages: 1, page: 1, total: rows.length, counts: {
        SUBMITTED: walletTopUps.filter(row => row.status === "SUBMITTED").length,
        APPROVED: walletTopUps.filter(row => row.status === "APPROVED").length,
        REJECTED: walletTopUps.filter(row => row.status === "REJECTED").length,
      } });
    }
    if (path.startsWith("/api/v1/wallet/verification/") && path.endsWith("/review")) {
      const id = path.split("/").at(-2)!;
      reviewedWalletIds.push(id);
      const body = route.request().postDataJSON();
      if (body.decision === "APPROVE") expect(body.bankConfirmed).toBe(true);
      if (options.failTopUpReview && id === "topup-qa-2") return json({ success: false, message: "Request belongs to another branch." }, 404);
      const row = walletTopUps.find(row => row._id === id)!;
      row.status = body.decision === "APPROVE" ? "APPROVED" : "REJECTED";
      row.rejectionReason = body.rejectionReason;
      return json({ success: true });
    }
    if (path.endsWith("/auth/refresh")) return json({ success: true, accessToken: "offline-browser-token" });
    if (path.endsWith("/auth/me")) {
      return json({
        success: true,
        user: {
          id: "offline-user",
          name: options.staff ? "Offline Admin" : "Offline Client",
          email: "offline@example.test",
          role: options.staff ? "admin" : "client"
        }
      });
    }
    if (path.endsWith("/auth/client-workspaces")) return json({ success: true, swiftline: true, operators: [] });
    if (path.endsWith("/client/dashboard")) {
      return json({
        success: true,
        accounts: [{
          membership: { role: options.noFinancialAccess ? "viewer" : "account_owner", status: "active" },
          dashboardAccess: { state: "READY", canBook: true },
          assignedBranches: [{ _id: "offline-branch", name: "Delhi", code: "DEL", status: "active" }],
          account: {
            id: "offline-account",
            accountId: "BA-QA-001",
            status: "active",
            company: { companyName: "QA Exporters", city: "Delhi", stateOrProvince: "Delhi" },
            contact: { firstName: "QA", lastName: "Client", email: "offline@example.test" }
          }
        }]
      });
    }
    if (path.endsWith("/client/account-ledger")) {
      clientLedgerCalls += 1;
      clientLedgerRequests.push(url.search);
      if (options.failFirst && clientLedgerCalls === 1) {
        return json({ success: false, message: "Payments ledger temporarily unavailable. Retry shortly." }, 500);
      }
      const current = Number(url.searchParams.get("page") || 1);
      return json({
        success: true,
        transactions: options.freshStart ? (url.searchParams.get("view") === "wallet" ? [] : freshStartRows) : paymentRows(Boolean(options.populated), current),
        pagination: { page: current, limit: 50, total: options.freshStart ? (url.searchParams.get("view") === "wallet" ? 0 : 1) : options.populated ? 4 : 0, totalPages: options.populated && !options.freshStart ? 2 : 1 }
      });
    }
    if (path.endsWith("/business-accounts/offline-account")) return json({ success: true, account: qaAccount });
    if (path.endsWith("/business-accounts/offline-account/payments-ledger")) {
      staffLedgerRequests.push(url.search);
      const current = Number(url.searchParams.get("page") || 1);
      return json({
        success: true,
        account: { id: "offline-account", accountId: "BA-QA-001", companyName: "QA Exporters", branchId: "offline-branch" },
        transactions: options.freshStart ? (url.searchParams.get("view") === "wallet" ? [] : freshStartRows) : paymentRows(true, current),
        pagination: { page: current, limit: 50, total: options.freshStart ? (url.searchParams.get("view") === "wallet" ? 0 : 1) : 4, totalPages: options.freshStart ? 1 : 2 }
      });
    }
    if (options.documentCentre && path.endsWith("/client/documents/cash-receipts/unread-count")) {
      return json({ success: true, unreadCount: cashReceiptUnreadCount });
    }
    if (options.documentCentre && path.endsWith("/client/documents")) {
      return json({
        success: true,
        items: [
          { id: "CASH_RECEIPT:qa-receipt", documentType: "CASH_RECEIPT", documentTypeLabel: "Cash Receipt", title: "Cash Receipt", reference: "CR-QA-001", awb: "SLC-QA-001", awbCount: 1, destination: "London", documentDate: "2026-11-21T10:00:00.000Z", format: "PDF", fileName: "CASH-RECEIPT-CR-QA-001.pdf", status: "Finalized", isNew: true, downloadPath: "/api/v1/client/documents/cash-receipts/qa-receipt/pdf?businessAccountId=offline-account", downloadMode: "BLOB" },
          { id: "BILLING_INVOICE:qa-invoice", documentType: "BILLING_INVOICE", documentTypeLabel: "Billing Invoices", title: "Shipment Invoice", reference: "INV-QA-001", awb: "SLC-QA-001", awbCount: 1, destination: "London", documentDate: "2026-11-20T10:00:00.000Z", format: "PDF", fileName: "INV-QA-001.pdf", status: "Paid", isNew: false, downloadPath: "/api/v1/client/shipments/qa-shipment/invoice/pdf", downloadMode: "BLOB" }
        ],
        documentTypes: [],
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1 }
      });
    }
    if (options.documentCentre && path.includes("/client/documents/cash-receipts/qa-receipt/pdf")) {
      cashReceiptUnreadCount = 0;
      return route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4 QA receipt" });
    }
    if (path.includes("/documents/cash-receipts/") && path.includes("/pdf")) {
      documentRequests.push(path);
      return route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4 QA ledger document" });
    }
    if (path.includes("/payments-ledger/documents/cash-receipts/")) {
      documentRequests.push(path);
      return route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4 QA ledger document" });
    }
    if (path.endsWith("/notifications")) return json({ success: true, notifications: [], unreadCount: 0 });
    if (path.endsWith("/client/rate-card-shares")) return json({ success: true, shares: [], unreadCount: 0 });
    if (path.endsWith("/client/cash-receipts/unread-count")) return json({ success: true, unreadCount: 1 });
    if (path.includes("service-disruptions")) return json({ success: true, disruptions: [] });
    if (path.includes("regulatory-updates")) return json({ success: true, updates: [] });
    if (path.includes("feature-announcements")) return json({ success: true, announcements: [] });
    return json({ success: true });
  });

  return {
    errors,
    forbiddenRequests: () => forbiddenRequests,
    clientLedgerRequests: () => clientLedgerRequests,
    staffLedgerRequests: () => staffLedgerRequests,
    documentRequests: () => documentRequests,
    reviewedWalletIds: () => reviewedWalletIds,
    recoverySettlements: () => recoverySettlements,
    walletRecoveryApplications: () => walletRecoveryApplications,
    clientLedgerCalls: () => clientLedgerCalls,
    setWalletAvailableMinor: (amount: number) => { walletAvailableMinor = amount; }
  };
}

// Booking endpoints are intercepted: these checks cannot submit carrier bookings.
async function mockWalletBooking(page: Page, staff: boolean, manual = false) {
  const mock = await mockPayments(page, { wallet: true, staff });
  const id = "qa-wallet-draft";
  let validated = !manual;
  let validationAttempted = !manual;
  let declaration = !manual;
  let validations = 0;
  const bookingRequests: Record<string, unknown>[] = [];
  const patchRequests: Record<string, unknown>[] = [];
  const address = { companyName: "QA Receiver", contactName: "Alex Smith", email: "receiver@example.test", mobileCountryCode: "+44", mobileNumber: "7911123456", countryCode: "GB", countryName: "United Kingdom", addressLine1: "10 Downing Street", addressLine2: "", townOrCity: "London", county: "London", stateCode: "", postcode: "SW1A 2AA", deliveryInstructions: "" };
  const draft = () => ({
    _id: id, businessAccountId: "offline-account", branchId: "offline-branch", customerType: "BUSINESS", bookingState: "EDITABLE", status: "READY_FOR_DPD", serviceType: "COURIER", serviceCode: "EXP", csbType: "CSB_IV", parcelCount: 1, kycUseForAllParcels: true, kycDocuments: {}, validationIssues: [], addressValidationResult: {}, addressValidationStatus: validated ? "VALIDATED" : "INCOMPLETE", consigneeEnteredAddress: address, consigneeValidatedAddress: validated ? address : null, shipperDeclarationAcceptedAt: declaration ? "2026-12-17T10:00:00Z" : null, shipperDeclarationVersion: declaration ? "v1" : null,
    consignorAddress: { companyName: "QA Exporters", contactName: "Ravi Kumar", email: "sender@example.test", mobileCountryCode: "+91", mobileNumber: "9876543210", countryCode: "IN", countryName: "India", postcode: "110001", addressLine1: "10 Offline Road", townOrCity: "Delhi", county: "Delhi", aadhaarNumber: "234567890124" },
    parcelList: [{ sequence: 1, weightKg: 1, lengthCm: 10, widthCm: 10, heightCm: 10, shipmentContentType: "PARCEL", contentsDescription: "Cotton shirts", shipmentReference1: "QA-BOOKING", shipmentReference2: "", items: [{ description: "Cotton shirts", hsnCode: "", unitType: "Pcs", quantity: 1, unitRate: 500 }] }],
  });
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (payload: unknown, status = 200) => route.fulfill({ status, json: payload });
    if (path.includes("/booking-pauses")) return json({ success: true, pauses: [], dpdBookingEnabled: true });
    if (path.endsWith("/wallet/booking/" + id)) return json({ success: true, enabled: true, availableMinor: 170000 });
    if (path.endsWith("/rate-card-context")) return json({ success: true, title: "QA Rates", rateCardAssigned: true, rates: [{ _id: "qa-rate", countryCode: "GB", countryName: "United Kingdom", service: "COURIER", fromKg: 0, toKg: 30, chargesPerKg: 900 }], routeCharges: [] });
    if (path.endsWith("/cost-estimate")) return json({ success: true, estimate: { pricingHash: "qa-price", expiresAt: "2030-01-01T00:00:00Z", funding: { canFund: true, totalPayableMinor: 90000, message: "", availableAdvanceMinor: 0, availableCreditMinor: 0, advanceDeductionMinor: 0, creditUsageMinor: 0, mode: "BUSINESS_ACCOUNT" }, pricing: { parcels: [], lines: [], freightAmount: 900, fuelSurchargeAmount: 0, remoteAreaAmount: 0, csbClearanceAmount: 0, handlingAmount: 0, insuranceAmount: 0, discountAmount: 0, baseAmount: 900, gstAmount: 0, totalAmount: 900, gstRate: 0, csbType: "CSB_IV", declaredGoodsValue: 500, missingRate: false, exceedsMaxBoxKg: false } } });
    if (path.endsWith("/addresses/validate")) { validations++; validationAttempted = true; return json({ success: true, validation: { outcome: "INCOMPLETE", missingComponents: [], suggestedAddress: null } }); }
    if (path.endsWith("/addresses/confirm")) {
      if (!validationAttempted) return json({ success: false, message: "Address must be validated before it can be confirmed." }, 409);
      validated = true;
      return json({ success: true, shipmentDraft: draft() });
    }
    if (path.endsWith("/shipment-drafts/" + id + "/validate")) return json({ success: true, readyForDpd: true, validationIssues: [], shipmentDraft: draft() });
    if (path.endsWith("/create-shipment")) { bookingRequests.push(route.request().postDataJSON()); return json({ success: false, message: "QA booking intercepted; no shipment submitted." }, 409); }
    if (path.endsWith("/" + id) && (path.includes("/drafts/") || path.includes("/shipment-drafts/"))) {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON();
        patchRequests.push(body);
        const fields = body.consigneeEnteredAddress ?? {};
        const postal = ["countryCode", "countryName", "addressLine1", "addressLine2", "townOrCity", "county", "stateCode", "postcode"];
        if (postal.some(key => key in fields && String(fields[key] ?? "").trim().toUpperCase() !== String(address[key as keyof typeof address] ?? "").trim().toUpperCase())) {
          validated = validationAttempted = false;
        }
        Object.assign(address, fields);
        if (body.shipperDeclarationAccepted !== undefined) declaration = body.shipperDeclarationAccepted;
      }
      return json({ success: true, shipmentDraft: draft(), shipmentImport: null });
    }
    if (path === "/api/v1/dpd-shipments") return json({ success: true, shipments: [] });
    return route.fallback();
  });
  return { ...mock, id, bookingRequests, patchRequests, validations: () => validations };
}

for (const staff of [false, true]) {
  test(`centralized ${staff ? "staff" : "client"} wallet selector uses the shared no-DPD booking action`, async ({ page }, info) => {
    const mock = await mockWalletBooking(page, staff);
    await page.goto(staff ? `/dashboard/dpd-labels/${mock.id}` : `/client/dpd-labels/${mock.id}`);
    await page.getByRole("radio", { name: "Business wallet", exact: true }).check();
    await expect(page.getByRole("radio", { name: "UPI QR", exact: true })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Cash received by Swiftline", exact: true })).toHaveCount(staff ? 1 : 0);
    await expect(page.getByRole("button", { name: /Pay from wallet/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Book with DPD label", exact: true })).toHaveCount(1);
    const book = page.getByRole("button", { name: "Book without DPD label", exact: true });
    await expect(book).toHaveCount(1);
    await expect(book).toBeEnabled();
    await page.screenshot({ path: info.outputPath("payment-selector.png"), fullPage: true });
    await book.click();
    await expect.poll(() => mock.bookingRequests.length).toBe(1);
    expect(mock.bookingRequests[0]).toMatchObject({ paymentSource: "BUSINESS_WALLET", skipDpdLabel: true });
    expect(mock.errors).toEqual([]);
  });
}

for (const staff of [false, true]) test(`manual address confirmation survives declaration acceptance and wallet booking for ${staff ? "staff" : "client"}`, async ({ page }) => {
  const mock = await mockWalletBooking(page, staff, true);
  await page.goto(`/${staff ? "dashboard" : "client"}/dpd-labels/${mock.id}`);
  await page.getByRole("radio", { name: "Business wallet", exact: true }).check();
  const book = page.getByRole("button", { name: "Book without DPD label", exact: true });
  await book.click();
  await page.getByRole("button", { name: /Use address as entered/i }).click();
  const savedBeforeDeclaration = mock.patchRequests.length;
  await page.getByRole("checkbox", { name: /read and accepted the shipper declaration/ }).check();
  await expect.poll(() => mock.patchRequests.length, { timeout: 12_000 }).toBeGreaterThan(savedBeforeDeclaration);
  await book.click();
  await expect.poll(() => mock.bookingRequests.length).toBe(1);
  expect(mock.validations()).toBe(1);
  expect(mock.bookingRequests[0]).toMatchObject({ paymentSource: "BUSINESS_WALLET", skipDpdLabel: true });
  expect(mock.errors).toEqual([]);
});

test("all payment queue counts load before opening their tabs and retry a temporary failure", async ({ page }) => {
  await mockPayments(page, { wallet: true, staff: true, multipleTopUps: true });
  let release: () => void = () => undefined;
  const ready = new Promise<void>(resolve => { release = resolve; });
  let recoveryAttempts = 0;
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (!["/api/v1/payment-verification", "/api/v1/refund-verification", "/api/v1/wallet/verification/recoveries"].includes(path)) return route.fallback();
    await ready;
    if (path.endsWith("/recoveries")) {
      recoveryAttempts++;
      return route.fulfill({ status: recoveryAttempts === 1 ? 503 : 200, contentType: "application/json", body: JSON.stringify(recoveryAttempts === 1
        ? { success: false, message: "Temporary count failure" }
        : { success: true, recoveries: [], total: 3, page: 1, totalPages: 1 }) });
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(path.endsWith("/refund-verification")
      ? { success: true, payouts: [], counts: { PENDING_VERIFICATION: 4, VERIFIED: 5, REJECTED: 1 } }
      : { success: true, payments: [], counts: { SUBMITTED: 7, APPROVED: 8, REJECTED: 2 } }) });
  });
  await page.goto("/dashboard/payments/qr-verification");
  await expect(page.getByRole("tab", { name: "QR payments", exact: true })).toHaveAccessibleDescription("Awaiting review: —");
  await expect(page.getByRole("tab", { name: "Payment recoveries", exact: true })).toHaveAccessibleDescription("Open recoveries: —");
  release();
  for (const [name, description] of [["QR payments", "Awaiting review: 7"], ["Wallet top-ups", "Awaiting review: 2"], ["Refunds", "Awaiting verification: 4"], ["Payment recoveries", "Open recoveries: 3"]]) {
    await expect(page.getByRole("tab", { name, exact: true })).toHaveAccessibleDescription(description);
  }
  await expect(page.getByRole("tab", { name: "Approved", exact: true })).toHaveAccessibleDescription("Requests: 8");
  expect(recoveryAttempts).toBe(2);
});

test("payment queue counts stay unknown on failure and preserve the last successful count", async ({ page }) => {
  await mockPayments(page, { wallet: true, staff: true });
  let fail = true;
  let requests = 0;
  await page.route("**/api/v1/wallet/verification/recoveries?*", route => {
    requests++;
    return route.fulfill({ status: fail ? 503 : 200, contentType: "application/json", body: JSON.stringify(fail
      ? { success: false, message: "Count unavailable" }
      : { success: true, recoveries: [], total: 3, page: 1, totalPages: 1 }) });
  });
  await page.goto("/dashboard/payments/qr-verification");
  const badge = page.getByRole("tab", { name: "Payment recoveries", exact: true });
  await expect.poll(() => requests).toBe(2);
  await expect(badge).toHaveAccessibleDescription("Open recoveries: —");
  fail = false;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(badge).toHaveAccessibleDescription("Open recoveries: 3");
  fail = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => requests).toBe(5);
  await expect(badge).toHaveAccessibleDescription("Open recoveries: 3");
});

test("a delayed payment queue count cannot overwrite a newer refresh", async ({ page }) => {
  await mockPayments(page, { wallet: true, staff: true });
  let release: () => void = () => undefined;
  const olderRequest = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  let oldResponseSent = false;
  await page.route("**/api/v1/wallet/verification/recoveries?*", async route => {
    const first = ++requests === 1;
    if (first) await olderRequest;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ success: true, recoveries: [], total: first ? 0 : 3, page: 1, totalPages: 1 }) });
    if (first) oldResponseSent = true;
  });
  await page.goto("/dashboard/payments/qr-verification");
  await expect.poll(() => requests).toBe(1);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const badge = page.getByRole("tab", { name: "Payment recoveries", exact: true });
  await expect(badge).toHaveAccessibleDescription("Open recoveries: 3");
  release();
  await expect.poll(() => oldResponseSent).toBe(true);
  await expect(badge).toHaveAccessibleDescription("Open recoveries: 3");
});

test("client header wallet balance refreshes after local changes and remote staff updates", async ({ page }) => {
  const mock = await mockPayments(page, { wallet: true });
  await page.goto("/client/payments");
  const headerWallet = page.getByRole("link", { name: /Available wallet balance/ });
  await expect(headerWallet).toContainText("₹0.00");

  mock.setWalletAvailableMinor(125_000);
  await page.evaluate(() => window.dispatchEvent(new Event("swiftline:wallet-balance-changed")));
  await expect(headerWallet).toContainText("₹1,250.00");

  // The next poll reflects approvals made in a separate staff session/device.
  mock.setWalletAvailableMinor(95_000);
  await expect(headerWallet).toContainText("₹950.00", { timeout: 15_000 });
  expect(mock.errors).toEqual([]);
});

test("payments distinguish backend failure from permissions and recover on retry", async ({ page }, info) => {
  const mock = await mockPayments(page, { failFirst: true });
  await page.goto("/client/payments");

  const alert = page.getByRole("alert").filter({ hasText: "Unable to load payments" });
  await expect(alert).toBeVisible();
  await expect(alert.getByText("Payments ledger temporarily unavailable. Retry shortly.")).toBeVisible();
  await alert.getByRole("button", { name: "Retry loading payments" }).click();

  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Payments ledger", exact: true })).toBeVisible();
  await expect(page.getByText("No payments found.")).toBeVisible();
  expect(mock.clientLedgerCalls()).toBeGreaterThanOrEqual(2);
  expect(mock.forbiddenRequests()).toEqual([]);
  expect(mock.errors).toEqual([]);
  await page.screenshot({ path: info.outputPath("payments-recovered.png"), fullPage: true });
});

test("payments are unavailable when the login has no financial account role", async ({ page }) => {
  const mock = await mockPayments(page, { noFinancialAccess: true });
  await page.goto("/client/payments");

  await expect(page.getByText("Payments are not available for this login.")).toBeVisible();
  expect(mock.clientLedgerCalls()).toBe(0);
  expect(mock.forbiddenRequests()).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test("payments show online, cash and refund activity alongside wallet summary", async ({ page }, info) => {
  const mock = await mockPayments(page, { populated: true });
  await page.goto("/client/payments");

  const ledger = page.getByRole("region", { name: "Payments ledger" });
  await expect(ledger.getByRole("columnheader", { name: "Method / status" })).toBeVisible();
  await expect(ledger.getByText("Online booking payment")).toBeVisible();
  await expect(ledger.getByText("Cash receipt recorded")).toBeVisible();
  await expect(ledger.getByText("pay_qa_booking", { exact: true })).toBeVisible();
  await expect(ledger.getByRole("link", { name: "Open shipment SLC-QA-001" })).toHaveAttribute("href", "/client/shipments/qa-shipment");
  await expect(ledger.getByRole("columnheader", { name: "Document" })).toBeVisible();
  const bookingRow = ledger.locator("tr").filter({ hasText: "pay_qa_booking" });
  await expect(bookingRow.getByRole("link", { name: "View invoice INV-QA-001" })).toHaveAttribute("href", "/client/shipments/qa-shipment/invoice");
  await expect(bookingRow.getByRole("button", { name: /View cash receipt/ })).toHaveCount(0);
  const cashRow = ledger.locator("tr").filter({ hasText: "CR-QA-001" });
  await expect(cashRow.getByRole("button", { name: "View cash receipt CR-QA-001" })).toBeVisible();
  await expect(cashRow.getByRole("link", { name: "View invoice INV-QA-001" })).toHaveAttribute("href", "/client/shipments/qa-shipment/invoice");
  const reversalRow = ledger.locator("tr").filter({ hasText: "cash-refund-qa" });
  await expect(reversalRow.getByRole("cell").last()).not.toContainText("\u2212");
  await expect(reversalRow.getByRole("link", { name: /View invoice/ })).toHaveCount(0);
  await expect(reversalRow.getByRole("button", { name: /View cash receipt/ })).toHaveCount(0);
  await cashRow.getByRole("button", { name: "View cash receipt CR-QA-001" }).click();
  await expect.poll(() => mock.documentRequests()).toContain("/api/v1/client/documents/cash-receipts/qa-receipt/pdf");
  await expect(page.getByRole("button", { name: "Submit for verification", exact: true })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: /wallet/i })).toHaveCount(0);

  const pagination = page.getByRole("navigation", { name: "Payments ledger pages" });
  await pagination.getByRole("button", { name: "Next" }).click();
  await expect.poll(() => mock.clientLedgerRequests().some((request) => request.includes("page=2"))).toBe(true);
  await expect(ledger.getByText("Payment refund")).toBeVisible();
  await expect(ledger.getByText("refund_qa", { exact: true })).toBeVisible();
  expect(mock.forbiddenRequests()).toEqual([]);
  expect(mock.errors).toEqual([]);
  await page.screenshot({ path: info.outputPath("payments-ledger.png"), fullPage: true });
});

test("old prepaid account and credit ledger links land on the staff payments ledger", async ({ page }, info) => {
  const mock = await mockPayments(page, { staff: true });
  await page.goto("/dashboard/prepaid-accounts/offline-account");

  await expect.poll(() => new URL(page.url()).pathname).toBe("/dashboard/business-accounts/offline-account");
  expect(page.url()).toContain("tab=ledger");
  expect(page.url()).toContain("#payments-ledger");

  const ledger = page.getByRole("region", { name: "Business account payments ledger" });
  await expect(ledger.getByRole("heading", { name: "Payments ledger" })).toBeVisible();
  await expect(ledger.getByText("Online booking payment")).toBeVisible();
  await expect(ledger.getByText("pay_qa_booking", { exact: true })).toBeVisible();
  await expect(ledger.getByRole("link", { name: "Open shipment SLC-QA-001" })).toHaveAttribute("href", "/dashboard/shipments/qa-shipment");
  await expect(ledger.getByRole("columnheader", { name: "Document" })).toBeVisible();
  const cashRow = ledger.locator("tr").filter({ hasText: "CR-QA-001" });
  await expect(cashRow.getByRole("button", { name: "View cash receipt CR-QA-001" })).toBeVisible();
  await expect(cashRow.getByRole("link", { name: "View invoice INV-QA-001" })).toHaveAttribute("href", "/dashboard/shipments/qa-shipment/invoice");
  await cashRow.getByRole("button", { name: "View cash receipt CR-QA-001" }).click();
  await expect.poll(() => mock.documentRequests()).toContain("/api/v1/business-accounts/offline-account/payments-ledger/documents/cash-receipts/qa-receipt");
  await expect(page.getByRole("region", { name: "Business wallet" })).toBeVisible();
  expect(mock.staffLedgerRequests().length).toBeGreaterThan(0);
  expect(mock.forbiddenRequests()).toEqual([]);
  expect(mock.errors).toEqual([]);
  await page.screenshot({ path: info.outputPath("staff-payments-ledger.png"), fullPage: true });
});

test("only unread cash receipts receive a badge and document-row highlight", async ({ page }) => {
  await mockPayments(page, { documentCentre: true });
  await page.goto("/client/documents");

  const newReceiptRow = page.locator('[data-document-id="CASH_RECEIPT:qa-receipt"]:visible');
  const invoiceRow = page.locator('[data-document-id="BILLING_INVOICE:qa-invoice"]:visible');
  await expect(newReceiptRow).toHaveClass(/amber/);
  await expect(newReceiptRow.getByText(/New/)).toBeVisible();
  await expect(invoiceRow).not.toHaveClass(/amber/);
  await expect(invoiceRow.getByText(/New/)).toHaveCount(0);
  if (await page.evaluate(() => window.innerWidth < 1024)) await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: /Documents Centre.*1/ })).toBeVisible();
  if (await page.evaluate(() => window.innerWidth < 1024)) await page.getByRole("button", { name: "Close menu" }).click();

  await newReceiptRow.getByRole("button", { name: "View" }).click();
  await expect(newReceiptRow.getByText(/New/)).toHaveCount(0);
  await expect(newReceiptRow).not.toHaveClass(/amber/);
  if (await page.evaluate(() => window.innerWidth < 1024)) await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: "Documents Centre" })).toBeVisible();
});

test("wallet QR top-up is immediately available while staff verification remains pending", async ({ page }) => {
  const mock = await mockPayments(page, { wallet: true, multipleQr: true });
  await page.goto("/client/payments");
  const wallet = page.getByRole("region", { name: "Business wallet" });
  await expect(wallet.getByLabel("Collection account")).toHaveCount(0);
  await expect(wallet.getByText("Secondary Bank", { exact: true })).toBeVisible();
  await wallet.getByRole("button", { name: "Show another QR" }).click();
  await expect(wallet.getByText("Swiftline Bank", { exact: true })).toBeVisible();
  await wallet.getByLabel("Amount (INR)").fill("1000");
  await wallet.getByLabel("UTR / bank reference").fill("UTRQA12345");
  await wallet.getByRole("button", { name: "Submit for verification" }).click();
  await expect(wallet.getByText("Available · awaiting review", { exact: true })).toBeVisible();
  await expect(wallet.getByText("UTRQA12345", { exact: true })).toBeVisible();
  await expect(wallet.getByText("\u20b91,000.00", { exact: true })).toHaveCount(3);
  await expect(wallet.getByText("\u20b90.00", { exact: true })).toHaveCount(1);
  await expect(wallet.getByText("Available · awaiting review", { exact: true })).toBeVisible();
  await expect(wallet.getByRole("button", { name: "View acknowledgement" })).toHaveCount(0);
  const ledger = page.getByRole("region", { name: "Payments ledger" });
  await ledger.getByRole("button", { name: "Wallet activity", exact: true }).click();
  await expect.poll(() => mock.clientLedgerRequests().some(query => query.includes("view=wallet"))).toBe(true);
  expect(mock.errors).toEqual([]);
});

test("staff records a confirmed offline payment against an open wallet recovery", async ({ page }) => {
  const mock = await mockPayments(page, { wallet: true, staff: true, recoveries: true });
  await page.goto("/dashboard/payments/qr-verification?queue=recoveries");
  await page.getByRole("tab", { name: "Payment recoveries" }).click();
  const panel = page.getByRole("region", { name: "Wallet payment recoveries", exact: true });
  await expect(panel.getByRole("link", { name: "SLC-QA-009", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Record offline payment" }).click();
  const dialog = page.getByRole("dialog", { name: "SLC-QA-009", exact: true });
  await expect(dialog.getByRole("button", { name: "Confirm payment received" })).toBeDisabled();
  await dialog.getByLabel("Reference / receipt number").fill("OFFLINE-QA-123");
  await dialog.getByRole("checkbox", { name: /I confirmed this payment was received/ }).check();
  await dialog.getByRole("button", { name: "Confirm payment received" }).click();
  await expect(panel.getByText("No open payment recoveries", { exact: true })).toBeVisible();
  expect(mock.recoverySettlements()).toHaveLength(1);
  expect(mock.recoverySettlements()[0]).toMatchObject({ id: "recovery-qa", body: { amountMinor: 100000, method: "UPI", reference: "OFFLINE-QA-123", bankConfirmed: true } });
  expect(mock.errors).toEqual([]);
});

test("staff explicitly applies verified wallet funds to an open payment recovery", async ({ page }) => {
  const mock = await mockPayments(page, { wallet: true, staff: true, recoveries: true });
  await page.goto("/dashboard/payments/qr-verification?queue=recoveries");
  await page.getByRole("tab", { name: "Payment recoveries" }).click();
  const panel = page.getByRole("region", { name: "Wallet payment recoveries", exact: true });
  await panel.getByRole("button", { name: "Use wallet funds" }).click();
  const dialog = page.getByRole("dialog", { name: "SLC-QA-009", exact: true });
  await expect(dialog.getByRole("button", { name: "Apply wallet funds" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /I confirm Swiftline should apply/ }).check();
  await dialog.getByRole("button", { name: "Apply wallet funds" }).click();
  await expect(panel.getByText("No open payment recoveries", { exact: true })).toBeVisible();
  expect(mock.walletRecoveryApplications()).toHaveLength(1);
  expect(mock.walletRecoveryApplications()[0]).toMatchObject({
    id: "recovery-qa",
    body: { amountMinor: 100000, walletConfirmed: true },
  });
  expect(mock.walletRecoveryApplications()[0]?.body.idempotencyKey).toBeTruthy();
  expect(mock.errors).toEqual([]);
});

test("wallet staff approval requires bank confirmation and removes the pending row", async ({ page }) => {
  const mock = await mockPayments(page, { wallet: true, staff: true });
  await page.goto("/dashboard/payments/wallet-topups");
  await expect(page).toHaveURL(/qr-verification\?queue=wallet/);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const approve = page.getByRole("button", { name: "Approve and add funds", exact: true });
  await expect(approve).toBeDisabled();
  await page.getByRole("checkbox", { name: /I checked the bank transaction/ }).check();
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByRole("cell", { name: "UTRQA12345", exact: true })).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});


test("wallet explains opening review without presenting historical funds as available", async ({ page }, info) => {
  const mock = await mockPayments(page, { wallet: true, openingReview: true });
  await page.goto("/client/payments");
  const wallet = page.getByRole("region", { name: "Business wallet" });
  await expect(wallet.getByText("Review pending", { exact: true })).toBeVisible();
  await expect(wallet.getByText("Opening balance review required", { exact: true })).toBeVisible();
  await expect(wallet.getByText(/Previously recorded balance:.*4,374/)).toBeVisible();
  await expect(wallet.getByRole("button", { name: "Submit for verification" })).toHaveCount(0);
  await expect(wallet.getByLabel("Amount (INR)")).toHaveCount(0);
  await expect(wallet.getByRole("button", { name: "Refresh wallet" })).toHaveCount(0);
  await expect(wallet.getByText("Review pending", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("wallet-opening-review.png"), fullPage: true });
  expect(mock.errors).toEqual([]);
});

test("wallet identifies missing branch QR instead of showing a payment form", async ({ page }) => {
  await mockPayments(page, { wallet: true, missingQr: true });
  await page.goto("/client/payments");
  const wallet = page.getByRole("region", { name: "Business wallet" });
  await expect(wallet.getByText(/No active payment QR/)).toBeVisible();
  await expect(wallet.getByRole("button", { name: "Submit for verification" })).toHaveCount(0);
});

test("wallet verification stays inline with QR and refund tabs and supports bulk approval", async ({ page }, info) => {
  const mock = await mockPayments(page, { wallet: true, staff: true, multipleTopUps: true });
  await page.goto("/dashboard/payments/qr-verification");
  await page.getByRole("tab", { name: "Wallet top-ups", exact: true }).click();
  await expect(page).toHaveURL(/qr-verification\?queue=wallet/);
  for (const name of ["QR payments", "Wallet top-ups", "Refunds"]) await expect(page.getByRole("tab", { name, exact: name !== "Refunds" })).toBeVisible();
  const panel = page.getByRole("region", { name: "Wallet top-up verification", exact: true });
  const walletStatuses = page.getByRole("tablist", { name: "Wallet top-up status", exact: true });
  await expect(page.getByRole("tab", { name: "Wallet top-ups", exact: true })).toHaveAccessibleDescription("Awaiting review: 2");
  await expect(walletStatuses.getByRole("tab", { name: "Awaiting review", exact: true })).toHaveAccessibleDescription("Requests: 2");
  await panel.getByRole("checkbox", { name: "Select all wallet top-ups awaiting review" }).check();
  await panel.getByRole("button", { name: "Verify selected" }).click();
  const dialog = page.getByRole("dialog", { name: "Review wallet top-ups", exact: true });
  await expect(dialog.getByText("UTR: UTRQA12345", { exact: true })).toBeVisible();
  await expect(dialog.getByText("UTR: UTRQA67890", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Approve and add funds" })).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Approve and add funds" }).click();
  await expect(panel.getByText("No top-up requests found.")).toBeVisible();
  expect(mock.reviewedWalletIds()).toEqual(["topup-qa", "topup-qa-2"]);
  await expect(page.getByRole("tab", { name: "Wallet top-ups", exact: true })).toHaveAccessibleDescription("Awaiting review: 0");
  await walletStatuses.getByRole("tab", { name: "Approved", exact: true }).click();
  await expect(walletStatuses.getByRole("tab", { name: "Approved", exact: true })).toHaveAccessibleDescription("Requests: 2");
  await expect(panel.getByText("UTRQA12345", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("wallet-verification-tabs.png"), fullPage: true });
  await page.getByRole("tab", { name: "Refunds" }).click();
  await expect(page.getByRole("tab", { name: "Wallet top-ups", exact: true })).toBeVisible();
  await expect(page.getByText("Nothing awaiting verification", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "QR payments", exact: true }).click();
  await expect(page.getByText("Nothing waiting for review", { exact: true })).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test("wallet verification retains failed selections without retrying successful approvals", async ({ page }) => {
  const mock = await mockPayments(page, { wallet: true, staff: true, multipleTopUps: true, failTopUpReview: true });
  await page.goto("/dashboard/payments/qr-verification?queue=wallet");
  const panel = page.getByRole("region", { name: "Wallet top-up verification", exact: true });
  await panel.getByRole("checkbox", { name: "Select all wallet top-ups awaiting review" }).check();
  await panel.getByRole("button", { name: "Verify selected" }).click();
  const dialog = page.getByRole("dialog", { name: "Review wallet top-ups", exact: true });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Approve and add funds" }).click();
  await expect(panel.getByRole("checkbox", { name: "Select wallet top-up UTRQA67890", exact: true })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Select wallet top-up UTRQA12345", exact: true })).toHaveCount(0);
  expect(mock.reviewedWalletIds()).toEqual(["topup-qa", "topup-qa-2"]);
  await panel.getByRole("button", { name: "Reject selected" }).click();
  const rejectDialog = page.getByRole("dialog", { name: "Review wallet top-up", exact: true });
  await expect(rejectDialog.getByRole("button", { name: "Reject", exact: true })).toBeDisabled();
  await rejectDialog.getByRole("button", { name: "Close", exact: true }).click();
  expect(mock.errors).toEqual([]);
});

test("wallet verification rejects selected requests with a reason and clears selection on status changes", async ({ page }) => {
  const mock = await mockPayments(page, { wallet: true, staff: true, multipleTopUps: true });
  await page.goto("/dashboard/payments/qr-verification?queue=wallet");
  const panel = page.getByRole("region", { name: "Wallet top-up verification", exact: true });
  await panel.getByRole("checkbox", { name: "Select all wallet top-ups awaiting review" }).check();
  await page.getByRole("tablist", { name: "Wallet top-up status", exact: true }).getByRole("tab", { name: "Rejected", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Reject selected", exact: true })).toHaveCount(0);
  await page.getByRole("tablist", { name: "Wallet top-up status", exact: true }).getByRole("tab", { name: "Awaiting review", exact: true }).click();
  await panel.getByRole("checkbox", { name: "Select all wallet top-ups awaiting review" }).check();
  await panel.getByRole("button", { name: "Reject selected", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Review wallet top-ups", exact: true });
  await expect(dialog.getByRole("button", { name: "Reject", exact: true })).toBeDisabled();
  await dialog.getByLabel("Rejection reason").fill("No matching bank transfers found.");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(panel.getByText("No top-up requests found.")).toBeVisible();
  expect(mock.reviewedWalletIds()).toEqual(["topup-qa", "topup-qa-2"]);
  await page.getByRole("tablist", { name: "Wallet top-up status", exact: true }).getByRole("tab", { name: "Rejected", exact: true }).click();
  await expect(panel.getByText("No matching bank transfers found.", { exact: true })).toHaveCount(2);
  expect(mock.errors).toEqual([]);
});


for (const staff of [false, true]) {
  test(`fresh-start ${staff ? "staff" : "client"} wallet is zero with historical invoice payments kept separately`, async ({ page }, info) => {
    const mock = await mockPayments(page, { wallet: true, freshStart: true, staff });
    await page.goto(staff ? "/dashboard/business-accounts/offline-account?tab=ledger#payments-ledger" : "/client/payments");
    const wallet = page.getByRole("region", { name: "Business wallet", exact: true });
    await expect(wallet.getByText("Opening balance review required", { exact: true })).toHaveCount(0);
    await expect(wallet.getByText("Review pending", { exact: true })).toHaveCount(0);
    await expect(wallet.getByText("\u20b90.00", { exact: true })).toHaveCount(3);
    await expect(wallet.getByLabel("Amount (INR)")).toBeEnabled();
    await expect(page.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0);
    await expect(wallet.getByRole("button", { name: "Refresh wallet", exact: true })).toHaveCount(0);
    await expect(wallet.getByLabel("Collection account")).toHaveCount(0);
    const qr = await wallet.getByRole("img", { name: "Payment QR for Swiftline Bank", exact: true }).boundingBox();
    const amount = await wallet.getByLabel("Amount (INR)").boundingBox();
    const reference = await wallet.getByLabel("UTR / bank reference").boundingBox();
    expect(qr && amount && reference).toBeTruthy();
    expect(qr!.y + qr!.height).toBeLessThan(amount!.y);
    expect(qr!.width).toBeGreaterThanOrEqual(192);
    if (!info.project.name.includes("mobile")) expect(Math.abs(amount!.y - reference!.y)).toBeLessThan(2);
    const balances = await Promise.all(["Available to book", "Wallet total", "Held for bookings"].map(label => wallet.getByText(label, { exact: true }).boundingBox()));
    expect(balances.every(Boolean)).toBe(true);
    if (!info.project.name.includes("mobile")) {
      expect(balances[0]!.x).toBeLessThan(balances[1]!.x);
      expect(balances[1]!.x).toBeLessThan(balances[2]!.x);
      expect(Math.abs(balances[0]!.y - balances[2]!.y)).toBeLessThan(2);
    }
    await wallet.locator(":scope > div").first().screenshot({ path: info.outputPath("wallet-balances.png") });
    const ledger = page.getByRole("region", { name: staff ? "Business account payments ledger" : "Payments ledger", exact: true });
    await expect(ledger.getByText("Previous booking payment", { exact: true })).toBeVisible();
    await expect(ledger.getByRole("link", { name: "View invoice INV-HISTORY-001", exact: true })).toBeVisible();
    await ledger.getByRole("button", { name: "Wallet activity", exact: true }).click();
    await expect(ledger.getByText("Previous booking payment", { exact: true })).toHaveCount(0);
    await expect(ledger.getByText("No payments found.", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("fresh-start-wallet.png"), fullPage: true });
    expect(mock.errors).toEqual([]);
  });
}
