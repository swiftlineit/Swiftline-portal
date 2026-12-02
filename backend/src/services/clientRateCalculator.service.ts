import mongoose from "mongoose";
import { AuditLog } from "../models/auditLog.model.js";
import { BusinessAccountMember, shipmentBookingRoles } from "../models/businessAccountMember.model.js";
import {
  ShipmentDraft,
  shipmentServiceTypeValues,
  type ShipmentServiceType
} from "../models/shipmentDraft.model.js";
import { createBlankShipmentDraft } from "./manualShipmentDraft.service.js";
import { buildPricingHash } from "./shipmentCostEstimate.service.js";
import {
  calculateShipmentPricingEstimate,
  type ShipmentPricingEstimate
} from "./shipmentPricing.service.js";
import { validateShipmentDraftFields } from "./shipmentValidation.service.js";
import { findRoute } from "./swiftlineRoute.service.js";
import type { ISwiftlineRoute, RouteTransitBasis } from "../models/swiftlineRoute.model.js";

/**
 * Server-side rate calculator.
 *
 * The calculator is a quotation tool, not a booking path: it prices a set of
 * boxes through the same engine booking uses, then hands the customer to the
 * ordinary draft review page with the inputs prefilled. Keeping the arithmetic
 * here means the figure a customer sees in the calculator is produced by the
 * same code that will charge them at booking.
 */

export const rateCalculatorReasonCodes = ["NO_RATE", "MAX_WEIGHT_EXCEEDED"] as const;
export type RateCalculatorReasonCode = (typeof rateCalculatorReasonCodes)[number];

export type RateCalculatorParcelInput = {
  sequence?: number;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
};

export type RateCalculatorInput = {
  userId: string;
  businessAccountId?: string;
  branchId?: string;
  originCountryCode: string;
  originPostcode: string;
  destinationCountryCode: string;
  destinationCountryName?: string;
  destinationPostcode: string;
  services?: ShipmentServiceType[];
  parcels: RateCalculatorParcelInput[];
};

export type RateCalculatorTransit = {
  daysMin: number;
  daysMax: number;
  basis: RouteTransitBasis;
};

export type RateCalculatorServiceResult = {
  serviceType: ShipmentServiceType;
  available: boolean;
  reasonCode: RateCalculatorReasonCode | null;
  reason: string | null;
  transit: RateCalculatorTransit | null;
  pricing: ShipmentPricingEstimate;
  pricingHash: string;
};

export type RateCalculatorEstimate = {
  origin: { countryCode: string; postcode: string };
  destination: { countryCode: string; name: string; postcode: string };
  services: RateCalculatorServiceResult[];
  /** Charges deliberately not included in the quoted total. */
  exclusions: string[];
};

export class RateCalculatorError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 400,
    public readonly code = "RATE_CALCULATOR_ERROR"
  ) {
    super(message);
    this.name = "RateCalculatorError";
  }
}

type ClientBranchSnapshot = {
  _id?: unknown;
  name?: string;
  code?: string;
  status?: string;
  address?: { city?: string };
};

type ClientAccountSnapshot = {
  _id?: unknown;
  accountId?: string;
  company?: { companyName?: string };
  status?: string;
  kycReview?: { overallStatus?: string };
  assignedBranch?: ClientBranchSnapshot | null;
  rateCardBand?: string | null;
  privateRateCardVersion?: number | null;
  privateRateCardReady?: boolean;
};

type ClientMembershipSnapshot = {
  role: string;
  assignedBranches?: ClientBranchSnapshot[];
  businessAccount: ClientAccountSnapshot | null;
};

export type RateCalculatorContext = {
  accountId: mongoose.Types.ObjectId;
  membershipRole: string;
  branchId: mongoose.Types.ObjectId;
};

/** One selectable account/branch pair for the calculator's account switcher. */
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

function branchesOf(snapshot: ClientMembershipSnapshot, account: ClientAccountSnapshot): ClientBranchSnapshot[] {
  if (snapshot.assignedBranches?.length) return snapshot.assignedBranches;
  return account.assignedBranch ? [account.assignedBranch] : [];
}

