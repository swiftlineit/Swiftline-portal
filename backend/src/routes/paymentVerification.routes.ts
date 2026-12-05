import { Router } from "express";
import { attachUser, requireRole } from "../middleware/auth.middleware.js";
import { bulkReviewPayments, listPaymentVerificationQueue, reviewPayment } from "../controllers/paymentVerification.controller.js";

export const paymentVerificationRouter = Router();

paymentVerificationRouter.use(attachUser);
paymentVerificationRouter.use(requireRole("admin", "operations"));
paymentVerificationRouter.get("/", listPaymentVerificationQueue);
paymentVerificationRouter.post("/bulk-review", bulkReviewPayments);
paymentVerificationRouter.post("/:id/review", reviewPayment);
