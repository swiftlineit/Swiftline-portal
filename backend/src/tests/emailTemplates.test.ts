import assert from "node:assert/strict";
import test from "node:test";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { resolveInlineEmailImages } from "../services/email/inlineImages.js";
import { renderEmail } from "../services/email/layout.js";
import { getEmailTemplate, hasEmailTemplate } from "../services/email/templates/index.js";
import { getEmailPolicy } from "../services/email/catalog.js";

test("staff email OTP uses a dedicated transactional template and preserves leading zeros", () => {
  const { content, html, text } = render("STAFF_EMAIL_OTP", { code: "012345", expiresInMinutes: 10 });
  assert.equal(hasEmailTemplate("STAFF_EMAIL_OTP"), true);
  assert.equal(getEmailPolicy("STAFF_EMAIL_OTP")?.category, "TRANSACTIONAL");
  assert.match(content.subject, /staff account/);
  assert.match(html, /012345/);
  assert.match(text, /012345/);
  assert.match(text, /10 minutes/);
  assert.match(text, /Admin or HR/);
  assert.doesNotMatch(content.subject, /012345/);
  assert.doesNotMatch(content.preheader ?? "", /012345/);
});

const shipmentPayload = {
  trackingNumber: "SWL000123456",
  customerReference: "REF-8891",
  serviceType: "Courier",
  destination: "Manchester, United Kingdom",
  parcelCount: 3,
  totalWeightKg: 12.5,
  bookedAt: new Date("2026-07-30T09:15:00.000Z"),
  invoiceNumber: "SWL/2026-27/000412",
  currency: "INR",
  taxableValueMinor: 4500000,
  totalTaxAmountMinor: 810000,
  invoiceTotalMinor: 5310000,
  businessAccountName: "Northline Exports",
  branchName: "Delhi",
  bookedByName: "Priya Raman",
  href: "/client/shipments/665f0b2c1a",
  staffHref: "/dashboard/dpd-labels/665f0b2c1a"
};

test("operator client query email carries the account, contact and operator link", () => {
  const { html, text } = render("OPERATOR_CONTACT_QUERY_STAFF", {
    kind: "ISSUE",
    subject: "Missing shipment update",
    message: "Please check the latest parcel scan.",
    businessAccountName: "Harbor Exports",
    contactName: "Asha Mehta",
    contactEmail: "asha@example.test",
    contactPhone: "+91 9876543210",
    awbNumbers: ["HAREXP12345"],
    href: "/portal/harbor/queries/665f0b2c1a"
  });
  assert.match(html, /Harbor Exports/);
  assert.match(html, /Asha Mehta/);
  assert.match(html, /HAREXP12345/);
  assert.match(text, /Please check the latest parcel scan/);
  assert.match(html, /https:\/\/portal\.swiftline\.example\/portal\/harbor\/queries\/665f0b2c1a/);
  assert.doesNotMatch(html, /\/dashboard\/support/);
});

function render(templateKey: string, payload: Record<string, unknown>, recipientName = "Priya Raman") {
  const content = getEmailTemplate(templateKey)({
    recipientName,
    payload,
    appUrl: "https://portal.swiftline.example"
  });
  return { content, ...renderEmail(content, "Footer note.") };
}

