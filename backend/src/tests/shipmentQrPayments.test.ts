import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPublicQrPaymentPending } from "../models/publicShipmentBooking.model.js";
import { normalizeQrPaymentReference } from "../models/shipmentQrPayment.model.js";
import {
  isLegacyShipmentQrPaymentIndexDuplicate,
  isShipmentQrPaymentReferenceDuplicate
} from "../services/prepaid/shipmentQrPayments.service.js";

describe("static QR payment reference handling", () => {
  it("normalizes references for duplicate detection", () => {
    assert.equal(normalizeQrPaymentReference(" utr-123 456 "), "UTR123456");
    assert.equal(normalizeQrPaymentReference("abc/def.ghi"), "ABCDEFGHI");
  });

  it("keeps different references distinct after normalization", () => {
    assert.notEqual(
      normalizeQrPaymentReference("UTR 123"),
      normalizeQrPaymentReference("UTR 124")
    );
  });

  it("only labels duplicate-key errors on the normalized reference index as reused UTRs", () => {
    assert.equal(isShipmentQrPaymentReferenceDuplicate({
      code: 11000,
      keyPattern: { tenantId: 1, normalizedReference: 1 }
    }), true);
    assert.equal(isShipmentQrPaymentReferenceDuplicate({
      code: 11000,
      message: "duplicate key error index: tenant_qr_payment_reference_unique"
    }), true);
    assert.equal(isShipmentQrPaymentReferenceDuplicate({
      code: 11000,
      keyPattern: { tenantId: 1, targetKey: 1, attemptNumber: 1 }
    }), false);
    assert.equal(isShipmentQrPaymentReferenceDuplicate({ code: 11000 }), false);
  });

  it("recognizes legacy shipment-wide QR attempt indexes", () => {
    assert.equal(isLegacyShipmentQrPaymentIndexDuplicate({
      code: 11000,
      keyPattern: { tenantId: 1, shipmentDraftId: 1, isActive: 1 }
    }), true);
    assert.equal(isLegacyShipmentQrPaymentIndexDuplicate({
      code: 11000,
      keyPattern: { tenantId: 1, targetKey: 1, isActive: 1 }
    }), false);
    assert.equal(isLegacyShipmentQrPaymentIndexDuplicate({
      code: 11000,
      keyPattern: { tenantId: 1, normalizedReference: 1 }
    }), false);
  });
});

describe("public booking QR verification state", () => {
  it("treats a static QR booking without a decision as pending", () => {
    assert.equal(isPublicQrPaymentPending({
      paymentSource: "STATIC_QR",
      paymentVerificationStatus: null
    }), true);
    assert.equal(isPublicQrPaymentPending({
      paymentSource: "STATIC_QR",
      paymentVerificationStatus: "PENDING"
    }), true);
  });

  it("stops showing pending after approval or rejection", () => {
    assert.equal(isPublicQrPaymentPending({
      paymentSource: "STATIC_QR",
      paymentVerificationStatus: "APPROVED"
    }), false);
    assert.equal(isPublicQrPaymentPending({
      paymentSource: "STATIC_QR",
      paymentVerificationStatus: "REJECTED"
    }), false);
  });

  it("does not mark online payments as QR pending", () => {
    assert.equal(isPublicQrPaymentPending({
      paymentSource: "PUBLIC_RAZORPAY",
      paymentVerificationStatus: "PENDING"
    }), false);
    assert.equal(isPublicQrPaymentPending({
      paymentSource: null,
      paymentVerificationStatus: null
    }), false);
  });
});
