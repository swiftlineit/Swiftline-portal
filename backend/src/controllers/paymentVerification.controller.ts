import type { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { allowedBranchIds } from "../middleware/branchAccess.middleware.js";
import { getTenantContext } from "../services/tenantScope.service.js";
import {
  bulkReviewShipmentQrPayments,
  countShipmentQrPayments,
  listShipmentQrPayments,
  reviewShipmentQrPayment
} from "../services/prepaid/shipmentQrPayments.service.js";

const reviewSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  rejectionReason: z.string().trim().max(500).optional(),
  internalNotes: z.string().trim().max(1000).optional()
});

const bulkReviewSchema = reviewSchema.extend({
  paymentIds: z.array(z.string().trim().min(1)).min(1).max(100)
    .refine((ids) => ids.every((id) => mongoose.Types.ObjectId.isValid(id)), "Contains an invalid payment reference")
});

function actorId(request: Request) {
  const id = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return id && mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : null;
}

export async function listPaymentVerificationQueue(request: Request, response: Response) {
  const branchIds = allowedBranchIds(request);
  if (branchIds !== null && branchIds.length === 0) {
    return response.status(200).json({ success: true, payments: [], counts: { SUBMITTED: 0, APPROVED: 0, REJECTED: 0 } });
  }
  const status = typeof request.query.status === "string" ? request.query.status.toUpperCase() : "SUBMITTED";
  const limit = Math.min(250, Math.max(1, Number.parseInt(String(request.query.limit ?? "20"), 10) || 20));
  const page = Math.max(1, Number.parseInt(String(request.query.page ?? "1"), 10) || 1);
  const [payments, submitted, approved, rejected] = await Promise.all([
    listShipmentQrPayments({ status, branchIds, limit, page }),
    countShipmentQrPayments({ status: "SUBMITTED", branchIds }),
    countShipmentQrPayments({ status: "APPROVED", branchIds }),
    countShipmentQrPayments({ status: "REJECTED", branchIds })
  ]);
  const total = getTenantContext()?.kind === "OPERATOR"
    ? await countShipmentQrPayments({ status, branchIds })
    : undefined;
  return response.status(200).json({
    success: true,
    payments,
    ...(total !== undefined ? { total, totalPages: Math.max(1, Math.ceil(total / limit)) } : {}),
    counts: { SUBMITTED: submitted, APPROVED: approved, REJECTED: rejected }
  });
}

export async function reviewPayment(request: Request, response: Response) {
  const actor = actorId(request);
  const paymentId = String(request.params.id ?? "");
  if (!actor) return response.status(401).json({ success: false, message: "Unauthorized" });
  if (!mongoose.Types.ObjectId.isValid(paymentId)) return response.status(404).json({ success: false, message: "Payment not found" });
  const parsed = reviewSchema.safeParse(request.body ?? {});
  if (!parsed.success) return response.status(400).json({ success: false, message: "Choose approve or reject." });
  try {
    const payment = await reviewShipmentQrPayment({
      paymentId: new mongoose.Types.ObjectId(paymentId),
      decision: parsed.data.decision,
      rejectionReason: parsed.data.rejectionReason,
      internalNotes: parsed.data.internalNotes,
      userId: actor,
      allowedBranchIds: allowedBranchIds(request)
    });
    return response.status(200).json({
      success: true,
      message: parsed.data.decision === "APPROVE"
        ? payment.paymentPurpose === "SHIPMENT_AMENDMENT"
          ? "Amendment payment verified and secured for review."
          : "Payment verified and the shipment is fully paid."
        : "Payment rejected. The customer can submit a corrected reference.",
      payment: {
        id: String(payment._id),
        status: payment.status,
        utr: payment.utr,
        reviewedAt: payment.reviewedAt
      }
    });
  } catch (error) {
    return response.status((error as { statusCode?: number }).statusCode ?? 500).json({
      success: false,
      code: (error as { code?: string }).code ?? "QR_PAYMENT_REVIEW_FAILED",
      message: error instanceof Error ? error.message : "The payment could not be reviewed."
    });
  }
}

export async function bulkReviewPayments(request: Request, response: Response) {
  const actor = actorId(request);
  if (!actor) return response.status(401).json({ success: false, message: "Unauthorized" });
  const branchIds = allowedBranchIds(request);
  if (branchIds !== null && branchIds.length === 0) {
    return response.status(403).json({ success: false, message: "These payments are outside your branch access." });
  }
  const parsed = bulkReviewSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    return response.status(400).json({ success: false, message: "Select between 1 and 100 valid payments to review." });
  }
  try {
    const result = await bulkReviewShipmentQrPayments({
      paymentIds: parsed.data.paymentIds.map((id) => new mongoose.Types.ObjectId(id)),
      decision: parsed.data.decision,
      rejectionReason: parsed.data.rejectionReason,
      internalNotes: parsed.data.internalNotes,
      userId: actor,
      allowedBranchIds: branchIds
    });
    const action = parsed.data.decision === "APPROVE" ? "verified" : "rejected";
    return response.status(200).json({
      success: true,
      message: `${result.succeeded.length} payment${result.succeeded.length === 1 ? "" : "s"} ${action}.`,
      ...result
    });
  } catch (error) {
    return response.status((error as { statusCode?: number }).statusCode ?? 500).json({
      success: false,
      code: (error as { code?: string }).code ?? "QR_PAYMENT_BULK_REVIEW_FAILED",
      message: error instanceof Error ? error.message : "The payments could not be reviewed."
    });
  }
}
