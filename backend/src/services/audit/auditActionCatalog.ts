import type { QueryFilter } from "mongoose";
import type { AuditAction, AuditEntityType, IAuditLog } from "../../models/auditLog.model.js";

/**
 * How audit actions are grouped in the staff Activity page.
 *
 * The catalogue is intentionally module-first rather than one label per action:
 * most actions are already readable when their enum is split into words, while
 * a small set of money and access events deserve explicit copy.
 */
export const activityModules = [
  { key: "operations", label: "Operations" },
  { key: "prepaid-payments", label: "Prepaid payments" },
  { key: "accounts-pricing", label: "Accounts & pricing" },
  { key: "sales-control", label: "Sales control" },
  { key: "people-access", label: "People & access" },
  { key: "claims", label: "Claims" },
  { key: "help-desk", label: "Help desk" },
  { key: "administration", label: "Administration" },
  { key: "platform", label: "Platform" }
] as const;

export type ActivityModuleKey = (typeof activityModules)[number]["key"];

/**
 * Credit-ledger actions are retained in the audit collection for historical
 * integrity, but they are not part of the current prepaid workflow. They are
 * excluded from the feed, counts, filters, and exports entirely.
 */
export const EXCLUDED_AUDIT_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  "CREDIT_ACCOUNT_ACTIVATED",
  "CREDIT_ACCOUNT_SUSPENDED",
  "CREDIT_ACCOUNT_REACTIVATED",
  "CREDIT_ACCOUNT_CLOSED",
  "CREDIT_ACCOUNT_EXPIRED",
  "CREDIT_LIMIT_UPDATED",
  "CREDIT_STATEMENT_WRITTEN_OFF",
  "CREDIT_AGREEMENT_DRAFT_CREATED",
  "CREDIT_AGREEMENT_GENERATED",
  "CREDIT_AGREEMENT_VIEWED",
  "CREDIT_AGREEMENT_SIGNED",
  "CREDIT_BILLING_STATEMENT_ISSUED",
  "CREDIT_BILLING_STATEMENT_DOWNLOADED",
  "CREDIT_PAYMENT_SUBMITTED",
  "CREDIT_PAYMENT_VERIFIED",
  "SECURITY_DEPOSIT_RECEIVED",
  "BOOKING_WAIVER_REQUESTED",
  "BOOKING_WAIVER_APPROVED",
  "BOOKING_WAIVER_REJECTED",
  "BOOKING_WAIVER_REVOKED"
]);

/**
 * Draft-edit, address-validation, and shipment-validation rows stay in the
 * audit collection as part of the permanent trail, but they are hidden from the
 * Activity feed, counts, filters, and exports. The draft itself already stores
 * the validation state, so these rows add noise without adding information.
 */
export const HIDDEN_ACTIVITY_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  "SHIPMENT_DRAFT_UPDATED",
  "SHIPMENT_VALIDATION_COMPLETED",
  "ADDRESS_SELECTED",
  "ADDRESS_VALIDATED",
  "SUGGESTED_ADDRESS_ACCEPTED",
  "SUGGESTED_ADDRESS_REJECTED"
]);

export const EXCLUDED_AUDIT_ENTITY_TYPES: ReadonlySet<AuditEntityType> = new Set<AuditEntityType>([
  "BUSINESS_CREDIT_ACCOUNT",
  "CREDIT_BILLING_STATEMENT",
  "CREDIT_PAYMENT",
  "CREDIT_AGREEMENT"
]);

/** Explicit copy for events whose enum name alone is too terse or ambiguous. */
const actionLabels: Partial<Record<AuditAction, string>> = {
  ACTIVITY_LOG_EXPORTED: "Exported activity log",
  BUSINESS_ACCOUNT_KYC_REVIEWED: "Reviewed business account KYC",
  SHIPMENT_DIRECT_PAYMENT_CREATED: "Started online shipment payment",
  SHIPMENT_DIRECT_PAYMENT_CAPTURED: "Captured online shipment payment",
  SHIPMENT_DIRECT_PAYMENT_REFUNDED: "Refunded online shipment payment",
  SHIPMENT_CASH_RECEIPT_RECORDED: "Recorded shipment cash receipt",
  SHIPMENT_AMENDMENT_REFUND_RECORDED: "Recorded amendment refund",
  SHIPMENT_CANCELLATION_REFUND_RECORDED: "Recorded cancellation refund",
  DPD_REQUEST_INITIATED: "Booking initiated",
  DPD_REQUEST_SUCCEEDED: "Booking succeeded",
  DPD_REQUEST_FAILED: "Booking failed",
  USER_CREATED: "Created user",
  USER_ACCESS_UPDATED: "Updated user access",
  USER_STATUS_CHANGED: "Changed user status",
  USER_UNLOCKED: "Unlocked user",
  SALES_TARGET_ASSIGNED: "Assigned monthly sales target",
  SALES_TARGET_REVISED: "Revised monthly sales target",
  SALES_ENTRY_CREATED: "Recorded sales entry",
  SALES_ENTRY_CORRECTED: "Corrected sales entry"
};

