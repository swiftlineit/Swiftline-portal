"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { FiArchive, FiArrowDown, FiExternalLink, FiFileText, FiPlus, FiSearch, FiX } from "react-icons/fi";
import { toast } from "react-toastify";
import CreateManifestDialog, { type ManifestDialogValues } from "@/components/shipments/CreateManifestDialog";
import AdminShipmentCancellationDialog from "@/components/shipments/AdminShipmentCancellationDialog";
import ShipmentRowActions, {
  getShipmentRowActionOptions,
  type ShipmentRowAction
} from "@/components/shipments/ShipmentRowActions";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import ParcelManifestCell from "@/components/shipments/ParcelManifestCell";
import DateRangeFilter from "@/components/ui/DateRangeFilter";
import { SortableHeader, TableToolbar, defaultPageSizeOptions, type TableColumnOption } from "@/components/ui/TableToolbar";
import { ScheduleChip } from "@/components/shipments/ShipmentJourney";
import GatewayIataInput, { isValidGatewayIata } from "@/components/shipments/GatewayIataInput";
import { emptyDateRange, type DateRange } from "@/lib/dateRange";
import { currentDateTimeLocal, dateTimeLocalToIso, formatDashboardDate, formatDashboardDateTime } from "@/lib/dateFormat";
import { formatCsbType } from "@/lib/csbType";
import { createBulkShipmentManifest, createCombinedShipmentManifest, manifestsHref } from "@/lib/shipmentManifests";
import { shipmentInvoicePageUrl } from "@/lib/shipmentInvoices";
import {
  cancelAdminShipmentDirectly,
  getAdminShipmentCancellationPreview,
  type AdminShipmentCancellationPreview
} from "@/lib/shipmentCancellations";
import {
  bulkUpdateDpdShipmentOperationalStatus,
  getAdminShipmentDetails,
  getDpdLabelAccessUrl,
  rebookShipmentDraft,
  shipmentOperationalStatusOptions,
  type BulkShipmentStatusResult,
  type ShipmentOperationalStatus
} from "@/lib/dpdLabels";
import { listBusinessAccounts, type BusinessAccount } from "@/lib/businessAccounts";
import {
  parseShipmentDestinationRegions,
  shipmentDestinationRegionOptions,
  type ShipmentDestinationRegionCode
} from "@/lib/shipmentDestinationRegions";
import {
  clearShipmentListScrollState,
  deleteBookedShipment,
  listShipmentOperationsManifestOptions,
  listShipments,
  readShipmentListScrollState,
  shipmentDetailsHref,
  shipmentListParams,
  shipmentListPath,
  shipmentListScrollKey,
  shipmentStatusOptions,
  type DpdLabelStatus,
  type ShipmentAudience,
  type ShipmentListItem,
  type ShipmentListPagination,
  type ShipmentPaymentStatus
} from "@/lib/shipmentsList";

type ShipmentWeightRange = "lt10" | "gt10";

const emptyPagination: ShipmentListPagination = { page: 1, limit: 20, total: 0, totalPages: 1 };
const REBOOKED_FILTER_VALUE = "__REBOOKED__";
const INDIVIDUAL_BOOKINGS_FILTER_VALUE = "__INDIVIDUAL_BOOKINGS__";
const LEGACY_PUBLIC_BOOKING_SOURCE = "PUBLIC_ONLINE";
// One-time namespace bump prevents an earlier saved test filter from hiding
// the normal list after this persistence behavior is introduced.
const shipmentViewStorageVersion = "v2";
const shipmentViewQueryKeys = [
  "search",
  "status",
  "attention",
  "bookedDate",
  "rebooked",
  "dateFrom",
  "dateTo",
  "businessAccountId",
  "individualBookings",
  "creationSource",
  "destinationRegions",
  "operationsManifestId",
  "weightRange",
  "view",
  "page",
  "limit",
  "sort"
] as const;

type ShipmentViewState = {
  search: string;
  status: string;
  attentionOnly: boolean;
  bookedDate: string;
  rebookedOnly: boolean;
  dateRange: DateRange;
  businessAccountId: string;
  individualBookings: boolean;
  destinationRegions: ShipmentDestinationRegionCode[];
  operationsManifestId: string;
  weightRange: ShipmentWeightRange | "";
  page: number;
  limit: number;
  sort: string;
};

function parsePositiveInteger(value: string | null, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePageSize(value: string | null) {
  const parsed = Number(value);
  return defaultPageSizeOptions.includes(parsed) ? parsed : defaultPageSizeOptions[0];
}

function parseShipmentSort(value: string | null) {
  return value === "booked:asc" || value === "booked:desc" ? value : "booked:desc";
}

function hasRelevantManifestMembership(shipment: ShipmentListItem, audience: ShipmentAudience) {
  if (audience !== "client") return false;
  const membership = shipment.manifestMembership;
  if (!membership) return shipment.manifest !== null;
  return membership.account.some((manifest) => manifest.actorRole === "client");
}

function readShipmentViewState(value: string | null): ShipmentViewState | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const savedDateRange = parsed.dateRange as Record<string, unknown> | undefined;
    return {
      search: typeof parsed.search === "string" ? parsed.search : "",
      status: typeof parsed.status === "string" ? parsed.status : "",
      attentionOnly: parsed.attentionOnly === true,
      bookedDate: typeof parsed.bookedDate === "string" ? parsed.bookedDate : "",
      rebookedOnly: parsed.rebookedOnly === true,
      dateRange: {
        from: typeof savedDateRange?.from === "string" ? savedDateRange.from : "",
        to: typeof savedDateRange?.to === "string" ? savedDateRange.to : ""
      },
      businessAccountId: typeof parsed.businessAccountId === "string" ? parsed.businessAccountId : "",
      individualBookings: parsed.individualBookings === true || parsed.creationSource === LEGACY_PUBLIC_BOOKING_SOURCE,
      destinationRegions: Array.isArray(parsed.destinationRegions)
        ? parseShipmentDestinationRegions(
          parsed.destinationRegions.filter((value): value is string => typeof value === "string").join(",")
        )
        : [],
      operationsManifestId: typeof parsed.operationsManifestId === "string" ? parsed.operationsManifestId : "",
      weightRange: parsed.weightRange === "lt10" || parsed.weightRange === "gt10" ? parsed.weightRange : "",
      page: typeof parsed.page === "number" && Number.isInteger(parsed.page) && parsed.page > 0 ? parsed.page : 1,
      limit: typeof parsed.limit === "number" && defaultPageSizeOptions.includes(parsed.limit)
        ? parsed.limit
        : defaultPageSizeOptions[0],
      sort: parsed.sort === "booked:asc" || parsed.sort === "booked:desc" ? parsed.sort : "booked:desc"
    };
  } catch {
    return null;
  }
}

/**
 * The shell owns the scrollable element (an inner overflow container, not the
 * window). Staff marks it with `data-dashboard-scroll`; the client shell uses
 * the same layout without the marker, so fall back to the main scroller.
 */
function getShipmentsScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-dashboard-scroll]")
    ?? document.querySelector<HTMLElement>("main div.overflow-y-auto");
}

function isShipmentRowVisible(row: HTMLElement, scroller: HTMLElement) {
  const rowRect = row.getBoundingClientRect();
  const scrollerRect = scroller.getBoundingClientRect();
  return rowRect.top >= scrollerRect.top && rowRect.bottom <= scrollerRect.bottom;
}

function formatMoney(shipment: ShipmentListItem) {
  if (!shipment.shipmentInvoice) return "-";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: shipment.shipmentInvoice.currency,
    minimumFractionDigits: 2
  }).format(shipment.shipmentInvoice.chargeableAmountMinor / 100);
}

function formatShipmentPaymentStatus(status: ShipmentPaymentStatus) {
  switch (status) {
    case "PAID":
      return "Payment Verified";
    case "PENDING_VERIFICATION":
      return "Payment Pending";
    case "PARTIALLY_PAID":
      return "Partially Paid";
    case "VOID":
      return "Payment Voided";
    case "UNPAID":
      return "Payment Unpaid";
  }
}

function formatTotalWeight(value: number) {
  return `${Number(value.toFixed(2))} kg`;
}

const dpdLabelPresentation: Record<DpdLabelStatus, { label: string; className: string }> = {
  AVAILABLE: { label: "DPD label available", className: "text-emerald-700" },
  NOT_AVAILABLE: { label: "DPD label not available", className: "text-red-600" },
  NOT_APPLICABLE: { label: "DPD label not applicable", className: "text-slate-500" }
};

function DpdLabelAvailability({ status }: { status: DpdLabelStatus }) {
  const presentation = dpdLabelPresentation[status];
  const label = presentation.label;
  return (
    <p className={`mt-1 w-max whitespace-nowrap text-left text-[10px] font-semibold leading-4 ${presentation.className}`}>
      {label}
    </p>
  );
}

function getAccountLabel(account: BusinessAccount) {
  return `${account.accountId} - ${account.company.companyName || account.contact.email}`;
}

