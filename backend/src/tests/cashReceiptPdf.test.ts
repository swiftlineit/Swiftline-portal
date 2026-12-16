import assert from "node:assert/strict";
import test from "node:test";
import mongoose from "mongoose";
import { inflateSync } from "node:zlib";
import { CashReceipt } from "../models/cashReceipt.model.js";
import { renderCashReceiptPdf } from "../services/cashReceiptPdf.service.js";

function drawnPdfText(pdf: Buffer) {
  const output: string[] = [];
  for (let index = 0; (index = pdf.indexOf("stream", index)) !== -1; ) {
    let start = index + 6;
    if (pdf[start] === 0x0d) start += 1;
    if (pdf[start] === 0x0a) start += 1;
    const end = pdf.indexOf("endstream", start);
    if (end === -1) break;
    try {
      const content = inflateSync(pdf.subarray(start, end)).toString("latin1");
      output.push(...[...content.matchAll(/<([0-9a-fA-F]+)>/g)]
        .map((part) => Buffer.from(part[1] ?? "", "hex").toString("latin1")));
    } catch {
      // Images are not text streams.
    }
    index = end + 9;
  }
  return output.join("");
}

function receipt(overrides: Partial<Parameters<typeof renderCashReceiptPdf>[0]> = {}) {
  const base = {
    _id: new mongoose.Types.ObjectId(),
    tenantId: new mongoose.Types.ObjectId(),
    receiptNumber: "CR-20261126-6DB914D9",
    receiptType: "STANDALONE" as const,
    status: "FINALIZED" as const,
    customerType: "BUSINESS" as const,
    businessAccountId: new mongoose.Types.ObjectId(),
    branchId: new mongoose.Types.ObjectId(),
    pricingHash: "hash",
    pricingRevision: 0,
    totalReceivedMinor: 900000,
    currency: "INR" as const,
    allocations: [],
    unappliedAmountMinor: 0,
    customerNameSnapshot: "Lala company pvt ltd abc",
    gstinSnapshot: "07BBRPP9678K1Z3",
    addressSnapshot: "Solanki Chowk, Delhi, 110077, India",
    receiptDate: new Date("2026-11-26T12:00:00.000Z"),
    accountIdSnapshot: "BA-2026-100001",
    destinationSnapshot: "Delhi",
    serviceSnapshot: "COURIER",
    piecesSnapshot: 4,
    weightKgSnapshot: 240,
    customerReference: "",
    cashCustodyReference: "test",
    note: "",
    createdBy: new mongoose.Types.ObjectId(),
    createdByNameSnapshot: "Swiftline Staff",
    cashRecordedByNameSnapshot: "Swiftline Staff",
    version: 0,
    createdAt: new Date(),
    updatedAt: new Date()
  };
  return { ...base, ...overrides } as Parameters<typeof renderCashReceiptPdf>[0];
}

test("cash receipt PDF renders a valid PDF with receipt details", async () => {
  const pdf = await renderCashReceiptPdf(receipt());
  assert.ok(Buffer.isBuffer(pdf));
  assert.ok(pdf.length > 0);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
});

test("cash receipt PDF renders a manual standalone receipt with a phone number", async () => {
  const pdf = await renderCashReceiptPdf(receipt({
    customerType: "INDIVIDUAL",
    businessAccountId: null,
    customerNameSnapshot: "Walk-in Customer",
    addressSnapshot: "",
    gstinSnapshot: "",
    accountIdSnapshot: "",
    businessMobileNumberSnapshot: "+91 98765 43210"
  }));
  assert.ok(Buffer.isBuffer(pdf));
  assert.ok(pdf.length > 0);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.match(drawnPdfText(pdf), /Mobile: \+91 98765 43210/);
});

for (const receiptType of ["SHIPMENT", "STANDALONE"] as const) {
  test(`${receiptType} receipt includes the signatory company and signature disclaimer on one page`, async () => {
    const pdf = await renderCashReceiptPdf(receipt({ receiptType }));
    const text = drawnPdfText(pdf);
    assert.match(text, /CASH RECEIPT/);
    assert.match(text, /Authorised Signatory/);
    assert.match(text, /Swiftline Cargo and Express Pvt\. Ltd\./);
    assert.doesNotMatch(text, /For Swiftline Cargo and Express Pvt\. Ltd\./);
    assert.ok(text.indexOf("Swiftline Cargo and Express Pvt. Ltd.") < text.indexOf("Authorised Signatory"));
    assert.match(text, /Swiftline Cargo and Express Logistics Pvt Ltd\. \| GSTIN: 07ABPCS3159R1ZC Phone: \+917027606600/);
    assert.match(text, /This is a computer-generated receipt and does not require a signature\./);
    assert.doesNotMatch(text, /System generated receipt/);
    assert.equal((pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length, 1);
  });
}

test("standalone receiving receipt changes the drawn heading and PDF title", async () => {
  const pdf = await renderCashReceiptPdf(receipt({ documentLabel: "RECEIVING_RECEIPT" }));
  const text = drawnPdfText(pdf);
  assert.match(text, /RECEIVING RECEIPT/);
  assert.doesNotMatch(text, /CASH RECEIPT/);
  assert.match(pdf.toString("latin1"), /Receiving Receipt CR-20261126-6DB914D9/);
});

test("a shipment receipt keeps the cash heading even if a receiving label is supplied", async () => {
  const pdf = await renderCashReceiptPdf(receipt({ receiptType: "SHIPMENT", documentLabel: "RECEIVING_RECEIPT" }));
  assert.match(drawnPdfText(pdf), /CASH RECEIPT/);
  assert.doesNotMatch(drawnPdfText(pdf), /RECEIVING RECEIPT/);
});

test("draft and long receipt content retain the footer without overflowing onto another page", async () => {
  const pdf = await renderCashReceiptPdf(receipt({
    status: "DRAFT", documentLabel: "RECEIVING_RECEIPT",
    customerNameSnapshot: "Long customer name ".repeat(10),
    addressSnapshot: "Long address, New Delhi, India. ".repeat(15),
    cashCustodyReference: "PAYMENT-REFERENCE-".repeat(9)
  }));
  const text = drawnPdfText(pdf);
  assert.match(text, /DRAFT - NOT POSTED/);
  assert.match(text, /This is a computer-generated receipt and does not require a signature\./);
  assert.equal((pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length, 1);
});

test("receipt labels default to cash and reject invalid or shipment receiving labels", async () => {
  const model = new CashReceipt(receipt());
  assert.equal(model.documentLabel, "CASH_RECEIPT");
  model.documentLabel = "RECEIVING_RECEIPT";
  await model.validate();
  model.receiptType = "SHIPMENT";
  await assert.rejects(model.validate(), (error: mongoose.Error.ValidationError) => Boolean(error.errors.documentLabel));
  model.receiptType = "STANDALONE";
  model.set("documentLabel", "INVALID");
  await assert.rejects(model.validate(), (error: mongoose.Error.ValidationError) => Boolean(error.errors.documentLabel));
});
