import assert from "node:assert/strict";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import ExcelJS from "exceljs";
import mongoose from "mongoose";
import { DpdShipment } from "../models/dpdShipment.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { ShipmentFunding } from "../models/shipmentFunding.model.js";
import { ShipmentInvoice } from "../models/shipmentInvoice.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { ShipmentManifest, type IShipmentManifest, type ShipmentManifestLineSnapshot } from "../models/shipmentManifest.model.js";
import { ShipmentManifestCounter } from "../models/shipmentManifestCounter.model.js";
import { classifyShipmentManifestIndexes } from "../scripts/migrateShipmentManifestReuseIndexes.js";
import {
  allocateShipmentManifestNumber,
  buildHandoverManifestLine,
  buildManifestLine,
  formatManifestOrigin,
  hydrateMissingManifestParcelChargeableWeights,
  manifestBusinessAccountName,
  resolveClientManifestBranchScope,
  shipmentManifestCounterId,
  shipmentManifestCounterKey,
  shipmentManifestNumberPrefix,
  shipmentManifestSearchConditions,
  type ManifestPartySnapshot
} from "../services/shipmentManifest.service.js";
import { completedShipmentDraftIds } from "../services/prepaid/shipmentFunding.service.js";
import { buildShipmentManifestHandoverWorkbook } from "../services/shipmentManifestExcel.service.js";
import { buildShipmentManifestConsignorAadhaarByDraft } from "../services/shipmentManifestConsignorAadhaar.service.js";
import { encryptShipmentDraftAadhaar } from "../services/shipmentDraftAadhaar.service.js";
import { allShipmentStatuses, shipmentManifestEligibilityForBooking } from "../services/shipmentListing.service.js";
import { getTenantContext, runWithTenantContext } from "../services/tenantScope.service.js";
import {
  claimShipmentManifestAssignments,
  shipmentManifestAssignmentAvailability,
  shipmentManifestAssignmentClaimFilter,
  shipmentManifestAssignmentSlot
} from "../services/shipmentManifestMembership.service.js";
import {
  buildShipmentManifestPdf,
  clampManifestPdfDescription,
  manifestRows,
  shipmentManifestDeclaration,
  shipmentManifestSections
} from "../services/shipmentManifestPdf.service.js";
import type { ShipmentBookingSnapshot } from "../services/shipmentBookingSnapshot.service.js";

describe("shipment manifest selection eligibility", () => {
  it("allows staff to create account and combined manifests for every snapshot-backed booking status", () => {
    for (const bookingStatus of allShipmentStatuses) {
      assert.deepEqual(shipmentManifestEligibilityForBooking({
        actorRole: "admin",
        bookingStatus,
        hasUsableSnapshot: true,
        hasClientManifest: false
      }), {
        manifestEligible: true,
        combinedManifestEligible: true
      });
    }

    assert.deepEqual(shipmentManifestEligibilityForBooking({
      actorRole: "admin",
      bookingStatus: "DPD_CREATED",
      hasUsableSnapshot: false,
      hasClientManifest: false
    }), {
      manifestEligible: false,
      combinedManifestEligible: false
    });
  });

  it("keeps clients to completed unassigned shipments while allowing staff reuse", () => {
    assert.deepEqual(shipmentManifestEligibilityForBooking({
      actorRole: "client",
      bookingStatus: "DPD_CREATED",
      hasUsableSnapshot: true,
      hasClientManifest: false
    }), {
      manifestEligible: false,
      combinedManifestEligible: false
    });
    assert.deepEqual(shipmentManifestEligibilityForBooking({
      actorRole: "client",
      bookingStatus: "LABEL_RECEIVED",
      hasUsableSnapshot: true,
      hasClientManifest: true
    }), {
      manifestEligible: false,
      combinedManifestEligible: false
    });
    assert.deepEqual(shipmentManifestEligibilityForBooking({
      actorRole: "admin",
      bookingStatus: "LABEL_RECEIVED",
      hasUsableSnapshot: true,
      hasClientManifest: true
    }), {
      manifestEligible: true,
      combinedManifestEligible: true
    });
  });
});

function drawnPdfText(pdf: Buffer) {
  const output: string[] = [];
  for (let index = 0; (index = pdf.indexOf("stream", index)) !== -1; ) {
    let start = index + 6;
    if (pdf[start] === 0x0d) start += 1;
    if (pdf[start] === 0x0a) start += 1;
    const end = pdf.indexOf("endstream", start);
    if (end === -1) break;
    try {
      const content = zlib.inflateSync(pdf.subarray(start, end)).toString("latin1");
      output.push(...[...content.matchAll(/<([0-9a-fA-F]+)>/g)]
        .map((part) => Buffer.from(part[1] ?? "", "hex").toString("latin1")));
    } catch {
      // Non-text streams such as images are not deflate-encoded text.
    }
    index = end + 9;
  }
  return output.join("");
}