function BusinessAccountFilter({
  accounts,
  value,
  onSelect
}: {
  accounts: BusinessAccount[];
  value: string;
  onSelect: (value: string) => void;
}) {
  const inputId = useId();
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const choices = useMemo(() => [
    { value: "", label: "All Business Accounts" },
    { value: INDIVIDUAL_BOOKINGS_FILTER_VALUE, label: "Individual bookings" },
    ...accounts.map((account) => ({ value: account._id, label: getAccountLabel(account) }))
  ], [accounts]);
  const selectedLabel = choices.find((choice) => choice.value === value)?.label ?? "Selected business account";
  const suggestions = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (term ? choices.filter((choice) => choice.label.toLowerCase().includes(term)) : choices).slice(0, 50);
  }, [choices, query]);
  const activeIndex = Math.min(highlighted, Math.max(suggestions.length - 1, 0));

  useEffect(() => {
    if (!open) return;
    function closeOnOutsideClick(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  function selectChoice(nextValue: string) {
    onSelect(nextValue);
    setQuery("");
    setOpen(false);
    setHighlighted(0);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setOpen(false);
      setQuery("");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setHighlighted((current) => Math.min(current + 1, Math.max(suggestions.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setHighlighted((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter" && open && suggestions[activeIndex]) {
      event.preventDefault();
      selectChoice(suggestions[activeIndex].value);
    }
  }

  return (
    <div ref={containerRef} className="relative min-w-0">
      <label htmlFor={inputId} className="mb-1.5 block text-xs font-semibold text-slate-600">Business account</label>
      <div className="relative">
        <FiSearch aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={open && suggestions[activeIndex] ? `${listboxId}-${activeIndex}` : undefined}
          autoComplete="off"
          value={open ? query : selectedLabel}
          onFocus={() => { setQuery(""); setHighlighted(0); setOpen(true); }}
          onClick={() => { if (!open) { setQuery(""); setOpen(true); } }}
          onChange={(event) => { setQuery(event.target.value); setHighlighted(0); setOpen(true); }}
          onBlur={() => setOpen(false)}
          onKeyDown={handleKeyDown}
          placeholder="Search account name or ID"
          className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-10 text-sm font-medium text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-400 focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
        />
        <FiArrowDown aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400/70" />
      </div>
      {open ? (
        <div id={listboxId} role="listbox" className="absolute z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
          {suggestions.length ? suggestions.map((choice, index) => (
            <button
              key={choice.value}
              id={`${listboxId}-${index}`}
              type="button"
              role="option"
              aria-selected={choice.value === value}
              title={choice.label}
              onMouseDown={(event) => { event.preventDefault(); selectChoice(choice.value); }}
              onMouseEnter={() => setHighlighted(index)}
              className={`block w-full truncate rounded-md px-3 py-2 text-left text-sm ${index === activeIndex ? "bg-[#0D1282]/5 text-[#0D1282]" : "text-slate-700 hover:bg-slate-50"}`}
            >
              {choice.label}
            </button>
          )) : <p className="px-3 py-3 text-sm text-slate-500">No accounts found.</p>}
        </div>
      ) : null}
    </div>
  );
}

function truncateBusinessAccountName(value: string, maxLength = 14) {
  const name = value.trim();
  if (!name) return "Not available";
  return name.length > maxLength ? `${name.slice(0, maxLength).trimEnd()}…` : name;
}

function visibleAccountName(shipment: ShipmentListItem) {
  return shipment.creationSource === "PUBLIC_ONLINE" ? "Public online" : shipment.businessAccountName;
}

/**
 * The stage a shipment is standing at, as the status filter spells it. Falls
 * back to the raw value so an unmapped status is still readable.
 */
function formatStageLabel(status: string) {
  const visibleLabel = shipmentStatusOptions.find((option) => option.value === status)?.label;
  if (visibleLabel) return visibleLabel;
  // Defensive fallback during a staggered frontend/backend deployment. The
  // current API returns canonical values, but an old cached response must still
  // use the one visible stage name rather than exposing legacy filters again.
  if (status === "EXPORT_CUSTOMS_CLEARED" || status === "FLIGHT_ASSIGNED") return "Ready for Dispatch";
  if (status === "FLIGHT_DEPARTED") return "In International Transit";
  return status;
}

/**
 * A shipment the operations user may push forward from the list. It must be a
 * completed booking, and it must not be on hold or cancelled- both are current
 * states, which is exactly what the list's `status` field holds (the newest
 * customer-visible event). Manifests and holds never block this, so the same-
 * day, same-flight shipments the bulk update exists for stay selectable.
 */
function isStatusUpdateEligible(shipment: ShipmentListItem) {
  return shipment.bookingStatus === "LABEL_RECEIVED"
    && shipment.status !== "ON_HOLD"
    && shipment.status !== "SHIPMENT_CANCELLED";
}

/**
 * The Shipments listing shared by the staff and client portals. It shows the same
 * columns as the Recent Shipments table on the Create Shipment page, plus a
 * selection column that feeds the bulk actions.
 *
 * Staff see two bulk actions. "Create Manifest" groups bookings into one
 * handover document. "Update Status" records the same operational status across
 * every selected shipment at once- the case where a day's bookings fly together
 * and move through the same stages together.
 *
 * `role` is the signed-in portal role and is only read to decide whether the
 * per-row Delete action is offered. It is absent on the client portal, which
 * never shows it. The server enforces the same rule regardless of what is
 * rendered here.
 */
export default function ShipmentsListPage({ audience, role }: { audience: ShipmentAudience; role?: string }) {
  const canSetManifestName = audience === "admin"
    && ["admin", "operations"].includes(String(role ?? "").trim().toLowerCase());
  const router = useRouter();
  const searchParams = useSearchParams();
  const attentionOnlyFromQuery = searchParams.get("attention") === "1" || searchParams.get("attention") === "true";
  const bookedDateFromQuery = searchParams.get("bookedDate") ?? "";
  const statusFromQuery = searchParams.get("status") ?? "";
  const rebookedFromQuery = searchParams.get("rebooked") === "1" || searchParams.get("rebooked") === "true";
  const dateFromQuery = searchParams.get("dateFrom") ?? "";
  const dateToQuery = searchParams.get("dateTo") ?? "";
  const searchFromQuery = searchParams.get("search")?.trim() ?? "";
  const businessAccountFromQuery = searchParams.get("businessAccountId") ?? "";
  const individualBookingsFromQuery = searchParams.get("individualBookings") === "1"
    || searchParams.get("individualBookings") === "true"
    || searchParams.get("creationSource") === LEGACY_PUBLIC_BOOKING_SOURCE;
  const destinationRegionsFromQuery = parseShipmentDestinationRegions(searchParams.get("destinationRegions"));
  const operationsManifestFromQuery = audience === "admin" ? searchParams.get("operationsManifestId") ?? "" : "";
  const weightRangeFromQuery = audience === "admin" && (searchParams.get("weightRange") === "lt10" || searchParams.get("weightRange") === "gt10")
    ? searchParams.get("weightRange") as ShipmentWeightRange : "";
  const allShipmentsViewFromQuery = searchParams.get("view") === "all";
  const pageFromQuery = parsePositiveInteger(searchParams.get("page"), 1);
  const limitFromQuery = parsePageSize(searchParams.get("limit"));
  const sortFromQuery = parseShipmentSort(searchParams.get("sort"));
  const hasShipmentViewQuery = shipmentViewQueryKeys.some((key) => searchParams.has(key));
  const [shipments, setShipments] = useState<ShipmentListItem[]>([]);
  const [pagination, setPagination] = useState<ShipmentListPagination>(emptyPagination);
  // Keyed by shipment id so a selection survives moving to another page - only
  // the rows on the page that was just (re)loaded are ever touched below.
  const [selected, setSelected] = useState<Map<string, ShipmentListItem>>(new Map());
  // Which bulk action the selection bar is serving, if any. Holds the two flows
  // apart: the manifest checks account/branch, the status update does not.
  const [activeFlow, setActiveFlow] = useState<"manifest" | "status" | null>(null);
  const [status, setStatus] = useState(rebookedFromQuery ? "" : statusFromQuery);
  const [rebookedOnly, setRebookedOnly] = useState(rebookedFromQuery);
  const [bookedDate, setBookedDate] = useState(bookedDateFromQuery);
  const [attentionOnly, setAttentionOnly] = useState(attentionOnlyFromQuery);
  // Business-account filter, staff only. Clients are already scoped to the
  // accounts they belong to, so the dropdown would only ever offer one row.
  const [businessAccountId, setBusinessAccountId] = useState(
    individualBookingsFromQuery ? "" : businessAccountFromQuery
  );
  const [individualBookings, setIndividualBookings] = useState(individualBookingsFromQuery);
  const [destinationRegions, setDestinationRegions] = useState<ShipmentDestinationRegionCode[]>(destinationRegionsFromQuery);
  const [operationsManifestId, setOperationsManifestId] = useState(operationsManifestFromQuery);
  const [weightRange, setWeightRange] = useState<ShipmentWeightRange | "">(weightRangeFromQuery);
  const [operationsManifests, setOperationsManifests] = useState<Array<{ id: string; manifestNumber: string; status: string }>>([]);
  const [operationsManifestOptionsLoaded, setOperationsManifestOptionsLoaded] = useState(false);
  const [operationsManifestOptionsError, setOperationsManifestOptionsError] = useState("");
  const [accounts, setAccounts] = useState<BusinessAccount[]>([]);
  const [bulkStatus, setBulkStatus] = useState<ShipmentOperationalStatus>("PARCEL_COLLECTED");
  const [bulkStatusNote, setBulkStatusNote] = useState("");
  const [bulkStatusLocation, setBulkStatusLocation] = useState("");
  const [bulkStatusGatewayCode, setBulkStatusGatewayCode] = useState("");
  /**
   * When these scans actually happened, as a datetime-local value.
   *
   * Optional. Left empty, each event is stamped with the moment it is recorded,
   * exactly as before. Filled in, that is the time the customer's timeline
   * shows- which is how a batch keyed in a day late still reads correctly.
   */
  const [bulkStatusAt, setBulkStatusAt] = useState("");
  const [bulkStatusBusy, setBulkStatusBusy] = useState(false);
  const [bulkStatusResult, setBulkStatusResult] = useState<BulkShipmentStatusResult | null>(null);
  /**
   * What is typed, and what has actually been searched for.
   *
   * Held apart so the list refetches once the typing settles rather than on
   * every keystroke- this is a server-side search across every page, not a
   * filter over the rows already on screen.
   */
  const [searchInput, setSearchInput] = useState(searchFromQuery);
  const [search, setSearch] = useState(searchFromQuery);
  const [dateRange, setDateRange] = useState(() => ({
    from: dateFromQuery || bookedDateFromQuery,
    to: dateToQuery || bookedDateFromQuery
  }));
  const [page, setPage] = useState(pageFromQuery);
  // Rows per page. 20 is what this table has always opened at; the toolbar
  // offers the larger sizes for working a whole day's shipments in one screen.
  const [limit, setLimit] = useState(limitFromQuery);
  // Newest booking first, the order this table has always opened in.
  const [sort, setSort] = useState(sortFromQuery);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(
    // Staff open on the Parcels scan state; the lane stays available as an
    // opt-in column rather than taking table width by default.
    () => new Set(audience === "admin" ? ["route"] : [])
  );
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [manifestDialogMode, setManifestDialogMode] = useState<"ACCOUNT" | "COMBINED">("ACCOUNT");
  const [error, setError] = useState("");
  const [lastManifestNumber, setLastManifestNumber] = useState("");
  // The row awaiting delete confirmation. Held rather than a bare id so the
  // prompt can name the shipment the operator is about to remove.
  const [pendingDelete, setPendingDelete] = useState<ShipmentListItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingCancellation, setPendingCancellation] = useState<{
    shipment: ShipmentListItem;
    preview: AdminShipmentCancellationPreview;
  } | null>(null);
  const [cancellationBusy, setCancellationBusy] = useState(false);
  const [cancellationError, setCancellationError] = useState("");
  const [openingCancellationId, setOpeningCancellationId] = useState<string | null>(null);
  // Single rebook in flight - tracks which booked shipment is being cloned.
  const [rebookingId, setRebookingId] = useState<string | null>(null);
  const [openingShipmentLabelId, setOpeningShipmentLabelId] = useState<string | null>(null);
  const [restoringView, setRestoringView] = useState(true);
  const restoredView = useRef(false);
  // The query this component last wrote from its own filter state. Lets the
  // effect below tell an explicit navigation (sidebar "Hold Shipments") apart
  // from the URL sync that follows every in-page filter change.
  const lastWrittenShipmentQuery = useRef(searchParams.toString());
  // List requests can overlap when a user pages, filters, or finishes a bulk
  // update on a slow connection. Only the newest response may replace the
  // table; otherwise an older page can visibly win the race after a newer one.
  const latestShipmentLoadRequest = useRef(0);
  const latestNormalShipmentLoadRequest = useRef(0);
  // Exact-viewport return: the offset (and shipment row) left behind when a
  // detail/invoice page opens. Restored once the rows reload; see the effects
  // below. Kept in a ref so reading it never re-renders the table.
  const pendingScrollRestore = useRef<{ top: number; id: string } | null>(null);
  const scrollRestoreDone = useRef(false);
  const scrollSaveFrame = useRef(0);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  // Briefly flags the row the user came back to, so it is findable even when
  // the restored viewport lands it mid-table.
  const [restoredRowId, setRestoredRowId] = useState<string | null>(null);

  // Pins the current viewport plus the shipment being opened, synchronously on
  // the click that leaves the list - before Next swaps the route and the shell
  // resets its scroller. The scroll listener below keeps the offset fresh for
  // browser-back returns; this pins the row id for the highlight. The list URL
  // query is recorded too, so the return trip can tell "same view" (replay the
  // offset) from "fresh drill-down link" (open at the top).
  const rememberScrollPosition = useCallback((shipmentId: string) => {
    try {
      const scroller = getShipmentsScroller();
      const top = scroller ? scroller.scrollTop : window.scrollY;
      if (top <= 0 && !shipmentId) return;
      window.sessionStorage.setItem(
        shipmentListScrollKey(audience),
        JSON.stringify({ top, id: shipmentId, search: window.location.search })
      );
    } catch {
      // Storage pressure must never block navigation.
    }
  }, [audience]);

  // Client manifest selections remain scoped to the current query. Staff may
  // collect shipments across searches and filters for a single bulk action.
  const selectionScope = JSON.stringify({
    audience,
    attentionOnly,
    bookedDate,
    businessAccountId,
    individualBookings,
    dateFrom: dateRange.from,
    dateTo: dateRange.to,
    destinationRegions: [...destinationRegions].sort(),
    operationsManifestId,
    weightRange,
    rebookedOnly,
    search,
    sort,
    status
  });
  const previousSelectionScope = useRef(selectionScope);

  const createShipmentHref = audience === "client" ? "/client/dpd-labels" : "/dashboard/dpd-labels";
  const shipmentPagePath = audience === "client" ? "/client/shipments" : "/dashboard/shipments";
  // Only administrators may delete. Administrators and operations may cancel
  // non-terminal shipments through the confirmed cancellation workflow.
  const canDelete = audience === "admin" && role === "admin";
  const canCancel = audience === "admin" && (role === "admin" || role === "operations");
  // Rebook is staff-only: admin and operations may rebook any booked shipment
  // into a new EDITABLE draft preserving its businessAccountId + branchId
  // (individual shipments keep their original branch). Delivery/finance see no button.
  const canRebook = audience === "admin" && (role === "admin" || role === "operations");
  // `page` changes immediately, but `pagination` reflects the last completed
  // response. Treat that gap as a pending transition so one click cannot queue
  // another page request before the current one has settled.
  const pageTransitionPending = loading || page !== pagination.page;

  /**
   * Columns a customer may hide. AWB and Actions are locked: one identifies the
   * row and the other is how anything gets done with it, so a table without
   * them is not a shorter table, it is a broken one.
   *
   * Staff see the shipment's total weight under the amount, so the heading
   * names both; clients keep the charge-only heading they have always had.
   */
  const amountColumnLabel = audience === "admin" ? "Amount & Weight" : "Chargeable Amount";
  const columnOptions: TableColumnOption[] = [
    { key: "awb", label: "AWB / Shipment No.", locked: true },
    { key: "consignee", label: "Consignee" },
    // Staff-only scan state. Separate key from "route" so each column is
    // toggled independently; clients never see this entry.
    ...(audience === "admin" ? [{ key: "parcels", label: "Parcels" }] : []),
    { key: "route", label: "Route" },
    { key: "amount", label: amountColumnLabel },
    { key: "status", label: "Status" },
    { key: "eta", label: "Estimated Delivery" },
    { key: "created", label: "Created" },
    { key: "actions", label: "Actions", locked: true }
  ];
  const shows = (key: string) => !hiddenColumns.has(key);
  const [sortKey = "booked", sortDirection = "desc"] = sort.split(":");

  function applySort(key: string, direction: "asc" | "desc") {
    setSort(`${key}:${direction}`);
    // A reordered list has a different first page, so staying on page four
    // would show rows from the middle of the new order.
    setPage(1);
  }

  const load = useCallback(async (options: { background?: boolean } = {}) => {
    const requestId = ++latestShipmentLoadRequest.current;
    if (!options.background) {
      latestNormalShipmentLoadRequest.current = requestId;
      setLoading(true);
      setError("");
    }
    try {
      const data = await listShipments(audience, {
        page,
        limit,
        status,
        search,
        dateRange: bookedDate ? emptyDateRange : dateRange,
        bookedDate,
        rebooked: rebookedOnly,
        businessAccountId: individualBookings ? "" : businessAccountId,
        individualBookings: audience === "admin" ? individualBookings : false,
        destinationRegions: audience === "admin" ? destinationRegions : [],
        operationsManifestId: audience === "admin" ? operationsManifestId : "",
        weightRange: audience === "admin" ? weightRange || undefined : undefined,
        sort,
        attention: attentionOnly
      });
      if (requestId !== latestShipmentLoadRequest.current) return;
      setShipments(data.shipments);
      setPagination(data.pagination);
      // The API clamps a page that no longer exists after data changes. Keep
      // local state and the persisted URL aligned with that server decision.
      setPage((current) => current === data.pagination.page ? current : data.pagination.page);
      // Refresh only the selections that belong to this page - a shipment
      // manifested elsewhere stays selected so its pieces/weight still count
      // toward the selection stats, but it is excluded from the manifest
      // action via `manifestSelection` below. Selections on other pages are
      // left untouched so they survive paging.
      setSelected((current) => {
        if (!current.size) return current;
        const next = new Map(current);
        for (const shipment of data.shipments) {
          if (!next.has(shipment.id)) continue;
          next.set(shipment.id, shipment);
        }
        return next;
      });
    } catch (caught) {
      // A background reconciliation must not replace a successful optimistic
      // update with a full-page error. The next normal load will try again.
      if (!options.background && requestId === latestShipmentLoadRequest.current) {
        setError(caught instanceof Error ? caught.message : "Unable to load shipments.");
      }
    } finally {
      if (!options.background && requestId === latestNormalShipmentLoadRequest.current) {
        setLoading(false);
      }
    }
  }, [attentionOnly, audience, bookedDate, businessAccountId, dateRange, destinationRegions, individualBookings, operationsManifestId, weightRange, limit, page, rebookedOnly, search, sort, status]);

  // The URL wins when it contains a dashboard drill-down or an explicit
  // filter. Otherwise restore only this audience's last view from the tab
  // session, then fetch the current rows from the server.
  useEffect(() => {
    if (restoredView.current) return;

    // Exact-viewport return: a bare return to the list replays the saved
    // offset (the session view restores the same rows), and so does a return
    // to an identical filtered/paginated view - the list syncs its own
    // page/filters into the URL, so back-navigation lands on a query URL that
    // must NOT be mistaken for a fresh drill-down link. Only an identical
    // query replays; a different one opens at the top.
    if (!allShipmentsViewFromQuery) {
      const savedScroll = readShipmentListScrollState(audience);
      pendingScrollRestore.current = savedScroll
        && (!hasShipmentViewQuery || savedScroll.search === window.location.search)
        ? savedScroll
        : null;
    } else {
      pendingScrollRestore.current = null;
    }
    scrollRestoreDone.current = false;
    setRestoredRowId(null);

    const saved = !hasShipmentViewQuery
      ? readShipmentViewState(
        window.sessionStorage.getItem(`swiftline:shipments:${shipmentViewStorageVersion}:${audience}`)
      )
      : null;
    const timer = window.setTimeout(() => {
      // Mark this complete only when the deferred callback actually runs. In
      // React Strict Mode the first effect pass is cleaned up immediately;
      // marking it before the callback would cancel the timer and leave the
      // shipment fetch gated forever.
      restoredView.current = true;
      if (saved) {
        setSearchInput(saved.search);
        setSearch(saved.search);
        setStatus(saved.rebookedOnly ? "" : saved.status);
        setRebookedOnly(saved.rebookedOnly);
        setAttentionOnly(saved.attentionOnly);
        setBookedDate(saved.bookedDate);
        setDateRange(saved.dateRange);
        setBusinessAccountId(audience === "admin" && !saved.individualBookings ? saved.businessAccountId : "");
        setIndividualBookings(audience === "admin" && saved.individualBookings);
        setDestinationRegions(audience === "admin" ? saved.destinationRegions : []);
        setOperationsManifestId(audience === "admin" ? saved.operationsManifestId : "");
        setWeightRange(audience === "admin" ? saved.weightRange : "");
        setPage(saved.page);
        setLimit(saved.limit);
        setSort(saved.sort);
      }
      setRestoringView(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [allShipmentsViewFromQuery, audience, hasShipmentViewQuery]);

  // The sidebar's All Shipments link is an explicit reset command. It must win
  // over both the current in-memory filters and the tab's saved view, otherwise
  // a previous attention-only KPI drill-down can make the canonical list look
  // empty when there are simply no attention shipments.
  useEffect(() => {
    if (!allShipmentsViewFromQuery) return;

    // A reset is a fresh start at the top: drop any saved detail-return offset
    // so it cannot pull this clean list back down.
    pendingScrollRestore.current = null;
    scrollRestoreDone.current = true;
    clearShipmentListScrollState(audience);
    getShipmentsScroller()?.scrollTo({ top: 0, behavior: "auto" });

    const timer = window.setTimeout(() => {
      // Mark this reset complete only when the deferred callback runs, matching
      // the Strict Mode-safe restoration path above.
      restoredView.current = true;
      setRestoredRowId(null);
      setSearchInput("");
      setSearch("");
      setStatus("");
      setRebookedOnly(false);
      setAttentionOnly(false);
      setBookedDate("");
      setDateRange(emptyDateRange);
      setBusinessAccountId("");
      setIndividualBookings(false);
      setDestinationRegions([]);
      setOperationsManifestId("");
      setWeightRange("");
      setPage(1);
      setLimit(defaultPageSizeOptions[0]);
      setSort("booked:desc");
      setRestoringView(false);
      router.replace(shipmentPagePath, { scroll: false });
    }, 0);

    return () => window.clearTimeout(timer);
  }, [allShipmentsViewFromQuery, audience, router, shipmentPagePath]);

  // A link such as the sidebar's "Hold Shipments" can change the query while
  // this list is already mounted. The one-time restoration above never sees
  // that navigation, so an explicit query arriving later must still replace
  // the view. Ignore the query this component just wrote itself, otherwise a
  // filter change would be read back and could wipe text still being typed.
  useEffect(() => {
    const nextQuery = searchParams.toString();
    if (nextQuery === lastWrittenShipmentQuery.current) return;
    if (restoringView) return;
    lastWrittenShipmentQuery.current = nextQuery;
    if (!restoredView.current || allShipmentsViewFromQuery || !hasShipmentViewQuery) return;

    setSearchInput(searchFromQuery);
    setSearch(searchFromQuery);
    setStatus(rebookedFromQuery ? "" : statusFromQuery);
    setRebookedOnly(rebookedFromQuery);
    setAttentionOnly(attentionOnlyFromQuery);
    setBookedDate(bookedDateFromQuery);
    setDateRange({
      from: dateFromQuery || bookedDateFromQuery,
      to: dateToQuery || bookedDateFromQuery
    });
    setBusinessAccountId(individualBookingsFromQuery ? "" : businessAccountFromQuery);
    setIndividualBookings(audience === "admin" ? individualBookingsFromQuery : false);
    setDestinationRegions(
      audience === "admin" ? parseShipmentDestinationRegions(searchParams.get("destinationRegions")) : []
    );
    setOperationsManifestId(audience === "admin" ? operationsManifestFromQuery : "");
    setWeightRange(audience === "admin" ? weightRangeFromQuery : "");
    setPage(pageFromQuery);
    setLimit(limitFromQuery);
    setSort(sortFromQuery);
  }, [
    allShipmentsViewFromQuery,
    audience,
    attentionOnlyFromQuery,
    bookedDateFromQuery,
    businessAccountFromQuery,
    dateFromQuery,
    dateToQuery,
    hasShipmentViewQuery,
    individualBookingsFromQuery,
    limitFromQuery,
    operationsManifestFromQuery,
    pageFromQuery,
    rebookedFromQuery,
    restoringView,
    searchFromQuery,
    searchParams,
    sortFromQuery,
    statusFromQuery,
    weightRangeFromQuery
  ]);

  // Deferred so the fetch's setState lands after the first paint rather than
  // cascading a render, matching the other listing screens.
  useEffect(() => {
    if (restoringView || allShipmentsViewFromQuery) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [allShipmentsViewFromQuery, load, restoringView]);

  // Records where the user is in the list so a detail/invoice visit can return
  // to the exact viewport. The offset is saved continuously (throttled) and is
  // pinned with the shipment id on the link click that leaves the list, which
  // is what covers the Back button, the browser back gesture, and a fallback
  // push to the bare list route alike.
  useEffect(() => {
    const scrollerEl = getShipmentsScroller();
    if (!scrollerEl) return;
    const scroller: HTMLElement = scrollerEl;

    function persist(top: number, overrides?: { id?: string; search?: string }) {
      try {
        const key = shipmentListScrollKey(audience);
        const previous = readShipmentListScrollState(audience);
        const id = overrides?.id ?? previous?.id ?? "";
        const search = overrides?.search ?? previous?.search ?? "";
        if (top <= 0 && !id) {
          window.sessionStorage.removeItem(key);
          return;
        }
        window.sessionStorage.setItem(key, JSON.stringify({ top, id, search }));
      } catch {
        // Storage pressure must never break the list.
      }
    }

    function handleScroll() {
      if (scrollSaveFrame.current) return;
      scrollSaveFrame.current = window.requestAnimationFrame(() => {
        scrollSaveFrame.current = 0;
        persist(scroller.scrollTop, { search: window.location.search });
      });
    }

    scroller.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", handleScroll);
      if (scrollSaveFrame.current) {
        window.cancelAnimationFrame(scrollSaveFrame.current);
        scrollSaveFrame.current = 0;
      }
      // Last offset before the list unmounts (detail open, tab switch). Only
      // a real offset is written: a zero here would mean the shell already
      // reset the scroller, and it must not clobber the click-time save.
      if (scroller.scrollTop > 0) persist(scroller.scrollTop);
    };
  }, [audience]);

  // Replays the saved viewport once the rows for the restored filters have
  // loaded. Runs after the shells' route-change scroll-to-top, so it wins the
  // race by design; a second rAF pass covers late layout shifts from images.
  useEffect(() => {
    if (restoringView || loading || allShipmentsViewFromQuery) return;
    const saved = pendingScrollRestore.current;
    if (!saved || scrollRestoreDone.current) return;
    if (!shipments.length) return;

    scrollRestoreDone.current = true;
    const targetTop: number = saved.top;
    const targetId: string = saved.id;
    let attempts = 0;
    let highlightTimer = 0;

    function apply() {
      attempts += 1;
      const scroller = getShipmentsScroller();
      if (!scroller) return;
      try {
        scroller.scrollTop = targetTop;
      } catch {
        // A detached scroller must not break the table.
      }
      const row = targetId ? rowRefs.current.get(targetId) : undefined;
      if (row && !isShipmentRowVisible(row, scroller)) {
        row.scrollIntoView({ block: "center", behavior: "auto" });
      }
      // One follow-up pass: table fonts/images can shift heights after paint.
      if (attempts < 2) {
        window.requestAnimationFrame(apply);
        return;
      }
      if (targetId && rowRefs.current.has(targetId)) {
        setRestoredRowId(targetId);
        highlightTimer = window.setTimeout(() => setRestoredRowId(null), 3500);
      }
      pendingScrollRestore.current = null;
    }

    const frame = window.requestAnimationFrame(apply);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(highlightTimer);
    };
  }, [allShipmentsViewFromQuery, audience, loading, restoringView, shipments]);

  // Keep the view addressable for refreshes/browser history and keep a
  // tab-scoped fallback for navigation links that return to the bare list
  // route. Only controls are saved; shipment rows are always reloaded.
  useEffect(() => {
    if (restoringView || allShipmentsViewFromQuery) return;

    const savedState: ShipmentViewState = {
      search,
      status: rebookedOnly ? "" : status,
      attentionOnly,
      bookedDate,
      rebookedOnly,
      dateRange: { from: dateRange.from, to: dateRange.to },
      businessAccountId: audience === "admin" && !individualBookings ? businessAccountId : "",
      individualBookings: audience === "admin" && individualBookings,
      destinationRegions: audience === "admin" ? destinationRegions : [],
      operationsManifestId: audience === "admin" ? operationsManifestId : "",
      weightRange: audience === "admin" ? weightRange : "",
      page,
      limit,
      sort
    };
    try {
      window.sessionStorage.setItem(
        `swiftline:shipments:${shipmentViewStorageVersion}:${audience}`,
        JSON.stringify(savedState)
      );
    } catch {
      // Private browsing or a full storage quota should not block the table.
    }

    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (status && !rebookedOnly) params.set("status", status);
    if (attentionOnly) params.set("attention", "1");
    if (bookedDate) {
      params.set("bookedDate", bookedDate);
    } else {
      if (dateRange.from) params.set("dateFrom", dateRange.from);
      if (dateRange.to) params.set("dateTo", dateRange.to);
    }
    if (rebookedOnly) params.set("rebooked", "1");
    if (audience === "admin" && individualBookings) {
      params.set("individualBookings", "1");
    } else if (audience === "admin" && businessAccountId) {
      params.set("businessAccountId", businessAccountId);
    }
    if (audience === "admin" && destinationRegions.length) params.set("destinationRegions", destinationRegions.join(","));
    if (audience === "admin" && operationsManifestId) params.set("operationsManifestId", operationsManifestId);
    if (audience === "admin" && weightRange) params.set("weightRange", weightRange);
    if (page > 1) params.set("page", String(page));
    if (limit !== defaultPageSizeOptions[0]) params.set("limit", String(limit));
    if (sort !== "booked:desc") params.set("sort", sort);

    const nextSearch = params.toString();
    lastWrittenShipmentQuery.current = nextSearch;
    if (window.location.search.slice(1) !== nextSearch) {
      router.replace(
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`,
        { scroll: false }
      );
    }
  }, [allShipmentsViewFromQuery, attentionOnly, audience, bookedDate, businessAccountId, dateRange.from, dateRange.to, destinationRegions, individualBookings, operationsManifestId, weightRange, limit, page, rebookedOnly, restoringView, router, search, sort, status]);

  useEffect(() => {
    if (previousSelectionScope.current === selectionScope) return;
    previousSelectionScope.current = selectionScope;
    const timer = window.setTimeout(() => {
      if (audience === "client") {
        setSelected(new Map());
        setActiveFlow(null);
      }
      setBulkStatusResult(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [audience, selectionScope]);

  // The account list powers the staff filter. All accounts are shown, not just
  // active ones, so a suspended account's historical shipments stay findable.
  useEffect(() => {
    if (audience !== "admin") return;
    let mounted = true;
    listBusinessAccounts()
      .then((data) => { if (mounted) setAccounts(data.accounts); })
      .catch(() => { /* the filter stays empty; the table still loads */ });
    return () => { mounted = false; };
  }, [audience]);

  useEffect(() => {
    if (audience !== "admin") return;
    let mounted = true;
    listShipmentOperationsManifestOptions()
      .then((data) => { if (mounted) setOperationsManifests(data.manifests); })
      .catch(() => { if (mounted) setOperationsManifestOptionsError("Unable to load operations manifests."); })
      .finally(() => { if (mounted) setOperationsManifestOptionsLoaded(true); });
    return () => { mounted = false; };
  }, [audience]);

  // Applies the typed term once typing settles, and returns to page one- the
  // page you were on rarely exists in a narrower result set.
  useEffect(() => {
    if (restoringView) return;
    const timer = window.setTimeout(() => {
      setSearch((current) => {
        if (current === searchInput.trim()) return current;
        setPage(1);
        return searchInput.trim();
      });
    }, 350);

    return () => window.clearTimeout(timer);
  }, [restoringView, searchInput]);

  // Manifest mode includes every shipment row; the other selection flows keep
  // their existing eligibility filter.
  const isRowCheckable = useCallback((shipment: ShipmentListItem) => (
    activeFlow === "manifest"
    || shipment.manifestEligible
    || (audience === "admin" && (
      shipment.combinedManifestEligible
      || isStatusUpdateEligible(shipment)
    ))
  ), [activeFlow, audience]);
  const selectable = useMemo(() => shipments.filter(isRowCheckable), [isRowCheckable, shipments]);
  const selectedList = useMemo(() => [...selected.values()], [selected]);
  const manifestSelection = selectedList;
  const blockedManifestSelection = useMemo(() => selectedList.filter((shipment) => (
    !shipment.manifestEligible
    || (audience === "admin" && !shipment.combinedManifestEligible)
  )), [audience, selectedList]);
  const statusSelection = useMemo(() => selectedList.filter(isStatusUpdateEligible), [selectedList]);
  const manifestTotals = useMemo(() => ({
    pieces: manifestSelection.reduce((sum, shipment) => sum + shipment.pieces, 0),
    weightKg: manifestSelection.reduce((sum, shipment) => sum + shipment.weightKg, 0)
  }), [manifestSelection]);
  // Stats over everything checked let the operator verify totals before opening the dialog.
  const selectionTotals = useMemo(() => ({
    pieces: selectedList.reduce((sum, shipment) => sum + shipment.pieces, 0),
    weightKg: selectedList.reduce((sum, shipment) => sum + shipment.weightKg, 0)
  }), [selectedList]);
  // A manifest covers one business account and branch, so a mixed selection
  // cannot become one document.
  const mixedSelection = selectedList.length > 1 && selectedList.some((shipment) =>
    shipment.businessAccountId !== selectedList[0]?.businessAccountId
    || shipment.branchId !== selectedList[0]?.branchId);
  const combinedBranchMismatch = selectedList.length > 1 && selectedList.some((shipment) =>
    shipment.branchId !== selectedList[0]?.branchId);
  const canCreateCombinedManifest = audience === "admin"
    && (role === "admin" || role === "operations");

  /**
   * The distinct stages the status selection spans.
   *
   * A bulk update records one status across many shipments, which only means
   * something if they are all standing at the same point. Mixing stages would
   * advance some while writing the rest a second, identical timeline row for a
   * scan that never happened twice, so the server refuses the batch whole. The
   * same rule is applied here so the operator is told while they are still
   * choosing, rather than by a toast after the click.
   */
  const selectedStages = useMemo(
    () => [...new Set(statusSelection.map((shipment) => shipment.status))],
    [statusSelection]
  );
  const selectedDestinationCountries = useMemo(
    () => [...new Set(statusSelection.map((shipment) => shipment.destinationCountry.trim()).filter(Boolean))],
    [statusSelection]
  );
  const mixedStatusSelection = selectedStages.length > 1;
  const alreadyAtBulkStatus = selectedStages.length === 1 && selectedStages[0] === bulkStatus;
  const isBulkGatewayStatus = bulkStatus === "DESTINATION_ARRIVED";
  const mixedGatewayDestinations = isBulkGatewayStatus && selectedDestinationCountries.length > 1;
  const bulkIsUkRoute = selectedDestinationCountries.length === 1
    && ["GB", "UK", "UNITED KINGDOM"].includes(selectedDestinationCountries[0]?.toUpperCase() ?? "");
  const bulkGatewayInvalid = isBulkGatewayStatus
    && !isValidGatewayIata(bulkIsUkRoute ? "LHR" : bulkStatusGatewayCode);
  const bulkStatusBlocked = mixedStatusSelection
    || alreadyAtBulkStatus
    || mixedGatewayDestinations
    || bulkGatewayInvalid;

  const allSelected = selectable.length > 0 && selectable.every((shipment) => selected.has(shipment.id));

  // Selects/deselects every row on the current page, leaving selections on
  // other pages untouched.
  function toggleAll() {
    setSelected((current) => {
      const next = new Map(current);
      if (allSelected) {
        for (const shipment of selectable) next.delete(shipment.id);
      } else {
        for (const shipment of selectable) next.set(shipment.id, shipment);
      }
      return next;
    });
  }

  function toggleOne(shipment: ShipmentListItem) {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(shipment.id)) next.delete(shipment.id);
      else next.set(shipment.id, shipment);
      return next;
    });
  }

  async function handleCreate(values: ManifestDialogValues) {
    const actionBlocked = blockedManifestSelection.length > 0
      || (manifestDialogMode === "COMBINED" ? combinedBranchMismatch : mixedSelection);
    if (actionBlocked) {
      toast.error("Remove the blocked shipments or fix the account and branch selection before creating a manifest.");
      return;
    }
    const shipmentDraftIds = selectedList.map((shipment) => shipment.id);
    if (!shipmentDraftIds.length) {
      toast.error(`Select at least one shipment eligible for a ${manifestDialogMode === "COMBINED" ? "combined " : "account-specific "}manifest.`);
      return;
    }
    setCreating(true);
    try {
      const input = { shipmentDraftIds, ...values };
      const result = manifestDialogMode === "COMBINED"
        ? await createCombinedShipmentManifest(input)
        : await createBulkShipmentManifest(input, audience);
      const manifestLabel = result.manifest.manifestName
        ? `${result.manifest.manifestName} (${result.manifest.manifestNumber})`
        : `Manifest ${result.manifest.manifestNumber}`;
      toast.success(`${manifestLabel} generated with ${shipmentDraftIds.length} `
        + `${shipmentDraftIds.length === 1 ? "shipment" : "shipments"}.`);
      setLastManifestNumber(result.manifest.manifestNumber);
      setDialogOpen(false);
      setSelected(new Map());
      setActiveFlow(null);
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Manifest could not be generated.");
    } finally {
      setCreating(false);
    }
  }

  async function handleBulkStatusUpdate() {
    const shipmentDraftIds = statusSelection.map((shipment) => shipment.id);
    if (!shipmentDraftIds.length || bulkStatusBlocked) return;

    setBulkStatusBusy(true);
    setError("");
    try {
      const result = await bulkUpdateDpdShipmentOperationalStatus({
        shipmentDraftIds,
        expectedStatuses: statusSelection.map((shipment) => ({
          shipmentDraftId: shipment.id,
          status: shipment.status
        })),
        status: bulkStatus,
        note: bulkStatusNote,
        location: bulkStatusLocation,
        gatewayCode: isBulkGatewayStatus
          ? (bulkIsUkRoute ? "LHR" : bulkStatusGatewayCode)
          : undefined,
        eventAt: dateTimeLocalToIso(bulkStatusAt)
      });
      setBulkStatusResult(result);
      if (result.updated?.length) {
        const updatedByDraft = new Map(result.updated.map((item) => [item.shipmentDraftId, item]));
        setShipments((current) => current.map((shipment) => {
          const updated = updatedByDraft.get(shipment.id);
          return updated
            ? {
              ...shipment,
              status: updated.status,
              statusLabel: updated.statusLabel,
              lastScan: updated.lastScan
            }
            : shipment;
        }));
      }
      toast.success(result.message);
      setActiveFlow(null);
      setBulkStatusNote("");
      setBulkStatusLocation("");
      setBulkStatusGatewayCode("");
      setBulkStatusAt("");
      setSelected(new Map());
      // The API already returned the exact changed rows, so the operator can
      // continue immediately. Reconcile filters, pagination and estimates in
      // the background without putting the whole table back into loading.
      void load({ background: true });
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "The bulk status update could not be completed.");
    } finally {
      setBulkStatusBusy(false);
    }
  }

  async function handleRebook(shipmentId: string) {
    if (rebookingId) return;
    rememberScrollPosition(shipmentId);
    setRebookingId(shipmentId);
    try {
      const result = await rebookShipmentDraft(shipmentId);
      toast.success("Shipment cloned for rebooking. Complete the booking.");
      router.push(`/dashboard/dpd-labels/${result.shipmentDraft._id}`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Rebooking failed. Please try again.");
    } finally {
      setRebookingId(null);
    }
  }

  async function handleOpenShipmentLabel(shipmentId: string, labelType: "SWIFTLINE" | "DPD") {
    if (openingShipmentLabelId) return;
    const openedWindow = window.open("about:blank", "_blank");
    if (!openedWindow) {
      toast.error("Allow pop-ups to open the shipment label.");
      return;
    }
    openedWindow.opener = null;
    setOpeningShipmentLabelId(shipmentId);

    try {
      const { shipment } = await getAdminShipmentDetails(shipmentId);
      const label = shipment.labels.find((item) => (
        item.labelType === labelType && (labelType !== "DPD" || item.format === "HTML")
      ));
      if (!label) {
        throw new Error(labelType === "SWIFTLINE"
          ? "The Swiftline internal label is not available for this shipment."
          : "The DPD label is no longer available for this shipment.");
      }
      const access = await getDpdLabelAccessUrl(shipment.dpdShipment.id, label.id, "inline");
      openedWindow.location.href = access.url;
    } catch (caught) {
      openedWindow.close();
      toast.error(caught instanceof Error ? caught.message : "The shipment label could not be opened.");
    } finally {
      setOpeningShipmentLabelId(null);
    }
  }

  async function handleOpenCancellationDialog(shipment: ShipmentListItem) {
    if (openingCancellationId || cancellationBusy) return;
    setOpeningCancellationId(shipment.id);
    setCancellationError("");
    try {
      const { preview } = await getAdminShipmentCancellationPreview(shipment.id);
      setPendingCancellation({ shipment, preview });
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "Cancellation eligibility could not be checked.");
    } finally {
      setOpeningCancellationId(null);
    }
  }

  async function handleDirectCancellation(input: {
    reason: string;
    feeBaseMinor: number;
    feeReason: string;
    carrierConfirmed: true;
    settlementConfirmed: true;
    carrierReference: string;
    refundPayout?: { method: "CASH" | "UPI" | "BANK_TRANSFER" | "CARD" | "CHEQUE"; reference?: string; note?: string };
  }) {
    if (!pendingCancellation) return;
    setCancellationBusy(true);
    setCancellationError("");
    try {
      const result = await cancelAdminShipmentDirectly(pendingCancellation.shipment.id, input);
      if (result.completed) {
        toast.success(result.message);
      } else {
        toast.info(`${result.message} The shipment remains pending in Cancellations until the refund is confirmed.`);
      }
      setPendingCancellation(null);
      await load();
    } catch (caught) {
      setCancellationError(caught instanceof Error ? caught.message : "Shipment cancellation could not be completed.");
    } finally {
      setCancellationBusy(false);
    }
  }

  function handleShipmentAction(shipment: ShipmentListItem, action: ShipmentRowAction) {
    switch (action) {
      case "view":
        rememberScrollPosition(shipment.id);
        router.push(shipmentDetailsHref(audience, shipment.id));
        return;
      case "invoice":
        rememberScrollPosition(shipment.id);
        router.push(shipmentInvoicePageUrl(shipment.id, audience));
        return;
      case "rebook":
        void handleRebook(shipment.id);
        return;
      case "dpd-label":
        void handleOpenShipmentLabel(shipment.id, "DPD");
        return;
      case "swiftline-label":
        void handleOpenShipmentLabel(shipment.id, "SWIFTLINE");
        return;
      case "delete":
        setPendingDelete(shipment);
        return;
      case "cancel":
        void handleOpenCancellationDialog(shipment);
        return;
    }
  }

  async function handleDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const result = await deleteBookedShipment(pendingDelete.id);
      toast.success(result.message || "Shipment deleted.");
      // Dropped from the selection too: a deleted row must not travel into a
      // manifest or a bulk status update on the next click.
      setSelected((current) => {
        if (!current.has(pendingDelete.id)) return current;
        const next = new Map(current);
        next.delete(pendingDelete.id);
        return next;
      });
      setPendingDelete(null);
      await load();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "The shipment could not be deleted.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="mx-auto max-w-8xl ">
      <section className="mb-5 rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-slate-200 px-5 py-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-[#0D1282]">Shipments

              {attentionOnly ? (
              <span className="ml-4 inline-flex items-center gap-2 rounded-full bg-amber-50 px-2.5 py-1 text-sm font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
                Exceptions only
                <button
                  type="button"
                  aria-label="Clear exception filter"
                  onClick={() => {
                    setAttentionOnly(false);
                    setPage(1);
                  }}
                  className="rounded-full p-0.5 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700"
                >
                  <FiX aria-hidden="true" className="h-3 w-3" />
                </button>
              </span>
            ) : null}
              {status === "ON_HOLD" ? (
              <span className="ml-4 inline-flex items-center gap-2 rounded-full bg-rose-50 px-2.5 py-1 text-sm font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">
                On hold only
                <button
                  type="button"
                  aria-label="Clear hold filter"
                  onClick={() => {
                    setStatus("");
                    setPage(1);
                  }}
                  className="rounded-full p-0.5 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700"
                >
                  <FiX aria-hidden="true" className="h-3 w-3" />
                </button>
              </span>
            ) : null}
            </h1>

            <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
              {status === "ON_HOLD"
                ? "Showing shipments currently on hold. Open one to see the reason and release history."
                : attentionOnly
                ? "Showing shipments with an active exception or unresolved booking outcome."
                : audience === "client"
                ? "Your booked shipments. Select one or more to generate a manifest."
                : "All booked shipments across business accounts. Select one or more to update their status at once."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={manifestsHref(audience)}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-[#0D1282] transition hover:border-[#0D1282]/40 hover:bg-[#0D1282]/5"
            >
              <FiArchive aria-hidden="true" className="h-4 w-4" />
              View Manifests
            </Link>
            <Link
              href={createShipmentHref}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0D1282] px-4 text-sm font-semibold text-white transition hover:bg-[#0D1282]/90"
            >
              <FiPlus aria-hidden="true" className="h-4 w-4" />
              Create New Shipment
            </Link>
          </div>
        </div>

        <div className="px-5 py-4 sm:px-6">
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="grid gap-x-3 gap-y-4 md:grid-cols-2 xl:grid-cols-12">
              {/* Search */}
              <label className={`block min-w-0 md:col-span-2 ${audience === "admin" ? "xl:col-span-4" : "xl:col-span-5"}`}>
                <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                  Search
                </span>

                <div className="relative">
                  <FiSearch
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  />

                  <input
                    type="text"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    maxLength={80}
                    placeholder="Search AWB, consignor, consignee, destination, or reference"
                    className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-10 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-400 focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
                  />

                  {searchInput ? (
                    <button
                      type="button"
                      onClick={() => setSearchInput("")}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                    >
                      <FiX aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              </label>

              {/* Business account */}
              {audience === "admin" ? (
                <div className="min-w-0 md:col-span-2 xl:col-span-4">
                  <BusinessAccountFilter
                    accounts={accounts}
                    value={individualBookings ? INDIVIDUAL_BOOKINGS_FILTER_VALUE : businessAccountId}
                    onSelect={(value) => {
                      if (value === INDIVIDUAL_BOOKINGS_FILTER_VALUE) {
                        setBusinessAccountId("");
                        setIndividualBookings(true);
                      } else {
                        setIndividualBookings(false);
                        setBusinessAccountId(value);
                      }
                      setPage(1);
                    }}
                  />
                </div>
              ) : null}

              {/* Status */}
              <label className={`block min-w-0 ${audience === "admin" ? "xl:col-span-2" : "md:col-span-1 xl:col-span-2"}`}>
                <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                  Status
                </span>

                <div className="relative">
                  <select
                    value={rebookedOnly ? REBOOKED_FILTER_VALUE : status}
                    onChange={(event) => {
                      const value = event.target.value;
                      const isRebooked = value === REBOOKED_FILTER_VALUE;
                      setRebookedOnly(isRebooked);
                      setStatus(isRebooked ? "" : value);
                      setPage(1);
                    }}
                    className="h-11 w-full appearance-none rounded-lg border border-slate-300 bg-white px-3 pr-10 text-sm font-medium text-slate-900 outline-none transition hover:border-slate-400 focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
                  >
                    <option value="">All Status</option>
                    {shipmentStatusOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                    {audience === "admin" ? (
                      <option value={REBOOKED_FILTER_VALUE}>Rebooked</option>
                    ) : null}
                  </select>

                  <FiArrowDown
                    aria-hidden="true"
                    className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400/70"
                  />
                </div>
              </label>

              {audience === "client" ? (
                <label className="block min-w-0 md:col-span-1 xl:col-span-5">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-600">Date range</span>
                  <div className="min-w-0 [&_*]:rounded-lg">
                    <DateRangeFilter
                      fluid
                      value={dateRange}
                      onChange={(value) => {
                        setBookedDate("");
                        setDateRange(value);
                        setPage(1);
                      }}
                    />
                  </div>
                </label>
              ) : null}

              {audience === "admin" ? (
                <label className="block min-w-0 xl:col-span-2">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-600">Operations manifest</span>
                  <div className="relative">
                    <select
                      value={operationsManifestId}
                      onChange={(event) => {
                        setOperationsManifestId(event.target.value);
                        setPage(1);
                      }}
                      className="h-11 w-full appearance-none rounded-lg border border-slate-300 bg-white px-3 pr-10 text-sm font-medium text-slate-900 outline-none transition hover:border-slate-400 focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
                    >
                      <option value="">All manifests</option>
                      {operationsManifestId && !operationsManifests.some((manifest) => manifest.id === operationsManifestId) ? (
                        <option value={operationsManifestId}>
                          {operationsManifestOptionsLoaded ? "Selected manifest unavailable" : "Loading selected manifest..."}
                        </option>
                      ) : null}
                      {!operationsManifestOptionsLoaded && !operationsManifestId ? <option disabled>Loading manifests...</option> : null}
                      {operationsManifests.map((manifest) => (
                        <option key={manifest.id} value={manifest.id}>
                          {manifest.manifestNumber}{manifest.status === "CANCELLED" ? " (Cancelled)" : ""}
                        </option>
                      ))}
                    </select>
                    <FiArrowDown aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400/70" />
                  </div>
                  {operationsManifestOptionsError ? <span className="mt-1 block text-xs text-red-700">{operationsManifestOptionsError}</span> : null}
                </label>
              ) : null}
            </div>

            <div className={`mt-3 flex flex-col gap-3 xl:flex-row xl:items-end ${audience === "client" ? "xl:justify-end" : "xl:justify-between"}`}>
              {audience !== "client" ? (
                <div className="min-w-0 w-full xl:max-w-[420px]">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-600">Date range</span>
                  <div className="min-w-0 [&_*]:rounded-lg">
                    <DateRangeFilter
                      fluid
                      value={dateRange}
                      onChange={(value) => {
                        setBookedDate("");
                        setDateRange(value);
                        setPage(1);
                      }}
                    />
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 xl:justify-end">
              {selectedList.length ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
                    {selectedList.length} {selectedList.length === 1 ? "shipment" : "shipments"} selected
                    {" · "}{selectionTotals.pieces} pcs · {selectionTotals.weightKg.toFixed(2)} kg
                  </span>
                  {audience === "admin" ? (
                    <button
                      type="button"
                      onClick={() => setSelected(new Map())}
                      className="text-xs font-semibold text-[#0D1282] hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D1282]"
                    >
                      Clear selection
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setActiveFlow((current) =>
                    current === "manifest" ? null : "manifest",
                  )
                }
                className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition ${
                  activeFlow === "manifest"
                    ? "border-[#0D1282] bg-[#0D1282] text-white"
                    : "border-slate-300 bg-white text-[#0D1282] hover:border-[#0D1282]/30 hover:bg-[#0D1282]/5"
                }`}
              >
                <FiArchive aria-hidden="true" className="h-3.5 w-3.5" />
                Create Manifest
              </button>

              {audience === "admin" ? (
                <button
                  type="button"
                  onClick={() =>
                    setActiveFlow((current) =>
                      current === "status" ? null : "status",
                    )
                  }
                  className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition ${
                    activeFlow === "status"
                      ? "border-[#0D1282] bg-[#0D1282] text-white"
                      : "border-slate-300 bg-white text-[#0D1282] hover:border-[#0D1282]/30 hover:bg-[#0D1282]/5"
                  }`}
                >
                  <FiArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                  Update Status
                </button>
              ) : null}
              </div>
            </div>
          </div>
          </div>
        </div>
      </section>

      {error ? (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
          {error}
        </div>
      ) : null}

      {lastManifestNumber ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
          <p className="text-sm font-semibold text-emerald-800">
            Manifest {lastManifestNumber} was generated successfully.
          </p>
          <Link
            href={manifestsHref(audience)}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800"
          >
            <FiArchive aria-hidden="true" className="h-4 w-4" />
            View All Manifests
          </Link>
        </div>
      ) : null}

      {bulkStatusResult ? (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold text-emerald-800">{bulkStatusResult.message}</p>
            <button
              type="button"
              onClick={() => setBulkStatusResult(null)}
              className="h-8 rounded-lg border border-emerald-300 bg-white px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              Dismiss
            </button>
          </div>
          {bulkStatusResult.skipped.length ? (
            <div className="mt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">
                Skipped - resolve these before updating again
              </p>
              <ul className="mt-1 max-h-44 space-y-1 overflow-y-auto text-sm text-slate-700">
                {bulkStatusResult.skipped.map((skip) => (
                  <li key={skip.shipmentDraftId} className="flex flex-wrap gap-x-2">
                    <span className="font-semibold text-slate-900">
                      {skip.swiftlineTrackingNumber || skip.shipmentDraftId}
                    </span>
                    <span className="text-slate-600">{skip.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {activeFlow === "manifest" ? (
        <div className="mb-5 flex flex-col gap-4 rounded-2xl border border-[#0D1282]/20 bg-white px-5 py-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          {selectedList.length ? (
            <>
              <div>
                <p className="text-sm font-semibold text-[#0D1282]">
                  {selectedList.length} {selectedList.length === 1 ? "shipment" : "shipments"} selected
                  {" · "}{selectionTotals.pieces} pcs · {selectionTotals.weightKg.toFixed(2)} kg
                </p>
                {blockedManifestSelection.length ? (
                  <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                    <p className="text-xs font-semibold text-amber-900">
                      Remove these selected shipments before creating the manifest:
                    </p>
                    <ul className="mt-1 max-h-28 space-y-1 overflow-y-auto">
                      {blockedManifestSelection.map((shipment) => {
                        const shipmentNumber = shipment.swiftlineTrackingNumber || shipment.id;
                        const reason = audience === "client" && hasRelevantManifestMembership(shipment, audience)
                          ? "Already in a client manifest"
                          : "Booking details are unavailable";
                        return (
                          <li key={shipment.id} className="flex flex-wrap items-center gap-x-2 text-xs text-amber-900">
                            <span className="font-semibold">{shipmentNumber}</span>
                            <span>{reason}</span>
                            <button
                              type="button"
                              onClick={() => toggleOne(shipment)}
                              aria-label={`Remove shipment ${shipmentNumber} from selection`}
                              className="font-semibold text-[#0D1282] underline underline-offset-2"
                            >
                              Remove
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
                {mixedSelection ? (
                  <p className="mt-1 text-xs font-semibold text-amber-700">
                    A standard manifest covers one business account and branch. Use the combined manifest option for multiple accounts.
                  </p>
                ) : null}
                {combinedBranchMismatch ? (
                  <p className="mt-1 text-xs font-semibold text-amber-700">
                    A combined manifest can include shipments from one branch only. Narrow the selection to continue.
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelected(new Map())}
                  className="h-9 rounded-4xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-slate-500"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManifestDialogMode("ACCOUNT");
                    setDialogOpen(true);
                  }}
                  disabled={!selectedList.length || blockedManifestSelection.length > 0 || mixedSelection}
                  title={blockedManifestSelection.length
                    ? "Remove selected shipments without usable booking details or already in a client manifest"
                    : mixedSelection ? "An account manifest must use one business account and branch" : undefined}
                  className="h-9 rounded-4xl bg-[#0D1282] px-4 text-sm font-semibold text-white hover:bg-[#0D1282]/90 disabled:cursor-not-allowed disabled:bg-slate-400"
                >
                  Create Manifest
                </button>
                {canCreateCombinedManifest ? (
                  <button
                    type="button"
                    onClick={() => {
                      setManifestDialogMode("COMBINED");
                      setDialogOpen(true);
                    }}
                    disabled={!selectedList.length || blockedManifestSelection.length > 0 || combinedBranchMismatch}
                    title={blockedManifestSelection.length
                      ? "Remove selected shipments without usable booking details"
                      : combinedBranchMismatch ? "Combined manifests can include shipments from one branch only" : undefined}
                    className="h-9 rounded-4xl border border-[#0D1282] bg-white px-4 text-sm font-semibold text-[#0D1282] hover:bg-[#0D1282]/5 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-400"
                  >
                    Create Combined Manifest
                  </button>
                ) : null}
              </div>
            </>
          ) : (
            <p className="text-sm font-semibold text-[#0D1282]">
              Select shipments below using the checkboxes, then create a manifest.
            </p>
          )}
        </div>
      ) : null}

      {activeFlow === "status" ? (
  <div className="mb-5 overflow-hidden rounded-2xl border border-[#0D1282]/20 bg-white shadow-sm">
    {statusSelection.length ? (
      <>
        <div className="flex flex-col gap-2 border-b border-slate-200 bg-[#0D1282]/5 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#0D1282]">
              Update {statusSelection.length}{" "}
              {statusSelection.length === 1 ? "shipment" : "shipments"} to a new status.
            </p>

            {selectedList.length > statusSelection.length ? (
              <p className="mt-1 text-xs font-medium leading-5 text-slate-600">
                {selectedList.length - statusSelection.length} selected{" "}
                {selectedList.length - statusSelection.length === 1
                  ? "shipment is"
                  : "shipments are"}{" "}
                not eligible (not booked, on hold or cancelled) and will be skipped.
              </p>
            ) : null}
            {mixedStatusSelection ? (
              <p className="mt-1 text-xs font-semibold leading-5 text-amber-700">
                A bulk update covers shipments that are all at the same stage. This
                selection mixes {selectedStages.map(formatStageLabel).sort().join(", ")}.
                Narrow it to shipments that share one current status and update each
                group separately.
              </p>
            ) : null}

            {alreadyAtBulkStatus ? (
              <p className="mt-1 text-xs font-semibold leading-5 text-amber-700">
                Every selected shipment is already at {formatStageLabel(bulkStatus)}.
                Choose the stage they should move to next.
              </p>
            ) : null}

            {mixedGatewayDestinations ? (
              <p className="mt-1 text-xs font-semibold leading-5 text-amber-700">
                Destination arrival can assign one gateway only to shipments for one destination country.
                Split {[...selectedDestinationCountries].sort().join(", ")} into separate updates.
              </p>
            ) : null}

            {isBulkGatewayStatus && !mixedGatewayDestinations ? (
              <p className="mt-1 text-xs font-medium leading-5 text-slate-600">
                One IATA will apply to every selected shipment. Include only shipments that arrived through the same gateway.
              </p>
            ) : null}

          </div>

          <span className="w-fit shrink-0 rounded-full border border-[#0D1282]/15 bg-white px-3 py-1.5 text-xs font-semibold text-[#0D1282]">
            {statusSelection.length} selected
          </span>
        </div>

        <div className={`grid gap-4 px-5 py-5 lg:grid-cols-2 xl:items-start ${
          isBulkGatewayStatus
            ? "xl:grid-cols-[minmax(180px,1fr)_minmax(210px,1.1fr)_minmax(170px,0.9fr)_150px_minmax(190px,1fr)_auto]"
            : "xl:grid-cols-[minmax(190px,1fr)_minmax(220px,1.1fr)_minmax(190px,1fr)_minmax(210px,1fr)_auto]"
        }`}>
          <label className="block min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              New Status
            </span>

            <div className="relative mt-2">
              <select
                value={bulkStatus}
                onChange={(event) => {
                  setBulkStatus(event.target.value as ShipmentOperationalStatus);
                  setBulkStatusGatewayCode("");
                }}
                className="h-11 w-full appearance-none rounded-xl border border-slate-300 bg-white px-3 pr-10 text-sm font-medium text-slate-900 outline-none transition focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
              >
                {shipmentOperationalStatusOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>

              <FiArrowDown
                aria-hidden="true"
                className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              />
            </div>
          </label>

          {isBulkGatewayStatus ? (
            <GatewayIataInput
              value={bulkStatusGatewayCode}
              onChange={setBulkStatusGatewayCode}
              ukRoute={bulkIsUkRoute}
            />
          ) : null}

          <label className="block min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Note{" "}
              <span className="font-normal normal-case text-slate-400">
                (optional)
              </span>
            </span>

            <input
              value={bulkStatusNote}
              onChange={(event) => setBulkStatusNote(event.target.value)}
              placeholder="Shared note for these shipments"
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
            />
          </label>

          <label className="block min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Location{" "}
              <span className="font-normal normal-case text-slate-400">
                (optional)
              </span>
            </span>

            <input
              value={bulkStatusLocation}
              onChange={(event) => setBulkStatusLocation(event.target.value)}
              maxLength={120}
              placeholder="Delhi Hub"
              title="Where this scan happened. Shown to the customer as the shipment's current location."
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
            />
          </label>

          <label className="block min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Status Date{" "}
              <span className="font-normal normal-case text-slate-400">
                (optional)
              </span>
            </span>

            <input
              type="datetime-local"
              value={bulkStatusAt}
              onChange={(event) => setBulkStatusAt(event.target.value)}
              max={currentDateTimeLocal()}
              title="When these scans actually happened. Leave empty to record them as happening now."
              className="mt-2 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none transition focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/10"
            />
            <span className="mt-1 block text-xs font-medium leading-4 text-slate-500">
              Shown on the timeline instead of the moment you press Update.
            </span>
          </label>

          <div className="flex gap-2 lg:col-span-2 xl:col-span-1 xl:mt-6">
            <button
              type="button"
              onClick={handleBulkStatusUpdate}
              disabled={bulkStatusBusy || bulkStatusBlocked}
              className="h-11 flex-1 whitespace-nowrap rounded-xl bg-[#0D1282] px-5 text-sm font-semibold text-white transition hover:bg-[#0D1282]/90 disabled:cursor-not-allowed disabled:bg-slate-400 xl:flex-none"
            >
              {bulkStatusBusy ? "Updating..." : "Update Status"}
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveFlow(null);
                setBulkStatusNote("");
                setBulkStatusLocation("");
                setBulkStatusGatewayCode("");
                setBulkStatusAt("");
              }}
              className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-5 text-sm font-semibold text-slate-700 transition hover:border-slate-400 hover:bg-slate-50 xl:flex-none"
            >
              Cancel
            </button>
          </div>
        </div>
      </>
    ) : (
      <div className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-[#0D1282]">
            Select shipments to update
          </p>
          <p className="mt-1 text-xs font-medium text-slate-500">
            Select shipments below using the checkboxes, then update their
            status at once.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setActiveFlow(null);
            setBulkStatusNote("");
            setBulkStatusLocation("");
            setBulkStatusGatewayCode("");
            setBulkStatusAt("");
          }}
          className="h-10 shrink-0 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:border-slate-400 hover:bg-slate-50"
        >
          Cancel
        </button>
      </div>
    )}
  </div>
) : null}

      {/* Export carries the same filters as the table, built from one helper so
          a downloaded file can never disagree with what is on screen. */}
      <div className="mb-3 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        {audience === "admin" ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
         

            {shipmentDestinationRegionOptions.map((option) => {
              const checked = destinationRegions.includes(option.code);

              return (
                <label
                  key={option.code}
                  className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border px-3 text-xs font-semibold transition ${
                    checked
                      ? "border-[#0D1282]/25 bg-[#0D1282]/6 text-[#0D1282]"
                      : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      setDestinationRegions((current) =>
                        event.target.checked
                          ? [...current, option.code]
                          : current.filter((value) => value !== option.code),
                      );
                      setPage(1);
                    }}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/20"
                  />
                  {option.label}
                </label>
              );
            })}

            <div role="group" aria-label="Shipment weight" className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 p-1">
              {([
                { value: "lt10", label: "< 10 kg", accessibleLabel: "Less than 10 kg" },
                { value: "gt10", label: "> 10 kg", accessibleLabel: "Greater than 10 kg" }
              ] as const).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-label={option.accessibleLabel}
                  aria-pressed={weightRange === option.value}
                  onClick={() => {
                    setWeightRange((current) => current === option.value ? "" : option.value);
                    setPage(1);
                  }}
                  className={`h-7 whitespace-nowrap rounded-md px-2.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D1282] ${weightRange === option.value
                    ? "bg-[#0D1282] text-white shadow-sm"
                    : "text-slate-600 hover:bg-white hover:text-[#0D1282]"}`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {destinationRegions.length ? (
              <button
                type="button"
                onClick={() => {
                  setDestinationRegions([]);
                  setPage(1);
                }}
                className="h-9 px-1 text-xs font-semibold text-[#0D1282] transition hover:text-[#090d62]"
              >
                Clear
              </button>
            ) : null}
          </div>
        ) : (
          <div />
        )}

        <div className="flex justify-end">
          <TableToolbar
          exportPath={shipmentListPath(audience)}
          compactExportButtons={audience === "admin"}
          exportParams={shipmentListParams({
            status,
            search,
            dateRange: bookedDate ? emptyDateRange : dateRange,
            bookedDate,
            rebooked: rebookedOnly,
            businessAccountId: individualBookings ? "" : businessAccountId,
            individualBookings: audience === "admin" ? individualBookings : false,
            destinationRegions: audience === "admin" ? destinationRegions : [],
            operationsManifestId: audience === "admin" ? operationsManifestId : "",
            weightRange: audience === "admin" ? weightRange || undefined : undefined,
            sort,
            attention: attentionOnly
          })}
          exportName="shipments"
          rowCount={pagination.total}
          columns={columnOptions}
          hiddenColumns={hiddenColumns}
          onHiddenColumnsChange={setHiddenColumns}
          pageSize={limit}
          onPageSizeChange={(next) => {
            setLimit(next);
            // A bigger page starts at the top: page four of the old size is
            // somewhere in the middle of the new one.
            setPage(1);
          }}
        />
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-100 text-[11px] uppercase text-slate-500">
              <tr>
                <th className="w-10 px-4 py-3">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    disabled={!selectable.length}
                    aria-label="Select all shipments on this page"
                    className="h-4 w-4 accent-[#0D1282]"
                  />
                </th>
                <th className="px-4 py-3">AWB / Shipment No.</th>
                {shows("consignee") ? <th className="px-4 py-3">Consignee</th> : null}
                {audience === "admin" && shows("parcels") ? <th className="px-4 py-3">Parcels</th> : null}
                {shows("route") ? <th className="px-4 py-3">Route</th> : null}
                {shows("amount") ? <th className="px-4 py-3">{amountColumnLabel}</th> : null}
                {shows("status") ? <th className="px-4 py-3">Status</th> : null}
                {/* The only sortable column on show. Consignee, Parcels, Route,
                    Amount and Status cannot be ordered by the server- see
                    shipmentSortableColumns for why- so they stay plain
                    headings rather than arrows that reorder one page. */}
                {shows("eta") ? <th className="px-4 py-3">Estimated Delivery</th> : null}
                {shows("created") ? (
                  <SortableHeader
                    label="Created"
                    sortKey="booked"
                    active={sortKey === "booked"}
                    direction={sortDirection === "asc" ? "asc" : "desc"}
                    onSort={applySort}
                  />
                ) : null}
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shipments.map((shipment) => {
                const relevantManifestMembership = hasRelevantManifestMembership(shipment, audience);
                const showManifestHighlight = activeFlow === "manifest" && relevantManifestMembership;
                return (
                <tr
                  key={shipment.id}
                  ref={(node) => {
                    if (node) rowRefs.current.set(shipment.id, node);
                    else rowRefs.current.delete(shipment.id);
                  }}
                  className={`border-b border-slate-100 transition last:border-b-0 ${shipment.status === "SHIPMENT_CANCELLED"
                    ? "bg-red-100 hover:bg-red-200/70"
                    : restoredRowId === shipment.id
                      ? "bg-[#0D1282]/5 hover:bg-slate-50/70"
                      : "hover:bg-slate-50/70"}`}
                >
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={selected.has(shipment.id)}
                      onChange={() => toggleOne(shipment)}
                      disabled={!isRowCheckable(shipment)}
                      aria-label={`Select shipment ${shipment.swiftlineTrackingNumber || shipment.id}`}
                      title={showManifestHighlight
                        ? "This shipment is already in a client manifest and cannot be added again"
                        : undefined}
                      className={`h-4 w-4 rounded-sm ${showManifestHighlight
                        ? "accent-red-600 ring-2 ring-red-400 ring-offset-1 disabled:opacity-100"
                          : "accent-[#0D1282]"}`}
                    />
                  </td>
                  <td className="w-56 max-w-56 px-4 py-3 align-middle">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-950">
                        {shipment.swiftlineTrackingNumber || "AWB Pending"}
                      </p>
                      <div
                        className="mt-1 flex min-w-0 items-center gap-1.5 text-xs"
                        aria-label={`Account ${visibleAccountName(shipment) || "not available"}`}
                      >
                        <span className="shrink-0 text-slate-400">Account</span>
                        <span
                          className="max-w-[14ch] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium text-slate-700"
                          title={visibleAccountName(shipment) || "Account not available"}
                        >
                          {truncateBusinessAccountName(visibleAccountName(shipment))}
                        </span>
                      </div>
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span>
                          {shipment.shipmentInvoice?.invoiceNumber
                            ? `Tax Invoice: ${shipment.shipmentInvoice.invoiceNumber}`
                            : "Tax Invoice Pending"}
                        </span>
                        {/* Customs route, so CSB-V shipments are identifiable at a glance. */}
                        <span className="rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 font-semibold text-slate-600">
                          {formatCsbType(shipment.csbType)}
                        </span>
                      </p>
                    </div>
                  </td>
                  {shows("consignee") ? (
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">{shipment.consignee || "Not set"}</p>
                      <p className="mt-1 text-xs text-slate-500">{shipment.destination || "Not set"}</p>
                    </td>
                  ) : null}
                  {audience === "admin" && shows("parcels") ? (
                    <td className="px-4 py-3">
                      <ParcelManifestCell shipment={shipment} />
                    </td>
                  ) : null}
                  {shows("route") ? (
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">{shipment.route}</p>
                      <p className="mt-1 text-xs text-slate-500">{shipment.branch.name || shipment.branch.code}</p>
                    </td>
                  ) : null}
                  {shows("amount") ? (
                    <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-950">
                      {formatMoney(shipment)}
                      {audience === "admin" ? (
                        <p className="mt-0.5 text-xs font-medium text-slate-500">
                          {formatTotalWeight(shipment.weightKg)} total
                        </p>
                      ) : null}
                      {shipment.shipmentInvoice?.paymentStatus ? (
                        <p className={`mt-0.5 text-xs font-semibold ${
                          shipment.shipmentInvoice.paymentStatus === "PAID" ? "text-emerald-700" : "text-red-700"
                        }`}>
                          {formatShipmentPaymentStatus(shipment.shipmentInvoice.paymentStatus)}
                        </p>
                      ) : null}
                    </td>
                  ) : null}
                  {shows("status") ? (
                  <td className="px-4 py-3">
                    <span className="block w-fit py-1 text-xs font-semibold text-slate-700">
                      {shipment.statusLabel}
                    </span>
                    {audience === "admin" && shipment.dpdLabelStatus ? (
                      <DpdLabelAvailability status={shipment.dpdLabelStatus} />
                    ) : null}
                    {/* A booking that reached the carrier but has not completed is
                        shown here rather than being hidden from this table. */}
                    {shipment.bookingStatus !== "LABEL_RECEIVED" ? (
                      <p className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                        {shipment.bookingStatusLabel}
                      </p>
                    ) : null}
                  </td>
                  ) : null}
                  {shows("eta") ? (
                    <td className="whitespace-nowrap px-4 py-3">
                      {shipment.deliveryEstimate ? (
                        <>
                          <p className="text-slate-800">
                            {formatDashboardDate(
                              shipment.deliveryEstimate.deliveredAt
                              ?? shipment.deliveryEstimate.estimatedDeliveryAt
                            )}
                          </p>
                          {shipment.status !== "SHIPMENT_CANCELLED" ? (
                            <div className="mt-1">
                              <ScheduleChip estimate={shipment.deliveryEstimate} />
                            </div>
                          ) : null}
                        </>
                      ) : (
                        // No route configured for this lane, so no date is
                        // claimed rather than one being invented.
                        <span className="text-slate-400">Not available</span>
                      )}
                    </td>
                  ) : null}
                  {shows("created") ? (
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                      <p>{formatDashboardDateTime(shipment.createdAt)}</p>
                      {audience === "admin" && shipment.rebookedFromDraftId ? (
                        <span className="mt-1 inline-flex rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-700">
                          Rebooked
                        </span>
                      ) : null}
                    </td>
                  ) : null}
                  <td className="px-4 py-3">
                    {audience === "admin" ? (
                      <ShipmentRowActions
                        shipmentLabel={shipment.swiftlineTrackingNumber || shipment.shipmentReference || shipment.id}
                        options={getShipmentRowActionOptions({
                          canRebook,
                          canDelete,
                          canCancel: canCancel && ![
                            "SHIPMENT_CANCELLED", "DELIVERED", "RETURNED", "LOST", "DAMAGED"
                          ].includes(shipment.status),
                          hasDpdLabel: shipment.dpdLabelStatus === "AVAILABLE"
                        })}
                        disabled={rebookingId === shipment.id
                          || openingShipmentLabelId === shipment.id
                          || openingCancellationId === shipment.id}
                        onAction={(action) => handleShipmentAction(shipment, action)}
                      />
                    ) : (
                      <div className="flex flex-wrap items-center gap-3">
                        <Link
                          href={shipmentDetailsHref(audience, shipment.id)}
                          onClick={() => rememberScrollPosition(shipment.id)}
                          className="inline-flex items-center gap-1 font-semibold text-blue-900 hover:text-blue-700"
                        >
                          <FiExternalLink aria-hidden="true" className="h-4 w-4" />View Details
                        </Link>
                        <Link
                          href={shipmentInvoicePageUrl(shipment.id, audience)}
                          onClick={() => rememberScrollPosition(shipment.id)}
                          className="inline-flex items-center gap-1 font-semibold text-blue-900 hover:text-blue-700"
                        >
                          <FiFileText aria-hidden="true" className="h-4 w-4" />Invoice
                        </Link>
                      </div>
                    )}
                  </td>
                </tr>
                );
              })}
              {!loading && !shipments.length ? (
                <tr>
                  {/* Counted rather than fixed at 8: hiding a column would
                      otherwise leave the empty message spanning past the table. */}
                  <td colSpan={3 + columnOptions.filter((column) => !column.locked && shows(column.key)).length} className="px-4 py-14 text-center text-slate-500">
                    No booked shipments found.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      <div className="mt-4 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span aria-live="polite" className="text-sm text-slate-600">
          {pageTransitionPending
            ? `Loading page ${page} of ${pagination.totalPages}...`
            : `Page ${pagination.page} of ${pagination.totalPages} · ${pagination.total} total`}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={pageTransitionPending || page <= 1}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
            className="h-9 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-[#0D1282] transition hover:border-[#0D1282]/40 hover:bg-[#0D1282]/5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={pageTransitionPending || page >= pagination.totalPages}
            onClick={() => setPage((value) => value + 1)}
            className="h-9 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-[#0D1282] transition hover:border-[#0D1282]/40 hover:bg-[#0D1282]/5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>

      {dialogOpen ? (
        <CreateManifestDialog
          title={manifestDialogMode === "COMBINED" ? "Create Combined Manifest" : "Create Manifest"}
          shipmentCount={manifestSelection.length}
          totalPieces={manifestTotals.pieces}
          totalWeightKg={manifestTotals.weightKg}
          canSetManifestName={canSetManifestName}
          busy={creating}
          defaults={{
            origin: (manifestSelection[0]?.branch.city || manifestSelection[0]?.branch.name || "").toUpperCase(),
            destination: (manifestSelection[0]?.destinationCountry || "").toUpperCase(),
            coloader: "",
            paymentType: ""
          }}
          onCancel={() => setDialogOpen(false)}
          onConfirm={handleCreate}
        />
      ) : null}

      {pendingDelete ? (
        <ConfirmDialog
          title="Delete this shipment?"
          description={
            <>
              <p>
                <span className="font-semibold text-slate-900">
                  {pendingDelete.swiftlineTrackingNumber || "AWB Pending"}
                </span>
                {pendingDelete.consignee ? ` to ${pendingDelete.consignee}` : ""} will be removed from
                the shipment lists for both staff and the customer.
              </p>
              {/* Says plainly what this does not do. The money side is a
                  cancellation, and an operator reaching for Delete to stop a
                  shipment needs to know it is not the same thing. */}
              <p className="mt-3">
                The carrier booking, the tax invoice and its number, and any manifest are kept, and
                the deletion is recorded. This does not cancel the shipment or refund anything.
              </p>
            </>
          }
          confirmLabel="Delete Shipment"
          busy={deleting}
          busyLabel="Deleting..."
          onConfirm={handleDelete}
          onCancel={() => setPendingDelete(null)}
        />
      ) : null}

      {pendingCancellation ? (
        <AdminShipmentCancellationDialog
          shipment={pendingCancellation.shipment}
          preview={pendingCancellation.preview}
          busy={cancellationBusy}
          error={cancellationError}
          onClose={() => {
            if (!cancellationBusy) {
              setPendingCancellation(null);
              setCancellationError("");
            }
          }}
          onSubmit={handleDirectCancellation}
        />
      ) : null}
    </div>
  );
}
