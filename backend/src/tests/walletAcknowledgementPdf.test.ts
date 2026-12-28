import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { renderWalletAcknowledgementPdf } from "../services/prepaid/walletAcknowledgementPdf.service.js";

test("wallet acknowledgement wraps long references and company details on one compact page", async () => {
  const input = {
    reference: "0123456789abcdef01234567", businessName: "A long business account name ".repeat(5),
    amountMinor: 300000, utr: "1234567890".repeat(12), payeeName: "Swiftline Cargo",
    upiId: "long-collection-account-reference@bank", verifiedAt: new Date("2026-12-17T12:34:00Z"),
  };
  const pdf = await renderWalletAcknowledgementPdf(input);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.equal([...pdf.toString("latin1").matchAll(/\/Type \/Page\b/g)].length, 1);
  const text: string[] = [];
  for (const match of pdf.toString("latin1").matchAll(/stream\r?\n/g)) {
    const start = match.index! + match[0].length;
    const end = pdf.indexOf("endstream", start);
    try {
      const stream = inflateSync(pdf.subarray(start, end)).toString("latin1");
      text.push(...[...stream.matchAll(/<([0-9a-fA-F]+)>/g)].map(value => Buffer.from(value[1] ?? "", "hex").toString("latin1")));
    } catch { /* Image streams are not text. */ }
  }
  const drawn = text.join("").replaceAll(/\s/g, "");
  for (const value of [input.utr, input.upiId, input.businessName, input.reference, "INR 3,000.00", "WALLET ACKNOWLEDGEMENT"])
    assert.ok(drawn.includes(value.replaceAll(/\s/g, "")), value);
  const mediaBox = /\/MediaBox \[0 0 480 ([\d.]+)\]/.exec(pdf.toString("latin1"));
  assert.ok(mediaBox && Number(mediaBox[1]) < 650, "Content-sized receipt must stay compact");
});

test("operator wallet acknowledgement carries operator branding and no Swiftline mark", async () => {
  const pdf = await renderWalletAcknowledgementPdf({
    reference: "operator-top-up-001",
    businessName: "Operator test account",
    amountMinor: 12500,
    utr: "OPERATOR-UTR-001",
    payeeName: "Operator collection",
    upiId: "operator@bank",
    verifiedAt: new Date("2026-12-17T12:34:00Z"),
    issuerName: "A very long operator company name for receipt branding",
  });
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.equal([...pdf.toString("latin1").matchAll(/\/Type \/Page\b/g)].length, 1);
  const text: string[] = [];
  for (const match of pdf.toString("latin1").matchAll(/stream\r?\n/g)) {
    const start = match.index! + match[0].length;
    const end = pdf.indexOf("endstream", start);
    try {
      const stream = inflateSync(pdf.subarray(start, end)).toString("latin1");
      text.push(...[...stream.matchAll(/<([0-9a-fA-F]+)>/g)].map((value) => Buffer.from(value[1] ?? "", "hex").toString("latin1")));
    } catch { /* Image streams are not text. */ }
  }
  const drawn = text.join("").replaceAll(/\s/g, "");
  assert.ok(drawn.includes("A very long operator company name for receipt branding".replaceAll(/\s/g, "")));
  assert.ok(drawn.includes("OPERATOR-UTR-001"));
  assert.ok(!drawn.includes("SWIFTLINE"));
});