function isRateCardReady(account: ClientAccountSnapshot): boolean {
  return account.privateRateCardVersion != null
    ? Boolean(account.privateRateCardReady)
    : Boolean(account.rateCardBand);
}

/**
 * Every account/branch this login may quote against.
 *
 * Used to populate the account switcher. Accounts that are not active, not
 * KYC-verified, or whose role may not book are excluded rather than shown as
 * broken options. `rateCardReady` is reported for the survivors so the UI can
 * explain a paused account instead of quietly dropping it.
 */
export async function listRateCalculatorAccounts(userId: string): Promise<RateCalculatorAccount[]> {
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    throw new RateCalculatorError("Unauthorized", 401);
  }

  const memberships = await BusinessAccountMember.find({ user: userId, status: "active" })
    .populate({
      path: "businessAccount",
      select: "accountId company.companyName status kycReview assignedBranch rateCardBand privateRateCardVersion privateRateCardReady",
      populate: { path: "assignedBranch", select: "name code status address" }
    })
    .populate("assignedBranches", "name code status address")
    .sort({ createdAt: -1 })
    .exec();

  const accounts: RateCalculatorAccount[] = [];
  const seen = new Set<string>();

  for (const membership of memberships) {
    const snapshot = membership as unknown as ClientMembershipSnapshot;
    const account = snapshot.businessAccount;
    if (!account || account.status !== "active" || account.kycReview?.overallStatus !== "verified") continue;
    if (!(shipmentBookingRoles as string[]).includes(snapshot.role)) continue;

    const branch = branchesOf(snapshot, account).find((item) => item.status === "ACTIVE");
    if (!branch?._id) continue;

    const businessAccountId = String(account._id ?? "");
    if (!businessAccountId || seen.has(businessAccountId)) continue;
    seen.add(businessAccountId);

    accounts.push({
      businessAccountId,
      accountId: account.accountId ?? "",
      companyName: account.company?.companyName ?? "",
      branchId: String(branch._id),
      branchName: branch.name ?? "",
      branchCode: branch.code ?? "",
      originCity: branch.address?.city ?? "",
      membershipRole: snapshot.role,
      rateCardReady: isRateCardReady(account)
    });
  }

  if (!accounts.length) {
    throw new RateCalculatorError(
      "No active business account is available to quote from. Contact Swiftline support.",
      403
    );
  }

  return accounts;
}

/**
 * Resolves the account and branch the quote is priced against.
 *
 * A login may hold memberships in more than one business account, and each
 * account has its own rate card, discounts and tax treatment. The caller may
 * therefore name the account; otherwise the most recent active membership wins.
 * The same active/KYC-verified gates as the shipment workspace apply here, so a
 * quote can never be produced for an account that cannot book.
 */
export async function resolveRateCalculatorContext(input: {
  userId: string;
  businessAccountId?: string;
  branchId?: string;
}): Promise<RateCalculatorContext> {
  if (!mongoose.Types.ObjectId.isValid(input.userId)) {
    throw new RateCalculatorError("Unauthorized", 401);
  }

  const query: Record<string, unknown> = {
    user: input.userId,
    status: "active"
  };

  if (input.businessAccountId) {
    if (!mongoose.Types.ObjectId.isValid(input.businessAccountId)) {
      throw new RateCalculatorError("Select a valid business account.", 400);
    }
    query.businessAccount = input.businessAccountId;
  }

  const memberships = await BusinessAccountMember.find(query)
    .populate({
      path: "businessAccount",
      select: "status kycReview assignedBranch rateCardBand privateRateCardVersion privateRateCardReady",
      populate: { path: "assignedBranch", select: "name code status" }
    })
    .populate("assignedBranches", "name code status")
    .sort({ createdAt: -1 })
    .exec();

  for (const membership of memberships) {
    const snapshot = membership as unknown as ClientMembershipSnapshot;
    const account = snapshot.businessAccount;
    if (!account || account.status !== "active" || account.kycReview?.overallStatus !== "verified") continue;

    const branches = branchesOf(snapshot, account)
      .filter((branch) => branch.status === "ACTIVE")
      .map((branch) => String(branch._id ?? ""))
      .filter(Boolean);

    const selectedBranchId = input.branchId || branches[0];
    if (!selectedBranchId || !branches.includes(selectedBranchId)) continue;

    // Quoting is a booking-adjacent action, so it is limited to the same seats
    // that may create shipments; a tracking-only member cannot price freight.
    // Roles are skipped rather than rejected so a login with a booking seat in
    // one account is not blocked by an older read-only seat in another.
    if (!(shipmentBookingRoles as string[]).includes(snapshot.role)) continue;

    if (!isRateCardReady(account)) {
      // When the caller named this account, say why it cannot be priced. When
      // choosing implicitly, keep looking for one that can.
      if (!input.businessAccountId) continue;
      throw new RateCalculatorError(
        "Shipment booking is paused until a rate card is assigned. Please contact Swiftline support.",
        409,
        "RATE_CARD_REQUIRED"
      );
    }

    return {
      accountId: new mongoose.Types.ObjectId(String(account._id)),
      membershipRole: snapshot.role,
      branchId: new mongoose.Types.ObjectId(selectedBranchId)
    };
  }

  throw new RateCalculatorError(
    "No active business account branch is available for this client.",
    403
  );
}

