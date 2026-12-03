import mongoose from "mongoose";
import type { ShipmentHoldCategory } from "../models/shipmentEvent.model.js";
import {
  holdRequiredActions,
  shipmentHoldCategoryLabels
} from "./clientAttention.service.js";
import { notifyBusinessShipmentMembers } from "./portalNotification.service.js";

/**
 * Customer-facing notifications for a shipment hold.
 *
 * A hold is the one operational event that changes what the customer has to do,
 * so it is told to the people who book and pay for shipments rather than left in
 * the tracking timeline. The callers treat these as best-effort: the hold itself
 * is already recorded, and a notification problem must never fail the action the
 * member of staff just took.
 */

type HoldNotificationInput = {
  businessAccountId: mongoose.Types.ObjectId;
  shipmentDraftId: mongoose.Types.ObjectId;
  eventId: mongoose.Types.ObjectId;
  awb: string;
  category: ShipmentHoldCategory;
  reason: string;
  note: string;
};

function shipmentLabel(awb: string) {
  return awb ? `Shipment ${awb}` : "Your shipment";
}

function holdTitle(category: ShipmentHoldCategory, awb: string) {
  const base = shipmentLabel(awb);
  switch (category) {
    case "PAYMENT":
      return `${base} is on hold - payment due`;
    case "CUSTOMS":
      return `${base} is held at customs`;
    case "DOCUMENTATION":
      return `Documents needed for ${awb || "your shipment"}`;
    default:
      return `${base} is on hold`;
  }
}

/** Queue the "held" notification, choosing the documents variant when relevant. */
export async function notifyShipmentHoldPlaced(input: HoldNotificationInput): Promise<void> {
  const categoryLabel = shipmentHoldCategoryLabels[input.category];
  const requiredAction = holdRequiredActions[input.category];
  const note = input.note.trim();

  try {
    await notifyBusinessShipmentMembers(input.businessAccountId, {
      // A missing-document hold is the one kind the customer can clear without
      // waiting, so it gets its own notification type and a matching email.
      type: input.category === "DOCUMENTATION"
        ? "SHIPMENT_HOLD_DOCUMENTS_REQUESTED"
        : "SHIPMENT_HOLD_PLACED",
      title: holdTitle(input.category, input.awb),
      message: [
        `${shipmentLabel(input.awb)} is on hold (${categoryLabel}).`,
        note,
        requiredAction
      ].filter(Boolean).join(" ").slice(0, 500),
      href: `/client/shipments/${String(input.shipmentDraftId)}`,
      idempotencyKey: `SHIPMENT_HOLD_PLACED:${String(input.eventId)}`,
      metadata: {
        shipmentDraftId: String(input.shipmentDraftId),
        awb: input.awb,
        holdCategory: input.category,
        holdReason: input.reason
      }
    });
  } catch (error) {
    console.error("Shipment hold notification could not be queued.", {
      shipmentDraftId: String(input.shipmentDraftId),
      eventId: String(input.eventId),
      message: error instanceof Error ? error.message : "Unknown error"
    });
  }
}

/** Queue the "released" notification once the hold has been cleared. */
export async function notifyShipmentHoldReleased(input: HoldNotificationInput): Promise<void> {
  const note = input.note.trim();

  try {
    await notifyBusinessShipmentMembers(input.businessAccountId, {
      type: "SHIPMENT_HOLD_RELEASED",
      title: `${shipmentLabel(input.awb)} released from hold`,
      message: [
        `${shipmentLabel(input.awb)} is moving again.`,
        note
      ].filter(Boolean).join(" ").slice(0, 500),
      href: `/client/shipments/${String(input.shipmentDraftId)}`,
      idempotencyKey: `SHIPMENT_HOLD_RELEASED:${String(input.eventId)}`,
      metadata: {
        shipmentDraftId: String(input.shipmentDraftId),
        awb: input.awb,
        holdCategory: input.category,
        holdReason: input.reason
      }
    });
  } catch (error) {
    console.error("Shipment release notification could not be queued.", {
      shipmentDraftId: String(input.shipmentDraftId),
      eventId: String(input.eventId),
      message: error instanceof Error ? error.message : "Unknown error"
    });
  }
}