describe("shipment manifest identifiers and search", () => {
  it("uses up to three business-name initials or the full single-word name", () => {
    assert.equal(shipmentManifestNumberPrefix("ADITYA INTERNATIONAL COURIER AND LOGISTICS"), "AIC");
    assert.equal(shipmentManifestNumberPrefix("SITARAM EXPORT"), "SE");
    assert.equal(shipmentManifestNumberPrefix("routes"), "routes");
    assert.equal(shipmentManifestNumberPrefix(""), "SLC");
    assert.equal(shipmentManifestCounterKey("routes"), "shipment-manifest:ROUTES");
    const swiftlineTenant = { tenantId: new mongoose.Types.ObjectId(), kind: "SWIFTLINE" as const };
    const operatorTenant = { tenantId: new mongoose.Types.ObjectId(), kind: "OPERATOR" as const };
    assert.equal(shipmentManifestCounterId("SLC", swiftlineTenant), "shipment-manifest");
    assert.equal(shipmentManifestCounterId("routes", swiftlineTenant), "shipment-manifest:ROUTES");
    assert.equal(
      shipmentManifestCounterId("SLC", operatorTenant),
      `${operatorTenant.tenantId}:shipment-manifest:SLC`
    );
    assert.equal(new ShipmentManifest({ manifestNumber: "routes-001" }).manifestNumber, "routes-001");
    assert.equal(new ShipmentManifest({ manifestNumber: "SLC-001", manifestName: "UK Dispatch" }).manifestName, "UK Dispatch");
  });

  it("treats manifest search input literally and searches manifest/account/shipment references", () => {
    const conditions = shipmentManifestSearchConditions("AIC.001");
    assert.equal(conditions.length, 9);
    const nameCondition = conditions.find((condition) => "manifestName" in condition) as { manifestName?: RegExp } | undefined;
    assert.equal(nameCondition?.manifestName?.test("AIC.001"), true);
    const numberCondition = conditions.find((condition) => "manifestNumber" in condition) as { manifestNumber?: RegExp } | undefined;
    const numberPattern = numberCondition?.manifestNumber as RegExp;
    assert.equal(numberPattern.test("AIC.001"), true);
    assert.equal(numberPattern.test("AICx001"), false);
    assert.ok(conditions.some((condition) => "lineSnapshots.consignmentNumber" in condition));
    const compactConditions = shipmentManifestSearchConditions("SLCDEL03112601601");
    const parcelConditions = compactConditions
      .filter((condition) => "lineSnapshots.awbNumbers" in condition)
      .map((condition) => (condition as { "lineSnapshots.awbNumbers": RegExp })["lineSnapshots.awbNumbers"]);
    assert.ok(parcelConditions.some((pattern) => pattern.test("SLCDEL031126016-01")));
    assert.deepEqual(shipmentManifestSearchConditions("  "), []);
  });

  it("keeps client manifest reads inside active account and branch membership", () => {
    const ownAccountId = new mongoose.Types.ObjectId();
    const otherAccountId = new mongoose.Types.ObjectId();
    const ownBranchId = new mongoose.Types.ObjectId();
    const otherBranchId = new mongoose.Types.ObjectId();
    const scopes = [
      { businessAccountId: ownAccountId, branchIds: [ownBranchId] },
      { businessAccountId: otherAccountId, branchIds: [otherBranchId] }
    ];
    const ownScope = resolveClientManifestBranchScope(scopes, String(ownAccountId));
    assert.equal(ownScope.allowed, true);
    assert.deepEqual(ownScope.filter, {
      $or: [{ businessAccountId: ownAccountId, branchId: { $in: [ownBranchId] } }]
    });
    assert.equal(resolveClientManifestBranchScope(scopes, String(new mongoose.Types.ObjectId())).allowed, false);
    assert.equal(resolveClientManifestBranchScope(scopes, "not-an-id").allowed, false);
    assert.equal(resolveClientManifestBranchScope([]).allowed, false);
    assert.equal(resolveClientManifestBranchScope([{ businessAccountId: ownAccountId, branchIds: [] }]).allowed, false);
  });

  it("allocates atomic prefix sequences and seeds the legacy SLC counter without reusing old numbers", async () => {
    const counters = new Map<string, { sequence: number }>([["shipment-manifest", { sequence: 42 }]]);
    const existingNumbers = ["SLC-045"];
    const originals = {
      counterFindById: ShipmentManifestCounter.findById,
      counterFindOneAndUpdate: ShipmentManifestCounter.findOneAndUpdate,
      counterUpdateOne: ShipmentManifestCounter.updateOne,
      manifestFind: ShipmentManifest.find
    };
    const query = <T,>(value: T) => ({
      select() { return this; },
      lean() { return this; },
      exec: async () => value
    });

    (ShipmentManifestCounter as any).findById = (id: string) => query(counters.get(id) ?? null);
    (ShipmentManifest as any).find = (filter: { manifestNumber: RegExp }) => {
      const visibleNumbers = getTenantContext()?.kind === "OPERATOR" ? [] : existingNumbers;
      return query(visibleNumbers
        .filter((manifestNumber) => filter.manifestNumber.test(manifestNumber))
        .map((manifestNumber) => ({ manifestNumber })));
    };
    (ShipmentManifestCounter as any).updateOne = (filter: { _id: string }, update: { $max: { sequence: number } }) => ({
      exec: async () => {
        const current = counters.get(filter._id);
        counters.set(filter._id, { sequence: Math.max(current?.sequence ?? 0, update.$max.sequence) });
        return { acknowledged: true };
      }
    });
    (ShipmentManifestCounter as any).findOneAndUpdate = (filter: { _id: string }) => ({
      exec: async () => {
        const next = { sequence: (counters.get(filter._id)?.sequence ?? 0) + 1 };
        counters.set(filter._id, next);
        return next;
      }
    });

    try {
      assert.equal(await allocateShipmentManifestNumber("ADITYA INTERNATIONAL COURIER AND LOGISTICS"), "AIC-001");
      assert.equal(await allocateShipmentManifestNumber("ANOTHER INTERNATIONAL CARGO"), "AIC-002");
      assert.equal(await allocateShipmentManifestNumber("SITARAM EXPORT"), "SE-001");
      assert.equal(await allocateShipmentManifestNumber("routes"), "routes-001");
      assert.equal(await allocateShipmentManifestNumber("Swiftline Line Cargo"), "SLC-046");

      const operatorTenantId = new mongoose.Types.ObjectId();
      await runWithTenantContext({ tenantId: operatorTenantId, kind: "OPERATOR" }, async () => {
        assert.equal(await allocateShipmentManifestNumber("Swiftline Line Cargo"), "SLC-001");
      });
      assert.equal(counters.get("shipment-manifest")?.sequence, 46);
      assert.equal(counters.get(`${operatorTenantId}:shipment-manifest:SLC`)?.sequence, 1);
    } finally {
      (ShipmentManifestCounter as any).findById = originals.counterFindById;
      (ShipmentManifestCounter as any).findOneAndUpdate = originals.counterFindOneAndUpdate;
      (ShipmentManifestCounter as any).updateOne = originals.counterUpdateOne;
      (ShipmentManifest as any).find = originals.manifestFind;
    }
  });
});

