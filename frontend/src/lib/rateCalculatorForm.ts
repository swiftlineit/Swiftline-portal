import { countryName } from "@/lib/countries";
import { toCountryCode } from "@/lib/countryLookup";
import type {
  RateCalculatorAccount,
  RateCalculatorParcelInput,
  RateCalculatorRequest
} from "@/lib/rateCalculator";

export type RateCalculatorPackageInput = {
  weightKg: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
};

export type BuildRateCalculatorRequestResult =
  | { ok: true; request: RateCalculatorRequest }
  | { ok: false; error: string };

const originCountryCode = "IN";

/**
 * Turns the calculator's raw form fields into a request the server accepts.
 *
 * Kept out of the page so the rules can be tested directly: this is where free
 * text becomes a country code and where empty or zero boxes are caught before a
 * network round trip. Dimensions are required rather than optional because
 * chargeable weight is what the customer is billed on.
 */
export function buildRateCalculatorRequest(input: {
  account: Pick<RateCalculatorAccount, "businessAccountId" | "branchId"> | null;
  originPostcode: string;
  destinationCountry: string;
  destinationPostcode: string;
  packages: RateCalculatorPackageInput[];
}): BuildRateCalculatorRequestResult {
  if (!input.account) return { ok: false, error: "Select a business account." };

  const destinationCode = toCountryCode(input.destinationCountry);
  if (!/^[A-Z]{2}$/.test(destinationCode)) {
    return { ok: false, error: "Choose a valid destination country." };
  }
  if (destinationCode === originCountryCode) {
    return {
      ok: false,
      error: "Choose an international destination. Domestic shipments are not supported here."
    };
  }
  if (!input.originPostcode.trim()) {
    return { ok: false, error: "Enter the origin postal code." };
  }
  if (!input.destinationPostcode.trim()) {
    return { ok: false, error: "Enter the destination postal code." };
  }

  const parcels: RateCalculatorParcelInput[] = [];
  for (let index = 0; index < input.packages.length; index += 1) {
    const parcel = input.packages[index];
    const weightKg = Number(parcel.weightKg);
    const lengthCm = Number(parcel.lengthCm);
    const widthCm = Number(parcel.widthCm);
    const heightCm = Number(parcel.heightCm);

    if (!(weightKg > 0)) {
      return { ok: false, error: `Box ${index + 1}: enter a weight greater than zero.` };
    }
    if (!(lengthCm > 0) || !(widthCm > 0) || !(heightCm > 0)) {
      return { ok: false, error: `Box ${index + 1}: enter length, width and height greater than zero.` };
    }

    parcels.push({ sequence: index + 1, weightKg, lengthCm, widthCm, heightCm });
  }

  return {
    ok: true,
    request: {
      businessAccountId: input.account.businessAccountId,
      branchId: input.account.branchId,
      originCountryCode,
      originPostcode: input.originPostcode.trim().toUpperCase(),
      destinationCountryCode: destinationCode,
      destinationCountryName: countryName(destinationCode) || input.destinationCountry.trim(),
      destinationPostcode: input.destinationPostcode.trim().toUpperCase(),
      services: ["COURIER", "CARGO"],
      parcels
    }
  };
}
