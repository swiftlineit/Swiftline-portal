import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { CountryRateCard } from "../models/countryRateCard.model.js";
import { emptyRouteCharges } from "../services/countryRouteCharge.service.js";
import { buildPricingHash } from "../services/shipmentCostEstimate.service.js";
import {
  calculateShipmentPricingEstimate,
  RateCardRequiredError,
  type ShipmentPricingInput
} from "../services/shipmentPricing.service.js";

const accountId = "507f1f77bcf86cd799439011";
const originalAccountFind = BusinessAccount.findById;
const originalRateFind = CountryRateCard.find;
afterEach(() => {
  BusinessAccount.findById = originalAccountFind;
  CountryRateCard.find = originalRateFind;
});

type Rate = {
  _id: string; fromKg: number; toKg: number; chargesPerKg: number; maxBoxKg: number;
  gstTreatment?: "INCLUDED" | "EXCLUDED"; gstRatePercent?: number;
};
const rate: Rate = {
  _id: "rate-1", fromKg: 0, toKg: 30, chargesPerKg: 236, maxBoxKg: 30,
  gstTreatment: "INCLUDED", gstRatePercent: 18
};

function mockPricing(rates: Rate[], account: Record<string, unknown> = {}) {
  const query = <T>(value: T) => ({
    select() { return this; }, sort() { return this; }, lean() { return this; },
    session() { return this; }, exec: async () => value
  });
  BusinessAccount.findById = (() => query({ rateCardBand: "BAND_C", ...account })) as unknown as typeof BusinessAccount.findById;
  CountryRateCard.find = (() => query(rates)) as unknown as typeof CountryRateCard.find;
}

function price(overrides: Partial<ShipmentPricingInput> = {}) {
  return calculateShipmentPricingEstimate({
    businessAccountId: accountId, countryCode: "GB", serviceType: "COURIER",
    parcels: [{ weightKg: 5 }], routeCharges: emptyRouteCharges, ...overrides
  });
}

for (const serviceType of ["COURIER", "CARGO"] as const) {
  for (const privateCard of [false, true]) {
    test(`${serviceType} ${privateCard ? "private" : "shared"} excluded rates retain all charges without extracting GST`, async () => {
      const account = privateCard ? { privateRateCardVersion: 2, privateRateCardReady: true } : {};
      mockPricing([rate], account);
      const included = await price({ serviceType });
      assert.equal(included.baseAmount, 1000);
      assert.equal(included.gstAmount, 180);
      mockPricing([{ ...rate, gstTreatment: "EXCLUDED" }], account);
      const excluded = await price({ serviceType, forceGst: true });
      assert.equal(excluded.totalAmount, included.totalAmount);
      assert.equal(excluded.baseAmount, 1180);
      assert.equal(excluded.freightAmount, 1180);
      assert.equal(excluded.parcels[0]?.baseAmount, 1180);
      assert.equal(excluded.gstAmount, 0);
      assert.equal(excluded.gstRate, 0);
      assert.equal(excluded.taxTreatment, "NO_GST");
      assert.equal(excluded.gstExcludedByRateCard, true);
      assert.equal(excluded.gstForced, false);
      assert.equal(excluded.lines.some((line) => line.code === "GST"), false);
      assert.notEqual(buildPricingHash(excluded), buildPricingHash(included));
    });
  }
}

test("approved account toggles keep working on included rates but cannot override excluded rates", async () => {
  const account = { gstBilling: { requestedTreatment: "NO_GST", status: "APPROVED", effectiveFrom: new Date(), version: 2 } };
  mockPricing([rate], account);
  const off = await price();
  const on = await price({ forceGst: true });
  assert.equal(off.gstAmount, 0);
  assert.equal(off.gstExcludedByRateCard, undefined);
  assert.equal(on.gstAmount, 180);
  assert.equal(on.gstForced, true);
  mockPricing([{ ...rate, gstTreatment: "EXCLUDED" }], account);
  const excluded = await price({ forceGst: true });
  assert.equal(excluded.noGstEligible, true);
  assert.equal(excluded.gstAmount, 0);
  assert.equal(excluded.gstForced, false);
  assert.equal(excluded.totalAmount, on.totalAmount);
  // Even when both totals and tax amounts stay zero, the new card restriction
  // must invalidate a price accepted while GST could still be switched on.
  assert.notEqual(buildPricingHash(off), buildPricingHash(excluded));
});