describe("shipment manifest membership rules", () => {
  it("keeps client manifests exclusive while allowing staff account and combined reuse", () => {
    const clientAssignment = { clientAccountManifestId: new mongoose.Types.ObjectId() };
    assert.deepEqual(shipmentManifestAssignmentAvailability(clientAssignment, "client"), {
      hasAny: true,
      hasClientAccount: true,
      hasStaffAccount: false,
      hasStaffCombined: false,
      canCreateAccount: false,
      canCreateCombined: false
    });
    assert.equal(shipmentManifestAssignmentAvailability(clientAssignment, "admin").canCreateAccount, true);
    assert.equal(shipmentManifestAssignmentAvailability(clientAssignment, "admin").canCreateCombined, true);

    const staffAccountAssignment = { staffAccountManifestId: new mongoose.Types.ObjectId() };
    assert.equal(shipmentManifestAssignmentAvailability(staffAccountAssignment, "client").canCreateAccount, true);

    const staffCombinedAssignment = { staffCombinedManifestId: new mongoose.Types.ObjectId() };
    assert.equal(shipmentManifestAssignmentAvailability(staffCombinedAssignment, "client").canCreateAccount, true);
  });

  it("allows repeated staff account and combined manifests while keeping client manifests exclusive", () => {
    const staffAccountAssignment = { staffAccountManifestId: new mongoose.Types.ObjectId() };
    assert.equal(shipmentManifestAssignmentAvailability(staffAccountAssignment, "admin").canCreateAccount, true);
    assert.equal(shipmentManifestAssignmentAvailability(staffAccountAssignment, "admin").canCreateCombined, true);

    const staffCombinedAssignment = { staffCombinedManifestId: new mongoose.Types.ObjectId() };
    assert.equal(shipmentManifestAssignmentAvailability(staffCombinedAssignment, "admin").canCreateAccount, true);
    assert.equal(shipmentManifestAssignmentAvailability(staffCombinedAssignment, "admin").canCreateCombined, true);

    const clientAndStaffAssignments = {
      clientAccountManifestId: new mongoose.Types.ObjectId(),
      staffAccountManifestId: new mongoose.Types.ObjectId(),
      staffCombinedManifestId: new mongoose.Types.ObjectId()
    };
    assert.equal(shipmentManifestAssignmentAvailability(clientAndStaffAssignments, "client").canCreateAccount, false);
    assert.equal(shipmentManifestAssignmentAvailability(clientAndStaffAssignments, "admin").canCreateAccount, true);
    assert.equal(shipmentManifestAssignmentAvailability(clientAndStaffAssignments, "admin").canCreateCombined, true);
  });

  it("reserves the client slot without blocking either staff manifest type", () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    assert.deepEqual(shipmentManifestAssignmentClaimFilter(shipmentDraftId, "CLIENT_ACCOUNT"), {
      _id: shipmentDraftId,
      "shipmentManifestAssignments.clientAccountManifestId": null
    });
    assert.deepEqual(shipmentManifestAssignmentClaimFilter(shipmentDraftId, "STAFF_ACCOUNT"), {
      _id: shipmentDraftId
    });
    assert.deepEqual(shipmentManifestAssignmentClaimFilter(shipmentDraftId, "STAFF_COMBINED"), {
      _id: shipmentDraftId
    });
    assert.equal(shipmentManifestAssignmentSlot("admin", "COMBINED"), "STAFF_COMBINED");
    assert.throws(() => shipmentManifestAssignmentSlot("client", "COMBINED"));
  });

  it("does not claim a single-value draft slot when staff creates another manifest", async () => {
    const originalUpdateOne = ShipmentDraft.updateOne;
    (ShipmentDraft as any).updateOne = () => { throw new Error("Staff manifest must not claim a draft slot."); };
    try {
      const draftIds = [new mongoose.Types.ObjectId()];
      const manifestId = new mongoose.Types.ObjectId();
      await claimShipmentManifestAssignments(draftIds, manifestId, "admin", "ACCOUNT", {} as mongoose.ClientSession);
      await claimShipmentManifestAssignments(draftIds, manifestId, "admin", "COMBINED", {} as mongoose.ClientSession);
    } finally {
      (ShipmentDraft as any).updateOne = originalUpdateOne;
    }
  });

  it("keeps database uniqueness for client manifests only", () => {
    const indexes = ShipmentManifest.schema.indexes() as Array<[
      Record<string, number>,
      { name?: string; unique?: boolean; partialFilterExpression?: Record<string, unknown> }
    ]>;
    const clientIndex = indexes.find(([, options]) => options.name === "tenant_client_manifest_shipment_draft_unique");
    assert.deepEqual(clientIndex?.[0], { tenantId: 1, shipmentDraftIds: 1 });
    assert.deepEqual(clientIndex?.[1].partialFilterExpression, { actorRole: "client" });
    assert.equal(clientIndex?.[1].unique, true);
    assert.equal(indexes.some(([, options]) => options.name === "tenant_manifest_shipment_draft_actor_type_unique"), false);
  });

  it("migrates only known membership unique indexes after the client index is ready", () => {
    const audit = classifyShipmentManifestIndexes([
      {
        name: "tenant_manifest_shipment_draft_actor_type_unique",
        key: { tenantId: 1, shipmentDraftIds: 1, actorRole: 1, manifestType: 1 },
        unique: true
      },
      {
        name: "tenant_client_manifest_shipment_draft_unique",
        key: { tenantId: 1, shipmentDraftIds: 1 },
        unique: true,
        partialFilterExpression: { actorRole: "client" }
      },
      { name: "shipmentDraftIds_1", key: { shipmentDraftIds: 1 } }
    ]);
    assert.deepEqual(audit, {
      findings: [],
      legacy: ["tenant_manifest_shipment_draft_actor_type_unique"],
      clientIndexReady: true
    });
    const unknown = classifyShipmentManifestIndexes([
      { name: "unexpected_unique", key: { shipmentDraftIds: 1 }, unique: true }
    ]);
    assert.equal(unknown.findings.length, 1);
    assert.equal(unknown.legacy.length, 0);
  });
});

function bookingSnapshot(): ShipmentBookingSnapshot {
  return {
    version: 1,
    bookedAt: "2026-07-21T10:00:00.000Z",
    source: { invoiceNumber: "INV-001", shipmentReference: "SHIP-001" },
    account: {
      company: {
        companyName: "Example Exporter",
        registeredAddress: "1 Export Road",
        city: "Delhi",
        stateOrProvince: "Delhi",
        postalCode: "110001",
        addressCountry: "India"
      },
      contact: {
        title: "Mr.",
        firstName: "Ravi",
        lastName: "Sharma",
        countryCode: "+91",
        mobileNumber: "9000000000"
      }
    },
    sender: {
      name: "Swiftline Delhi",
      code: "DEL-001",
      address: {
        address: "1 Logistics Park",
        city: "Delhi",
        stateOrProvince: "Delhi",
        postalCode: "110001",
        countryName: "India"
      }
    },
    consignee: {
      companyName: "Example Consignee",
      contactName: "Asha Patel",
      mobileCountryCode: "+44",
      mobileNumber: "7123456789",
      addressLine1: "10 Downing Street",
      townOrCity: "London",
      postcode: "SW1A 2AA",
      countryCode: "GB",
      countryName: "United Kingdom"
    },
    service: { type: "COURIER", code: "DPD_CLASSIC" },
    tracking: {
      swiftlineTrackingNumber: "SLDL21072026000001",
      carrierShipmentId: "TEST-1",
      carrierTransactionId: "TX-1"
    },
    parcels: [
      { sequence: 1, actualWeightKg: 4.5, shipmentContentType: "PARCEL", contentsDescription: "Clothing", carrierParcelNumber: "P1", swiftlineParcelNumber: "S1" },
      { sequence: 2, actualWeightKg: 5.5, shipmentContentType: "DOCUMENTS", contentsDescription: "Documents", carrierParcelNumber: "P2", swiftlineParcelNumber: "S2" }
    ],
    pricing: {} as ShipmentBookingSnapshot["pricing"],
    payment: { currency: "INR", totalAmountMinor: 118000, advanceAmountMinor: 0, creditAmountMinor: 118000 }
  };
}