test("suspension email explains an operational hold without exposing the internal reason", () => {
  const { content, html, text } = render("BUSINESS_ACCOUNT_SUSPENSION", {
    accountName: "Northline Exports",
    accountId: "BA-2026-200001",
    suspensionMode: "OPERATIONAL_HOLD",
    clientMessage: "Please contact your branch team.",
    supportTeam: "your Swiftline branch",
    href: "/client/dashboard#business-accounts"
  });
  assert.match(content.subject, /Northline Exports/);
  assert.match(text, /New bookings and account changes are paused/);
  assert.match(text, /Please contact your branch team/);
  assert.match(html, /https:\/\/portal\.swiftline\.example\/client\/dashboard#business-accounts/);
  assert.doesNotMatch(text, /internal reason/i);
});

test("security lock email does not offer a portal link when access is blocked", () => {
  const { content, html, text } = render("BUSINESS_ACCOUNT_SUSPENSION", {
    accountName: "Northline Exports",
    suspensionMode: "SECURITY_LOCK",
    supportTeam: "your operator",
    href: "/portal/northline/business-accounts"
  });
  assert.match(content.heading, /security lock/i);
  assert.match(text, /temporarily unavailable/);
  assert.match(text, /your operator/);
  assert.doesNotMatch(html, /View business account/);
});

test("shipment booked client template lists shipment and attached document details", () => {
  const { content, html, text } = render("SHIPMENT_BOOKED_CLIENT", {
    ...shipmentPayload,
    invoiceAttached: true,
    customsInvoiceAttached: true,
    swiftlineLabelAttached: true,
    dpdLabelAttached: true
  });

  assert.match(content.subject, /SWL000123456/);
  assert.match(html, /SWL000123456/);
  assert.match(html, /SWL\/2026-27\/000412/);
  // Money must be rendered from minor units, never printed raw.
  assert.match(html, /53,100\.00/);
  assert.match(html, /Shipment invoice/);
  assert.match(html, /DPD label/);
  assert.doesNotMatch(html, /5310000/);
  assert.match(html, /https:\/\/portal\.swiftline\.example\/client\/shipments\/665f0b2c1a/);
  assert.match(text, /SWL000123456/);
  assert.ok(text.length > 0, "a plaintext alternative is always produced");
});

test("shipment booked no-GST email calls the attachment an invoice and shows GST as a dash", () => {
  const noGstPayload = {
    ...shipmentPayload,
    taxTreatment: "NO_GST",
    totalTaxAmountMinor: 0,
    invoiceTotalMinor: shipmentPayload.taxableValueMinor,
    invoiceAttached: true,
    customsInvoiceAttached: true
  };
  const client = render("SHIPMENT_BOOKED_CLIENT", noGstPayload);
  const staff = render("SHIPMENT_BOOKED_STAFF", noGstPayload);
  assert.match(client.html, /Invoice/);
  assert.doesNotMatch(client.html, /GST tax invoice/);
  assert.match(staff.html, /GST[\s\S]*?-/);
});

test("email layout escapes an operator brand name", () => {
  const { html } = renderEmail({ subject: "Update", heading: "Update", blocks: [] }, "Footer note.", "Harbor & Cargo");
  assert.match(html, /Harbor &amp; Cargo/);
  assert.doesNotMatch(html, /<span[^>]*>Harbor & Cargo<\/span>/);
});

test("shipment booked client template does not claim labels are attached when they are not", () => {
  const attached = render("SHIPMENT_BOOKED_CLIENT", { ...shipmentPayload, swiftlineLabelAttached: true });
  const dropped = render("SHIPMENT_BOOKED_CLIENT", { ...shipmentPayload, swiftlineLabelAttached: false });

  assert.match(attached.html, /Swiftline labels[\s\S]*?Attached/);
  assert.doesNotMatch(dropped.html, /Swiftline labels[\s\S]*?Attached/);
  assert.match(dropped.html, /Not generated/);
});

test("shipment booked client template only lists a DPD label when generated", () => {
  const { html } = render("SHIPMENT_BOOKED_CLIENT", { ...shipmentPayload, swiftlineLabelAttached: true });

  assert.doesNotMatch(html, /DPD label/);
  assert.doesNotMatch(html, /not valid for carriage/);
  assert.match(html, /Swiftline/);
});

test("shipment booked staff template names the account and the booker", () => {
  const { content, html } = render("SHIPMENT_BOOKED_STAFF", shipmentPayload);

  assert.match(content.subject, /Northline Exports/);
  assert.match(html, /Priya Raman/);
  assert.match(html, /Delhi/);
  assert.match(html, /\/dashboard\/dpd-labels\/665f0b2c1a/);
});

test("shipment delivered client template confirms delivery and links to public tracking", () => {
  const { content, html, text } = render("SHIPMENT_DELIVERED_CLIENT", {
    trackingNumber: "SWL000123456",
    customerReference: "REF-8891",
    serviceType: "Courier",
    destination: "Manchester, United Kingdom",
    consigneeName: "Northline Receiving",
    parcelCount: 3,
    deliveredAt: new Date("2026-07-30T09:15:00.000Z")
  });

  assert.equal(hasEmailTemplate("SHIPMENT_DELIVERED_CLIENT"), true);
  assert.equal(getEmailPolicy("SHIPMENT_DELIVERED")?.category, "TRANSACTIONAL");
  assert.match(content.subject, /SWL000123456/);
  assert.match(content.subject, /delivered successfully/);
  assert.match(html, /Northline Receiving/);
  assert.match(html, /Manchester, United Kingdom/);
  assert.match(html, /https:\/\/portal\.swiftline\.example\/track\/SWL000123456/);
  assert.match(text, /delivered successfully/i);
  assert.doesNotMatch(html, /undefined|NaN/);
});

test("operator booking emails link to one operator workspace and describe only attached documents", () => {
  const payload = {
    ...shipmentPayload,
    operatorName: "JK Logistics",
    href: "/portal/jk-logistics/shipments/665f0b2c1a",
    invoiceAttached: true,
    customsInvoiceAttached: true,
    swiftlineLabelAttached: false
  };
  const client = render("OPERATOR_SHIPMENT_BOOKED_CLIENT", payload);
  const staff = render("OPERATOR_SHIPMENT_BOOKED_STAFF", payload);

  assert.match(client.html, /GST tax invoice[\s\S]*?Attached/i);
  assert.match(client.html, /Internal labels[\s\S]*?Not generated/i);
  assert.doesNotMatch(client.html, /Swiftline shipping labels|\/track\/SWL/);
  assert.match(client.html, /https:\/\/portal\.swiftline\.example\/portal\/jk-logistics\/shipments\/665f0b2c1a/);
  assert.doesNotMatch(client.html, /\/portal\/jk-logistics\/portal\//);
  assert.match(staff.html, /https:\/\/portal\.swiftline\.example\/portal\/jk-logistics\/shipments\/665f0b2c1a/);
  assert.match(staff.html, /Shipment invoice/);
});

test("generic template covers any notification type without a bespoke file", () => {
  assert.equal(hasEmailTemplate("SUPPORT_TICKET_REPLY"), false);

  const { content, html, text } = render("SUPPORT_TICKET_REPLY", {
    title: "New reply on ticket TKT-204",
    message: "Operations replied to your ticket about a delayed pickup.",
    href: "/client/tickets/abc#ticket-conversation"
  });

  assert.equal(content.subject, "New reply on ticket TKT-204");
  assert.match(html, /Operations replied to your ticket/);
  assert.match(html, /https:\/\/portal\.swiftline\.example\/client\/tickets\/abc#ticket-conversation/);
  assert.match(text, /Operations replied to your ticket/);
});

test("service disruption advisory email uses the generic notification template and operational policy", () => {
  const { content, html, text } = render("SERVICE_DISRUPTION", {
    title: "Updated service advisory: Airport advisory",
    message: "Operations will resume at 15:00 UTC.",
    href: "/client/operations-calendar"
  });

  assert.equal(hasEmailTemplate("SERVICE_DISRUPTION"), false);
  assert.equal(getEmailPolicy("SERVICE_DISRUPTION")?.category, "OPERATIONAL");
  assert.equal(content.subject, "Updated service advisory: Airport advisory");
  assert.match(html, /Operations will resume at 15:00 UTC/);
  assert.match(html, /https:\/\/portal\.swiftline\.example\/client\/operations-calendar/);
  assert.match(text, /Updated service advisory: Airport advisory/);
});

test("operator administrator invitation is transactional and escapes supplied company text", () => {
  const { content, html, text } = render("OPERATOR_INVITATION", {
    companyName: "<Northstar Cargo>",
    activationUrl: "https://portal.swiftline.example/auth/activate?token=secret-token",
    expiresAt: "2026-10-22T12:00:00.000Z"
  });

  assert.equal(hasEmailTemplate("OPERATOR_INVITATION"), true);
  assert.equal(getEmailPolicy("OPERATOR_INVITATION")?.category, "TRANSACTIONAL");
  assert.match(content.subject, /Northstar Cargo/);
  assert.doesNotMatch(html, /<Northstar Cargo>/);
  assert.match(html, /&lt;Northstar Cargo&gt;/);
  assert.match(html, /separate from Swiftline staff permissions/);
  assert.match(html, /does not grant access to Swiftline&#39;s operational portal/);
  assert.match(html, /auth\/activate\?token=secret-token/);
  assert.match(text, /Accept invitation/);
});

const pickupPayload = {
  requestNumber: "SLPDEL151026001",
  companyName: "Northline Exports",
  branchName: "Delhi",
  requesterName: "Priya Raman",
  requesterEmail: "priya@example.test",
  transportCompany: "FedEx",
  dispatchAt: "2026-10-16T04:00:00.000Z",
  arrivalDate: "2026-10-17T00:00:00.000Z",
  arrivalWindow: "MORNING",
  collectionAddress: "1 Market Road, New Delhi, 110001, IN",
  contactName: "Courier Desk",
  contactPhone: "+919876543210",
  totalBoxes: 2,
  totalWeightKg: 6.8,
  shipmentCount: 1,
  documentCount: 1,
  documentNames: ["collection-note.pdf"],
  handlingRemarks: "Use loading bay 2",
  receivedAt: "2026-10-17T06:00:00.000Z",
  receivedParcelCount: 1,
  missingParcelCount: 1,
  shipments: [{ trackingNumber: "SLCDEL0001", parcels: [
    { parcelNumber: "SLCDEL0001-1", hubReceiptOutcome: "RECEIVED" },
    { parcelNumber: "SLCDEL0001-2", hubReceiptOutcome: "NOT_RECEIVED" }
  ] }]
};

test("pickup request and start emails show full operational details for both audiences", () => {
  for (const key of ["PICKUP_REQUESTED_CLIENT", "PICKUP_REQUESTED_STAFF", "PICKUP_STARTED_CLIENT", "PICKUP_STARTED_STAFF"]) {
    const { html, text } = render(key, pickupPayload);
    assert.match(html, /cid:pickup-parcel@swiftline/);
    assert.match(html, /Northline Exports/);
    assert.match(html, /FedEx/);
    assert.match(text, /priya@example\.test/);
    assert.match(text, /Courier collection contact/);
    assert.match(html, /Morning/);
    assert.match(html, /SLCDEL0001/);
    assert.match(html, /Use loading bay 2/);
    assert.match(html, /collection-note\.pdf/);
    assert.match(text, /1 Market Road/);
    assert.match(html, key.endsWith("STAFF") ? /dashboard\/pickups/ : /client\/pickups/);
  }
});

test("pickup request email says whether supporting files were attached", () => {
  const attached = render("PICKUP_REQUESTED_CLIENT", { ...pickupPayload, pickupDocumentsAttached: 1 });
  assert.match(attached.text, /All 1 supporting document is attached/);
  const oversized = render("PICKUP_REQUESTED_STAFF", { ...pickupPayload, pickupDocumentsAttached: 0, attachmentsDropped: true });
  assert.match(oversized.text, /0 of 1 supporting documents attached/);
  assert.match(oversized.text, /portal to view every document securely/);
});

test("pickup illustration is embedded as an inline MIME image", async () => {
  const { content, html, text } = render("PICKUP_REQUESTED_CLIENT", pickupPayload);
  const attachments = await resolveInlineEmailImages(content);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0]?.cid, "pickup-parcel@swiftline");
  assert.equal(attachments[0]?.contentDisposition, "inline");
  assert.equal(attachments[0]?.content.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const raw = await new Promise<Buffer>((resolve, reject) => {
    new MailComposer({ from: "test@swiftline.example", to: "client@example.test", subject: content.subject, html, text, attachments })
      .compile().build((error, message) => error ? reject(error) : resolve(message));
  });
  assert.match(raw.toString(), /Content-ID: <pickup-parcel@swiftline>/i);
  assert.match(raw.toString(), /Content-Disposition: inline/i);
  assert.match(raw.toString(), /cid:pickup-parcel@swiftline/);
});

test("pickup completion emails list every parcel not received at the hub", () => {
  for (const key of ["PICKUP_COMPLETED_CLIENT", "PICKUP_COMPLETED_STAFF"]) {
    const { content, html, text } = render(key, pickupPayload);
    assert.match(content.subject, /1 parcel not received/);
    assert.match(html, /1 of 2/);
    assert.match(html, /SLCDEL0001-2/);
    assert.match(text, /SLCDEL0001-2/);
    assert.match(html, /will remain short of full origin receipt|will show full origin receipt only after/);
  }
  const allReceived = render("PICKUP_COMPLETED_CLIENT", {
    ...pickupPayload,
    receivedParcelCount: 2,
    missingParcelCount: 0,
    shipments: [{ trackingNumber: "SLCDEL0001", parcels: pickupPayload.shipments[0]!.parcels.map((parcel) => ({ ...parcel, hubReceiptOutcome: "RECEIVED" })) }]
  });
  assert.match(allReceived.content.subject, /received at Delhi hub/);
  assert.match(allReceived.html, /2 of 2/);
  assert.doesNotMatch(allReceived.html, /listed as not received/);
});

test("pickup completion without linked shipments does not claim parcel receipt", () => {
  const { html } = render("PICKUP_COMPLETED_CLIENT", {
    ...pickupPayload, shipmentCount: 0, receivedParcelCount: 0, missingParcelCount: 0, shipments: []
  });
  assert.match(html, /No booked shipments were linked/);
  assert.doesNotMatch(html, /0 parcels recorded/);
});

test("payload values are HTML escaped", () => {
  const { html } = render("SUPPORT_TICKET_REPLY", {
    title: "Reply <script>alert(1)</script>",
    message: "Contains \"quotes\" & ampersands",
    href: "/client/tickets/abc"
  });

  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&amp;/);
});

test("missing optional payload values degrade instead of printing undefined", () => {
  const { html, text } = render("SHIPMENT_BOOKED_CLIENT", {
    invoiceNumber: "SWL/2026-27/000001",
    currency: "INR",
    invoiceTotalMinor: 100000
  });

  assert.doesNotMatch(html, /undefined/);
  assert.doesNotMatch(text, /undefined/);
  assert.doesNotMatch(html, /NaN/);
});

test("invitation and reset templates surface their action link and expiry", () => {
  const invitation = render("CLIENT_INVITATION", {
    companyName: "Northline Exports",
    activationUrl: "https://portal.swiftline.example/activate?token=abc123",
    expiresAt: new Date("2026-08-03T10:00:00.000Z")
  });
  assert.match(invitation.html, /activate\?token=abc123/);
  assert.match(invitation.html, /expires/i);

  const reset = render("PASSWORD_RESET", {
    resetUrl: "https://portal.swiftline.example/reset?token=xyz789",
    expiresAt: new Date("2026-08-01T11:00:00.000Z")
  });
  assert.match(reset.content.subject, /Reset your Swiftline Portal password/);
  assert.match(reset.html, /reset\?token=xyz789/);
});

test("login OTP template shows the code in the body, the subject line and the preview text", () => {
  const { content, html, text } = render("LOGIN_OTP", {
    code: "418302",
    expiresAt: new Date("2026-08-03T10:10:00.000Z"),
    expiresInMinutes: 10
  });

  assert.match(html, /418302/);
  assert.match(text, /418302/);
  // The preheader is what most people read the code from, straight out of the
  // inbox list, without ever opening the message.
  assert.match(content.preheader ?? "", /418302/);
  assert.match(html, /expires in 10 minutes/);
  // The code is the credential; it must never travel in the subject, which is
  // logged and previewed far more widely than the body.
  assert.doesNotMatch(content.subject, /418302/);
});

test("login OTP template keeps a leading-zero code intact", () => {
  const { html, text } = render("LOGIN_OTP", {
    code: "007431",
    expiresAt: new Date("2026-08-03T10:10:00.000Z"),
    expiresInMinutes: 10
  });

  assert.match(html, /007431/);
  assert.match(text, /007431/);
});