function toTransit(route: ISwiftlineRoute | null): RateCalculatorTransit | null {
  if (!route) return null;
  return {
    daysMin: route.transitDaysMin,
    daysMax: route.transitDaysMax,
    basis: route.transitBasis
  };
}

function overweightReason(pricing: ShipmentPricingEstimate): string | null {
  const parcel = pricing.parcels.find((item) => item.exceedsMaxBoxKg);
  if (!parcel || parcel.maxBoxKg === null) return null;

  const fromVolumetric = parcel.volumetricWeightKg > parcel.actualWeightKg;
  const weight = fromVolumetric ? parcel.volumetricWeightKg : parcel.actualWeightKg;

  return fromVolumetric
    ? `Box ${parcel.sequence} has a volumetric weight of ${weight.toFixed(2)} kg, above the ${parcel.maxBoxKg} kg maximum for this route. Reduce its dimensions.`
    : `Box ${parcel.sequence} weighs ${weight.toFixed(2)} kg, above the ${parcel.maxBoxKg} kg maximum for this route.`;
}

/**
 * Prices the shipment for each requested service.
 *
 * Services are priced independently and in parallel, so one destination can be
 * offered on Courier but unavailable on Cargo without the whole quote failing.
 * An unavailable service is returned with a reason rather than omitted, which
 * is what lets the calculator show an unavailable route clearly.
 */
export async function buildRateCalculatorEstimate(input: RateCalculatorInput): Promise<RateCalculatorEstimate> {
  const context = await resolveRateCalculatorContext(input);
  const destinationCountryCode = input.destinationCountryCode.trim().toUpperCase();
  const requestedServices = input.services?.length
    ? [...new Set(input.services)]
    : [...shipmentServiceTypeValues];

  const services = await Promise.all(requestedServices.map(async (serviceType) => {
    const [pricing, route] = await Promise.all([
      calculateShipmentPricingEstimate({
        businessAccountId: context.accountId,
        countryCode: destinationCountryCode,
        serviceType,
        // The calculator prices the standard simplified route; CSB-V is chosen
        // during booking review.
        csbType: "CSB_IV",
        destinationPostcode: input.destinationPostcode,
        insuranceOptIn: false,
        parcels: input.parcels.map((parcel, index) => ({
          sequence: parcel.sequence ?? index + 1,
          weightKg: parcel.weightKg,
          lengthCm: parcel.lengthCm,
          widthCm: parcel.widthCm,
          heightCm: parcel.heightCm
        }))
      }),
      findRoute({
        destinationCountryCode,
        service: serviceType,
        originCountryCode: input.originCountryCode
      })
    ]);

    const reasonCode: RateCalculatorReasonCode | null = pricing.missingRate
      ? "NO_RATE"
      : pricing.exceedsMaxBoxKg
        ? "MAX_WEIGHT_EXCEEDED"
        : null;

    const reason = reasonCode === "NO_RATE"
      ? "No rate is configured for this route and weight."
      : reasonCode === "MAX_WEIGHT_EXCEEDED"
        ? overweightReason(pricing)
        : null;

    return {
      serviceType,
      available: reasonCode === null,
      reasonCode,
      reason,
      transit: toTransit(route),
      pricing,
      pricingHash: buildPricingHash(pricing)
    } satisfies RateCalculatorServiceResult;
  }));

  return {
    origin: {
      countryCode: input.originCountryCode.trim().toUpperCase(),
      postcode: input.originPostcode.trim().toUpperCase()
    },
    destination: {
      countryCode: destinationCountryCode,
      name: input.destinationCountryName?.trim() || destinationCountryCode,
      postcode: input.destinationPostcode.trim().toUpperCase()
    },
    services,
    exclusions: [
      "Quoted prices exclude destination customs duties and taxes. Shipments are sent duty-unpaid unless arranged separately with Swiftline.",
      "Transit cover (insurance) is not included in this estimate."
    ]
  };
}

