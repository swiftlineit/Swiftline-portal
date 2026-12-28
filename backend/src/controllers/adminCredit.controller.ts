import type { Request, Response } from "express";
import mongoose from "mongoose";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { excludeSentinel } from "../services/individualCustomer.service.js";
import { BusinessCreditAccount, creditAccountStatusValues, type CreditAccountStatus, type IBusinessCreditAccount } from "../models/businessCreditAccount.model.js";
import { CreditLimitHistory } from "../models/creditLimitHistory.model.js";
import { ShipmentInvoice } from "../models/shipmentInvoice.model.js";
import { CreditLimitIncreaseRequest } from "../models/creditLimitIncreaseRequest.model.js";
import {
  ensureCreditAccount, serializeCreditAccount, serializeLimitIncrease
} from "../services/creditAccount.service.js";
import { getCreditRestrictionState } from "../services/creditOverdue.service.js";
import { getCreditBillingSummary } from "../services/creditBilling.summary.service.js";
import { operationsBranchIds } from "../middleware/operationsBranchAccess.middleware.js";
import { getOperatorContext } from "../middleware/operatorContext.middleware.js";

const creditClientHref = "/client/credit#credit-summary";

function accountId(request: Request) {
  const id = typeof request.params.businessAccountId === "string" ? request.params.businessAccountId : "";
  return mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null;
}

function businessSummary(account: { _id: unknown; accountId: string; status: string; company: { companyName?: string }; kycReview?: { overallStatus?: string }; agreementStatus?: string; depositStatus?: string }) {
  return {
    id: String(account._id), accountId: account.accountId, status: account.status,
    companyName: account.company.companyName || account.accountId,
    kycStatus: account.kycReview?.overallStatus || "documents_pending",
    agreementStatus: account.agreementStatus || "not_generated",
    depositStatus: account.depositStatus || "not_required"
  };
}

async function serializeAdminCreditAccount(account: InstanceType<typeof BusinessCreditAccount>) {
  const serialized = serializeCreditAccount(account);
  const restriction = await getCreditRestrictionState({
    businessAccountId: account.businessAccountId,
    gracePeriodDays: account.gracePeriodDays,
    maxOverdueDays: account.maxOverdueDays
  });
  const availableBookingCapacityMinor = restriction.level === "ALL_BOOKINGS_BLOCKED"
    ? 0
    : restriction.level === "CREDIT_BLOCKED"
      ? serialized.availableAdvanceMinor
      : serialized.availableBookingCapacityMinor;

  return {
    ...serialized,
    availableBookingCapacityMinor,
    restriction,
    billing: await getCreditBillingSummary(account.businessAccountId)
  };
}

export async function listAdminCreditAccounts(request: Request, response: Response): Promise<Response> {
  const requestedStatus = typeof request.query.status === "string" ? request.query.status.toUpperCase() : "";
  const statusFilter = creditAccountStatusValues.includes(requestedStatus as CreditAccountStatus)
    ? requestedStatus as CreditAccountStatus
    : "";

  // The individual-shipment sentinel is approved but is not a customer: it must
  // never be offered a credit account.
  const assignedBranchIds = operationsBranchIds(request);
  const branchScope = assignedBranchIds === null
    ? {}
    : {
        assignedBranch: {
          $in: assignedBranchIds
            .filter((branchId) => mongoose.Types.ObjectId.isValid(branchId))
            .map((branchId) => new mongoose.Types.ObjectId(branchId))
        }
      };
  const businesses = await BusinessAccount.find(excludeSentinel({
    status: { $in: ["approved", "active"] },
    ...branchScope
  }))
    .select("accountId status company.companyName kycReview.overallStatus agreementStatus depositStatus")
    .sort({ updatedAt: -1 }).lean().exec();
  const creditAccounts = await BusinessCreditAccount.find({ businessAccountId: { $in: businesses.map((account) => account._id) } }).exec();
  const byBusinessId = new Map(creditAccounts.map((account) => [String(account.businessAccountId), account]));
  const openRequests = await CreditLimitIncreaseRequest.find({
    businessAccountId: { $in: businesses.map((account) => account._id) },
    status: "PENDING"
  }).lean().exec();
  const requestByBusinessId = new Map(openRequests.map((item) => [String(item.businessAccountId), serializeLimitIncrease(item)]));
  const allAccounts = await Promise.all(businesses.map(async (business) => {
    const account = byBusinessId.get(String(business._id));
    return account
      ? {
          ...await serializeAdminCreditAccount(account),
          businessAccount: businessSummary(business),
          limitIncreaseRequest: requestByBusinessId.get(String(business._id)) ?? null
        }
      // A business with no facility yet still fills every column, because the
      // money formatter renders a missing figure as "Restricted" - which would
      // read as withheld data rather than the zero it actually is.
      : {
          id: "", businessAccountId: String(business._id), status: "NOT_REQUESTED", currency: "INR",
          requestedCreditLimitMinor: 0, approvedCreditLimitMinor: 0, usedCreditMinor: 0,
          unbilledCreditMinor: 0, invoicedOutstandingMinor: 0, totalOwedMinor: 0,
          availableCreditMinor: 0, availableAdvanceMinor: 0, availableBookingCapacityMinor: 0,
          paymentTermsDays: 30, billingCycle: "MONTHLY", businessAccount: businessSummary(business)
        };
  }));
  // The credit facility's status only exists after the businesses/credit-accounts
  // join above, so filtering happens in memory rather than as a DB query.
  const creditAccountsResult = statusFilter
    ? allAccounts.filter((account) => account.status === statusFilter)
    : allAccounts;
  return response.status(200).json({ success: true, creditAccounts: creditAccountsResult });
}

