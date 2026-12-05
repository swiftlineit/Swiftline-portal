import mongoose from "mongoose";
import { Branch } from "../models/branch.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { DpdShipment, type DpdShipmentStatus } from "../models/dpdShipment.model.js";
import { LabelDocument } from "../models/labelDocument.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { ShipmentEvent, shipmentOperationalStatusValues } from "../models/shipmentEvent.model.js";
import { buildDeliveryEstimates } from "./shipmentTracking.service.js";
import { ShipmentInvoice } from "../models/shipmentInvoice.model.js";
import { ShipmentManifest } from "../models/shipmentManifest.model.js";
import { OperationsManifest, type OperationsManifestStatus } from "../models/operationsManifest.model.js";
import { OperationsManifestBag } from "../models/operationsManifestBag.model.js";
import { OperationsManifestScan } from "../models/operationsManifestScan.model.js";
import { OperationsManifestConsignment } from "../models/operationsManifestConsignment.model.js";
import { isDpdLabelDestination } from "./als/alsPayload.service.js";
import { dateRangeCondition } from "../utils/dateRangeFilter.js";
import { normalizeCsbType } from "./csbType.service.js";
import { readShipmentBookingSnapshot } from "./shipmentBookingSnapshot.service.js";
import {
  shipmentDestinationRegionCondition,
  type ShipmentDestinationRegionCode
} from "./shipmentDestinationRegions.js";
import {
  canonicalShipmentStatus,
  equivalentCurrentStatusValues
} from "./shipmentStatusSequence.service.js";
import { resolveCurrentTrackingEvent } from "./shipmentJourney.service.js";
import { formatSwiftlineParcelNumberForDisplay, swiftlineParcelNumberAliases } from "./swiftlineTracking.service.js";

export type ShipmentListingFilter = {
  businessAccountIds?: mongoose.Types.ObjectId[];
  /** Staff-only source filter for self-serve public bookings. */
  creationSource?: "PUBLIC_ONLINE";
  /** Staff-only filter that includes both public and staff-booked individual shipments. */
  individualBookings?: boolean;
  branchIds?: mongoose.Types.ObjectId[];
  status?: string;
  /**
   * Free text over AWB, piece number, consignor, consignee, the consignee address
   * (company/contact, town/city, county/state, postcode, address lines,
   * country name/code) and the customer's own reference. Applied in the
   * database rather than to the fetched page: this list is paginated, so
   * filtering what was already returned would silently miss the shipment
   * sitting on page three.
   */
  search?: string;
  /** Staff tracking picker: match consignee names without address/reference hits. */
  consigneeName?: string;
  dateFrom?: string;
  dateTo?: string;
  /** Carrier booking calendar day used by the dashboard's Booked today KPI. */
  bookedDate?: string;
  /** Keeps only booked drafts created through the rebooking flow. */
  rebookedOnly?: boolean;
  /** When true, keep only shipments with a current exception or unresolved carrier booking. */
  attention?: boolean;
  /** Staff-only destination groups, matched against the effective consignee address. */
  destinationRegions?: ShipmentDestinationRegionCode[];
  /** Staff-only current parcel membership in an operations manifest. */
  operationsManifestId?: mongoose.Types.ObjectId;
  /** Staff-only total shipment weight, using the same booked weight shown in the list. */
  weightRange?: "lt10" | "gt10";
  page: number;
  limit: number;
  /** Manifest assignments are per actor role, so eligibility is role-scoped. */
  actorRole: "admin" | "client";
  /** Operator workspace lists can reveal weights for each parcel in their dialog. */
  includeParcelWeights?: boolean;
  /**
   * Which carrier booking states belong in this list.
   *
   * Staff see every booking, so a shipment stuck awaiting reconciliation is
   * visible here instead of only in the DPD labels panel- the two views
   * disagreeing about what exists is what hid such shipments before. Customers
   * see only shipments that completed.
   */
  bookingStatuses?: DpdShipmentStatus[];
  /** `field:direction`, validated against `shipmentSortFields`. */
  sort?: string;
};

/**
 * Shipment columns this list can genuinely order by.
 *
 * Booking date is ordered from the DPD booking record. Other supported fields
 * live on the draft. AWB, tracking status, weight and invoice are assembled
 * after the page is chosen and are not offered as sort keys.
 *
 * Consignee and destination are absent for a subtler reason: both are shown as
 * a fallback- company name or contact name, country name or country code-
 * and the database can only order by one stored field at a time. Sorting by
 * `companyName` while the cell shows a contact name puts every row without a
 * company at the top in no visible order, which looks like a broken sort
 * rather than a limitation. Ordering the coalesced value needs an aggregation
 * pipeline, and that is not worth it for two columns.
 *
 * The table therefore offers sort arrows on these columns only. An unsupported
 * value falls back to the default rather than erroring, so a stale bookmark
 * still loads.
 */
export const shipmentSortFields: Record<string, string> = {
  booked: "createdAt",
  updated: "updatedAt",
  service: "serviceType",
  pieces: "parcelCount"
};

function sortSpec(sort?: string): Record<string, 1 | -1> {
  const [field = "", direction = ""] = (sort ?? "").split(":");
  const path = shipmentSortFields[field];
  // The fallback is used for other draft-backed sort fields. Booking date is
  // sorted from DpdShipment in `loadPage` below.
  if (!path) return { createdAt: -1, _id: -1 };
  // `_id` breaks ties so paging never repeats or skips a row when many
  // shipments share a value- every consignee named the same, for instance.
  return { [path]: direction === "asc" ? 1 : -1, _id: -1 };
}

