import type { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { BusinessAccountMember, financialRoles } from "../models/businessAccountMember.model.js";
import { PaymentTermsAcceptance } from "../models/paymentTerms.model.js";
import { CreditLimitIncreaseRequest } from "../models/creditLimitIncreaseRequest.model.js";
import {
  ensureCreditAccount, getCurrentPaymentTerms,
  canAccessCreditFinancials, getMemberCreditPermissions, serializeCreditAccount, serializeLimitIncrease
} from "../services/creditAccount.service.js";
import { getCreditRestrictionState } from "../services/creditOverdue.service.js";
import { getCreditBillingSummary } from "../services/creditBilling.summary.service.js";

const acceptTermsSchema = z.object({
  businessAccountId: z.string().trim().min(1),
  termsVersion: z.string().trim().min(1),
  paymentReference: z.string().trim().max(120).optional().default("")
});

function userId(request: Request) {
  const id = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return id && mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : null;
}

async function membershipFor(request: Request, businessAccountId: string) {
  const currentUserId = userId(request);
  if (!currentUserId || !mongoose.Types.ObjectId.isValid(businessAccountId)) return null;
  const membership = await BusinessAccountMember.findOne({
    user: currentUserId,
    businessAccount: new mongoose.Types.ObjectId(businessAccountId),
    status: "active"
  }).exec();
  if (!membership) return null;
  const account = await BusinessAccount.findById(membership.businessAccount)
    .select("tenantId status suspension.mode").lean().exec();
  return account && !account.tenantId
    && !(account.status === "suspended" && account.suspension?.mode === "SECURITY_LOCK")
    ? membership : null;
}

export async function getClientCreditSummary(request: Request, response: Response): Promise<Response> {
  const businessAccountId = typeof request.query.businessAccountId === "string" ? request.query.businessAccountId : "";
  const membership = await membershipFor(request, businessAccountId);
  if (!membership) return response.status(404).json({ success: false, message: "Business account access was not found." });

  const account = await ensureCreditAccount(membership.businessAccount);
  const business = await BusinessAccount.findById(membership.businessAccount)
    .select("accountId status company.companyName kycReview.overallStatus agreementStatus depositStatus")
    .lean()
    .exec();
  if (!business) return response.status(404).json({ success: false, message: "Business account was not found." });

  const permissions = getMemberCreditPermissions(membership.role, membership.creditPermissions);
  const canViewBalances = permissions.includes("viewCreditBalance");
  const serialized = serializeCreditAccount(account);
  const restriction = await getCreditRestrictionState({
    businessAccountId: membership.businessAccount,
    gracePeriodDays: account.gracePeriodDays,
    maxOverdueDays: account.maxOverdueDays
  });
  const effectiveBookingCapacityMinor = business.status === "suspended" || restriction.level === "ALL_BOOKINGS_BLOCKED"
    ? 0
    : restriction.level === "CREDIT_BLOCKED"
      ? serialized.availableAdvanceMinor
      : serialized.availableBookingCapacityMinor;
  const businessAccount = {
    id: String(business._id),
    accountId: business.accountId,
    companyName: business.company.companyName,
    status: business.status,
    kycStatus: business.kycReview.overallStatus,
    agreementStatus: business.agreementStatus,
    depositStatus: business.depositStatus
  };

  /**
   * The three billing figures that are not on the credit account itself.
   *
   * Overdue and next-due live on statements, and the last payment on the
   * payment ledger, so a billing summary that only read the credit account
   * could show a limit and a balance but never answer "how much is late" or
   * "when is the next bill due"- the two questions a finance user opens this
   * page to ask. Only fetched for a caller allowed to see balances.
   */
  const billing = canViewBalances
    ? await getCreditBillingSummary(membership.businessAccount)
    : null;

  return response.status(200).json({
    success: true,
    permissions,
    financialAccess: canAccessCreditFinancials(membership.role),
    creditAccount: canViewBalances ? {
      ...serialized,
      billing,
      canUseCredit: serialized.status === "ACTIVE" && business.status !== "suspended"
        && permissions.includes("useCreditPayment")
        && !["CREDIT_BLOCKED", "ALL_BOOKINGS_BLOCKED"].includes(restriction.level),
      availableBookingCapacityMinor: effectiveBookingCapacityMinor,
      restriction,
      businessAccount
    } : {
      id: serialized.id,
      businessAccountId: serialized.businessAccountId,
      status: serialized.status,
      currency: serialized.currency,
      paymentTermsDays: serialized.paymentTermsDays,
      billingCycle: serialized.billingCycle,
      validUntil: serialized.validUntil,
      canUseCredit: serialized.status === "ACTIVE" && business.status !== "suspended"
        && permissions.includes("useCreditPayment")
        && !["CREDIT_BLOCKED", "ALL_BOOKINGS_BLOCKED"].includes(restriction.level),
      restriction,
      businessAccount
    }
  });
}

export async function requestClientCredit(request: Request, response: Response): Promise<Response> {
  if (!userId(request)) return response.status(401).json({ success: false, message: "Please sign in again." });
  return response.status(410).json({ success: false, code: "CREDIT_FACILITY_RETIRED", message: "New Swiftline credit facilities are no longer available. Pay online or record a cash receipt when booking." });
}
export async function getClientPaymentTerms(_request: Request, response: Response): Promise<Response> {
  return response.status(200).json({ success: true, terms: await getCurrentPaymentTerms() });
}

export async function acceptClientPaymentTerms(request: Request, response: Response): Promise<Response> {
  const currentUserId = userId(request);
  if (!currentUserId) return response.status(401).json({ success: false, message: "Please sign in again." });
  const parsed = acceptTermsSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ success: false, message: "Payment terms acceptance is incomplete." });
  const membership = await membershipFor(request, parsed.data.businessAccountId);
  if (!membership) return response.status(404).json({ success: false, message: "Business account access was not found." });
  if (!financialRoles.includes(membership.role)) {
    return response.status(403).json({ success: false, message: "Your account role cannot make payments for this business account." });
  }
  const currentTerms = await getCurrentPaymentTerms();
  if (parsed.data.termsVersion !== currentTerms.version) {
    return response.status(409).json({ success: false, message: "Payment terms changed. Review the latest version before continuing." });
  }

  await PaymentTermsAcceptance.findOneAndUpdate(
    { businessAccountId: membership.businessAccount, userId: currentUserId, termsVersion: currentTerms.version, paymentReference: parsed.data.paymentReference },
    { $setOnInsert: { acceptedAt: new Date(), ipAddress: request.ip || "unknown", userAgent: request.get("user-agent") || "" } },
    { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }
  ).exec();
  return response.status(200).json({ success: true, message: "Payment terms acceptance recorded." });
}

/**
 * The open increase request for an account, if there is one.
 *
 * Returned alongside the summary so the client page can show "under review"
 * instead of offering the form again, and so the amount asked for is visible
 * while it waits.
 */
export async function getClientCreditLimitIncrease(request: Request, response: Response): Promise<Response> {
  const businessAccountId = typeof request.query.businessAccountId === "string" ? request.query.businessAccountId : "";
  const membership = await membershipFor(request, businessAccountId);
  if (!membership) return response.status(404).json({ success: false, message: "Business account access was not found." });

  const pending = await CreditLimitIncreaseRequest.findOne({
    businessAccountId: membership.businessAccount,
    status: "PENDING"
  }).lean().exec();

  return response.status(200).json({ success: true, request: pending ? serializeLimitIncrease(pending) : null });
}

export async function requestClientCreditLimitIncrease(request: Request, response: Response): Promise<Response> {
  if (!userId(request)) return response.status(401).json({ success: false, message: "Please sign in again." });
  return response.status(410).json({ success: false, code: "CREDIT_FACILITY_RETIRED", message: "New Swiftline credit facilities are no longer available. Pay online or record a cash receipt when booking." });
}
