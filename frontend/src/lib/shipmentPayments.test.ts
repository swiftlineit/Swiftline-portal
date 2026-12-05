import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createQrPaymentSubmissionKey } from "./shipmentPayments";

describe("static QR payment submission keys", () => {
  it("creates a fresh key for each submission attempt", () => {
    const first = createQrPaymentSubmissionKey();
    const second = createQrPaymentSubmissionKey();

    assert.notEqual(first, second);
    assert.match(first, /^shipment-qr-[0-9a-f-]{36}$/);
    assert.ok(first.length <= 160);
  });
});