/** Completed bookings: labels issued, and the only ones a customer may see. */
export const bookedShipmentStatuses: DpdShipmentStatus[] = ["LABEL_RECEIVED"];

/** Everything that reached the carrier, including outcomes needing review. */
export const allShipmentStatuses: DpdShipmentStatus[] = [
  "LABEL_RECEIVED",
  "DPD_CREATED",
  "DPD_STATUS_UNKNOWN",
  "DPD_CREATING",
  "DPD_REJECTED"
];

export function shipmentManifestEligibilityForBooking(input: {
  actorRole: "admin" | "client";
  bookingStatus?: DpdShipmentStatus;
  hasUsableSnapshot: boolean;
  hasClientManifest: boolean;
}) {
  const baseEligible = input.hasUsableSnapshot
    && (input.actorRole === "admin" || input.bookingStatus === "LABEL_RECEIVED");
  return {
    manifestEligible: baseEligible && (input.actorRole === "admin" || !input.hasClientManifest),
    combinedManifestEligible: input.actorRole === "admin" && baseEligible
  };
}

/**
 * Per-parcel operational manifest scan state for the staff shipments table.
 *
 * `SCANNED` means a live `ACCEPTED` operations-manifest scan owns the parcel;
 * the manifest number shown is that scan's manifest. `AWAITING_SCAN` means no
 * live scan owns it- it was never scanned, or its scan was removed (single
 * parcel removal, bag cancellation, or manifest cancellation flips `ACCEPTED`
 * to `REMOVED`), or its manifest was deleted. A re-scan simply creates a new
 * `ACCEPTED` row, so the next list load shows the new run with no extra logic.
 */
export type ShipmentParcelManifestInfo = {
  parcelNumber: string;
  scanState: "SCANNED" | "AWAITING_SCAN";
  manifestId: string | null;
  manifestNumber: string | null;
  manifestStatus: OperationsManifestStatus | null;
  /** Packing bag for the tooltip only; the chip always shows the manifest run. */
  bagNumber: string | null;
  /** Booked actual weight for the tooltip only. */
  weightKg: number | null;
  scannedAt: string | null;
};

// The dashboard's In transit KPI includes every operational milestone from
// collection through out-for-delivery. Legacy flight/customs names are kept in
// this set because old event rows are still the source of the current stage.
export const inTransitEventStatuses = [
  "RELEASED_FROM_HOLD",
  ...shipmentOperationalStatusValues.filter((status) => status !== "DELIVERED"),
  "IN_TRANSIT",
  "EXPORT_CUSTOMS_CLEARED",
  "FLIGHT_ASSIGNED",
  "FLIGHT_DEPARTED"
];

function indiaBookingDayCondition(value?: string) {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const [, year, month, day] = match;
  const indiaOffsetMs = (5 * 60 + 30) * 60 * 1000;
  const dayStartUtc = Date.UTC(Number(year), Number(month) - 1, Number(day));
  return {
    $gte: new Date(dayStartUtc - indiaOffsetMs),
    $lte: new Date(dayStartUtc + 86_400_000 - indiaOffsetMs - 1)
  };
}

export function formatBookingStatusLabel(status: DpdShipmentStatus) {
  if (status === "LABEL_RECEIVED") return "Booked";
  if (status === "DPD_CREATED") return "Awaiting Documents";
  if (status === "DPD_STATUS_UNKNOWN") return "Outcome Unconfirmed";
  if (status === "DPD_CREATING") return "Booking";
  return "Rejected";
}

