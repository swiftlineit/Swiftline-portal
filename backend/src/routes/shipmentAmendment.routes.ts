import { Router } from "express";
import {
  approveShipmentAmendment,
  getPendingShipmentAmendment,
  listShipmentAmendments,
  rejectShipmentAmendment
} from "../controllers/shipmentAmendment.controller.js";
import {
  getStaffAmendmentQrPayment,
  submitStaffAmendmentQrPayment
} from "../controllers/shipmentQrPayment.controller.js";
import {
  finalizeStaffAmendmentCashReceipt,
  getStaffAmendmentCashReceipt,
  saveStaffAmendmentCashReceipt
} from "../controllers/amendmentCashReceipt.controller.js";
import { attachUser, requireRole } from "../middleware/auth.middleware.js";

export const shipmentAmendmentRouter = Router();

shipmentAmendmentRouter.use(attachUser);
shipmentAmendmentRouter.use(requireRole("admin", "operations"));

shipmentAmendmentRouter.get("/", listShipmentAmendments);
shipmentAmendmentRouter.get("/draft/:draftId/pending", (request, response) => getPendingShipmentAmendment(request, response, "staff"));
shipmentAmendmentRouter.get("/:id/qr-payment", getStaffAmendmentQrPayment);
shipmentAmendmentRouter.post("/:id/qr-payment", submitStaffAmendmentQrPayment);
shipmentAmendmentRouter.get("/:id/cash-receipt", getStaffAmendmentCashReceipt);
shipmentAmendmentRouter.put("/:id/cash-receipt", saveStaffAmendmentCashReceipt);
shipmentAmendmentRouter.post("/:id/cash-receipt/finalize", finalizeStaffAmendmentCashReceipt);
shipmentAmendmentRouter.post("/:id/approve", approveShipmentAmendment);
shipmentAmendmentRouter.post("/:id/reject", rejectShipmentAmendment);