describe("shipment manifest workbook", () => {
  it("maps an immutable booking snapshot into one manifest line", () => {
    const line = buildManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 25_000_00,
      bagNumber: "BAG-01"
    });

    assert.equal(line.consignmentNumber, "SLDL21072026000001");
    assert.equal(line.pieces, 2);
    assert.equal(line.weightKg, 10);
    // No pricing parcels on this snapshot, so chargeable falls back to actual.
    assert.equal(line.chargeableWeightKg, 10);
    assert.equal(line.description, "Clothing, Documents");
    assert.equal(line.declaredValueMinor, 25_000_00);
    assert.equal(line.bagNumber, "BAG-01");
    assert.equal(line.serviceInfo, "EXP");
    assert.equal(line.consignor.formatted, "Example Exporter\nMr. Ravi Sharma\n1 Export Road\nDelhi\n110001\nIN\nTEL-+919000000000");
    assert.equal(formatManifestOrigin(bookingSnapshot().sender), "SWIFTLINE DELHI\n1 LOGISTICS PARK\nDELHI\n110001\nIN");
  });

  it("emits structured consignor/consignee party fields for the EDI export", () => {
    // Legacy shipment: no captured consignor, so the party falls back to the account.
    const legacy = buildManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 25_000_00,
      bagNumber: "BAG-01"
    });
    assert.deepEqual(legacy.consignor.party, {
      companyName: "Example Exporter",
      contactName: "Mr. Ravi Sharma",
      addressLine1: "1 Export Road",
      addressLine2: "",
      city: "Delhi",
      state: "Delhi",
      postcode: "110001",
      countryCode: "IN",
      countryName: "India",
      phone: "+919000000000"
    });
    assert.deepEqual(legacy.consignee.party, {
      companyName: "Example Consignee",
      contactName: "Asha Patel",
      addressLine1: "10 Downing Street",
      addressLine2: "",
      city: "London",
      state: "",
      postcode: "SW1A 2AA",
      countryCode: "GB",
      countryName: "United Kingdom",
      phone: "+447123456789"
    });

    // Captured Indian sender: the consignor party comes from the shipment consignor,
    // carrying the state (county) the EDI needs.
    const withConsignor = {
      ...bookingSnapshot(),
      consignor: {
        companyName: "",
        contactName: "Dinesh Marvadi",
        mobileCountryCode: "+91",
        mobileNumber: "8375887887",
        aadhaarNumber: "XXXX XXXX 4472",
        countryCode: "IN",
        countryName: "India",
        postcode: "140102",
        addressLine1: "Raulu Majra",
        addressLine2: "",
        townOrCity: "Rupnagar",
        county: "Punjab"
      }
    } as unknown as ShipmentBookingSnapshot;
    const captured = buildManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: withConsignor,
      declaredValueMinor: 11_000_00,
      bagNumber: "BAG-01"
    });
    const capturedParty = captured.consignor.party as ManifestPartySnapshot;
    assert.equal(capturedParty.contactName, "Dinesh Marvadi");
    assert.equal(capturedParty.state, "Punjab");
    assert.equal(capturedParty.city, "Rupnagar");
    assert.equal(capturedParty.postcode, "140102");
    assert.equal(capturedParty.countryCode, "IN");
    // The redacted Aadhaar is never carried on the party- the EDI reads it live.
    assert.equal("aadhaarNumber" in (capturedParty as Record<string, unknown>), false);
  });

  it("creates a PDF-shaped Excel handover manifest with one row per parcel", async () => {
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 25_000_00,
      bagNumber: "BAG-01"
    });
    const fullDescription = "one two three four five six seven eight nine ten eleven twelve";
    line.parcels![0]!.description = fullDescription;
    const manifest = {
      _id: new mongoose.Types.ObjectId(),
      manifestNumber: "SLC-001",
      manifestName: "UK Air Dispatch",
      businessAccountId: new mongoose.Types.ObjectId(),
      branchId: new mongoose.Types.ObjectId(),
      shipmentDraftIds: [line.shipmentDraftId],
      headerSnapshot: {
        businessAccountName: "Example Exporter",
        origin: "Ahmedabad",
        destination: "UK Service Del",
        coloader: "Sky Cargo",
        paymentType: "PREPAID"
      },
      lineSnapshots: [line],
      totalPieces: 2,
      totalWeightKg: 10,
      totalBags: 1,
      actorRole: "admin",
      generatedAt: new Date("2026-07-21T10:00:00.000Z")
    } as unknown as IShipmentManifest;
    const aadhaarByDraft = buildShipmentManifestConsignorAadhaarByDraft([{
      _id: line.shipmentDraftId,
      consignorAddress: { aadhaarNumber: encryptShipmentDraftAadhaar("234567890124") },
      kycUseForAllParcels: true
    }]);

    const workbook = new ExcelJS.Workbook();
    const workbookBytes = await buildShipmentManifestHandoverWorkbook(manifest, aadhaarByDraft);
    const workbookData = workbookBytes.buffer.slice(
      workbookBytes.byteOffset,
      workbookBytes.byteOffset + workbookBytes.byteLength
    ) as ArrayBuffer;
    await workbook.xlsx.load(workbookData);
    const sheet = workbook.getWorksheet("Manifest");
    assert.ok(sheet);
    assert.equal(sheet.getCell("A1").value, "MANIFEST");
    assert.equal(sheet.getCell("A3").value, "FROM,");
    assert.equal(sheet.getCell("A4").value, "AHMEDABAD");
    assert.equal(sheet.getCell("E3").value, "TO,");
    assert.equal(sheet.getCell("E4").value, "UK SERVICE DEL");
    assert.equal(sheet.getCell("I3").value, "DATE: 21/07/2026");
    assert.equal(sheet.getCell("I4").value, "TOTAL PCS : 2");
    assert.equal(sheet.getCell("I5").value, "TOTAL WEIGHT: 10.00");
    assert.equal(sheet.getCell("I6").value, "MANIFEST #: SLC-001");
    assert.equal(sheet.getCell("I7").value, "MANIFEST NAME: UK Air Dispatch");
    assert.equal(sheet.getCell("I8").value, "COLOADER: Sky Cargo");
    assert.equal(sheet.getCell("I9").value, "PAYMENT TYPE: PREPAID");
    for (let column = 1; column <= 14; column += 1) {
      const labelCellBorder: Partial<ExcelJS.Borders> = sheet.getCell(3, column).border;
      assert.equal(labelCellBorder.top?.style, "thin", `missing header top border at column ${column}`);
      assert.equal(labelCellBorder.bottom?.style, "thin", `missing label divider at column ${column}`);
    }
    for (let row = 4; row <= 9; row += 1) {
      for (let column = 1; column <= 8; column += 1) {
        const cellBorder: Partial<ExcelJS.Borders> = sheet.getCell(row, column).border;
        if (row === 4) assert.equal(cellBorder.top?.style, "thin", `missing origin/destination top at ${row},${column}`);
        if (row === 9) assert.equal(cellBorder.bottom?.style, "thin", `missing origin/destination bottom at ${row},${column}`);
        if (column === 1 || column === 5) assert.equal(cellBorder.left?.style, "thin", `missing section left at ${row},${column}`);
        if (column === 4 || column === 8) assert.equal(cellBorder.right?.style, "thin", `missing section right at ${row},${column}`);
      }
      for (let column = 9; column <= 14; column += 1) {
        const cellBorder: Partial<ExcelJS.Borders> = sheet.getCell(row, column).border;
        assert.equal(cellBorder.top?.style, "thin", `missing metadata row top at ${row},${column}`);
        assert.equal(cellBorder.bottom?.style, "thin", `missing metadata row bottom at ${row},${column}`);
        if (column === 9) assert.equal(cellBorder.left?.style, "thin", `missing metadata left at ${row}`);
        if (column === 14) assert.equal(cellBorder.right?.style, "thin", `missing metadata right at ${row}`);
      }
    }
    assert.deepEqual(Array.from({ length: 14 }, (_value, index) => sheet.getCell(11, index + 1).value), [
      "Sr.\nNo.", "AWB No. /\nParcel No", "Consignor Name", "Consignor Full\nAddress",
      "Consignor Contact\nNumber", "Consignor Aadhaar\nNumber", "Consignee Name", "Consignee Full\nAddress",
      "Consignee Contact\nNumber", "Pcs", "Description", "Weight", "Chg Wt", "Remark"
    ]);
    assert.equal(sheet.getCell("A12").value, 1);
    assert.equal(sheet.getCell("B12").value, "S1");
    assert.equal(sheet.getCell("C12").value, "Example Exporter\nMr. Ravi Sharma");
    assert.equal(sheet.getCell("D12").value, "1 Export Road\nDelhi\n110001\nIndia");
    assert.equal(sheet.getCell("E12").value, "+919000000000");
    assert.equal(sheet.getCell("F12").value, "2345 6789 0124");
    assert.equal(sheet.getCell("G12").value, "Example Consignee\nAsha Patel");
    assert.equal(sheet.getCell("H12").value, "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom");
    assert.equal(sheet.getCell("I12").value, "+447123456789");
    assert.equal(sheet.getCell("J12").value, 1);
    assert.equal(sheet.getCell("K12").value, fullDescription);
    assert.equal(sheet.getCell("L12").value, 4.5);
    assert.equal(sheet.getCell("M12").value, 4.5);
    assert.equal(sheet.getCell("N12").value, "DONE");
    assert.equal(sheet.getCell("B13").value, "S2");
    assert.equal(sheet.getCell("K13").value, "Documents");
    assert.equal(sheet.getCell("L13").value, 5.5);
    assert.equal(String(sheet.getCell("A15").value).startsWith("We hereby declare"), true);
    assert.equal(sheet.getCell("A17").value, "FOR AHMEDABAD (SIGN AND STAMP)");
    assert.equal(sheet.autoFilter, undefined);
    assert.equal(sheet.views[0]?.state, "normal");
    assert.equal(Object.hasOwn(sheet.views[0] ?? {}, "ySplit"), false);
    assert.equal(sheet.getCell("A1").font.bold, true);
    assert.equal(sheet.getCell("A11").font.bold, true);

    const pdf = await buildShipmentManifestPdf(manifest, aadhaarByDraft);
    assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
    const pdfText = drawnPdfText(pdf);
    assert.ok(pdfText.includes("2345 6789 0124"));
    assert.ok(pdfText.includes("MANIFEST NAME:"));
    assert.ok(pdfText.includes("UK Air Dispatch"));
  });

  it("uses each parcel's consignor Aadhaar when KYC is stored per parcel", () => {
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 25_000_00,
      bagNumber: "BAG-01"
    });
    line.consignmentNumber = "SLCDEL031126016";
    line.parcels![0]!.awbNumber = "SLCDEL031126016-01";
    line.parcels![1]!.awbNumber = "SLCDEL031126016-02";
    const aadhaarByDraft = buildShipmentManifestConsignorAadhaarByDraft([{
      _id: line.shipmentDraftId,
      kycUseForAllParcels: false,
      consignorAddress: { aadhaarNumber: encryptShipmentDraftAadhaar("XXXX XXXX 0124") },
      parcelList: [
        { sequence: 1, aadhaarNumber: encryptShipmentDraftAadhaar("234567890124") },
        { sequence: 2, aadhaarNumber: encryptShipmentDraftAadhaar("352043382892") }
      ]
    }]);

    assert.deepEqual(manifestRows([line], 0, aadhaarByDraft).map((row) => row[5]), [
      "2345 6789 0124", "3520 4338 2892"
    ]);
    assert.equal("aadhaarNumber" in (line.consignor.party as Record<string, unknown>), false);
  });

});

