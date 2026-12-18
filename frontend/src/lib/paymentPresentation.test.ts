import assert from "node:assert/strict";
import { test } from "node:test";
import { paymentLedgerAmountPrefix } from "./paymentPresentation";

test("external shipment refunds display their amount without a wallet deduction sign", () => {
  for (const type of ["MANUAL_SHIPMENT_REFUND", "RAZORPAY_REFUND", "CASH_REFUND", "CASH_REFUND_RECORDED"]) {
    assert.equal(paymentLedgerAmountPrefix(type, "DEBIT"), "");
  }
});

test("wallet collections, spending and refunds retain their direction", () => {
  assert.equal(paymentLedgerAmountPrefix("SHIPMENT_PAYMENT_COMPLETED", "DEBIT"), "−");
  assert.equal(paymentLedgerAmountPrefix("SHIPMENT_CANCELLATION_REFUND", "CREDIT"), "+");
  assert.equal(paymentLedgerAmountPrefix("TOP_UP_SUCCESS", "CREDIT"), "+");
  assert.equal(paymentLedgerAmountPrefix("SHIPMENT_PAYMENT_RESERVED", "NONE"), "");
});
