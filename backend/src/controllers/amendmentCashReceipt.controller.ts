import type { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { canAccessBranch } from "../middleware/branchAccess.middleware.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { User } from "../models/user.model.js";
import { getTenantContext } from "../services/tenantScope.service.js";
import {
  amendmentPaymentPricingHash,
  finalizeAmendmentCashReceipt,
  getAmendmentCashReceipt,
  saveAmendmentCashReceipt
} from "../services/prepaid/amendmentCashReceipts.service.js";
import { serializeCashReceipt } from "./cashReceipt.controller.js";

const amendmentCashReceiptSchema = z.object({
  acceptedPricingHash: z.string().trim().min(1).max(128),
  totalReceivedMinor: z.number().int().positive(),
  customerName: z.string().trim().min(1).max(200),
  receiptDate: z.iso.date(),
  cashCustodyReference: z.string().trim().min(2).max(160),
  customerReference: z.string().trim().max(160).optional(),
  note: z.string().trim().max(500).optional()
});

function authenticatedUserId(request: Request) {
  const value = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return value && mongoose.Types.ObjectId.isValid(String(value))
    ? new mongoose.Types.ObjectId(String(value))
    : null;
}

async function loadAuthorizedAmendment(request: Request) {
  const id = String(request.params.id ?? "");
  if (!mongoose.Types.ObjectId.isValid(id) || getTenantContext()?.kind === "OPERATOR") return null;
  const amendment = await ShipmentAmendment.findById(id).exec();
  if (!amendment || !canAccessBranch(request, amendment.branchId)) return null;
  return amendment;
}

export async function getStaffAmendmentCashReceipt(request: Request, response: Response): Promise<Response> {
  const amendment = await loadAuthorizedAmendment(request);
  if (!amendment) return response.status(404).json({ success: false, message: "Amendment not found" });
  const [receipt, account, staff] = await Promise.all([
    getAmendmentCashReceipt(amendment._id as mongoose.Types.ObjectId),
    BusinessAccount.findById(amendment.businessAccountId).select("accountId company.companyName contact.firstName contact.lastName").lean().exec(),
    User.findById(authenticatedUserId(request)).select("name firstName lastName email").lean().exec()
  ]);
  const customerName = account?.company?.companyName?.trim()
    || [account?.contact?.firstName, account?.contact?.lastName].filter(Boolean).join(" ").trim()
    || account?.accountId
    || "";
  const receiptDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
  return response.status(200).json({
    success: true,
    receipt: receipt ? serializeCashReceipt(receipt) : null,
    amountMinor: amendment.paymentAmountMinor,
    acceptedPricingHash: amendmentPaymentPricingHash(amendment),
    defaults: {
      customerName,
      receiptDate,
      recordedByName: staff?.name?.trim()
        || [staff?.firstName, staff?.lastName].filter(Boolean).join(" ").trim()
        || staff?.email
        || "Swiftline staff"
    }
  });
}

export async function saveStaffAmendmentCashReceipt(request: Request, response: Response): Promise<Response> {
  const userId = authenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });
  const amendment = await loadAuthorizedAmendment(request);
  if (!amendment) return response.status(404).json({ success: false, message: "Amendment not found" });
  const parsed = amendmentCashReceiptSchema.safeParse(request.body ?? {});
  if (!parsed.success) return response.status(400).json({ success: false, errors: parsed.error.format() });
  try {
    const receipt = await saveAmendmentCashReceipt({
      amendmentId: amendment._id as mongoose.Types.ObjectId,
      staffUserId: userId,
      ...parsed.data,
      receiptDate: new Date(`${parsed.data.receiptDate}T12:00:00+05:30`)
    });
    return response.status(200).json({ success: true, receipt: serializeCashReceipt(receipt) });
  } catch (error) {
    return response.status(409).json({ success: false, message: error instanceof Error ? error.message : "Cash receipt could not be saved." });
  }
}

export async function finalizeStaffAmendmentCashReceipt(request: Request, response: Response): Promise<Response> {
  const userId = authenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });
  const amendment = await loadAuthorizedAmendment(request);
  if (!amendment) return response.status(404).json({ success: false, message: "Amendment not found" });
  try {
    const receipt = await finalizeAmendmentCashReceipt({
      amendmentId: amendment._id as mongoose.Types.ObjectId,
      staffUserId: userId
    });
    return response.status(200).json({ success: true, receipt: serializeCashReceipt(receipt) });
  } catch (error) {
    return response.status(409).json({ success: false, message: error instanceof Error ? error.message : "Cash receipt could not be finalized." });
  }
}
