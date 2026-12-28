import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { amountMinorToWords } from "../taxInvoice.service.js";

type Acknowledgement = {
  reference: string;
  businessName: string;
  amountMinor: number;
  utr: string;
  payeeName: string;
  upiId: string;
  verifiedAt?: Date | null;
  issuerName?: string;
  issuerLogo?: Buffer;
};

/** Fixed width, content-sized height: long bank references always wrap in full. */
export function renderWalletAcknowledgementPdf(input: Acknowledgement): Promise<Buffer> {
  const doc = new PDFDocument({ autoFirstPage: false, margin: 28 });
  const width = 480;
  const inner = width - 56;
  const valueX = 146;
  const valueWidth = width - 28 - valueX;
  const date = input.verifiedAt ? new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  }).format(input.verifiedAt) : "—";
  const rows: Array<[string, string]> = [
    ["Received from", input.businessName],
    ["UTR / bank reference", input.utr],
    ["Collection account", `${input.payeeName}\n${input.upiId}`],
    ["Verified on", date],
  ];
  doc.font("Helvetica").fontSize(10);
  const heights = rows.map(([, value]) => Math.max(16, doc.heightOfString(value, { width: valueWidth })) + 18);
  const words = amountMinorToWords(input.amountMinor, "INR");
  const wordsHeight = doc.fontSize(9).heightOfString(words, { width: inner - 24 });
  const issuerNameX = input.issuerLogo ? 78 : 28;
  const issuerHeight = input.issuerName ? Math.max(34, doc.font("Helvetica-Bold").fontSize(11).heightOfString(input.issuerName, { width: 216 - issuerNameX })) : 34;
  const headerOffset = issuerHeight - 34;
  const referenceHeight = input.issuerName ? doc.font("Helvetica").fontSize(8).heightOfString(`Reference: ${input.reference}`, { width: inner - 24 }) + 12 : 0;
  const detailsY = 156 + wordsHeight + headerOffset + referenceHeight;
  const footerY = detailsY + heights.reduce((total, height) => total + height, 0) + 12;
  doc.addPage({ size: [width, footerY + 60], margin: 28 });

  if (input.issuerName) {
    if (input.issuerLogo) doc.image(input.issuerLogo, 28, 24, { fit: [40, 40] });
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#102a75").text(input.issuerName, issuerNameX, 28, { width: 216 - issuerNameX });
    doc.fontSize(11).text("WALLET ACKNOWLEDGEMENT", 230, 28, { width: width - 258, align: "right" });
  } else {
    const logo = path.resolve(process.cwd(), "assets", "swiftline-invoice-logo.png");
    if (fs.existsSync(logo)) doc.image(logo, 28, 26, { fit: [100, 36] });
    else doc.font("Helvetica-Bold").fontSize(16).fillColor("#102a75").text("SWIFTLINE", 28, 34);
    doc.font("Helvetica-Bold").fontSize(13).fillColor("#102a75")
      .text("WALLET ACKNOWLEDGEMENT", 155, 29, { width: width - 183, align: "right" });
    doc.font("Helvetica").fontSize(9).fillColor("#64748b")
      .text("Verified bank transfer", 155, 49, { width: width - 183, align: "right" });
  }
  doc.roundedRect(28, 82 + headerOffset, inner, 66 + wordsHeight + referenceHeight, 6).fill("#eff6ff");
  doc.fillColor("#475569").fontSize(9).text("AMOUNT RECEIVED", 40, 94 + headerOffset);
  doc.font("Helvetica-Bold").fontSize(22).fillColor("#102a75")
    .text(`INR ${(input.amountMinor / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, 40, 110 + headerOffset, { width: inner - 24 });
  doc.font("Helvetica").fontSize(9).fillColor("#475569").text(words, 40, 136 + headerOffset, { width: inner - 24 });
  if (input.issuerName) {
    doc.fontSize(8).fillColor("#64748b").text(`Reference: ${input.reference}`, 40, 144 + wordsHeight + headerOffset, { width: inner - 24 });
  }
  let y = detailsY;
  rows.forEach(([label, value], index) => {
    doc.font("Helvetica").fontSize(9).fillColor("#64748b").text(label, 28, y + 4, { width: valueX - 40 });
    doc.font("Helvetica").fontSize(10).fillColor("#0f172a").text(value, valueX, y + 4, { width: valueWidth });
    y += heights[index]!;
    doc.moveTo(28, y - 5).lineTo(width - 28, y - 5).strokeColor("#e2e8f0").stroke();
  });
  if (!input.issuerName) doc.fontSize(8).fillColor("#64748b").text(`Reference: ${input.reference}`, 28, footerY, { width: inner });
  doc.fontSize(8).fillColor("#64748b").text("Funds added to the business wallet · System generated acknowledgement", 28, footerY + (input.issuerName ? 0 : 18), { width: inner, align: "center" });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });
}
