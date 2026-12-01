import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalDpdCountryCode,
  isDpdLabelDestination,
  resolveDpdLabelDestination
} from "../services/als/alsPayload.service.js";
import { clientDpdLabelFailureMessage } from "../services/dpdLabelClientMessage.service.js";

describe("DPD label destination decision", () => {
  it("treats GB and UK as the same lane", () => {
    assert.equal(canonicalDpdCountryCode("UK"), "GB");
    assert.equal(canonicalDpdCountryCode(" gb "), "GB");
    assert.equal(isDpdLabelDestination("UK"), true);
    assert.equal(isDpdLabelDestination("GB"), true);
  });

  it("requests a label when the entered and validated countries agree", () => {
    const decision = resolveDpdLabelDestination({
      enteredCountryCode: "GB",
      validatedCountryCode: "UK"
    });

    assert.equal(decision.destinationIsDpd, true);
    assert.equal(decision.validatedCountryMismatch, false);
    assert.equal(decision.requestsDpdLabel, true);
  });

  it("never requests a label for a non-DPD entered destination", () => {
    for (const countryCode of ["US", "CA", "IN", "IM", "JE"]) {
      const decision = resolveDpdLabelDestination({
        enteredCountryCode: countryCode,
        validatedCountryCode: countryCode
      });

      assert.equal(decision.destinationIsDpd, false, countryCode);
      assert.equal(decision.requestsDpdLabel, false, countryCode);
    }
  });

  it("flags a stale validated country and refuses the label", () => {
    const decision = resolveDpdLabelDestination({
      enteredCountryCode: "US",
      validatedCountryCode: "GB"
    });

    assert.equal(decision.destinationIsDpd, false);
    assert.equal(decision.validatedCountryMismatch, true);
    assert.equal(decision.requestsDpdLabel, false);
  });

  it("refuses the label when the entered country is DPD but the validation disagrees", () => {
    const decision = resolveDpdLabelDestination({
      enteredCountryCode: "GB",
      validatedCountryCode: "US"
    });

    assert.equal(decision.destinationIsDpd, true);
    assert.equal(decision.validatedCountryMismatch, true);
    assert.equal(decision.requestsDpdLabel, false);
  });

  it("falls back to the validated country when only that one is stored", () => {
    assert.equal(resolveDpdLabelDestination({ validatedCountryCode: "GB" }).requestsDpdLabel, true);
    assert.equal(resolveDpdLabelDestination({ validatedCountryCode: "US" }).requestsDpdLabel, false);
    assert.equal(
      resolveDpdLabelDestination({ validatedCountryCode: "GB" }).validatedCountryMismatch,
      false
    );
  });
});

describe("client DPD label failure message", () => {
  it("never echoes the carrier company or the provider's own wording", () => {
    const message = clientDpdLabelFailureMessage({
      message: "AWB CREATION FAILED. please contact 'ALS LTD' for furthure assitance",
      carrierErrors: ["Customer credit limit is reached"]
    });

    assert.equal(/ALS/i.test(message), false);
    assert.equal(/AWB CREATION/i.test(message), false);
    assert.equal(/credit limit/i.test(message), false);
    assert.match(message, /DPD label/);
    assert.match(message, /without a DPD label/);
  });

  it("gives the shorter operational copy for a carrier balance refusal", () => {
    const message = clientDpdLabelFailureMessage({
      message: "Customer credit limit is reached",
      carrierErrors: ["Customer credit limit is reached"]
    });

    assert.equal(/ALS/i.test(message), false);
    assert.equal(/credit limit/i.test(message), false);
    assert.match(message, /temporarily unavailable/);
    assert.match(message, /without a DPD label/);
  });
});