export function formatShipmentStatusLabel(value?: string | null, event?: {
  gatewayCode?: string;
  gatewayName?: string;
  location?: string;
  statusLabel?: string;
} | null) {
  if (!value) return "Shipment Booked";
  if (canonicalShipmentStatus(value) === "DESTINATION_ARRIVED") {
    const storedLabel = event?.statusLabel?.trim();
    if (storedLabel && !/^destination arrived$/i.test(storedLabel)) return storedLabel;
    const gatewayCode = event?.gatewayCode?.trim().toUpperCase() || event?.location?.trim().toUpperCase();
    if (gatewayCode) {
      const name = event?.gatewayName?.trim() || (gatewayCode === "LHR" ? "London" : "Destination");
      return `Arrived at ${name} Gateway (${gatewayCode})`;
    }
  }
  return value.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export type ShipmentDashboardSummary = {
  bookedToday: number;
  bookedYesterday: number;
  inTransit: number;
  delivered: number;
  onHold: number;
  exceptions: number;
};

function indiaDayString(value: Date, offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(value);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  const shifted = new Date(Date.UTC(year, month - 1, day) + offsetDays * 86_400_000);
  return [
    shifted.getUTCFullYear(),
    String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    String(shifted.getUTCDate()).padStart(2, "0")
  ].join("-");
}

/**
 * Resolves the intersection between live drafts and carrier bookings without
 * first materialising every booking document in the database.
 *
 * Account, branch, date and destination filters can reduce the draft set
 * substantially. Applying that set to the booking query is especially
 * important for client and branch-scoped pages: their response time should be
 * based on their own shipments, not the total size of the portal.
 */
async function findBookedDraftIds(
  draftFilter: Record<string, unknown>,
  bookingFilter: Record<string, unknown>
): Promise<mongoose.Types.ObjectId[]> {
  const hasNarrowDraftScope = Object.keys(draftFilter).some((key) => key !== "deletedAt");
  let scopedDraftIds: mongoose.Types.ObjectId[] | null = null;

  if (hasNarrowDraftScope) {
    scopedDraftIds = await ShipmentDraft.distinct("_id", draftFilter).exec() as mongoose.Types.ObjectId[];
    if (!scopedDraftIds.length) return [];
  }

  return DpdShipment.distinct("shipmentDraftId", {
    ...bookingFilter,
    ...(scopedDraftIds ? { shipmentDraftId: { $in: scopedDraftIds } } : {})
  }).exec() as Promise<mongoose.Types.ObjectId[]>;
}

/**
 * Exact dashboard shipment totals. The drill-down table uses the same booked
 * scope and latest-event rules; keeping these totals here prevents a capped
 * recent-history feed from disagreeing with the table's pagination total.
 */
export async function summarizeBookedShipments(filter: Pick<ShipmentListingFilter, "actorRole" | "businessAccountIds" | "branchIds" | "bookingStatuses">): Promise<ShipmentDashboardSummary> {
  const bookingStatuses = filter.bookingStatuses ?? bookedShipmentStatuses;
  const draftScope: Record<string, unknown> = { deletedAt: null };
  if (filter.businessAccountIds) draftScope.businessAccountId = { $in: filter.businessAccountIds };
  if (filter.branchIds) draftScope.branchId = { $in: filter.branchIds };

  const bookedDraftIds = await findBookedDraftIds(draftScope, { status: { $in: bookingStatuses } });
  if (!bookedDraftIds.length) {
    return { bookedToday: 0, bookedYesterday: 0, inTransit: 0, delivered: 0, onHold: 0, exceptions: 0 };
  }

  const draftFilter: Record<string, unknown> = {
    ...draftScope,
    _id: { $in: bookedDraftIds }
  };

  const candidates = await ShipmentDraft.find(draftFilter).select("_id").lean().exec();
  const candidateIds = candidates.map((draft) => draft._id);
  if (!candidateIds.length) {
    return { bookedToday: 0, bookedYesterday: 0, inTransit: 0, delivered: 0, onHold: 0, exceptions: 0 };
  }

  const eventVisibilityFilter = filter.actorRole === "client" ? { customerVisible: true } : {};
  const now = new Date();
  const [bookedToday, bookedYesterday, latest, unresolvedBookings] = await Promise.all([
    DpdShipment.countDocuments({
      shipmentDraftId: { $in: candidateIds },
      status: { $in: bookingStatuses },
      createdAt: indiaBookingDayCondition(indiaDayString(now))
    }).exec(),
    DpdShipment.countDocuments({
      shipmentDraftId: { $in: candidateIds },
      status: { $in: bookingStatuses },
      createdAt: indiaBookingDayCondition(indiaDayString(now, -1))
    }).exec(),
    ShipmentEvent.aggregate<{ _id: mongoose.Types.ObjectId; status: string }>([
      { $match: { shipmentDraftId: { $in: candidateIds }, ...eventVisibilityFilter } },
      // The draft id comes first so the compound event index can stream each
      // draft's newest row directly into the group stage.
      { $sort: { shipmentDraftId: 1, eventAt: -1, createdAt: -1 } },
      { $group: { _id: "$shipmentDraftId", status: { $first: "$status" } } }
    ]).exec(),
    DpdShipment.find({
      shipmentDraftId: { $in: candidateIds },
      status: { $in: ["DPD_REJECTED", "DPD_STATUS_UNKNOWN"] }
    }).select("shipmentDraftId").lean().exec()
  ]);

  const latestByDraft = new Map(latest.map((item) => [String(item._id), item.status]));
  const inTransitStatuses = new Set<string>(inTransitEventStatuses);
  const inTransit = [...latestByDraft.values()].filter((status) => inTransitStatuses.has(status)).length;
  const deliveredStatuses = new Set(equivalentCurrentStatusValues("DELIVERED"));
  const delivered = [...latestByDraft.values()].filter((status) => deliveredStatuses.has(status)).length;
  const onHold = [...latestByDraft.values()].filter((status) => status === "ON_HOLD").length;
  const exceptionIds = new Set(
    [...latestByDraft.entries()]
      .filter(([, status]) => ["ON_HOLD", "RETURNED", "LOST", "DAMAGED", "SHIPMENT_CANCELLED"].includes(status))
      .map(([draftId]) => draftId)
  );
  for (const booking of unresolvedBookings) exceptionIds.add(String(booking.shipmentDraftId));

  return { bookedToday, bookedYesterday, inTransit, delivered, onHold, exceptions: exceptionIds.size };
}

function joinPlace(values: Array<string | undefined>) {
  return [...new Set(values.map((value) => value?.trim()).filter(Boolean))].join(", ");
}

/**
 * The booked shipments a Shipments page shows. "Booked" means the carrier
 * returned labels, which is also the point a shipment becomes manifestable.
 */
export async function listBookedShipments(filter: ShipmentListingFilter) {
  // A deleted shipment leaves its DpdShipment behind, so the carrier lookup
  // below still finds it. The draft is what decides whether it is still live,
  // and both audiences and the exports read this same filter.
  const draftFilter: Record<string, unknown> = { deletedAt: null };
  if (filter.businessAccountIds) draftFilter.businessAccountId = { $in: filter.businessAccountIds };
  if (filter.creationSource) draftFilter.creationSource = filter.creationSource;
  if (filter.individualBookings) draftFilter.customerType = "INDIVIDUAL";
  if (filter.branchIds) draftFilter.branchId = { $in: filter.branchIds };
  if (filter.rebookedOnly) {
    draftFilter.rebookedFromDraftId = { $exists: true, $ne: null };
  }
  const destinationCondition = shipmentDestinationRegionCondition(filter.destinationRegions ?? []);
  if (destinationCondition) Object.assign(draftFilter, destinationCondition);
  if (filter.actorRole === "admin" && filter.operationsManifestId) {
    // Match the live accepted scans used by the staff Parcels column. A
    // consignment can remain stored after all of its scans were removed.
    const consignmentIds = await OperationsManifestScan.distinct("consignmentId", {
      manifestId: filter.operationsManifestId,
      status: "ACCEPTED",
      consignmentId: { $ne: null }
    }).exec() as mongoose.Types.ObjectId[];
    const manifestDraftIds = consignmentIds.length
      ? await OperationsManifestConsignment.distinct("shipmentDraftId", {
        _id: { $in: consignmentIds },
        manifestId: filter.operationsManifestId
      }).exec() as mongoose.Types.ObjectId[]
      : [];
    draftFilter._id = { $in: manifestDraftIds };
  }

  const bookingDateFilters = [
    dateRangeCondition(filter.dateFrom, filter.dateTo),
    indiaBookingDayCondition(filter.bookedDate)
  ].filter((condition): condition is NonNullable<typeof condition> => Boolean(condition));
  const bookingDateConstraint = bookingDateFilters.length
    ? { $and: bookingDateFilters.map((condition) => ({ createdAt: condition })) }
    : {};
  const bookingFilter = {
    status: { $in: filter.bookingStatuses ?? bookedShipmentStatuses },
    ...bookingDateConstraint
  };
  let allowedDraftIds = await findBookedDraftIds(draftFilter, bookingFilter);

  if (filter.search?.trim()) {
    // Escaped because these are identifiers people paste: a stray bracket from
    // a copied email would otherwise be read as regex syntax.
    const pattern = new RegExp(filter.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const parcelPatterns = swiftlineParcelNumberAliases(filter.search.trim()).map((value) =>
      new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    );

    const [byBooking, byDraft] = await Promise.all([
      DpdShipment.find({
        shipmentDraftId: { $in: allowedDraftIds },
        $or: [
          { swiftlineTrackingNumber: pattern },
          { dpdShipmentId: pattern },
          ...parcelPatterns.map((parcelPattern) => ({ parcelNumbers: parcelPattern })),
          ...parcelPatterns.map((parcelPattern) => ({ "currentShipmentSnapshot.parcels.swiftlineParcelNumber": parcelPattern })),
          ...parcelPatterns.map((parcelPattern) => ({ "bookingSnapshot.parcels.swiftlineParcelNumber": parcelPattern })),
          { "currentShipmentSnapshot.consignor.companyName": pattern },
          { "currentShipmentSnapshot.consignor.contactName": pattern },
          { "bookingSnapshot.consignor.companyName": pattern },
          { "bookingSnapshot.consignor.contactName": pattern }
        ]
      }).select("shipmentDraftId").lean().exec(),
      ShipmentDraft.find({
        ...draftFilter,
        _id: { $in: allowedDraftIds },
        $or: [
          { "consignorAddress.companyName": pattern },
          { "consignorAddress.contactName": pattern },
          { "consigneeEnteredAddress.companyName": pattern },
          { "consigneeEnteredAddress.contactName": pattern },
          { "consigneeEnteredAddress.townOrCity": pattern },
          { "consigneeEnteredAddress.county": pattern },
          { "consigneeEnteredAddress.countryName": pattern },
          { "consigneeEnteredAddress.countryCode": pattern },
          { "consigneeEnteredAddress.postcode": pattern },
          { "consigneeEnteredAddress.addressLine1": pattern },
          { "consigneeEnteredAddress.addressLine2": pattern },
          { "consigneeValidatedAddress.companyName": pattern },
          { "consigneeValidatedAddress.contactName": pattern },
          { "consigneeValidatedAddress.townOrCity": pattern },
          { "consigneeValidatedAddress.county": pattern },
          { "consigneeValidatedAddress.countryName": pattern },
          { "consigneeValidatedAddress.countryCode": pattern },
          { "consigneeValidatedAddress.postcode": pattern },
          { "consigneeValidatedAddress.addressLine1": pattern },
          { "consigneeValidatedAddress.addressLine2": pattern },
          { "consigneeSelectedAddress.companyName": pattern },
          { "consigneeSelectedAddress.contactName": pattern },
          { "consigneeSelectedAddress.townOrCity": pattern },
          { "consigneeSelectedAddress.county": pattern },
          { "consigneeSelectedAddress.countryName": pattern },
          { "consigneeSelectedAddress.countryCode": pattern },
          { "consigneeSelectedAddress.postcode": pattern },
          { "consigneeSelectedAddress.addressLine1": pattern },
          { "consigneeSelectedAddress.addressLine2": pattern },
          { "parcelList.shipmentReference1": pattern },
          { "parcelList.shipmentReference2": pattern }
        ]
      }).select("_id").lean().exec()
    ]);

    const matched = new Set([
      ...byBooking.map((item) => String(item.shipmentDraftId)),
      ...byDraft.map((draft) => String(draft._id))
    ]);
    allowedDraftIds = allowedDraftIds.filter((id) => matched.has(String(id)));
  }

  if (filter.consigneeName?.trim()) {
    const pattern = new RegExp(filter.consigneeName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    draftFilter.$or = [
      { "consigneeEnteredAddress.companyName": pattern },
      { "consigneeEnteredAddress.contactName": pattern },
      { "consigneeValidatedAddress.companyName": pattern },
      { "consigneeValidatedAddress.contactName": pattern },
      { "consigneeSelectedAddress.companyName": pattern },
      { "consigneeSelectedAddress.contactName": pattern }
    ];
  }

  if (filter.actorRole === "admin" && filter.weightRange && allowedDraftIds.length) {
    const bookings = await DpdShipment.find({ shipmentDraftId: { $in: allowedDraftIds } })
      .select([
        "shipmentDraftId",
        ...["currentShipmentSnapshot", "bookingSnapshot"].flatMap((field) => [
          `${field}.version`, `${field}.source`, `${field}.tracking`,
          `${field}.payment`, `${field}.pricing`, `${field}.parcels.actualWeightKg`
        ])
      ].join(" "))
      .lean()
      .exec();
    const weights = new Map<string, number>();
    const fallbackIds: mongoose.Types.ObjectId[] = [];
    for (const booking of bookings) {
      const snapshot = readShipmentBookingSnapshot(booking.currentShipmentSnapshot)
        ?? readShipmentBookingSnapshot(booking.bookingSnapshot);
      if (snapshot?.parcels.length) {
        weights.set(String(booking.shipmentDraftId), Number(snapshot.parcels.reduce(
          (sum, parcel) => sum + parcel.actualWeightKg, 0
        ).toFixed(3)));
      } else {
        fallbackIds.push(booking.shipmentDraftId);
      }
    }
    if (fallbackIds.length) {
      const drafts = await ShipmentDraft.find({ _id: { $in: fallbackIds } })
        .select("parcelList.weightKg")
        .lean()
        .exec();
      for (const draft of drafts) {
        weights.set(String(draft._id), Number(draft.parcelList.reduce(
          (sum, parcel) => sum + (parcel.weightKg || 0), 0
        ).toFixed(3)));
      }
    }
    allowedDraftIds = allowedDraftIds.filter((id) => {
      const weight = weights.get(String(id));
      return weight !== undefined && (filter.weightRange === "lt10" ? weight < 10 : weight > 10);
    });
  }

  const candidateFilter = { ...draftFilter, _id: { $in: allowedDraftIds } };

  // Staff bulk updates are validated against every operational event, so their
  // table must use that same history. Client lists remain customer-visible only.
  const eventVisibilityFilter = filter.actorRole === "client"
    ? { customerVisible: true }
    : {};

  // Staff choose one canonical filter. Historical aliases are matched behind
  // that single option so old records remain findable without exposing old
  // flight/customs names as separate stages.
  let matchingIds: mongoose.Types.ObjectId[] | null = null;
  if (filter.status || filter.attention) {
    const candidateIds = await ShipmentDraft.distinct("_id", candidateFilter).exec() as mongoose.Types.ObjectId[];
    const [latest, unresolvedBookings] = await Promise.all([
      ShipmentEvent.aggregate<{ _id: mongoose.Types.ObjectId; status: string }>([
      { $match: { shipmentDraftId: { $in: candidateIds }, ...eventVisibilityFilter } },
      { $sort: { shipmentDraftId: 1, eventAt: -1, createdAt: -1 } },
      { $group: { _id: "$shipmentDraftId", status: { $first: "$status" } } }
      ]).exec(),
      filter.attention ? DpdShipment.distinct("shipmentDraftId", {
        shipmentDraftId: { $in: candidateIds },
        status: { $in: ["DPD_REJECTED", "DPD_STATUS_UNKNOWN"] }
      }).exec() as Promise<mongoose.Types.ObjectId[]> : Promise.resolve([])
    ]);

    if (filter.status) {
      const acceptedStatuses = new Set(filter.status === "IN_TRANSIT"
        ? inTransitEventStatuses
        : equivalentCurrentStatusValues(filter.status));
      matchingIds = latest
        .filter((item) => acceptedStatuses.has(item.status))
        .map((item) => item._id);
    }

    if (filter.attention) {
      const attentionStatuses = new Set(["ON_HOLD", "RETURNED", "LOST", "DAMAGED", "SHIPMENT_CANCELLED"]);
      const attentionIds = new Set([
        ...latest.filter((item) => attentionStatuses.has(item.status)).map((item) => String(item._id)),
        ...unresolvedBookings.map((draftId) => String(draftId))
      ]);
      matchingIds = (matchingIds ?? candidateIds).filter((id) => attentionIds.has(String(id)));
    }
  }

  const query = matchingIds ? { ...candidateFilter, _id: { $in: matchingIds } } : candidateFilter;
  const requestedPage = Math.max(1, filter.page);
  const requestedSortField = (filter.sort ?? "").split(":")[0] ?? "";
  const bookingDateSort = !shipmentSortFields[requestedSortField] || requestedSortField === "booked";
  const bookingDateDirection = (filter.sort ?? "").split(":")[1] === "asc" ? 1 : -1;
  const draftProjection = [
    "businessAccountId",
    "branchId",
    "creationSource",
    "rebookedFromDraftId",
    "customerType",
    "consignorAddress.contactName",
    "consigneeEnteredAddress",
    "consigneeValidatedAddress",
    "parcelList.weightKg",
    "parcelList.shipmentContentType",
    "parcelList.shipmentReference1",
    "serviceType",
    "csbType",
    "createdAt",
    "updatedAt"
  ].join(" ");
  const loadPage = async (pageNumber: number) => {
    if (!bookingDateSort) {
      return ShipmentDraft.find(query)
        .select(draftProjection)
        .sort(sortSpec(filter.sort))
        .skip((pageNumber - 1) * filter.limit)
        .limit(filter.limit)
        .lean()
        .exec();
    }

    const bookingPage = await DpdShipment.find({
      ...bookingFilter,
      shipmentDraftId: { $in: matchingIds ?? allowedDraftIds }
    })
      .select("shipmentDraftId")
      .sort({ createdAt: bookingDateDirection, _id: -1 })
      .skip((pageNumber - 1) * filter.limit)
      .limit(filter.limit)
      .lean()
      .exec();
    const pageIds = bookingPage.map((booking) => booking.shipmentDraftId);
    if (!pageIds.length) return [];

    const pageDrafts = await ShipmentDraft.find({ ...query, _id: { $in: pageIds } })
      .select(draftProjection)
      .lean()
      .exec();
    const draftById = new Map(pageDrafts.map((draft) => [String(draft._id), draft]));
    return pageIds.map((id) => draftById.get(String(id))).filter((draft): draft is NonNullable<typeof draft> => Boolean(draft));
  };
  const [total, requestedDrafts] = await Promise.all([
    ShipmentDraft.countDocuments(query).exec(),
    loadPage(requestedPage)
  ]);
  const totalPages = Math.max(1, Math.ceil(total / filter.limit));
  const page = Math.min(requestedPage, totalPages);
  const drafts = page === requestedPage ? requestedDrafts : await loadPage(page);

  const draftIds = drafts.map((draft) => draft._id);
  const [bookings, events, branches, accounts, manifests, invoices] = await Promise.all([
    DpdShipment.find({ shipmentDraftId: { $in: draftIds } })
      .select("shipmentDraftId swiftlineTrackingNumber status currentShipmentSnapshot bookingSnapshot createdAt")
      .lean()
      .exec(),
    ShipmentEvent.find({ shipmentDraftId: { $in: draftIds }, ...eventVisibilityFilter })
      .sort({ shipmentDraftId: 1, eventAt: -1, createdAt: -1 })
      .select("shipmentDraftId status statusLabel eventAt location gatewayCode gatewayName")
      .lean()
      .exec(),
    Branch.find({ _id: { $in: drafts.map((draft) => draft.branchId) } }).select("name code address.city").lean().exec(),
    BusinessAccount.find({ _id: { $in: drafts.map((draft) => draft.businessAccountId) } })
      .select("accountId company.companyName")
      .lean()
      .exec(),
    ShipmentManifest.find({ shipmentDraftIds: { $in: draftIds } })
      .select("manifestNumber manifestType actorRole shipmentDraftIds")
      .lean()
      .exec(),
    ShipmentInvoice.find({ shipmentDraftId: { $in: draftIds } })
      .select("shipmentDraftId invoiceNumber currency totalAmountMinor status revision paymentStatus")
      .lean()
      .exec()
  ]);

  const bookingByDraft = new Map(bookings.map((booking) => [String(booking.shipmentDraftId), booking]));
  const branchById = new Map(branches.map((branch) => [String(branch._id), branch]));
  const accountById = new Map(accounts.map((account) => [String(account._id), account]));
  const invoiceByDraft = new Map(invoices.map((invoice) => [String(invoice.shipmentDraftId), invoice]));
  const manifestsByDraft = new Map<string, (typeof manifests)[number][]>();
  for (const manifest of manifests) {
    for (const draftId of manifest.shipmentDraftIds) {
      const key = String(draftId);
      const assignedManifests = manifestsByDraft.get(key);
      if (assignedManifests) assignedManifests.push(manifest);
      else manifestsByDraft.set(key, [manifest]);
    }
  }

  // Every event for a draft, oldest last, so the estimate can find collection
  // and delivery without a second query per row.
  const eventsByDraft = new Map<string, typeof events>();
  for (const event of events) {
    const key = String(event.shipmentDraftId);
    const draftEvents = eventsByDraft.get(key);
    if (draftEvents) draftEvents.push(event);
    else eventsByDraft.set(key, [event]);
  }
  const currentEventByDraft = new Map<string, (typeof events)[number]>();
  for (const [draftId, draftEvents] of eventsByDraft) {
    const current = resolveCurrentTrackingEvent(draftEvents);
    if (current) currentEventByDraft.set(draftId, current);
  }
  /**
   * One estimate per row, in a handful of queries rather than two per row.
   * Measured on a twenty-row page: 5 queries and 91ms batched, against 50 and
   * 1.5s computing them one at a time, for identical answers.
   */
  const estimateByDraft = await buildDeliveryEstimates(drafts.map((draft) => ({
    key: String(draft._id),
    draft,
    events: eventsByDraft.get(String(draft._id)) ?? [],
    bookingAt: bookingByDraft.get(String(draft._id))?.createdAt ?? null
  })));
  // Carrier-label readiness is internal operational data. Only load it for the
  // staff list, and only for routes where a DPD label is actually applicable.
  // A carrier booking id alone is not proof that the document was stored.
  const dpdLabelDraftIds = new Set(filter.actorRole === "admin"
    ? drafts
      .filter((draft) => isDpdLabelDestination(
        (draft.consigneeValidatedAddress ?? draft.consigneeEnteredAddress)?.countryCode
      ))
      .map((draft) => String(draft._id))
    : []);
  const bookingIdsForLabelCheck = bookings
    .filter((booking) => dpdLabelDraftIds.has(String(booking.shipmentDraftId)))
    .map((booking) => booking._id);
  const dpdShipmentIdsWithLabel = bookingIdsForLabelCheck.length
    ? await LabelDocument.distinct("dpdShipmentId", {
      dpdShipmentId: { $in: bookingIdsForLabelCheck },
      labelType: "DPD",
      format: "HTML",
      voidedAt: null
    }).exec() as mongoose.Types.ObjectId[]
    : [];
  const dpdLabelShipmentIdSet = new Set(dpdShipmentIdsWithLabel.map((id) => String(id)));

  // Parcel-level operational manifest ownership, staff list only. The live
  // `ACCEPTED` scan is the sole source of truth: removals (single parcel,
  // bag cancellation, manifest cancellation) flip `ACCEPTED` to `REMOVED`,
  // and the partial unique index on `{ parcelNumber where ACCEPTED }` frees
  // the barcode for re-scanning. Consignment rows linger after removal, so
  // they are deliberately not consulted here.
  const scanByParcel = new Map<string, {
    manifestId: string;
    bagId: string | null;
    scannedAt: Date;
  }>();
  const manifestHeaderById = new Map<string, { manifestNumber: string; status: OperationsManifestStatus }>();
  const bagNumberById = new Map<string, string>();
  if (filter.actorRole === "admin" && bookings.length) {
    const pageParcelNumbers = new Set<string>();
    for (const booking of bookings) {
      const snapshot = readShipmentBookingSnapshot(booking.currentShipmentSnapshot)
        ?? readShipmentBookingSnapshot(booking.bookingSnapshot);
      for (const parcel of snapshot?.parcels ?? []) {
        const normalized = parcel.swiftlineParcelNumber?.trim().toUpperCase();
        if (normalized) pageParcelNumbers.add(normalized);
      }
    }
    if (pageParcelNumbers.size) {
      const parcelNumbers = [...pageParcelNumbers];
      const liveScans = await OperationsManifestScan.find({ parcelNumber: { $in: parcelNumbers }, status: "ACCEPTED" })
        .select("parcelNumber manifestId bagId scannedAt")
        .lean()
        .exec();
      for (const scan of liveScans) scanByParcel.set(String(scan.parcelNumber).toUpperCase(), {
        manifestId: String(scan.manifestId),
        bagId: scan.bagId ? String(scan.bagId) : null,
        scannedAt: scan.scannedAt
      });
      if (scanByParcel.size) {
        const manifestIds = [...new Set([...scanByParcel.values()].map((scan) => scan.manifestId))];
        const bagIds = [...new Set([...scanByParcel.values()].map((scan) => scan.bagId).filter((id): id is string => Boolean(id)))];
        const [manifests, bags] = await Promise.all([
          OperationsManifest.find({ _id: { $in: manifestIds } }).select("manifestNumber status").lean().exec(),
          bagIds.length
            ? OperationsManifestBag.find({ _id: { $in: bagIds } }).select("bagNumber").lean().exec()
            : Promise.resolve([])
        ]);
        for (const manifest of manifests) manifestHeaderById.set(String(manifest._id), {
          manifestNumber: manifest.manifestNumber,
          status: manifest.status
        });
        for (const bag of bags) bagNumberById.set(String(bag._id), bag.bagNumber);
      }
    }
  }

  const shipments = drafts.map((draft) => {
    const draftId = String(draft._id);
    const booking = bookingByDraft.get(draftId);
    const snapshot = booking
      ? readShipmentBookingSnapshot(booking.currentShipmentSnapshot) ?? readShipmentBookingSnapshot(booking.bookingSnapshot)
      : null;
    const branch = branchById.get(String(draft.branchId));
    const account = accountById.get(String(draft.businessAccountId));
    const currentEvent = currentEventByDraft.get(draftId);
    const currentStatus = canonicalShipmentStatus(currentEvent?.status) || "SHIPMENT_BOOKED";
    const assignedManifests = manifestsByDraft.get(draftId) ?? [];
    const accountManifests = assignedManifests.filter((item) => item.manifestType !== "COMBINED");
    const combinedManifests = assignedManifests.filter((item) => item.manifestType === "COMBINED");
    const visibleAccountManifests = filter.actorRole === "client"
      ? accountManifests.filter((item) => item.actorRole === "client")
      : accountManifests;
    const manifest = accountManifests.find((item) => item.actorRole === filter.actorRole);
    const hasManifestMembership = filter.actorRole === "client"
      ? visibleAccountManifests.length > 0
      : assignedManifests.length > 0;
    const manifestEligibility = shipmentManifestEligibilityForBooking({
      actorRole: filter.actorRole,
      bookingStatus: booking?.status,
      hasUsableSnapshot: Boolean(snapshot),
      hasClientManifest: accountManifests.some((item) => item.actorRole === "client")
    });
    const consignee = draft.consigneeValidatedAddress ?? draft.consigneeEnteredAddress;
    const parcels = snapshot?.parcels ?? [];

    return {
      id: draftId,
      creationSource: draft.creationSource,
      ...(filter.actorRole === "admin"
        ? { rebookedFromDraftId: draft.rebookedFromDraftId ? String(draft.rebookedFromDraftId) : null }
        : {}),
      businessAccountId: String(draft.businessAccountId),
      // A walk-in is booked against the system sentinel, whose name is bookkeeping.
      // The list shows the person who actually sent the shipment instead.
      businessAccountName: draft.customerType === "INDIVIDUAL"
        ? draft.consignorAddress?.contactName || "Individual customer"
        : account?.company?.companyName ?? "",
      businessAccountCode: draft.customerType === "INDIVIDUAL"
        ? "INDIVIDUAL"
        : account?.accountId ?? "",
      branchId: String(draft.branchId),
      branch: {
        name: branch?.name ?? "",
        code: branch?.code ?? "",
        city: branch?.address?.city ?? ""
      },
      shipmentReference: draft.parcelList.find((parcel) => parcel.shipmentReference1?.trim())?.shipmentReference1 ?? "",
      invoiceNumber: "",
      swiftlineTrackingNumber: booking?.swiftlineTrackingNumber ?? "",
      awbNumbers: parcels.map((parcel) => formatSwiftlineParcelNumberForDisplay(
        parcel.swiftlineParcelNumber,
        snapshot?.tracking.swiftlineTrackingNumber
      )).filter(Boolean),
      forwardingNumbers: parcels.map((parcel) => parcel.carrierParcelNumber).filter(Boolean),
      consignor: snapshot?.consignor?.companyName || snapshot?.consignor?.contactName || account?.company?.companyName || "",
      consignee: consignee?.companyName || consignee?.contactName || "",
      destination: joinPlace([consignee?.townOrCity, consignee?.countryName || consignee?.countryCode]),
      destinationCountry: consignee?.countryName || consignee?.countryCode || "",
      product: [...new Set(draft.parcelList.map((parcel) => parcel.shipmentContentType).filter(Boolean))].join(", "),
      // The Swiftline service the customer bought, as the manifest shows it.
      serviceInfo: draft.serviceType,
      // Customs route, shown under the shipment reference in the list.
      csbType: normalizeCsbType(draft.csbType),
      route: `${branch?.address?.city || branch?.name || "Origin Not Set"} to `
        + `${consignee?.townOrCity || consignee?.postcode || "Destination Not Set"}`,
      shipmentInvoice: (() => {
        const invoice = invoiceByDraft.get(draftId);
        return invoice ? {
          invoiceNumber: invoice.invoiceNumber,
          currency: invoice.currency,
          chargeableAmountMinor: invoice.totalAmountMinor,
          status: invoice.status,
          revision: invoice.revision,
          paymentStatus: invoice.paymentStatus
        } : null;
      })(),
      pieces: parcels.length || draft.parcelList.length,
      weightKg: Number((parcels.length
        ? parcels.reduce((sum, parcel) => sum + parcel.actualWeightKg, 0)
        : draft.parcelList.reduce((sum, parcel) => sum + (parcel.weightKg || 0), 0)).toFixed(3)),
      ...(filter.includeParcelWeights ? {
        parcelWeightsKg: parcels.length
          ? parcels.map((parcel) => parcel.actualWeightKg)
          : draft.parcelList.map((parcel) => typeof parcel.weightKg === "number" ? parcel.weightKg : null)
      } : {}),
      status: currentStatus,
      statusLabel: formatShipmentStatusLabel(currentStatus, currentEvent),
      // The newest scan, so a support agent can see where the shipment last was
      // without opening it. Null until Operations records one.
      // When it should arrive and whether it is going to, so the list answers
      // that without the customer opening each shipment to find out.
      deliveryEstimate: estimateByDraft.get(draftId) ?? null,
      lastScan: currentEvent
        ? {
          statusLabel: formatShipmentStatusLabel(currentStatus, currentEvent),
          location: currentEvent.location ?? "",
          at: currentEvent.eventAt
        }
        : null,
      // The carrier-side state, distinct from the tracking status above. Lets the
      // table mark a shipment that reached the carrier but has not completed.
      bookingStatus: booking?.status ?? "DPD_CREATING",
      bookingStatusLabel: formatBookingStatusLabel(booking?.status ?? "DPD_CREATING"),
      manifest: manifest ? { id: String(manifest._id), manifestNumber: manifest.manifestNumber } : null,
      manifestMembership: {
        hasAny: hasManifestMembership,
        account: visibleAccountManifests.map((item) => ({
          id: String(item._id),
          manifestNumber: item.manifestNumber,
          actorRole: item.actorRole
        })),
        combined: filter.actorRole === "admin"
          ? combinedManifests.map((item) => ({ id: String(item._id), manifestNumber: item.manifestNumber }))
          : []
      },
      // Swiftline staff can manifest any booking with usable shipment details;
      // clients remain limited to the completed bookings shown in their list.
      manifestEligible: manifestEligibility.manifestEligible,
      ...(filter.actorRole === "admin"
        ? { combinedManifestEligible: manifestEligibility.combinedManifestEligible }
        : {}),
      ...(filter.actorRole === "admin"
        ? {
          dpdLabelStatus: isDpdLabelDestination(consignee?.countryCode)
            ? booking && dpdLabelShipmentIdSet.has(String(booking._id))
              ? "AVAILABLE" as const
              : "NOT_AVAILABLE" as const
            : "NOT_APPLICABLE" as const,
          // Parcel-level operational manifest ownership for the staff Parcels
          // column. Empty when labels are not yet issued (nothing scannable).
          parcelManifests: parcels.map((parcel): ShipmentParcelManifestInfo => {
            const live = scanByParcel.get(parcel.swiftlineParcelNumber.trim().toUpperCase());
            const header = live ? manifestHeaderById.get(live.manifestId) : undefined;
            if (!live || !header) {
              return {
                parcelNumber: formatSwiftlineParcelNumberForDisplay(parcel.swiftlineParcelNumber, snapshot?.tracking.swiftlineTrackingNumber),
                scanState: "AWAITING_SCAN",
                manifestId: null,
                manifestNumber: null,
                manifestStatus: null,
                bagNumber: null,
                weightKg: parcel.actualWeightKg ?? null,
                scannedAt: null
              };
            }
            return {
              parcelNumber: formatSwiftlineParcelNumberForDisplay(parcel.swiftlineParcelNumber, snapshot?.tracking.swiftlineTrackingNumber),
              scanState: "SCANNED",
              manifestId: live.manifestId,
              manifestNumber: header.manifestNumber,
              manifestStatus: header.status,
              bagNumber: (live.bagId && bagNumberById.get(live.bagId)) ?? null,
              weightKg: parcel.actualWeightKg ?? null,
              scannedAt: live.scannedAt ? new Date(live.scannedAt).toISOString() : null
            };
          })
        }
        : {}),
      createdAt: booking?.createdAt ?? draft.createdAt ?? null,
      updatedAt: draft.updatedAt ?? null
    };
  });

  return { shipments, pagination: { page, limit: filter.limit, total, totalPages } };
}