/**
 * Opens an editable draft seeded with the calculator's inputs.
 *
 * The draft is the ordinary kind a manual booking produces, so it lands in the
 * existing drafts list, carries the same validation rules and books through the
 * same review page. Only fields the calculator actually collected are written:
 * contact details, goods descriptions and KYC are completed during review.
 */
export async function createRateCalculatorDraft(
  input: RateCalculatorInput & { serviceType: ShipmentServiceType }
): Promise<InstanceType<typeof ShipmentDraft>> {
  const context = await resolveRateCalculatorContext(input);
  const createdBy = new mongoose.Types.ObjectId(input.userId);

  // The helper's control flow collapses its inferred return to `never`; the
  // cast restores the document type it actually resolves with.
  const draft = (await createBlankShipmentDraft({
    businessAccountId: String(context.accountId),
    branchId: String(context.branchId),
    createdBy,
    allowedBranchIds: null
  })) as InstanceType<typeof ShipmentDraft>;

  const destinationCountryCode = input.destinationCountryCode.trim().toUpperCase();
  const destinationCountryName = input.destinationCountryName?.trim() || destinationCountryCode;

  draft.serviceType = input.serviceType;
  draft.consignorAddress = {
    ...(draft.consignorAddress ?? {}),
    postcode: input.originPostcode.trim().toUpperCase()
  };
  draft.consigneeEnteredAddress = {
    ...draft.consigneeEnteredAddress,
    countryCode: destinationCountryCode,
    countryName: destinationCountryName,
    postcode: input.destinationPostcode.trim().toUpperCase()
  };
  // Destination was typed, not validated against an address provider, so the
  // review page must not treat it as a confirmed address.
  draft.consigneeSelectedAddress = null;
  draft.consigneeValidatedAddress = null;
  draft.addressValidationStatus = "NOT_VALIDATED";
  draft.addressValidationResult = {};

  draft.parcelList = input.parcels.map((parcel, index) => ({
    sequence: index + 1,
    weightKg: parcel.weightKg,
    lengthCm: parcel.lengthCm,
    widthCm: parcel.widthCm,
    heightCm: parcel.heightCm,
    shipmentContentType: "PARCEL",
    contentsDescription: "",
    shipmentReference1: "",
    shipmentReference2: ""
  }));
  draft.parcelCount = draft.parcelList.length;

  draft.validationIssues = validateShipmentDraftFields(draft);
  draft.status = draft.validationIssues.length ? "NEEDS_REVIEW" : "READY_FOR_DPD";
  await draft.save();

  await AuditLog.create({
    action: "SHIPMENT_DRAFT_UPDATED",
    entityType: "SHIPMENT_DRAFT",
    entityId: draft._id,
    performedBy: createdBy,
    performedAt: new Date(),
    metadata: {
      source: "RATE_CALCULATOR",
      serviceType: input.serviceType,
      destinationCountryCode,
      parcelCount: draft.parcelList.length
    }
  });

  return draft;
}
