import type { Request, Response } from "express";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { z } from "zod";
import { canAccessBranch } from "../middleware/branchAccess.middleware.js";
import { BusinessAccountMember, shipmentBookingRoles } from "../models/businessAccountMember.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { ShipmentFunding } from "../models/shipmentFunding.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { createShipmentQrPaymentSubmission, getBranchPaymentQrOptions } from "../services/prepaid/shipmentQrPayments.service.js";
import { buildPricingHash } from "../services/shipmentCostEstimate.service.js";
import { buildPricingInputFromDraft, calculateShipmentPricingEstimate } from "../services/shipmentPricing.service.js";
import { getTenantContext } from "../services/tenantScope.service.js";

const submitSchema = z.object({
  utr: z.string().trim().min(4, "Enter the bank reference or UTR shown by your payment app.").max(120),
  amountPaidMinor: z.number().int().positive("Enter the amount you paid."),
  acceptedPricingHash: z.string().trim().min(1).max(128),
  skipDpdLabel: z.boolean().optional()
});

function userIdFrom(request: Request) {
  const id = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return id && mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : null;
}

async function loadDraft(request: Request, client: boolean) {
  const userId = userIdFrom(request);
  const draftId = String(request.params.id ?? "");
  if (!userId || !mongoose.Types.ObjectId.isValid(draftId)) return null;
  const draft = await ShipmentDraft.findOne({
    _id: draftId,
    bookingState: { $in: ["EDITABLE", "BOOKING"] },
    deletedAt: null
  }).exec();
  if (!draft) return null;
  if (client) {
    const membership = await BusinessAccountMember.findOne({
      user: userId,
      businessAccount: draft.businessAccountId,
      status: "active",
      role: { $in: shipmentBookingRoles }
    }).select("assignedBranches role").lean().exec();
    if (!membership) return null;
    if (
      membership.role !== "account_owner"
      && membership.role !== "account_admin"
      && membership.assignedBranches.length
      && !membership.assignedBranches.some((branchId) => String(branchId) === String(draft.branchId))
    ) return null;
  } else if (!canAccessBranch(request, draft.branchId)) {
    return null;
  }
  return { draft, userId };
}

function serialize(payment: InstanceType<typeof ShipmentQrPayment>) {
  return {
    id: String(payment._id),
    shipmentDraftId: String(payment.shipmentDraftId),
    paymentPurpose: payment.paymentPurpose ?? "SHIPMENT_BOOKING",
    amendmentId: payment.amendmentId ? String(payment.amendmentId) : null,
    amountMinor: payment.amountMinor,
    amountPaidMinor: payment.amountPaidMinor,
    currency: payment.currency,
    pricingHash: payment.pricingHash,
    utr: payment.utr,
    status: payment.status,
    attemptNumber: payment.attemptNumber,
    submittedAt: payment.submittedAt,
    rejectionReason: payment.rejectionReason
  };
}

async function paymentContext(request: Request, client: boolean) {
  const access = await loadDraft(request, client);
  if (!access) return null;
  const [qrAccounts, funding, existing] = await Promise.all([
    getBranchPaymentQrOptions(access.draft.branchId),
    ShipmentFunding.findOne({ shipmentDraftId: access.draft._id }).select("source status sourceReferenceId").lean().exec(),
    ShipmentQrPayment.findOne({ shipmentDraftId: access.draft._id, amendmentId: null }).sort({ attemptNumber: -1 }).lean().exec()
  ]);
  const pricing = await calculateShipmentPricingEstimate(buildPricingInputFromDraft(access.draft));
  const pricingHash = pricing.missingRate ? "" : buildPricingHash(pricing);
  const qrFundingApproved = funding?.source === "STATIC_QR" && funding.status === "COMPLETED";
  return {
    ...access,
    qrAccounts,
    pricing,
    pricingHash,
    qrFundingApproved,
    payment: existing ? {
      id: String(existing._id),
      amountMinor: existing.amountMinor,
      amountPaidMinor: existing.amountPaidMinor,
      currency: existing.currency,
      utr: existing.utr,
      status: existing.status,
      attemptNumber: existing.attemptNumber,
      submittedAt: existing.submittedAt,
      rejectionReason: existing.rejectionReason
    } : null
  };
}

