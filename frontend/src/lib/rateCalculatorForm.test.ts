import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildRateCalculatorRequest } from "./rateCalculatorForm";

const account = { businessAccountId: "account-1", branchId: "branch-1" };

function valid(overrides: Partial<Parameters<typeof buildRateCalculatorRequest>[0]> = {}) {
  return {
    account,
    originPostcode: "400001",
    destinationCountry: "United States",
    destinationPostcode: "10001",
    packages: [{ weightKg: "5", lengthCm: "30", widthCm: "20", heightCm: "10" }],
    ...overrides
  };
}

describe("the advanced rate calculator request builder", () => {
  it("maps the typed destination to a code and prices both services", () => {
    const result = buildRateCalculatorRequest(valid());
    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.request.destinationCountryCode, "US");
    assert.equal(result.request.destinationCountryName, "United States");
    assert.deepEqual(result.request.services, ["COURIER", "CARGO"]);
    assert.equal(result.request.businessAccountId, "account-1");
    assert.equal(result.request.branchId, "branch-1");
    assert.deepEqual(result.request.parcels, [
      { sequence: 1, weightKg: 5, lengthCm: 30, widthCm: 20, heightCm: 10 }
    ]);
  });

  it("normalises dotted postcodes and boxes without losing their order", () => {
    const result = buildRateCalculatorRequest(valid({
      originPostcode: " 400001 ",
      destinationPostcode: "sw1a 1aa",
      packages: [
        { weightKg: "2", lengthCm: "10", widthCm: "10", heightCm: "10" },
        { weightKg: "3", lengthCm: "20", widthCm: "20", heightCm: "20" }
      ]
    }));
    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.equal(result.request.originPostcode, "400001");
    assert.equal(result.request.destinationPostcode, "SW1A 1AA");
    assert.deepEqual(result.request.parcels.map((parcel) => parcel.sequence), [1, 2]);
  });

  it("refuses a domestic destination", () => {
    const result = buildRateCalculatorRequest(valid({ destinationCountry: "India" }));
    assert.deepEqual(result, {
      ok: false,
      error: "Choose an international destination. Domestic shipments are not supported here."
    });
  });

  it("refuses a box with no weight", () => {
    const result = buildRateCalculatorRequest(valid({
      packages: [{ weightKg: "0", lengthCm: "10", widthCm: "10", heightCm: "10" }]
    }));
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /Box 1: enter a weight greater than zero/);
  });

  it("refuses a box with a missing dimension", () => {
    const result = buildRateCalculatorRequest(valid({
      packages: [{ weightKg: "5", lengthCm: "30", widthCm: "", heightCm: "10" }]
    }));
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /Box 1: enter length, width and height/);
  });

  it("refuses text that does not resolve to a country code", () => {
    const result = buildRateCalculatorRequest(valid({ destinationCountry: "Somewhereland" }));
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, "Choose a valid destination country.");
  });

  it("refuses to quote without an account", () => {
    const result = buildRateCalculatorRequest(valid({ account: null }));
    assert.deepEqual(result, { ok: false, error: "Select a business account." });
  });
});