function handoverManifest(lines: ShipmentManifestLineSnapshot[]): IShipmentManifest {
  return {
    _id: new mongoose.Types.ObjectId(),
    manifestNumber: "SLC-002",
    businessAccountId: new mongoose.Types.ObjectId(),
    branchId: new mongoose.Types.ObjectId(),
    shipmentDraftIds: lines.map((line) => line.shipmentDraftId),
    headerSnapshot: {
      businessAccountName: "Example Exporter",
      originBranch: "Swiftline Delhi - DEL-001",
      originAddress: "Swiftline Delhi\n1 Logistics Park\nDelhi\n110001\nIndia",
      origin: "Ahmedabad",
      destination: "UK Service Del",
      coloader: "Sky Cargo",
      paymentType: "PREPAID"
    },
    lineSnapshots: lines,
    totalPieces: lines.reduce((sum, line) => sum + line.pieces, 0),
    totalWeightKg: lines.reduce((sum, line) => sum + line.weightKg, 0),
    totalBags: 1,
    actorRole: "client",
    generatedAt: new Date("2026-07-21T10:00:00.000Z")
  } as unknown as IShipmentManifest;
}

describe("handover manifest", () => {
  it("groups combined documents by account or individual customer and uses a neutral declaration", async () => {
    const firstLine = {
      ...buildHandoverManifestLine({
        shipmentDraftId: new mongoose.Types.ObjectId(),
        dpdShipmentId: new mongoose.Types.ObjectId(),
        snapshot: bookingSnapshot(),
        declaredValueMinor: 0,
        bagNumber: "1"
      }),
      sectionKey: "business:account-a",
      sectionLabel: "Business Account A",
      sectionKind: "BUSINESS_ACCOUNT" as const
    };
    const secondLine = {
      ...buildHandoverManifestLine({
        shipmentDraftId: new mongoose.Types.ObjectId(),
        dpdShipmentId: new mongoose.Types.ObjectId(),
        snapshot: bookingSnapshot(),
        declaredValueMinor: 0,
        bagNumber: "1"
      }),
      sectionKey: "individual:customer-b",
      sectionLabel: "Individual - Customer B",
      sectionKind: "INDIVIDUAL" as const
    };
    const manifest = handoverManifest([firstLine, secondLine]);
    manifest.manifestType = "COMBINED";
    manifest.businessAccountId = undefined;

    assert.deepEqual(shipmentManifestSections(manifest).map((section) => [section.label, section.lines.length]), [
      ["Business Account A", 1],
      ["Individual - Customer B", 1]
    ]);
    assert.match(shipmentManifestDeclaration(manifest), /Swiftline Cargo and Express Logistics/);
    assert.match(shipmentManifestDeclaration(handoverManifest([firstLine])), /Example Exporter/);

    const workbook = new ExcelJS.Workbook();
    const bytes = await buildShipmentManifestHandoverWorkbook(manifest);
    await workbook.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const sheet = workbook.getWorksheet("Manifest");
    assert.ok(sheet);
    assert.equal(sheet.getCell("A11").value, "Business Account A");
    assert.equal(sheet.getCell("A12").value, 1);
    assert.equal(sheet.getCell("A13").value, 2);
    assert.equal(sheet.getCell("A14").value, null);
    assert.equal(sheet.getCell("A15").value, "Individual - Customer B");
    assert.equal(sheet.getCell("A16").value, 3);
    assert.equal(sheet.getCell("A17").value, 4);
    assert.match(String(sheet.getCell("A19").value), /Swiftline Cargo and Express Logistics/);
    assert.equal(sheet.getCell("I4").value, "TOTAL PCS : 4");
    assert.equal(sheet.getCell("I5").value, "TOTAL WEIGHT: 20.00");

    const pdf = await buildShipmentManifestPdf(manifest);
    assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
    assert.ok(pdf.length > 1000);
  });

  it("keeps each parcel's barcode, description, weight and contact snapshots", () => {
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 0,
      bagNumber: "1",
      remark: "DONE"
    });

    assert.deepEqual(line.parcels, [
      { awbNumber: "S1", forwardingNumber: "P1", weightKg: 4.5, chargeableWeightKg: 4.5, product: "PARCEL", description: "Clothing" },
      { awbNumber: "S2", forwardingNumber: "P2", weightKg: 5.5, chargeableWeightKg: 5.5, product: "DOCUMENTS", description: "Documents" }
    ]);
    assert.equal(line.destination, "United Kingdom");
    assert.equal(line.remark, "DONE");
    assert.equal(line.pieces, 2);
    assert.equal(line.weightKg, 10);
    assert.equal(line.chargeableWeightKg, 10);
  });

  it("uses compact Swiftline parcel numbers in shipment manifest PDF and Excel", async () => {
    const trackingNumber = "SLCAMD151026001";
    const compactParcelNumbers = [`${trackingNumber}01`, `${trackingNumber}02`];
    const legacyParcelNumbers = [`${trackingNumber}-01`, `${trackingNumber}-02`];
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 0,
      bagNumber: "1"
    });
    line.consignmentNumber = trackingNumber;
    line.parcels![0]!.awbNumber = legacyParcelNumbers[0]!;
    line.parcels![1]!.awbNumber = legacyParcelNumbers[1]!;

    const previousFormat = process.env.SWIFTLINE_PARCEL_NUMBER_FORMAT;
    process.env.SWIFTLINE_PARCEL_NUMBER_FORMAT = "LEGACY";
    try {
      const manifest = handoverManifest([line]);
      assert.deepEqual(manifestRows([line]).map((row) => row[1]), compactParcelNumbers);

      const workbook = new ExcelJS.Workbook();
      const bytes = await buildShipmentManifestHandoverWorkbook(manifest);
      await workbook.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      const sheet = workbook.getWorksheet("Manifest");
      assert.ok(sheet);
      assert.deepEqual([sheet.getCell("B11").value, sheet.getCell("B12").value], compactParcelNumbers);

      const pdfText = drawnPdfText(await buildShipmentManifestPdf(manifest));
      assert.ok(compactParcelNumbers.every((number) => pdfText.includes(number)));
      assert.ok(legacyParcelNumbers.every((number) => !pdfText.includes(number)));
    } finally {
      if (previousFormat === undefined) delete process.env.SWIFTLINE_PARCEL_NUMBER_FORMAT;
      else process.env.SWIFTLINE_PARCEL_NUMBER_FORMAT = previousFormat;
    }
  });

  it("takes shipper and receiver from the two contact names, and service from the service type", () => {
    // A consignor company distinct from its contact name, and a business account
    // distinct from both, so the shipper can only be right if it reads the
    // consignor's contact name rather than either company.
    const snapshot = bookingSnapshot();
    snapshot.consignor = {
      companyName: "Sharma Trading Co",
      contactName: "Ravi Sharma",
      mobileCountryCode: "+91",
      mobileNumber: "9876543210",
      countryCode: "IN",
      countryName: "India",
      postcode: "110001",
      addressLine1: "12 Connaught Place",
      townOrCity: "New Delhi"
    } as ShipmentBookingSnapshot["consignor"];

    assert.equal(manifestBusinessAccountName(snapshot), "Example Exporter");
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot,
      declaredValueMinor: 0,
      bagNumber: "1"
    });

    assert.equal(line.shipperName, "Ravi Sharma");
    assert.equal(line.receiverName, "Asha Patel");
    assert.equal(line.service, "COURIER");
    // serviceInfo stays the EXP/CARGO code the EDI export and operations
    // manifest depend on.
    assert.equal(line.serviceInfo, "EXP");
    // The consignor block still carries the real sender for other documents.
    assert.ok(String(line.consignor.formatted).startsWith("Sharma Trading Co"));
  });

  it("gives every parcel its own row, numbered continuously across shipments", () => {
    const lines = [
      buildHandoverManifestLine({
        shipmentDraftId: new mongoose.Types.ObjectId(),
        dpdShipmentId: new mongoose.Types.ObjectId(),
        snapshot: bookingSnapshot(),
        declaredValueMinor: 0,
        bagNumber: "1"
      }),
      buildHandoverManifestLine({
        shipmentDraftId: new mongoose.Types.ObjectId(),
        dpdShipmentId: new mongoose.Types.ObjectId(),
        snapshot: bookingSnapshot(),
        declaredValueMinor: 0,
        bagNumber: "1"
      })
    ];

    const rows = manifestRows(lines);
    // Two shipments of two parcels each: four rows, not two.
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((row) => row[0]), ["1", "2", "3", "4"]);
    // Every row carries one parcel's own barcode, description, piece count and weight.
    assert.deepEqual(rows.map((row) => row[1]), ["S1", "S2", "S1", "S2"]);
    assert.deepEqual(rows.map((row) => row[2]), ["Example Exporter\nMr. Ravi Sharma", "Example Exporter\nMr. Ravi Sharma", "Example Exporter\nMr. Ravi Sharma", "Example Exporter\nMr. Ravi Sharma"]);
    assert.deepEqual(rows.map((row) => row[10]), ["Clothing", "Documents", "Clothing", "Documents"]);
    assert.deepEqual(rows.map((row) => row[9]), ["1", "1", "1", "1"]);
    assert.deepEqual(rows.map((row) => row[11]), ["4.50", "5.50", "4.50", "5.50"]);
    assert.deepEqual(rows.map((row) => row[12]), ["4.50", "5.50", "4.50", "5.50"]);
    assert.deepEqual(rows.map((row) => row[13]), ["DONE", "DONE", "DONE", "DONE"]);
    assert.deepEqual([...new Set(rows.map((row) => row[8]))], ["+447123456789"]);
  });

  it("carries the pricing snapshot's chargeable weight on the line, parcels and rows", () => {
    const snapshot = bookingSnapshot();
    snapshot.pricing = {
      parcels: [
        { sequence: 1, chargeableWeightKg: 6 },
        { sequence: 2, chargeableWeightKg: 7 }
      ]
    } as unknown as ShipmentBookingSnapshot["pricing"];
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot,
      declaredValueMinor: 0,
      bagNumber: "1"
    });

    assert.equal(line.chargeableWeightKg, 13);
    assert.deepEqual(line.parcels?.map((parcel) => parcel.chargeableWeightKg), [6, 7]);
    const rows = manifestRows([line]);
    assert.deepEqual(rows.map((row) => row[11]), ["4.50", "5.50"]);
    assert.deepEqual(rows.map((row) => row[12]), ["6.00", "7.00"]);
  });

  it("restores missing parcel chargeable weights for legacy PDF downloads", () => {
    const snapshot = bookingSnapshot();
    snapshot.parcels[0]!.actualWeightKg = 10.2;
    snapshot.parcels[1]!.actualWeightKg = 11.5;
    snapshot.pricing = {
      parcels: [
        { sequence: 1, chargeableWeightKg: 11 },
        { sequence: 2, chargeableWeightKg: 12 }
      ]
    } as unknown as ShipmentBookingSnapshot["pricing"];
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot,
      declaredValueMinor: 0,
      bagNumber: "1"
    });
    line.parcels?.forEach((parcel) => { delete parcel.chargeableWeightKg; });

    const [hydratedLine] = hydrateMissingManifestParcelChargeableWeights(
      [line],
      [{ _id: line.dpdShipmentId, currentShipmentSnapshot: snapshot }]
    );

    assert.deepEqual(hydratedLine?.parcels?.map((parcel) => parcel.chargeableWeightKg), [11, 12]);
    assert.deepEqual(manifestRows([hydratedLine!]).map((row) => row[12]), ["11.00", "12.00"]);
    // The historical line is only hydrated for rendering; it is not mutated.
    assert.deepEqual(line.parcels?.map((parcel) => parcel.chargeableWeightKg), [undefined, undefined]);
  });

  it("keeps a legacy line without per-parcel data as a single summary row", () => {
    const legacyLine = buildManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 12_500_00,
      bagNumber: "1"
    });

    const rows = manifestRows([legacyLine]);
    assert.equal(rows.length, 1);
    // Falls back to the consignment number and the shipment's own piece total.
    assert.equal(rows[0]?.[1], "SLDL210720260001");
    assert.equal(rows[0]?.[9], "2");
    assert.equal(rows[0]?.[10], "Clothing, Documents");
    // Legacy lines carry no chargeable weight, so it falls back to actual.
    assert.equal(rows[0]?.[11], "10.00");
    assert.equal(rows[0]?.[12], "10.00");
  });

  it("states a pre-chargeable line's shipment total only on its first parcel row", () => {
    // Sealed before per-parcel chargeable weights were captured: neither the
    // line nor its parcels carry them, so the total must not repeat as if
    // every parcel weighed that much.
    const legacyParcelLine = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 0,
      bagNumber: "1"
    });
    delete legacyParcelLine.chargeableWeightKg;
    legacyParcelLine.parcels?.forEach((parcel) => {
      delete parcel.chargeableWeightKg;
      delete parcel.description;
    });

    const rows = manifestRows([legacyParcelLine]);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row[10]), ["Clothing, Documents", ""]);
    assert.deepEqual(rows.map((row) => row[11]), ["4.50", "5.50"]);
    assert.deepEqual(rows.map((row) => row[12]), ["10.00", ""]);
  });

  it("limits PDF descriptions to ten words without changing Excel row values", () => {
    const description = "one two three four five six seven eight nine ten eleven twelve";
    assert.equal(clampManifestPdfDescription(description), "one two three four five six seven eight nine ten…");
    const line = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 0,
      bagNumber: "1"
    });
    line.parcels![0]!.description = description;
    assert.equal(manifestRows([line])[0]?.[10], description);
  });

  it("renders a PDF for handover lines and for legacy lines without the new fields", async () => {
    const handoverLine = buildHandoverManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 0,
      bagNumber: "1"
    });
    // Sealed before the handover columns existed: every new field is absent.
    const legacyLine = buildManifestLine({
      shipmentDraftId: new mongoose.Types.ObjectId(),
      dpdShipmentId: new mongoose.Types.ObjectId(),
      snapshot: bookingSnapshot(),
      declaredValueMinor: 12_500_00,
      bagNumber: "1"
    });

    const pdf = await buildShipmentManifestPdf(handoverManifest([handoverLine, legacyLine]));
    assert.ok(pdf.length > 1000);
    assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  });
});