async function getConfig(request: Request, response: Response, client: boolean) {
  const context = await paymentContext(request, client);
  if (!context) return response.status(404).json({ success: false, message: "Shipment draft not found" });
  if (!context.qrAccounts.length) {
    return response.status(409).json({
      success: false,
      code: "QR_PAYMENT_UNAVAILABLE",
      message: "Static QR payment is not configured for this branch yet."
    });
  }
  if (context.qrFundingApproved) {
    return response.status(409).json({ success: false, code: "QR_PAYMENT_ALREADY_PAID", message: "This shipment is already paid." });
  }
  return response.status(200).json({
    success: true,
    qrAccounts: context.qrAccounts,
    amountMinor: Math.round(context.pricing.totalAmount * 100),
    currency: "INR",
    pricingHash: context.pricingHash,
    payment: context.payment
  });
}

async function submit(request: Request, response: Response, client: boolean) {
  const parsed = submitSchema.safeParse(request.body ?? {});
  if (!parsed.success) return response.status(400).json({ success: false, message: parsed.error.issues[0]?.message ?? "Check the payment details." });
  const context = await paymentContext(request, client);
  if (!context) return response.status(404).json({ success: false, message: "Shipment draft not found" });
  if (!context.pricingHash) return response.status(409).json({ success: false, message: "Rates are not available for this shipment." });
  if (parsed.data.acceptedPricingHash !== context.pricingHash) {
    return response.status(409).json({
      success: false,
      code: "SHIPMENT_PRICE_CHANGED",
      message: "The shipment price changed. Review the updated total before paying.",
      pricingHash: context.pricingHash,
      amountMinor: Math.round(context.pricing.totalAmount * 100)
    });
  }
  if (context.qrFundingApproved) {
    return response.status(409).json({ success: false, code: "QR_PAYMENT_ALREADY_PAID", message: "This shipment is already paid." });
  }
  const idempotencyKey = request.header("Idempotency-Key")?.trim() ?? "";
  if (!idempotencyKey || idempotencyKey.length > 160) {
    return response.status(400).json({ success: false, message: "Idempotency-Key header is required." });
  }
  try {
    const payment = await createShipmentQrPaymentSubmission({
      audience: client ? "CLIENT" : "STAFF",
      shipmentDraftId: context.draft._id as mongoose.Types.ObjectId,
      branchId: context.draft.branchId,
      businessAccountId: context.draft.businessAccountId,
      amountMinor: Math.round(context.pricing.totalAmount * 100),
      amountPaidMinor: parsed.data.amountPaidMinor,
      pricingHash: context.pricingHash,
      pricingRevision: context.draft.__v ?? 0,
      utr: parsed.data.utr,
      idempotencyKey,
      submittedBy: context.userId
    });
    return response.status(201).json({
      success: true,
      message: "Payment reference submitted. Complete the booking to generate labels; Operations will verify the payment.",
      payment: serialize(payment)
    });
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode ?? 409;
    return response.status(status).json({
      success: false,
      code: (error as { code?: string }).code ?? "QR_PAYMENT_FAILED",
      message: error instanceof Error ? error.message : "The payment reference could not be saved."
    });
  }
}

export function getClientShipmentQrPayment(request: Request, response: Response) {
  return getConfig(request, response, true);
}

export function submitClientShipmentQrPayment(request: Request, response: Response) {
  return submit(request, response, true);
}

export function getStaffShipmentQrPayment(request: Request, response: Response) {
  return getConfig(request, response, false);
}

export function submitStaffShipmentQrPayment(request: Request, response: Response) {
  return submit(request, response, false);
}

async function loadAmendment(request: Request, client: boolean) {
  const userId = userIdFrom(request);
  const amendmentId = String(request.params.id ?? "");
  if (!userId || !mongoose.Types.ObjectId.isValid(amendmentId) || getTenantContext()?.kind === "OPERATOR") return null;
  const amendment = await ShipmentAmendment.findById(amendmentId).exec();
  if (!amendment) return null;
  if (client) {
    const membership = await BusinessAccountMember.findOne({
      user: userId,
      businessAccount: amendment.businessAccountId,
      status: "active",
      role: { $in: shipmentBookingRoles }
    }).select("assignedBranches role").lean().exec();
    if (!membership) return null;
    if (
      membership.role !== "account_owner"
      && membership.role !== "account_admin"
      && membership.assignedBranches.length
      && !membership.assignedBranches.some((branchId) => String(branchId) === String(amendment.branchId))
    ) return null;
  } else if (!canAccessBranch(request, amendment.branchId)) {
    return null;
  }
  return { amendment, userId };
}