/**
 * Shipments booked but not yet collected, and what they are worth.
 *
 * Billing starts at collection, so these are charges that exist but cannot
 * reach a statement yet. Without a figure for them the money is invisible: it
 * is absent from Billed Outstanding, absent from Total Owed, and shows up only
 * as an account that quietly bills less than it should.
 */
async function summarizeAwaitingCollection(businessAccountId: mongoose.Types.ObjectId) {
  const invoices = await ShipmentInvoice.find({
    businessAccountId,
    chargeFinalizedAt: null,
    billingStatementId: null,
    status: "ISSUED",
    paymentStatus: { $ne: "VOID" },
    creditOutstandingMinor: { $gt: 0 }
  }).select("creditOutstandingMinor issuedAt").lean().exec();

  const oldestIssuedAt = invoices.reduce<Date | null>(
    (oldest, invoice) => (!oldest || invoice.issuedAt < oldest ? invoice.issuedAt : oldest),
    null
  );

  return {
    count: invoices.length,
    valueMinor: invoices.reduce((total, invoice) => total + invoice.creditOutstandingMinor, 0),
    oldestIssuedAt
  };
}

/** The open increase request for one account, so the reviewer sees what was asked for. */
async function openLimitIncrease(businessAccountId: mongoose.Types.ObjectId) {
  const pending = await CreditLimitIncreaseRequest.findOne({ businessAccountId, status: "PENDING" }).lean().exec();
  return pending ? serializeLimitIncrease(pending) : null;
}

export async function getAdminCreditAccount(request: Request, response: Response): Promise<Response> {
  const businessAccountId = accountId(request);
  if (!businessAccountId) return response.status(404).json({ success: false, message: "Business account not found." });
  const business = await BusinessAccount.findById(businessAccountId).exec();
  if (!business) return response.status(404).json({ success: false, message: "Business account not found." });
  const account = getOperatorContext(request)?.accessMode === "PLATFORM_SUPPORT"
    ? await BusinessCreditAccount.findOne({ businessAccountId }).exec()
    : await ensureCreditAccount(businessAccountId);
  if (!account) return response.status(404).json({ success: false, message: "Credit account not found." });
  const history = await CreditLimitHistory.find({ businessAccountId }).sort({ changedAt: -1 }).limit(50).lean().exec();
  const summary = businessSummary(business);
  return response.status(200).json({
    success: true,
    creditAccount: { ...await serializeAdminCreditAccount(account), businessAccount: summary },
    businessAccount: summary,
    awaitingCollection: await summarizeAwaitingCollection(businessAccountId),
    limitIncreaseRequest: await openLimitIncrease(businessAccountId),
    limitHistory: history
  });
}

function retiredCreditFacility(response: Response, message: string) {
  return response.status(410).json({
    success: false,
    code: "CREDIT_FACILITY_RETIRED",
    message
  });
}

export async function approveAdminCreditAccount(_request: Request, response: Response): Promise<Response> {
  return retiredCreditFacility(response, "New Swiftline credit facilities are no longer available. Business accounts pay online or by cash receipt when booking.");
}

export async function activateAdminCreditAccount(_request: Request, response: Response): Promise<Response> {
  return retiredCreditFacility(response, "New Swiftline credit facilities are no longer available. Business accounts pay online or by cash receipt when booking.");
}

export async function suspendAdminCreditAccount(_request: Request, response: Response): Promise<Response> {
  return retiredCreditFacility(response, "Swiftline credit facilities are retired. Historical balances remain available for collection; new shipments require payment when booking.");
}

export async function reactivateAdminCreditAccount(_request: Request, response: Response): Promise<Response> {
  return retiredCreditFacility(response, "Swiftline business accounts pay online or by cash receipt when booking. Historical credit balances remain available for collection.");
}

export async function closeAdminCreditAccount(_request: Request, response: Response): Promise<Response> {
  return retiredCreditFacility(response, "Swiftline credit facilities are retired. Historical balances remain available for collection; new shipments require payment when booking.");
}

export async function rejectAdminCreditAccount(_request: Request, response: Response): Promise<Response> {
  return retiredCreditFacility(response, "Swiftline credit facilities are retired. Historical balances remain available for collection; new shipments require payment when booking.");
}