function fundingQuery<T>(value: T) {
  return {
    select() { return this; },
    session() { return this; },
    lean() { return this; },
    exec: async () => value
  };
}

type ManifestFundingFixture = {
  fundings?: Array<{ shipmentDraftId: mongoose.Types.ObjectId; status: string; source?: string; sourceReferenceId?: mongoose.Types.ObjectId | null; qrPaymentId?: mongoose.Types.ObjectId | null }>;
  qrPayments?: Array<{ _id: mongoose.Types.ObjectId; shipmentDraftId: mongoose.Types.ObjectId }>;
  shipments?: Array<{ shipmentDraftId: mongoose.Types.ObjectId; paymentSource: string; labelPaymentPolicy?: string }>;
  invoices?: Array<{ shipmentDraftId: mongoose.Types.ObjectId; paymentStatus: string; creditOutstandingMinor: number }> | (() => never);
  amendments?: Array<{ shipmentDraftId: mongoose.Types.ObjectId }>;
};

function stubManifestFunding(fixture: ManifestFundingFixture) {
  const originals = {
    fundingFind: ShipmentFunding.find,
    qrPaymentFind: ShipmentQrPayment.find,
    shipmentFind: DpdShipment.find,
    invoiceFind: ShipmentInvoice.find,
    amendmentFind: ShipmentAmendment.find
  };
  (ShipmentFunding as any).find = () => fundingQuery(fixture.fundings ?? []);
  (ShipmentQrPayment as any).find = () => fundingQuery(fixture.qrPayments ?? []);
  (DpdShipment as any).find = () => fundingQuery(fixture.shipments ?? []);
  (ShipmentInvoice as any).find = () => typeof fixture.invoices === "function"
    ? fixture.invoices()
    : fundingQuery(fixture.invoices ?? []);
  (ShipmentAmendment as any).find = () => fundingQuery(fixture.amendments ?? []);
  return () => {
    (ShipmentFunding as any).find = originals.fundingFind;
    (ShipmentQrPayment as any).find = originals.qrPaymentFind;
    (DpdShipment as any).find = originals.shipmentFind;
    (ShipmentInvoice as any).find = originals.invoiceFind;
    (ShipmentAmendment as any).find = originals.amendmentFind;
  };
}

