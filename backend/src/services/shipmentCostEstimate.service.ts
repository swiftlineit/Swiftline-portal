import crypto from "node:crypto";
import mongoose from "mongoose";
import { operatorPaymentsActive } from "./operatorPaymentPolicy.service.js";
import type { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { getTenantContext } from "./tenantScope.service.js";
import {
  buildPricingInputFromDraft,
  calculateShipmentPricingEstimate,
  type ShipmentPricingEstimate,
  type ShipmentPricingInput
} from "./shipmentPricing.service.js";

/**
 * How long a quoted price is honoured for.
 *
 * Matches the booking reservation TTL in `shipmentBookingBilling.service.ts`, so a
 * customer who books within the window they were shown a price in never meets a
 * reservation that has already expired.
 */
export const PRICE_LOCK_TTL_MS = 15 * 60 * 1000;

/**
 * How the shipment will be paid for.
 *
 * Swiftline bookings use their existing payment workflow. Operator business
 * bookings use Payments after the operator-specific launch is activated.
 */
export type ShipmentFundingMode = "BUSINESS_ACCOUNT" | "DIRECT_RAZORPAY" | "COUNTER" | "OPERATOR_PAYMENTS_PENDING";

export type ShipmentFundingPreview = {
  mode: ShipmentFundingMode;
  /** What the shipment costs in total- the figure the customer is committing to. */
  totalPayableMinor: number;
  /** Taken from the Customer Advance balance at booking. */
  advanceDeductionMinor: number;
  /** Charged to the approved credit facility, due on the next statement. */
  creditUsageMinor: number;
  availableAdvanceMinor: number;
  availableCreditMinor: number;
  /** False when the account cannot cover the total; `message` says why. */
  canFund: boolean;
  message: string;
};

export type ShipmentCostEstimate = {
  pricing: ShipmentPricingEstimate;
  funding: ShipmentFundingPreview;
  /**
   * Fingerprint of everything the price was calculated from. The booking call
   * sends it back, and a mismatch means rates or route charges moved while the
   * customer was filling the form- see `assertPriceLockUnchanged`.
   */
  pricingHash: string;
  /** When the quoted price stops being honoured and must be recalculated. */
  expiresAt: Date;
};

/**
 * Builds the fingerprint a price lock is checked against.
 *
 * Covers the priced amounts and the configuration they came from. Including the
 * configuration identifiers as well as the amounts means an edit that happens to
 * leave the total unchanged still invalidates the lock, so a booking is never
 * quietly priced against configuration the customer was not shown.
 */
export function buildPricingHash(pricing: ShipmentPricingEstimate): string {
  const fingerprint = {
    lines: pricing.lines.map((line) => [line.code, line.amountMinor]),
    totalMinor: Math.round(pricing.totalAmount * 100),
    baseMinor: Math.round(pricing.baseAmount * 100),
    gstRate: pricing.gstRate,
    taxTreatment: pricing.taxTreatment ?? (pricing.gstRate === 0 ? "NO_GST" : "GST_APPLICABLE"),
    noGstEligible: Boolean(pricing.noGstEligible),
    gstForced: Boolean(pricing.gstForced),
    ...(pricing.gstExcludedByRateCard ? { gstExcludedByRateCard: true } : {}),
    gstBillingVersion: pricing.gstBillingVersion ?? 1,
    csbType: pricing.csbType,
    insuranceApplied: pricing.insuranceApplied,
    remoteAreaApplied: pricing.remoteAreaApplied,
    rateCardBand: pricing.pricingBasis.rateCardBand ?? "BAND_A",
    // Preserve the legacy/public fingerprint exactly; only private cards add
    // ownership and revision, so existing paid public quotes remain valid.
    ...(pricing.pricingBasis.businessAccountId ? {
      businessAccountId: pricing.pricingBasis.businessAccountId,
      privateRateCardVersion: pricing.pricingBasis.privateRateCardVersion
    } : {}),
    ...(pricing.pricingBasis.volumetricDiscountPercent ? {
      volumetricDiscountPercent: pricing.pricingBasis.volumetricDiscountPercent
    } : {}),
    rateCardIds: [...pricing.pricingBasis.rateCardIds].sort(),
    routeChargesUpdatedAt: pricing.pricingBasis.routeChargesUpdatedAt?.toISOString() ?? null,
    gstBillingEffectiveFrom: pricing.pricingBasis.gstBillingEffectiveFrom?.toISOString() ?? null
  };

  return crypto.createHash("sha256").update(JSON.stringify(fingerprint)).digest("hex");
}

function toMinor(amount: number) {
  return Math.round(amount * 100);
}

function previewBusinessAccountFunding(totalMinor: number): ShipmentFundingPreview {
  if (getTenantContext()?.kind === "OPERATOR" && !operatorPaymentsActive()) {
    return {
      mode: "OPERATOR_PAYMENTS_PENDING",
      totalPayableMinor: totalMinor,
      advanceDeductionMinor: 0,
      creditUsageMinor: 0,
      availableAdvanceMinor: 0,
      availableCreditMinor: 0,
      canFund: false,
      message: "Business shipment payments are not active yet. They will be available after the operator Payments launch."
    };
  }
  return {
    mode: "DIRECT_RAZORPAY",
    totalPayableMinor: totalMinor,
    advanceDeductionMinor: 0,
    creditUsageMinor: 0,
    availableAdvanceMinor: 0,
    availableCreditMinor: 0,
    canFund: true,
    message: "Pay the full amount online when you book this shipment."
  };
}

/**
 * Prices a draft and previews how it would be paid for, with a lock the booking
 * call validates.
 *
 * This is the single source of the figures shown before booking. The booking path
 * prices the same draft through the same engine, so the estimate a customer
 * accepts and the amount they are charged can only differ if the underlying
 * configuration changed- which is precisely what `pricingHash` detects.
 */
export async function buildShipmentCostEstimate(input: {
  draft: InstanceType<typeof ShipmentDraft>;
  /**
   * In-progress form values to price instead of what is stored.
   *
   * The booking form prices as the customer types, before they save, so the panel
   * is never showing a total for a shipment they have already changed. Nothing is
   * persisted here- the draft still has to be saved before it can be booked, and
   * the price lock is what ties the accepted figure to the saved state.
   */
  overrides?: Partial<ShipmentPricingInput>;
  session?: mongoose.ClientSession;
}): Promise<ShipmentCostEstimate> {
  const pricing = await calculateShipmentPricingEstimate({
    ...buildPricingInputFromDraft(input.draft),
    ...input.overrides,
    session: input.session
  });
  const totalMinor = toMinor(pricing.totalAmount);

  // An individual customer always pays before booking. The estimate does not
  // reserve or collect money; it only tells the booking page what to charge.
  const funding: ShipmentFundingPreview = input.draft.customerType === "INDIVIDUAL"
    && getTenantContext()?.kind !== "OPERATOR"
    ? {
      mode: "DIRECT_RAZORPAY",
      totalPayableMinor: totalMinor,
      advanceDeductionMinor: 0,
      creditUsageMinor: 0,
      availableAdvanceMinor: 0,
      availableCreditMinor: 0,
      canFund: true,
      message: "Pay this amount securely before booking the shipment."
    }
    : input.draft.customerType === "INDIVIDUAL"
    ? {
      mode: "COUNTER",
      totalPayableMinor: totalMinor,
      advanceDeductionMinor: 0,
      creditUsageMinor: 0,
      availableAdvanceMinor: 0,
      availableCreditMinor: 0,
      canFund: true,
      message: "Collect this amount from the customer before booking."
    }
    : previewBusinessAccountFunding(totalMinor);

  return {
    pricing,
    funding,
    pricingHash: buildPricingHash(pricing),
    expiresAt: new Date(Date.now() + PRICE_LOCK_TTL_MS)
  };
}

export class ShipmentPriceChangedError extends Error {
  public readonly statusCode = 409;
  public readonly code = "PRICE_CHANGED";

  constructor(
    public readonly acceptedHash: string,
    public readonly currentPricing: ShipmentPricingEstimate
  ) {
    super("The price for this shipment changed while you were booking it. Review the updated charges before continuing.");
    this.name = "ShipmentPriceChangedError";
  }
}

/**
 * Rejects a booking whose accepted price no longer matches what the shipment
 * prices at now.
 *
 * Counter-sales and test/seed paths can omit a hash because they do not use the
 * customer-facing estimator. Business-account bookings must provide one so a
 * rate-card reassignment cannot be silently accepted while a booking is open.
 */
export function assertPriceLockUnchanged(input: {
  acceptedPricingHash?: string | null;
  currentPricing: ShipmentPricingEstimate;
  requireAcceptedPricing?: boolean;
}) {
  const accepted = input.acceptedPricingHash?.trim();
  if (!accepted) {
    if (input.requireAcceptedPricing) {
      throw new ShipmentPriceChangedError("", input.currentPricing);
    }
    return;
  }

  if (accepted !== buildPricingHash(input.currentPricing)) {
    throw new ShipmentPriceChangedError(accepted, input.currentPricing);
  }
}
