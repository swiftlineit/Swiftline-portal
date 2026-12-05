import { Router } from "express";
import {
  bulkReviewRefundPayouts,
  listRefundVerificationQueue,
  reviewRefundPayout
} from "../controllers/refundPayout.controller.js";
import { attachUser, requireRole } from "../middleware/auth.middleware.js";

export const refundPayoutRouter = Router();

refundPayoutRouter.use(attachUser);
refundPayoutRouter.use(requireRole("admin", "operations"));

refundPayoutRouter.get("/", listRefundVerificationQueue);
refundPayoutRouter.post("/bulk-review", bulkReviewRefundPayouts);
refundPayoutRouter.post("/:id/review", reviewRefundPayout);
