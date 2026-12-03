import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  holdCategoryForReason,
  resolveHoldCategory,
  shipmentHoldCategoryValues
} from "../models/shipmentEvent.model.js";
import {
  holdChargeNotes,
  holdReasonLabels,
  holdRequiredActions,
  shipmentHoldCategoryLabels
} from "../services/clientAttention.service.js";

describe("shipment hold categories", () => {
  it("maps the agreed reasons to the four customer-facing categories", () => {
    assert.equal(holdCategoryForReason("payment_issue"), "PAYMENT");
    assert.equal(holdCategoryForReason("customs_query"), "CUSTOMS");
    assert.equal(holdCategoryForReason("missing_documents"), "DOCUMENTATION");

    for (const reason of [
      "customer_request",
      "address_issue",
      "restricted_item_check",
      "operational_delay",
      "missed_connection",
      "offloaded",
      "other"
    ] as const) {
      assert.equal(holdCategoryForReason(reason), "OPERATIONAL");
    }
  });

  it("falls back to the reason when no category was recorded", () => {
    assert.equal(resolveHoldCategory("customs_query"), "CUSTOMS");
    assert.equal(resolveHoldCategory(null, null), "OPERATIONAL");
  });

  it("accepts an operator override, and ignores an unknown value", () => {
    assert.equal(resolveHoldCategory("customs_query", "PAYMENT"), "PAYMENT");
    assert.equal(resolveHoldCategory("payment_issue", "NOT_A_CATEGORY"), "PAYMENT");
  });

  it("keeps a label, action and charges note for every category", () => {
    for (const category of shipmentHoldCategoryValues) {
      assert.ok(shipmentHoldCategoryLabels[category].length > 0);
      assert.ok(holdRequiredActions[category].length > 0);
      assert.ok(holdChargeNotes[category].length > 0);
    }
  });

  it("tells a customer with a payment hold to contact Swiftline", () => {
    assert.match(holdRequiredActions.PAYMENT, /contact Swiftline/i);
    assert.match(holdChargeNotes.PAYMENT, /payment is due/i);
    assert.doesNotMatch(holdChargeNotes.CUSTOMS, /payment is due/i);
  });

  it("gives every hold reason a readable label", () => {
    assert.equal(holdReasonLabels.payment_issue, "Payment issue");
    assert.equal(holdReasonLabels.missed_connection, "Missed connection");
    assert.equal(holdReasonLabels.other, "Operational hold");
  });
});
