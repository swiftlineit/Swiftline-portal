import assert from "node:assert/strict";
import test from "node:test";
import { billableWeightKg, discountedChargeableWeightKg } from "../services/shipmentPricing.service.js";

test("a 50% account discount applies only to the 5 kg volumetric excess", () => {
  assert.deepEqual(discountedChargeableWeightKg(20, 25, 50), {
    discountKg: 2.5,
    chargeableWeightKg: 23
  });
});

test("actual weight remains the minimum chargeable weight", () => {
  assert.deepEqual(discountedChargeableWeightKg(22, 18, 50), {
    discountKg: 0,
    chargeableWeightKg: 22
  });
});

test("accounts without a discount retain existing whole-kilogram rounding", () => {
  assert.deepEqual(discountedChargeableWeightKg(20, 25, 0), {
    discountKg: 0,
    chargeableWeightKg: 25
  });
  assert.deepEqual(discountedChargeableWeightKg(20, 25.1, 0), {
    discountKg: 0,
    chargeableWeightKg: 26
  });
});

test("a full excess discount still rounds actual weight up for billing", () => {
  assert.deepEqual(discountedChargeableWeightKg(20.25, 25, 100), {
    discountKg: 4.75,
    chargeableWeightKg: 21
  });
});

test("discount arithmetic is settled before rounding chargeable weight up", () => {
  assert.deepEqual(discountedChargeableWeightKg(2.5, 3.333, 33.333), {
    discountKg: 0.278,
    chargeableWeightKg: 4
  });
});

for (const percent of [0, 50, 100]) {
  for (const [weight, expected] of [[5, 5], [5.001, 6], [5.1, 6], [5.2, 6], [7.9, 8], [22.8, 23]] as const) {
    test(`${weight} kg actual weight bills as ${expected} kg with ${percent}% volumetric discount`, () => {
      assert.deepEqual(discountedChargeableWeightKg(weight, 1, percent), {
        discountKg: 0,
        chargeableWeightKg: expected
      });
    });
  }
}

test("volumetric weight uses the same round-up rule", () => {
  assert.equal(discountedChargeableWeightKg(2, 7.9, 0).chargeableWeightKg, 8);
  assert.equal(discountedChargeableWeightKg(2, 22.8, 0).chargeableWeightKg, 23);
  assert.equal(discountedChargeableWeightKg(5, 5.2, 50).chargeableWeightKg, 6);
  assert.equal(discountedChargeableWeightKg(5, 7, 50).chargeableWeightKg, 6);
});

test("whole-kilogram billing tolerates floating-point noise and empty weight", () => {
  assert.equal(billableWeightKg(5.000000001), 5);
  assert.equal(billableWeightKg(0), 0);
  assert.equal(discountedChargeableWeightKg(0, 0, 50).chargeableWeightKg, 0);
});