function amendmentPricingHash(amendment: InstanceType<typeof ShipmentAmendment>) {
  return createHash("sha256").update(JSON.stringify({
    amendmentId: String(amendment._id),
    paymentAmountMinor: amendment.paymentAmountMinor,
    pricingImpact: amendment.pricingImpact
  })).digest("hex");
}

async function amendmentPaymentContext(request: Request, client: boolean) {
  const access = await loadAmendment(request, client);
  if (!access) return null;
  const [qrAccounts, payment] = await Promise.all([
    getBranchPaymentQrOptions(access.amendment.branchId),
    ShipmentQrPayment.findOne({ amendmentId: access.amendment._id }).sort({ attemptNumber: -1 }).exec()
  ]);
  return { ...access, qrAccounts, payment, pricingHash: amendmentPricingHash(access.amendment) };
}

async function getAmendmentConfig(request: Request, response: Response, client: boolean) {
  const context = await amendmentPaymentContext(request, client);
  if (!context) return response.status(404).json({ success: false, message: "Amendment not found" });
  if (!context.qrAccounts.length) {
    return response.status(409).json({ success: false, code: "QR_PAYMENT_UNAVAILABLE", message: "Static QR payment is not configured for this branch yet." });
  }
  if (context.amendment.paymentStatus === "SECURED" || context.amendment.paymentStatus === "COMPLETED") {
    return response.status(409).json({ success: false, code: "QR_PAYMENT_ALREADY_PAID", message: "This amendment payment is already secured." });
  }
  if (context.amendment.status !== "AWAITING_PAYMENT" || context.amendment.paymentAmountMinor <= 0) {
    return response.status(409).json({ success: false, message: "This amendment is not awaiting payment." });
  }
  return response.status(200).json({
    success: true,
    qrAccounts: context.qrAccounts,
    amountMinor: context.amendment.paymentAmountMinor,
    currency: "INR",
    pricingHash: context.pricingHash,
    payment: context.payment ? serialize(context.payment) : null
  });
}

async function submitAmendment(request: Request, response: Response, client: boolean) {
  const parsed = submitSchema.safeParse(request.body ?? {});
  if (!parsed.success) return response.status(400).json({ success: false, message: parsed.error.issues[0]?.message ?? "Check the payment details." });
  const context = await amendmentPaymentContext(request, client);
  if (!context) return response.status(404).json({ success: false, message: "Amendment not found" });
  if (parsed.data.acceptedPricingHash !== context.pricingHash) {
    return response.status(409).json({ success: false, code: "SHIPMENT_PRICE_CHANGED", message: "The amendment changed. Refresh it before paying." });
  }
  const idempotencyKey = request.header("Idempotency-Key")?.trim() ?? "";
  if (!idempotencyKey || idempotencyKey.length > 160) {
    return response.status(400).json({ success: false, message: "Idempotency-Key header is required." });
  }
  try {
    const payment = await createShipmentQrPaymentSubmission({
      audience: client ? "CLIENT" : "STAFF",
      shipmentDraftId: context.amendment.shipmentDraftId,
      amendmentId: context.amendment._id as mongoose.Types.ObjectId,
      branchId: context.amendment.branchId,
      businessAccountId: context.amendment.businessAccountId,
      amountMinor: context.amendment.paymentAmountMinor,
      amountPaidMinor: parsed.data.amountPaidMinor,
      pricingHash: context.pricingHash,
      pricingRevision: 0,
      utr: parsed.data.utr,
      idempotencyKey,
      submittedBy: context.userId
    });
    return response.status(201).json({
      success: true,
      message: "Payment reference submitted. The amendment can be reviewed after Operations verifies it.",
      payment: serialize(payment)
    });
  } catch (error) {
    return response.status((error as { statusCode?: number }).statusCode ?? 409).json({
      success: false,
      code: (error as { code?: string }).code ?? "QR_PAYMENT_FAILED",
      message: error instanceof Error ? error.message : "The payment reference could not be saved."
    });
  }
}

export function getStaffAmendmentQrPayment(request: Request, response: Response) {
  return getAmendmentConfig(request, response, false);
}

export function submitStaffAmendmentQrPayment(request: Request, response: Response) {
  return submitAmendment(request, response, false);
}

export function getClientAmendmentQrPayment(request: Request, response: Response) {
  return getAmendmentConfig(request, response, true);
}

export function submitClientAmendmentQrPayment(request: Request, response: Response) {
  return submitAmendment(request, response, true);
}