test("pending or revoked no-GST approval still charges GST on included rates", async () => {
  for (const gstBilling of [
    { requestedTreatment: "NO_GST", status: "PENDING", effectiveFrom: null },
    { requestedTreatment: "NO_GST", status: "APPROVED", effectiveFrom: new Date(), effectiveUntil: new Date() }
  ]) {
    mockPricing([rate], { gstBilling });
    assert.equal((await price()).gstAmount, 180);
  }
});

test("missing legacy GST metadata retains the previous calculation", async () => {
  const { gstTreatment: _treatment, gstRatePercent: _percent, ...legacy } = rate;
  mockPricing([legacy]);
  assert.equal((await price()).gstAmount, 180);
});

test("GST follows only the selected positive-weight slabs, including overweight fallback", async () => {
  mockPricing([
    { ...rate, toKg: 5 },
    { ...rate, _id: "rate-2", fromKg: 6, gstTreatment: "EXCLUDED" }
  ]);
  assert.equal((await price()).gstAmount, 180);
  const excluded = await price({ parcels: [{ weightKg: 6 }, { weightKg: 0 }] });
  assert.equal(excluded.gstAmount, 0);
  assert.equal(excluded.gstExcludedByRateCard, true);
  const overweight = await price({ parcels: [{ weightKg: 31 }] });
  assert.equal(overweight.exceedsMaxBoxKg, true);
  assert.equal(overweight.gstAmount, 0);
});

test("conflicting selected slabs fail with an actionable pricing error", async () => {
  mockPricing([
    { ...rate, toKg: 5 },
    { ...rate, _id: "rate-2", fromKg: 6, gstTreatment: "EXCLUDED" }
  ]);
  await assert.rejects(price({ parcels: [{ weightKg: 5 }, { weightKg: 6 }] }), (error: unknown) => {
    assert.ok(error instanceof RateCardRequiredError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.code, "RATE_CARD_GST_CONFLICT");
    return true;
  });
});

test("excluded rates preserve discounted add-ons and exact paise reconciliation", async () => {
  const routeCharges = { ...emptyRouteCharges, fuelSurchargePercent: 7.5, handlingCharge: 12.34,
    remoteAreaCharge: 31.23, remoteAreaPostcodes: ["AB"], discountPercent: 9.25 };
  const overrides = { routeCharges, csbType: "CSB_V" as const, destinationPostcode: "AB1 2CD",
    parcels: [{ weightKg: 5.1 }, { weightKg: 2.2 }] };
  mockPricing([rate]);
  const included = await price(overrides);
  mockPricing([{ ...rate, gstTreatment: "EXCLUDED" }]);
  const excluded = await price(overrides);
  assert.equal(excluded.totalAmount, included.totalAmount);
  assert.deepEqual(excluded.inclusiveAmounts, included.inclusiveAmounts);
  assert.equal(excluded.baseAmount, excluded.totalAmount);
  assert.equal(excluded.gstAmount, 0);
  assert.equal(excluded.lines.reduce((sum, line) => sum + (line.kind === "DEDUCTION" ? -line.amountMinor : line.amountMinor), 0), Math.round(excluded.totalAmount * 100));
  assert.equal(excluded.parcels.reduce((sum, parcel) => sum + Math.round(parcel.baseAmount * 100), 0), Math.round(excluded.freightAmount * 100));
});

test("frozen amendment treatment survives subsequent card edits", async () => {
  mockPricing([
    { ...rate, toKg: 5 },
    { ...rate, _id: "rate-2", fromKg: 6, gstTreatment: "EXCLUDED" }
  ]);
  const parcels = [{ weightKg: 5 }, { weightKg: 6 }];
  for (const gstRate of [0, 0.18]) {
    const frozen = await price({ parcels, gstRate });
    assert.equal(frozen.gstRate, gstRate);
    assert.equal(frozen.gstExcludedByRateCard, undefined);
    assert.equal(frozen.gstAmount > 0, gstRate > 0);
  }
});

test("public previews and individual accounts keep the dedicated Band D GST treatment", async () => {
  mockPricing([{ ...rate, gstTreatment: "EXCLUDED" }], { accountKind: "INDIVIDUAL_SENTINEL" });
  for (const overrides of [
    {},
    { businessAccountId: undefined, rateCardBand: "BAND_D" as const },
    { businessAccountId: undefined, rateCardBand: "BAND_D" as const, gstRate: 0.18 }
  ]) {
    const publicPrice = await price(overrides);
    assert.equal(publicPrice.gstAmount, 180);
    assert.equal(publicPrice.gstExcludedByRateCard, undefined);
  }
});