/** Actions that belong to prepaid payments despite their SHIPMENT_ prefix. */
const prepaidPaymentActions = new Set<AuditAction>([
  "SHIPMENT_DIRECT_PAYMENT_CREATED",
  "SHIPMENT_DIRECT_PAYMENT_CAPTURED",
  "SHIPMENT_DIRECT_PAYMENT_REFUNDED",
  "SHIPMENT_CASH_RECEIPT_RECORDED",
  "SHIPMENT_AMENDMENT_REFUND_RECORDED",
  "SHIPMENT_CANCELLATION_REFUND_RECORDED",
  "STANDALONE_CASH_RECEIPT_CREATED",
  "PREPAID_ZERO_OPENING_APPLIED"
]);

function humanizeAction(action: string) {
  const words = action.toLowerCase().replaceAll("_", " ").trim();
  return words ? `${words[0]?.toUpperCase() ?? ""}${words.slice(1)}` : action;
}

/** Booking audit rows share the DPD action keys, so labels follow the stored booking type. */
const swiftlineBookingActionLabels: Partial<Record<AuditAction, string>> = {
  DPD_REQUEST_INITIATED: "Swiftline label booking initiated",
  DPD_REQUEST_SUCCEEDED: "Swiftline label booking succeeded",
  DPD_REQUEST_FAILED: "Swiftline label booking failed"
};

const dpdBookingActionLabels: Partial<Record<AuditAction, string>> = {
  DPD_REQUEST_INITIATED: "DPD label request initiated",
  DPD_REQUEST_SUCCEEDED: "DPD label request succeeded",
  DPD_REQUEST_FAILED: "DPD label request failed"
};

const swiftlineBookingActionKeys: Partial<Record<AuditAction, string>> = {
  DPD_REQUEST_INITIATED: "SWIFTLINE_BOOKING_INITIATED",
  DPD_REQUEST_SUCCEEDED: "SWIFTLINE_BOOKING_SUCCEEDED",
  DPD_REQUEST_FAILED: "SWIFTLINE_BOOKING_FAILED"
};

function bookingTypeOf(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return "";
  const bookingType = (metadata as Record<string, unknown>).bookingType;
  return typeof bookingType === "string" ? bookingType : "";
}