describe("manifest funding policy for pre-policy bookings", () => {
  const context = { tenantId: new mongoose.Types.ObjectId(), kind: "SWIFTLINE" as const };
  const legacyShipment = (shipmentDraftId: mongoose.Types.ObjectId, labelPaymentPolicy?: string) => ({
    shipmentDraftId,
    paymentSource: "BUSINESS_ACCOUNT",
    ...(labelPaymentPolicy ? { labelPaymentPolicy } : {})
  });

  it("allows a pre-policy booking without consulting invoice settlement", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      shipments: [legacyShipment(shipmentDraftId)],
      invoices: () => { throw new Error("pre-policy bookings must not require invoice settlement"); }
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(completed.has(String(shipmentDraftId)), true);
      });
    } finally {
      restore();
    }
  });

  it("allows pre-policy test and public payment bookings without funding", async () => {
    const testDraftId = new mongoose.Types.ObjectId();
    const publicDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      shipments: [
        { shipmentDraftId: testDraftId, paymentSource: "TEST" },
        { shipmentDraftId: publicDraftId, paymentSource: "PUBLIC_RAZORPAY" }
      ],
      invoices: () => { throw new Error("pre-policy bookings must not require invoice settlement"); }
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([testDraftId, publicDraftId]);
        assert.equal(completed.has(String(testDraftId)), true);
        assert.equal(completed.has(String(publicDraftId)), true);
      });
    } finally {
      restore();
    }
  });

  it("does not treat a draft without a shipment booking as funded", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      invoices: () => { throw new Error("a missing shipment must not be funded"); }
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(completed.has(String(shipmentDraftId)), false);
      });
    } finally {
      restore();
    }
  });

  it("allows a pre-policy booking with a pending paid amendment", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      shipments: [legacyShipment(shipmentDraftId)],
      invoices: () => { throw new Error("pre-policy bookings must not require invoice settlement"); },
      amendments: [{ shipmentDraftId }]
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(completed.has(String(shipmentDraftId)), true);
      });
    } finally {
      restore();
    }
  });

  it("keeps a pending paid amendment blocking a policy-marked prepaid booking", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      fundings: [{ shipmentDraftId, status: "COMPLETED" }],
      shipments: [legacyShipment(shipmentDraftId, "PAYMENT_REQUIRED")],
      amendments: [{ shipmentDraftId }]
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(completed.has(String(shipmentDraftId)), false);
      });
    } finally {
      restore();
    }
  });

  it("does not treat a payment-policy-marked business account as legacy credit", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      shipments: [legacyShipment(shipmentDraftId, "PAYMENT_REQUIRED")],
      invoices: [{ shipmentDraftId, paymentStatus: "UNPAID", creditOutstandingMinor: 100 }]
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(completed.has(String(shipmentDraftId)), false);
      });
    } finally {
      restore();
    }
  });

  it("keeps non-completed funding and policy-marked prepaid sources blocked", async () => {
    const fundedDraftId = new mongoose.Types.ObjectId();
    const prepaidDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      fundings: [{ shipmentDraftId: fundedDraftId, status: "SECURED" }],
      shipments: [
        legacyShipment(fundedDraftId),
        { shipmentDraftId: prepaidDraftId, paymentSource: "DIRECT_RAZORPAY", labelPaymentPolicy: "PAYMENT_REQUIRED" }
      ],
      invoices: [
        { shipmentDraftId: fundedDraftId, paymentStatus: "UNPAID", creditOutstandingMinor: 100 },
        { shipmentDraftId: prepaidDraftId, paymentStatus: "UNPAID", creditOutstandingMinor: 100 }
      ]
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([fundedDraftId, prepaidDraftId]);
        assert.equal(completed.has(String(fundedDraftId)), false);
        assert.equal(completed.has(String(prepaidDraftId)), false);
      });
    } finally {
      restore();
    }
  });

  it("keeps completed funding as the primary success path", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      fundings: [{ shipmentDraftId, status: "COMPLETED" }],
      invoices: () => { throw new Error("completed funding must not require invoice settlement"); }
    });
    try {
      await runWithTenantContext(context, async () => {
        const completed = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(completed.has(String(shipmentDraftId)), true);
      });
    } finally {
      restore();
    }
  });

  it("allows submitted mixed wallet and QR payment to progress before verification", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const qrPaymentId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      fundings: [{ shipmentDraftId, status: "PENDING_VERIFICATION", source: "BUSINESS_WALLET", qrPaymentId }],
      qrPayments: [{ _id: qrPaymentId, shipmentDraftId }],
      shipments: [{ shipmentDraftId, paymentSource: "BUSINESS_WALLET_QR", labelPaymentPolicy: "PAYMENT_REQUIRED" }],
      invoices: [{ shipmentDraftId, paymentStatus: "PENDING_VERIFICATION", creditOutstandingMinor: 0 }]
    });
    try {
      await runWithTenantContext(context, async () => {
        const eligible = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(eligible.has(String(shipmentDraftId)), true);
      });
    } finally {
      restore();
    }
  });

  it("keeps rejected wallet and QR funding blocked until recovery is complete", async () => {
    const shipmentDraftId = new mongoose.Types.ObjectId();
    const restore = stubManifestFunding({
      fundings: [{ shipmentDraftId, status: "REVIEW_REQUIRED", source: "BUSINESS_WALLET" }],
      shipments: [{ shipmentDraftId, paymentSource: "BUSINESS_WALLET_QR", labelPaymentPolicy: "PAYMENT_REQUIRED" }],
      invoices: [{ shipmentDraftId, paymentStatus: "PENDING_VERIFICATION", creditOutstandingMinor: 0 }]
    });
    try {
      await runWithTenantContext(context, async () => {
        const eligible = await completedShipmentDraftIds([shipmentDraftId]);
        assert.equal(eligible.has(String(shipmentDraftId)), false);
      });
    } finally {
      restore();
    }
  });
});
