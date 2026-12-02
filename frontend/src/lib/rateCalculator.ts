import { apiUrl } from "@/lib/api";
import { getAccessToken, refreshAccessToken } from "@/lib/auth";
import type { ShipmentPricing } from "@/lib/shipmentCostEstimate";

export type RateCalculatorServiceType = "COURIER" | "CARGO";

export type RateCalculatorAccount = {
  businessAccountId: string;
  accountId: string;
  companyName: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  originCity: string;
  membershipRole: string;
  rateCardReady: boolean;
};

export type RateCalculatorParcelInput = {
  sequence?: number;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
};

export type RateCalculatorTransit = {
  daysMin: number;
  daysMax: number;
  basis: "BUSINESS_DAYS" | "CALENDAR_DAYS";
};

export type RateCalculatorReasonCode = "NO_RATE" | "MAX_WEIGHT_EXCEEDED";

export type RateCalculatorServiceResult = {
  serviceType: RateCalculatorServiceType;
  available: boolean;
  reasonCode: RateCalculatorReasonCode | null;
  reason: string | null;
  transit: RateCalculatorTransit | null;
  pricing: ShipmentPricing;
  pricingHash: string;
};

export type RateCalculatorEstimate = {
  origin: { countryCode: string; postcode: string };
  destination: { countryCode: string; name: string; postcode: string };
  services: RateCalculatorServiceResult[];
  exclusions: string[];
};

export type RateCalculatorRequest = {
  businessAccountId?: string;
  branchId?: string;
  originCountryCode: string;
  originPostcode: string;
  destinationCountryCode: string;
  destinationCountryName?: string;
  destinationPostcode: string;
  services?: RateCalculatorServiceType[];
  parcels: RateCalculatorParcelInput[];
};

function headers(init: HeadersInit | undefined, token: string | null) {
  const result = new Headers(init);
  if (token) result.set("Authorization", `Bearer ${token}`);
  return result;
}

async function fetchWithAuth(input: string, init: RequestInit = {}) {
  const token = getAccessToken() ?? await refreshAccessToken();
  let response = await fetch(input, { ...init, headers: headers(init.headers, token) });
  if (response.status !== 401) return response;
  const refreshed = await refreshAccessToken();
  if (!refreshed) return response;
  response = await fetch(input, { ...init, headers: headers(init.headers, refreshed) });
  return response;
}

async function parse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    throw new Error(data.message || "The rate calculator request failed.");
  }
  return data as T;
}

function json(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  };
}

const root = "/api/v1/client/rate-calculator";

export async function getRateCalculatorContext() {
  return parse<{ success: true; accounts: RateCalculatorAccount[] }>(
    await fetchWithAuth(apiUrl(`${root}/context`))
  );
}

export async function estimateRateCalculator(input: RateCalculatorRequest) {
  return parse<{ success: true; calculator: RateCalculatorEstimate }>(
    await fetchWithAuth(apiUrl(`${root}/estimate`), json("POST", input))
  );
}

export async function createRateCalculatorDraft(
  input: RateCalculatorRequest & { serviceType: RateCalculatorServiceType }
) {
  return parse<{ success: true; shipmentDraft: { _id: string; draftNumber?: string } }>(
    await fetchWithAuth(apiUrl(`${root}/draft`), json("POST", input))
  );
}