function humanizeEntityType(entityType: string) {
  return entityType
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function auditActionLabel(action: AuditAction) {
  return actionLabels[action] ?? humanizeAction(action);
}

export function auditActionLabelForMetadata(action: AuditAction, metadata: unknown) {
  const bookingType = bookingTypeOf(metadata);
  if (bookingType === "SWIFTLINE") {
    return swiftlineBookingActionLabels[action] ?? auditActionLabel(action);
  }
  if (bookingType === "DPD") {
    return dpdBookingActionLabels[action] ?? auditActionLabel(action);
  }
  return auditActionLabel(action);
}

/**
 * The stored booking actions are shared between DPD and Swiftline labels, so
 * the key shown to readers follows the booking type rather than the legacy enum.
 */
export function auditActionDisplayKeyForMetadata(action: AuditAction, metadata: unknown) {
  return bookingTypeOf(metadata) === "SWIFTLINE"
    ? swiftlineBookingActionKeys[action] ?? action
    : action;
}

/**
 * The booking record is named after DPD even when no DPD label was requested.
 * Read the label from the booking type so the entity does not imply a DPD
 * shipment when it was a Swiftline booking.
 */
export function auditEntityTypeLabel(entityType: AuditEntityType, metadata: unknown) {
  if (entityType === "DPD_SHIPMENT") {
    const bookingType = bookingTypeOf(metadata);
    if (bookingType === "SWIFTLINE") return "Swiftline Shipment";
    if (bookingType === "DPD") return "DPD Shipment";
    return "Shipment";
  }
  return humanizeEntityType(entityType);
}

export function auditActionModule(action: AuditAction): ActivityModuleKey {
  if (prepaidPaymentActions.has(action)) return "prepaid-payments";
  if (action.startsWith("OPERATOR_") || action.startsWith("PLATFORM_OPERATOR_")) return "platform";
  if (action.startsWith("CLAIM_")) return "claims";
  if (action.startsWith("SALES_")) return "sales-control";
  if (action.startsWith("SUPPORT_TICKET_")) return "help-desk";
  if (action.startsWith("BUSINESS_ACCOUNT_") || action.startsWith("COUNTRY_")
    || action.startsWith("LOGISTICS_VENDOR_") || action.startsWith("VENDOR_COST_RATE_")) {
    return "accounts-pricing";
  }
  // Configuration events also begin with DPD_, but they are admin settings rather
  // than shipment operations, so they have to be classified before that prefix.
  if (action.startsWith("DPD_CONFIGURATION_") || action.startsWith("DPD_BOOKING_SETTING_")) {
    return "administration";
  }
  if (action.startsWith("USER_") || action.startsWith("DRIVER_")
    || action.startsWith("PICKUP_") || action.startsWith("POD_")
    || action.startsWith("DELIVERY_PARTNER_")) {
    return "people-access";
  }
  if (action.startsWith("SHIPMENT_") || action.startsWith("DPD_")
    || action.startsWith("LABEL_") || action.startsWith("ADDRESS_")
    || action.startsWith("SUGGESTED_ADDRESS_") || action.startsWith("CUSTOMS_")
    || action.startsWith("OPERATIONS_") || action.startsWith("FLIGHT_")
    || action.startsWith("SWIFTLINE_ROUTE_")) {
    return "operations";
  }
  if (action.startsWith("SERVICE_DISRUPTION_") || action.startsWith("CALENDAR_")
    || action.startsWith("REGULATORY_UPDATE_") || action.startsWith("DASHBOARD_BANNER_")
    || action.startsWith("FEATURE_ANNOUNCEMENT_") || action.startsWith("BOOKING_PAUSE_")
    || action.startsWith("DPD_BOOKING_SETTING_") || action.startsWith("AADHAAR_OCR_FEATURE_")
    || action.startsWith("BRANCH_") || action.startsWith("DPD_CONFIGURATION_")) {
    return "administration";
  }
  return "administration";
}

/** Every action the Activity surface must not show, including hidden draft edits. */
export function hiddenActivityActions(): AuditAction[] {
  return [...EXCLUDED_AUDIT_ACTIONS, ...HIDDEN_ACTIVITY_ACTIONS];
}

export function isActivityActionVisible(action: string): action is AuditAction {
  return !EXCLUDED_AUDIT_ACTIONS.has(action as AuditAction)
    && !HIDDEN_ACTIVITY_ACTIONS.has(action as AuditAction);
}

/**
 * The database-side half of a module filter.
 *
 * Actions are grouped by prefix rather than enumerated, so a new SHIPMENT_* action
 * automatically appears under Operations without another list to maintain. The
 * prepaid payment actions are carved out first because their enum names begin
 * with SHIPMENT_ but they belong to the money workflow.
 */
export function activityModuleFilter(moduleKey: ActivityModuleKey): QueryFilter<IAuditLog> {
  const prepaidPatterns = [
    "^PREPAID_",
    "^STANDALONE_CASH_RECEIPT_",
    "^SHIPMENT_DIRECT_PAYMENT_",
    "^SHIPMENT_CASH_RECEIPT_",
    "^SHIPMENT_AMENDMENT_REFUND_",
    "^SHIPMENT_CANCELLATION_REFUND_"
  ];
  const patterns: Record<ActivityModuleKey, string[]> = {
    "prepaid-payments": prepaidPatterns,
    operations: ["^SHIPMENT_(?!DIRECT_PAYMENT|CASH_RECEIPT|AMENDMENT_REFUND|CANCELLATION_REFUND)", "^DPD_(?!CONFIGURATION|BOOKING_SETTING)", "^LABEL_", "^ADDRESS_", "^SUGGESTED_ADDRESS_", "^CUSTOMS_", "^OPERATIONS_", "^FLIGHT_", "^SWIFTLINE_ROUTE_"],
    "accounts-pricing": ["^BUSINESS_ACCOUNT_", "^COUNTRY_", "^LOGISTICS_VENDOR_", "^VENDOR_COST_RATE_"],
    "sales-control": ["^SALES_"],
    "people-access": ["^USER_", "^DRIVER_", "^PICKUP_", "^POD_", "^DELIVERY_PARTNER_"],
    claims: ["^CLAIM_"],
    "help-desk": ["^SUPPORT_TICKET_"],
    administration: ["^SERVICE_DISRUPTION_", "^CALENDAR_", "^REGULATORY_UPDATE_", "^DASHBOARD_BANNER_", "^FEATURE_ANNOUNCEMENT_", "^BOOKING_PAUSE_", "^DPD_BOOKING_SETTING_", "^AADHAAR_OCR_FEATURE_", "^BRANCH_", "^DPD_CONFIGURATION_"],
    platform: ["^OPERATOR_", "^PLATFORM_OPERATOR_"]
  };

  return {
    $or: (patterns[moduleKey] ?? []).map((pattern) => ({ action: { $regex: pattern } }))
  };
}
