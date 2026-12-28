import mongoose from "mongoose";
import { operatorPaymentsActive } from "../operatorPaymentPolicy.service.js";
import { DpdShipment } from "../../models/dpdShipment.model.js";
import { ShipmentDirectPayment } from "../../models/shipmentDirectPayment.model.js";
import { PublicShipmentPayment } from "../../models/publicShipmentPayment.model.js";
import { ShipmentCancellation } from "../../models/shipmentCancellation.model.js";
import { ShipmentInvoice } from "../../models/shipmentInvoice.model.js";
import { CreditPayment } from "../../models/creditPayment.model.js";
import { ShipmentCharge } from "../../models/shipmentCharge.model.js";
import { ShipmentFunding } from "../../models/shipmentFunding.model.js";
import {
  getTenantContext,
  getTenantIdForWrite,
} from "../tenantScope.service.js";
import {
  walletFreshStartCollection,
  walletFreshStartId,
  walletFreshStartKey,
} from "./walletCutoverPolicy.js";

export class HistoricalRefundReviewError extends Error {
  readonly statusCode = 409;
  readonly code = "HISTORICAL_REFUND_REVIEW_REQUIRED";
}

/** Read the explicit tenant boundary. Missing metadata never invents a cutover. */
export async function walletFreshStartDate(
  session?: mongoose.ClientSession,
): Promise<Date | null> {
  if (getTenantContext()?.kind === "OPERATOR") {
    return operatorPaymentsActive() ? getTenantContext()!.operatorPayments!.activatedAt : null;
  }
  const tenantId = await getTenantIdForWrite();
  const marker = await mongoose.connection
    .collection(walletFreshStartCollection)
    .findOne({ _id: walletFreshStartId(tenantId) }, { session });
  if (!marker) {
    const completed = await mongoose.connection
      .collection("auditlogs")
      .findOne(
        { _id: walletFreshStartId(tenantId, "audit"), tenantId },
        { session },
      );
    if (completed)
      throw new HistoricalRefundReviewError(
        "The wallet launch marker is missing although its completion audit exists. Restore the reviewed marker before processing payments.",
      );
    return null;
  }
  if (
    String(marker.tenantId) !== String(tenantId) ||
    marker.policyKey !== walletFreshStartKey ||
    !(marker.activatedAt instanceof Date) ||
    !Number.isFinite(marker.activatedAt.getTime())
  ) {
    throw new HistoricalRefundReviewError(
      "The wallet launch boundary requires an administrator's review.",
    );
  }
  return marker.activatedAt;
}

export async function isHistoricalWalletBooking(
  shipmentDraftId: mongoose.Types.ObjectId,
  session?: mongoose.ClientSession,
) {
  const at = await walletFreshStartDate(session);
  if (!at) return false;
  // Require a real booked shipment in the current tenant, not just an old draft.
  return Boolean(
    await DpdShipment.exists({
      shipmentDraftId,
      createdAt: { $lt: at },
    }).session(session ?? null),
  );
}

/** A retired credit allocation is not proof of money received. Only verified
 * invoice payment allocations can make a legacy credit booking refundable. */
export async function hasVerifiedHistoricalInvoicePayment(
  shipmentDraftId: mongoose.Types.ObjectId,
  session?: mongoose.ClientSession,
) {
  if (!(await isHistoricalWalletBooking(shipmentDraftId, session)))
    return false;
  const invoice = await ShipmentInvoice.findOne({
    shipmentDraftId,
    status: "ISSUED",
    paymentStatus: { $ne: "VOID" },
  })
    .select("_id businessAccountId totalAmountMinor")
    .session(session ?? null)
    .lean()
    .exec();
  if (!invoice) return false;
  const payments = await CreditPayment.find({
    businessAccountId: invoice.businessAccountId,
    status: "VERIFIED",
    "allocations.invoiceAllocations.shipmentInvoiceId": invoice._id,
  })
    .select("allocations")
    .session(session ?? null)
    .lean()
    .exec();
  const paid = payments.reduce(
    (sum, payment) =>
      sum +
      payment.allocations.reduce(
        (subtotal, statement) =>
          subtotal +
          statement.invoiceAllocations
            .filter(
              (allocation) =>
                allocation.sourceType === "SHIPMENT_INVOICE" &&
                String(allocation.shipmentInvoiceId) === String(invoice._id),
            )
            .reduce((total, allocation) => total + allocation.amountMinor, 0),
        0,
      ),
    0,
  );
  if (
    !Number.isSafeInteger(paid) ||
    paid < 0 ||
    (paid > 0 && paid < invoice.totalAmountMinor)
  ) {
    throw new HistoricalRefundReviewError(
      "This historical invoice has a partial or inconsistent payment allocation. Reconcile the amount actually received before recording its refund.",
    );
  }
  return invoice.totalAmountMinor > 0 && paid >= invoice.totalAmountMinor;
}

/** A manually verified payout must never race/repeat an old gateway refund. */
export async function assertHistoricalRefundNotStarted(
  shipmentDraftId: mongoose.Types.ObjectId,
  session?: mongoose.ClientSession,
) {
  if (!(await isHistoricalWalletBooking(shipmentDraftId, session))) return;
  const funding = await ShipmentFunding.findOne({ shipmentDraftId })
    .select("status")
    .session(session ?? null)
    .lean()
    .exec();
  if (funding && funding.status !== "COMPLETED")
    throw new HistoricalRefundReviewError(
      "Verify the original shipment payment before recording a refund. Its funding is not completed.",
    );
  if (
    !funding &&
    (await ShipmentCharge.exists({
      shipmentDraftId,
      paymentSource: "BUSINESS_ACCOUNT",
    }).session(session ?? null)) &&
    !(await hasVerifiedHistoricalInvoicePayment(shipmentDraftId, session))
  ) {
    throw new HistoricalRefundReviewError(
      "This retired credit invoice has no verified payment allocation. An unpaid credit charge cannot fund a refund.",
    );
  }
  const filter: Record<string, unknown> = {
    shipmentDraftId,
    $or: [
      {
        status: {
          $in: [
            "REFUND_PENDING",
            "REFUNDED",
            "REVIEW_REQUIRED",
            "PAYMENT_REVIEW_REQUIRED",
          ],
        },
      },
      { razorpayRefundAmountMinor: { $gt: 0 } },
      { razorpayRefundId: { $type: "string", $ne: "" } },
    ],
  };
  // Public payments are not tenant-owned. Only query them after establishing the
  // authorized tenant's real shipment above; callers must keep that ownership gate.
  const direct = await ShipmentDirectPayment.exists(filter).session(
    session ?? null,
  );
  const publicPayment = await PublicShipmentPayment.exists(filter).session(
    session ?? null,
  );
  const plan = await ShipmentCancellation.exists({
    shipmentDraftId,
    gatewayRefundPlan: { $ne: null },
  }).session(session ?? null);
  if (direct || publicPayment || plan)
    throw new HistoricalRefundReviewError(
      "An earlier online refund is pending, completed, or needs reconciliation. Confirm its outcome before recording another UPI/bank refund. No wallet funds were changed.",
    );
}
