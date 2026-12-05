import type { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { allowedBranchIds } from "../middleware/branchAccess.middleware.js";
import { completeVerifiedCancellationRefund } from "../services/shipmentCancellation.service.js";
import {
  countShipmentRefundPayouts,
  listShipmentRefundPayouts,
  rejectShipmentRefundPayout,
  serializeShipmentRefundPayout,
  verifyShipmentRefundPayout
} from "../services/prepaid/shipmentRefundPayouts.service.js";

const reviewSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  rejectionReason: z.string().trim().max(500).optional()
});

const bulkReviewSchema = reviewSchema.extend({
  payoutIds: z.array(z.string().trim().min(1)).min(1).max(100)
    .refine((ids) => ids.every((id) => mongoose.Types.ObjectId.isValid(id)), "Contains an invalid refund reference")
    .refine((ids) => new Set(ids).size === ids.length, "Refunds must be unique")
}).refine(
  (value) => value.decision !== "REJECT" || (value.rejectionReason ?? "").trim().length >= 3,
  "Enter a reason for rejecting these refunds."
);

function actorId(request: Request) {
  const id = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return id && mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : null;
}

export async function listRefundVerificationQueue(request: Request, response: Response) {
  const branchIds = allowedBranchIds(request);
  if (branchIds !== null && branchIds.length === 0) {
    return response.status(200).json({
      success: true,
      payouts: [],
      counts: { PENDING_VERIFICATION: 0, VERIFIED: 0, REJECTED: 0 }
    });
  }
  const status = typeof request.query.status === "string" ? request.query.status.toUpperCase() : "PENDING_VERIFICATION";
  const limit = Math.min(250, Math.max(1, Number.parseInt(String(request.query.limit ?? "20"), 10) || 20));
  const page = Math.max(1, Number.parseInt(String(request.query.page ?? "1"), 10) || 1);
  const [payouts, pending, verified, rejected] = await Promise.all([
    listShipmentRefundPayouts({ status, branchIds, limit, page }),
    countShipmentRefundPayouts({ status: "PENDING_VERIFICATION", branchIds }),
    countShipmentRefundPayouts({ status: "VERIFIED", branchIds }),
    countShipmentRefundPayouts({ status: "REJECTED", branchIds })
  ]);
  return response.status(200).json({
    success: true,
    payouts,
    counts: { PENDING_VERIFICATION: pending, VERIFIED: verified, REJECTED: rejected }
  });
}

export async function reviewRefundPayout(request: Request, response: Response) {
  const actor = actorId(request);
  const payoutId = String(request.params.id ?? "");
  if (!actor) return response.status(401).json({ success: false, message: "Unauthorized" });
  if (!mongoose.Types.ObjectId.isValid(payoutId)) return response.status(404).json({ success: false, message: "Refund payout not found" });
  const parsed = reviewSchema.safeParse(request.body ?? {});
  if (!parsed.success) return response.status(400).json({ success: false, message: "Choose verify or reject." });
  const branchIds = allowedBranchIds(request);
  if (branchIds !== null && branchIds.length === 0) {
    return response.status(403).json({ success: false, message: "This refund is outside your branch access." });
  }
  try {
    const id = new mongoose.Types.ObjectId(payoutId);
    if (parsed.data.decision === "REJECT") {
      const payout = await rejectShipmentRefundPayout({
        payoutId: id,
        rejectedBy: actor,
        rejectionReason: parsed.data.rejectionReason ?? "",
        branchIds
      });
      return response.status(200).json({
        success: true,
        message: "Refund rejected. Staff can record a corrected payout.",
        payout: serializeShipmentRefundPayout(payout)
      });
    }
    const payout = await verifyShipmentRefundPayout({ payoutId: id, verifiedBy: actor, branchIds });
    let completedCancellation = false;
    if (payout.purpose === "CANCELLATION") {
      await completeVerifiedCancellationRefund(payout);
      completedCancellation = true;
    }
    return response.status(200).json({
      success: true,
      message: payout.purpose === "CANCELLATION"
        ? completedCancellation
          ? "Refund verified and the cancellation was completed."
          : "Refund verified."
        : "Refund verified. The amendment can now be applied or rejected by staff.",
      payout: serializeShipmentRefundPayout(payout)
    });
  } catch (error) {
    return response.status((error as { statusCode?: number }).statusCode ?? 500).json({
      success: false,
      code: (error as { code?: string }).code ?? "REFUND_REVIEW_FAILED",
      message: error instanceof Error ? error.message : "The refund could not be reviewed."
    });
  }
}

export async function bulkReviewRefundPayouts(request: Request, response: Response) {
  const actor = actorId(request);
  if (!actor) return response.status(401).json({ success: false, message: "Unauthorized" });
  const branchIds = allowedBranchIds(request);
  if (branchIds !== null && branchIds.length === 0) {
    return response.status(403).json({ success: false, message: "These refunds are outside your branch access." });
  }
  const parsed = bulkReviewSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    return response.status(400).json({ success: false, message: "Select between 1 and 100 unique refunds to review." });
  }

  const succeeded: string[] = [];
  const failed: Array<{ id: string; message: string }> = [];
  for (const payoutId of parsed.data.payoutIds) {
    const id = new mongoose.Types.ObjectId(payoutId);
    try {
      if (parsed.data.decision === "REJECT") {
        await rejectShipmentRefundPayout({
          payoutId: id,
          rejectedBy: actor,
          rejectionReason: parsed.data.rejectionReason ?? "",
          branchIds
        });
      } else {
        const payout = await verifyShipmentRefundPayout({ payoutId: id, verifiedBy: actor, branchIds });
        if (payout.purpose === "CANCELLATION") {
          await completeVerifiedCancellationRefund(payout);
        }
      }
      succeeded.push(payoutId);
    } catch (error) {
      failed.push({
        id: payoutId,
        message: error instanceof Error ? error.message : "The refund could not be reviewed."
      });
    }
  }

  const action = parsed.data.decision === "APPROVE" ? "verified" : "rejected";
  return response.status(200).json({
    success: true,
    message: `${succeeded.length} refund${succeeded.length === 1 ? "" : "s"} ${action}.`,
    succeeded,
    failed
  });
}
