import mongoose from "mongoose";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";
import { User } from "./user.model.js";

export type AuditAction =
  | "WALLET_TOPUP_APPROVED"
  | "WALLET_TOPUP_REJECTED"
  | "WALLET_RECOVERY_RECORDED"
  | "WALLET_RECOVERY_SETTLED"
  | "PREPAID_ZERO_OPENING_APPLIED"
  | "STATIC_QR_WALLET_FRESH_START_APPLIED"
  | "OPERATOR_WALLET_FRESH_START_COMPLETED"
  | "OPERATOR_DRAFT_CREATED"
  | "OPERATOR_DRAFT_DELETED"
  | "OPERATOR_SLUG_CHANGED"
  | "OPERATOR_COMPANY_UPDATED"
  | "OPERATOR_BRANDING_LOGO_UPDATED"
  | "OPERATOR_BRANDING_LOGO_REMOVED"
  | "OPERATOR_BANNER_CREATED"
  | "OPERATOR_BANNER_REMOVED"
  | "OPERATOR_ADMIN_INVITED"
  | "OPERATOR_ADMIN_INVITATION_REISSUED"
  | "OPERATOR_MEMBERSHIP_ACTIVATED"
  | "OPERATOR_TENANT_ACTIVATED"
  | "OPERATOR_TENANT_SUSPENDED"
  | "OPERATOR_TENANT_REACTIVATED"
  | "OPERATOR_CONTACT_QUERY_SUBMITTED"
  | "PLATFORM_OPERATOR_SUPPORT_STARTED"
  | "PLATFORM_OPERATOR_SUPPORT_DATA_VIEWED"
  | "PLATFORM_OPERATOR_SUPPORT_ENDED"
  | "OPERATOR_SHIPMENT_BOOKING_STARTED"
  | "OPERATOR_SHIPMENT_BOOKING_COMPLETED"
  | "OPERATOR_SHIPMENT_BOOKING_REVIEW_REQUIRED"
  | "OPERATOR_SHIPMENT_BOOKING_FAILED"
  | "OPERATOR_SHIPMENT_DOCUMENTS_RECONCILED"
  | "OPERATOR_SHIPMENT_TRACKING_UPDATED"
  | "BRANCH_CREATED"
  | "BRANCH_DRAFT_CREATED"
  | "BRANCH_DRAFT_DELETED"
  | "BRANCH_UPDATED"
  | "BRANCH_STATUS_CHANGED"
  | "DPD_CONFIGURATION_CREATED"
  | "DPD_CONFIGURATION_UPDATED"
  | "SHIPMENT_IMPORT_UPLOADED"
  | "SHIPMENT_IMPORT_DRAFTS_CREATED"
  | "SHIPMENT_DRAFT_CREATED"
  | "SHIPMENT_DRAFT_UPDATED"
  | "SHIPMENT_DRAFT_DELETED"
  | "SHIPMENT_DRAFT_RESTORED"
  | "SHIPMENT_DRAFT_REBOOKED"
  // Distinct from SHIPMENT_DRAFT_DELETED: that one can only ever remove an
  // unbooked draft, while this removes a shipment the carrier already holds.
  // Kept separate so an auditor can find the second kind without reading
  // metadata on every row of the first.
  | "BOOKED_SHIPMENT_DELETED"
  | "SHIPMENT_VALIDATION_COMPLETED"
  | "SHIPMENT_KYC_DOCUMENT_UPLOADED"
  | "SHIPMENT_KYC_DOCUMENT_REMOVED"
  | "SHIPMENT_AADHAAR_OCR_PROCESSED"
  | "ADDRESS_SELECTED"
  | "ADDRESS_MANUALLY_MODIFIED"
  | "ADDRESS_VALIDATED"
  | "SUGGESTED_ADDRESS_ACCEPTED"
  | "SUGGESTED_ADDRESS_REJECTED"
  | "ADDRESS_BOOK_ENTRY_CREATED"
  | "ADDRESS_BOOK_ENTRY_UPDATED"
  | "ADDRESS_BOOK_ENTRY_DELETED"
  | "ADDRESS_BOOK_ENTRY_FAVOURITE_CHANGED"
  | "ADDRESS_BOOK_ENTRY_DUPLICATED"
  | "ADDRESS_BOOK_ENTRY_VALIDATED"
  | "ADDRESS_BOOK_ENTRY_SUGGESTION_ACCEPTED"
  | "ADDRESS_BOOK_ENTRY_MANUALLY_CONFIRMED"
  | "ADDRESS_BOOK_ENTRY_AADHAAR_REVEALED"
  | "ADDRESS_BOOK_ENTRIES_IMPORTED"
  | "DPD_REQUEST_INITIATED"
  | "DPD_REQUEST_SUCCEEDED"
  | "DPD_REQUEST_FAILED"
  | "DPD_CARRIER_BOOKING_RECONCILED"
  | "LABEL_DOWNLOADED"
  | "SHIPMENT_HELD"
  | "SHIPMENT_RELEASED"
  | "SHIPMENT_STATUS_UPDATED"
  | "CARRIER_TRACKING_REFRESHED"
  | "SHIPMENT_GATEWAY_CORRECTED"
  | "SHIPMENT_AMENDMENT_REQUESTED"
  | "SHIPMENT_AMENDMENT_REJECTED"
  | "SHIPMENT_AMENDMENT_APPLIED"
  | "SHIPMENT_AMENDMENT_REFUND_RECORDED"
  | "SHIPMENT_DIRECT_PAYMENT_CREATED"
  | "SHIPMENT_DIRECT_PAYMENT_CAPTURED"
  | "SHIPMENT_DIRECT_PAYMENT_REFUNDED"
  | "SHIPMENT_QR_PAYMENT_APPROVED"
  | "SHIPMENT_QR_PAYMENT_REJECTED"
  | "BRANCH_PAYMENT_QR_UPDATED"
  | "SHIPMENT_CASH_RECEIPT_RECORDED"
  | "SHIPMENT_INVOICE_GENERATED"
  | "SHIPMENT_INVOICE_DOWNLOADED"
  // Document-only edited copies of the tax invoice. They live in their own
  // collection and never alter the real invoice, so they audit separately.
  | "SHIPMENT_INVOICE_REVISED_SAVED"
  | "SHIPMENT_INVOICE_REVISED_DELETED"
  | "SHIPMENT_INVOICE_REVISED_DOWNLOADED"
  // Customs ("shipment") invoice: the goods declaration, PDF or Excel.
  | "CUSTOMS_INVOICE_DOWNLOADED"
  | "SHIPMENT_CHARGE_VERIFIED"
  | "SHIPMENT_CANCELLATION_REQUESTED"
  | "SHIPMENT_CANCELLATION_REJECTED"
  | "SHIPMENT_CANCELLATION_COMPLETED"
  | "SHIPMENT_CANCELLATION_REFUND_RECORDED"
  | "SHIPMENT_REFUND_PAYOUT_RECORDED"
  | "SHIPMENT_REFUND_PAYOUT_VERIFIED"
  | "SHIPMENT_REFUND_PAYOUT_REJECTED"
  | "STANDALONE_CASH_RECEIPT_CREATED"
  | "SHIPMENT_MANIFEST_GENERATED"
  | "SHIPMENT_MANIFEST_DOWNLOADED"
  | "SHIPMENT_MANIFEST_DELETED"
  | "OPERATIONS_MANIFEST_CREATED"
  | "OPERATIONS_MANIFEST_UPDATED"
  | "OPERATIONS_MANIFEST_FLIGHT_LINKED"
  | "OPERATIONS_BAG_CREATED"
  | "OPERATIONS_BAG_UPDATED"
  | "OPERATIONS_PARCEL_SCANNED"
  | "OPERATIONS_PARCEL_DISPOSITION_UPDATED"
  | "OPERATIONS_SCAN_REMOVED"
  | "OPERATIONS_MANIFEST_SEALED"
  | "OPERATIONS_MANIFEST_DISPATCHED"
  | "OPERATIONS_MANIFEST_CANCELLED"
  | "OPERATIONS_MANIFEST_DELETED"
  | "OPERATIONS_MANIFEST_DOWNLOADED"
  | "SHIPMENT_QUOTE_REQUESTED"
  | "SHIPMENT_QUOTE_UNDER_REVIEW"
  | "SHIPMENT_QUOTE_PUBLISHED"
  | "SHIPMENT_QUOTE_DECLINED"
  | "SHIPMENT_QUOTE_CONVERTED"
  | "CREDIT_ACCOUNT_ACTIVATED"
  | "CREDIT_ACCOUNT_SUSPENDED"
  | "CREDIT_ACCOUNT_REACTIVATED"
  | "CREDIT_ACCOUNT_CLOSED"
  | "BOOKING_WAIVER_REQUESTED"
  | "BOOKING_WAIVER_APPROVED"
  | "BOOKING_WAIVER_REJECTED"
  | "BOOKING_WAIVER_REVOKED"
  | "CREDIT_ACCOUNT_EXPIRED"
  | "CREDIT_LIMIT_UPDATED"
  | "CREDIT_STATEMENT_WRITTEN_OFF"
  | "CREDIT_AGREEMENT_DRAFT_CREATED"
  | "CREDIT_AGREEMENT_GENERATED"
  | "CREDIT_AGREEMENT_VIEWED"
  | "CREDIT_AGREEMENT_SIGNED"
  | "CREDIT_BILLING_STATEMENT_ISSUED"
  | "CREDIT_BILLING_STATEMENT_DOWNLOADED"
  | "BUSINESS_ACCOUNT_VOLUMETRIC_DISCOUNT_UPDATED"
  | "CREDIT_PAYMENT_SUBMITTED"
  | "CREDIT_PAYMENT_VERIFIED"
  | "SECURITY_DEPOSIT_RECEIVED"
  | "SUPPORT_TICKET_CREATED"
  | "SUPPORT_TICKET_REPLIED"
  | "SUPPORT_TICKET_UPDATED"
  // Claims. Decisions, payments, bank-detail changes, and legal hold are the
  // events an auditor asks about, so each is recorded separately rather than
  // folded into a generic "claim updated".
  | "CLAIM_CREATED"
  | "CLAIM_SUBMITTED"
  | "CLAIM_DRAFT_DELETED"
  | "CLAIM_WITHDRAWN"
  | "CLAIM_ASSIGNED"
  | "CLAIM_DOCUMENT_UPLOADED"
  | "CLAIM_DOCUMENT_REVIEWED"
  | "CLAIM_DOCUMENT_WAIVED"
  | "CLAIM_DOCUMENT_DOWNLOADED"
  | "CLAIM_DECISION_ISSUED"
  | "CLAIM_SETTLEMENT_ACCEPTED"
  | "CLAIM_APPEAL_SUBMITTED"
  | "CLAIM_BENEFICIARY_SUBMITTED"
  | "CLAIM_BENEFICIARY_VERIFIED"
  | "CLAIM_PAYMENT_RECORDED"
  | "CLAIM_PAYMENT_REVERSED"
  | "CLAIM_RECOVERY_UPDATED"
  | "CLAIM_LEGAL_HOLD_CHANGED"
  | "CLAIM_REOPENED"
  | "CLAIM_CLOSED"
  | "USER_CREATED"
  | "USER_ACCESS_UPDATED"
  | "USER_STATUS_CHANGED"
  | "USER_UNLOCKED"
  | "USER_PROFILE_UPDATED"
  | "USER_PASSWORD_CHANGED"
  | "USER_GOOGLE_LOGIN_LINKED"
  | "USER_LOGIN_OTP_VERIFIED"
  | "ACTIVITY_LOG_EXPORTED"
  | "DRIVER_PROFILE_CREATED"
  | "DRIVER_PROFILE_UPDATED"
  | "DRIVER_INVITATION_CREATED"
  | "PICKUP_REQUEST_CREATED"
  | "PICKUP_REQUEST_UPDATED"
  | "PICKUP_ATTEMPT_CREATED"
  | "PICKUP_ATTEMPT_ASSIGNED"
  | "PICKUP_ATTEMPT_STATUS_UPDATED"
  | "PICKUP_PARCEL_SCANNED"
  | "PICKUP_PROOF_CAPTURED"
  | "PICKUP_COMPLETED"
  | "PICKUP_RECEIVED_AT_DELHI_HUB"
  | "DELIVERY_PARTNER_CREATED"
  | "POD_ASSIGNMENT_CREATED"
  | "POD_ASSIGNMENT_UPDATED"
  | "POD_ATTEMPT_RECORDED"
  | "POD_EVIDENCE_CAPTURED"
  | "POD_SUBMITTED"
  | "POD_REVIEWED"
  | "POD_DISPUTED"
  | "BUSINESS_ACCOUNT_PROFILE_UPDATED"
  | "BUSINESS_ACCOUNT_MEMBER_INVITE_REQUESTED"
  | "BUSINESS_ACCOUNT_MEMBER_INVITE_APPROVED"
  | "BUSINESS_ACCOUNT_MEMBER_INVITE_DECLINED"
  | "BUSINESS_ACCOUNT_MEMBER_ROLE_CHANGED"
  | "BUSINESS_ACCOUNT_CREATED"
  | "BUSINESS_ACCOUNT_UPDATED"
  | "BUSINESS_ACCOUNT_SUBMITTED"
  | "BUSINESS_ACCOUNT_DRAFT_DELETED"
  | "BUSINESS_ACCOUNT_STATUS_CHANGED"
  | "OPERATOR_CLIENT_ACCESS_INVITED"
  | "OPERATOR_CLIENT_ACCESS_ACTIVATED"
  | "BUSINESS_ACCOUNT_RATE_CARD_ASSIGNED"
  | "BUSINESS_ACCOUNT_RATE_CARD_MIGRATED"
  | "BUSINESS_ACCOUNT_GST_BILLING_REQUESTED"
  | "BUSINESS_ACCOUNT_GST_BILLING_REVIEWED"
  | "BUSINESS_ACCOUNT_KYC_REVIEWED"
  | "COUNTRY_RATE_CARD_CREATED"
  | "COUNTRY_RATE_CARD_UPDATED"
  | "COUNTRY_RATE_CARD_DELETED"
  | "COUNTRY_RATE_CARD_IMPORTED"
  | "COUNTRY_ROUTE_CHARGE_SAVED"
  | "LOGISTICS_VENDOR_CREATED"
  | "LOGISTICS_VENDOR_UPDATED"
  | "VENDOR_COST_RATE_CREATED"
  | "VENDOR_COST_RATE_RETIRED"
  | "FLIGHT_BUYING_RATE_CREATED"
  | "FLIGHT_BUYING_RATE_UPDATED"
  | "FLIGHT_BUYING_RATE_DELETED"
  | "FLIGHT_COST_SHEET_CREATED"
  | "FLIGHT_COST_SHEET_UPDATED"
  | "FLIGHT_COST_SHEET_DRAFT_DELETED"
  | "FLIGHT_COST_SHEET_FINALIZED"
  | "FLIGHT_COST_LABELS_RECONCILED"
  | "FLIGHT_COST_SHEET_CANCELLED"
  | "FLIGHT_COST_SHEET_REVIEW_REQUIRED"
  | "SHIPMENT_PROFITABILITY_COST_UPDATED"
  | "SWIFTLINE_ROUTE_CREATED"
  | "SWIFTLINE_ROUTE_UPDATED"
  | "SWIFTLINE_ROUTE_DELETED"
  | "USER_SESSION_STARTED"
  | "USER_SESSION_ENDED"
  | "SERVICE_DISRUPTION_CREATED"
  | "SERVICE_DISRUPTION_UPDATED"
  | "SERVICE_DISRUPTION_DELETED"
  | "CALENDAR_ENTRY_CREATED"
  | "CALENDAR_ENTRY_UPDATED"
  | "CALENDAR_ENTRY_DELETED"
  | "REGULATORY_UPDATE_CREATED"
  | "REGULATORY_UPDATE_UPDATED"
  | "REGULATORY_UPDATE_DELETED"
  | "DASHBOARD_BANNER_CREATED"
  | "DASHBOARD_BANNER_UPDATED"
  | "DASHBOARD_BANNER_DELETED"
  | "FEATURE_ANNOUNCEMENT_CREATED"
  | "FEATURE_ANNOUNCEMENT_UPDATED"
  | "FEATURE_ANNOUNCEMENT_STATUS_CHANGED"
  | "BOOKING_PAUSE_CREATED"
  | "BOOKING_PAUSE_UPDATED"
  | "BOOKING_PAUSE_TOGGLED"
  | "BOOKING_PAUSE_DELETED"
  | "DPD_BOOKING_SETTING_UPDATED"
  | "AADHAAR_OCR_FEATURE_TOGGLED"
  | "FLIGHT_LINEHAUL_CREATED"
  | "FLIGHT_LINEHAUL_UPDATED"
  | "FLIGHT_LINEHAUL_STATUS_CHANGED"
  | "FLIGHT_LINEHAUL_CANCELLED"
  | "FLIGHT_ALLOCATION_CREATED"
  | "FLIGHT_ALLOCATION_REMOVED"
  | "FLIGHT_ALLOCATION_MOVED"
  | "FLIGHT_MANIFEST_ATTACHED"
  | "FLIGHT_MANIFEST_DETACHED"
  | "FLIGHT_OFFLOAD_CREATED"
  | "FLIGHT_CONNECTION_UPDATED"
  | "FLIGHT_HANDOVER_COMPLETED"
  | "FLIGHT_DOCUMENT_UPLOADED"
  | "FLIGHT_DOCUMENT_DELETED"
  | "FLIGHT_EXCEPTION_CREATED"
  | "FLIGHT_EXCEPTION_ACKNOWLEDGED"
  | "FLIGHT_EXCEPTION_UPDATED"
  | "FLIGHT_EXCEPTION_RESOLVED"
  | "SALES_TARGET_ASSIGNED"
  | "SALES_TARGET_REVISED"
  | "SALES_ENTRY_CREATED"
  | "SALES_ENTRY_CORRECTED";
export type AuditEntityType =
  | "WALLET_TOP_UP"
  | "WALLET_RECOVERY"
  | "TENANT"
  | "TENANT_MEMBERSHIP"
  | "BRANCH"
  | "DPD_CONFIGURATION"
  | "SHIPMENT_IMPORT_BATCH"
  | "SHIPMENT_DRAFT"
  | "SHIPMENT"
  | "DPD_SHIPMENT"
  | "LABEL_DOCUMENT"
  | "SHIPMENT_AMENDMENT"
  | "SHIPMENT_CHARGE_VERIFICATION"
  | "SHIPMENT_CANCELLATION"
  | "SHIPMENT_DIRECT_PAYMENT"
  | "BRANCH_PAYMENT_QR"
  | "SHIPMENT_QR_PAYMENT"
  | "SHIPMENT_REFUND_PAYOUT"
  | "SHIPMENT_INVOICE"
  | "CASH_RECEIPT"
  | "SHIPMENT_CREDIT_NOTE"
  | "CANCELLATION_FEE_INVOICE"
  | "SHIPMENT_MANIFEST"
  | "OPERATIONS_MANIFEST"
  | "SHIPMENT_QUOTE"
  | "BUSINESS_ACCOUNT"
  | "ADDRESS_BOOK_ENTRY"
  | "COUNTRY_RATE_CARD"
  | "COUNTRY_ROUTE_CHARGE"
  | "LOGISTICS_VENDOR"
  | "VENDOR_COST_RATE"
  | "FLIGHT_BUYING_RATE"
  | "FLIGHT_COST_SHEET"
  | "SHIPMENT_PROFITABILITY"
  | "BUSINESS_CREDIT_ACCOUNT"
  | "CREDIT_BILLING_STATEMENT"
  | "CREDIT_PAYMENT"
  | "CREDIT_AGREEMENT"
  | "SUPPORT_TICKET"
  | "CLAIM"
  | "CLAIM_DOCUMENT"
  | "CLAIM_BENEFICIARY"
  | "CLAIM_SETTLEMENT"
  | "CLAIM_RECOVERY"
  | "USER"
  | "DRIVER_PROFILE"
  | "PICKUP_REQUEST"
  | "PICKUP_ATTEMPT"
  | "DELIVERY_PARTNER"
  | "POD_ASSIGNMENT"
  | "POD_REVISION"
  | "POD_DISPUTE"
  | "SERVICE_DISRUPTION"
  | "OPERATIONAL_CALENDAR_ENTRY"
  | "REGULATORY_UPDATE"
  | "SWIFTLINE_ROUTE"
  | "DASHBOARD_BANNER"
  | "FEATURE_ANNOUNCEMENT"
  | "BOOKING_PAUSE"
  | "DPD_BOOKING_SETTING"
  | "AADHAAR_OCR_FEATURE_SETTING"
  | "FLIGHT_LINEHAUL"
  | "FLIGHT_ALLOCATION"
  | "FLIGHT_OFFLOAD"
  | "FLIGHT_EXCEPTION"
  | "FLIGHT_DOCUMENT"
  | "SALES_TARGET"
  | "SALES_ENTRY"
  | "SALES_ENTRY_CORRECTION";

export interface IAuditLog extends mongoose.Document, TenantOwnedFields {
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: mongoose.Types.ObjectId;
  performedBy: mongoose.Types.ObjectId;
  performedAt: Date;
  metadata: Record<string, unknown>;
  /**
   * The account the event belongs to, stored at write time so the Activity page
   * can filter without rebuilding the account's entity graph on every request.
   * Older rows are filled in by `backfillAuditBusinessAccountIds.ts`.
   */
  businessAccountId?: mongoose.Types.ObjectId | null;
  /**
   * Actor details copied onto the row. The audit trail outlives the user record,
   * so a later rename, role change, or deletion must not rewrite history.
   */
  actorRole?: string;
  actorName?: string;
  actorEmail?: string;
  actorEmployeeCode?: string;
}

const auditLogSchema = new mongoose.Schema<IAuditLog>(
  {
    action: { type: String, required: true, index: true },
    entityType: { type: String, required: true, index: true },
    entityId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    performedAt: { type: Date, default: Date.now, index: true },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    businessAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BusinessAccount",
      default: null
    },
    actorRole: { type: String, default: "" },
    actorName: { type: String, default: "" },
    actorEmail: { type: String, default: "" },
    actorEmployeeCode: { type: String, default: "" }
  },
  { timestamps: false }
);

// The Activity page reads one tenant's feed in reverse chronological order and
// narrows it by actor, account, action, or entity. These compound indexes match
// those access paths; the field-level indexes above remain for smaller queries.
auditLogSchema.index({ tenantId: 1, performedAt: -1 }, { name: "audit_tenant_performed" });
auditLogSchema.index({ tenantId: 1, businessAccountId: 1, performedAt: -1 }, { name: "audit_tenant_account_performed" });
auditLogSchema.index({ tenantId: 1, performedBy: 1, performedAt: -1 }, { name: "audit_tenant_actor_performed" });
auditLogSchema.index({ tenantId: 1, action: 1, performedAt: -1 }, { name: "audit_tenant_action_performed" });
auditLogSchema.index({ tenantId: 1, entityType: 1, entityId: 1, performedAt: -1 }, { name: "audit_tenant_entity_performed" });

const AUDIT_LOG_IMMUTABLE_MESSAGE = "Audit log entries are immutable.";

type ActorSnapshotSource = {
  _id?: unknown;
  role?: string | null;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  staffProfile?: { employeeCode?: string | null } | null;
};

type ActorSnapshotRecord = {
  performedBy?: mongoose.Types.ObjectId | unknown;
  actorRole?: string;
  actorName?: string;
  actorEmail?: string;
  actorEmployeeCode?: string;
  set?: (path: string, value: unknown) => void;
};

function applyActorSnapshot(record: ActorSnapshotRecord, actor: ActorSnapshotSource) {
  const name = [actor.firstName, actor.lastName].filter(Boolean).join(" ").trim() || actor.name?.trim() || "";
  const values = {
    actorRole: actor.role ?? "",
    actorName: name,
    actorEmail: actor.email ?? "",
    actorEmployeeCode: actor.staffProfile?.employeeCode?.trim() ?? ""
  };

  for (const [path, value] of Object.entries(values)) {
    if (typeof record.set === "function") record.set(path, value);
    else (record as Record<string, unknown>)[path] = value;
  }
}

/**
 * Copies the actor's current identity onto the audit row at write time.
 *
 * The existing direct `AuditLog.create` calls all get this for free, including
 * rows written inside transactions through `insertMany`. A failed lookup leaves
 * the snapshot blank rather than blocking the business operation being logged.
 */
async function attachActorSnapshots(records: ActorSnapshotRecord[]) {
  const ids = [...new Set(
    records
      .map((record) => record.performedBy)
      .filter((value): value is mongoose.Types.ObjectId => value instanceof mongoose.Types.ObjectId)
      .map((value) => String(value))
  )];
  if (!ids.length) return;

  const actors = await User.find({ _id: { $in: ids } })
    .select("name firstName lastName email role staffProfile.employeeCode")
    .lean()
    .exec();
  const byId = new Map(actors.map((actor) => [String(actor._id), actor]));

  for (const record of records) {
    const actor = byId.get(String(record.performedBy ?? ""));
    if (actor) applyActorSnapshot(record, actor);
  }
}

auditLogSchema.pre("save", async function auditActorSnapshotOnSave() {
  if (this.isNew) await attachActorSnapshots([this as unknown as ActorSnapshotRecord]);
});

auditLogSchema.pre("insertMany", async function auditActorSnapshotOnInsertMany(records) {
  await attachActorSnapshots(records as unknown as ActorSnapshotRecord[]);
});

// Audit rows are append-only. Inserts stay open, including the read-only support
// session append allowed by the tenant plugin; any update or delete is refused.
// A correction is a new entry, never an edit to the old one.
auditLogSchema.pre("save", function auditLogImmutableOnSave() {
  if (!this.isNew) throw new Error(AUDIT_LOG_IMMUTABLE_MESSAGE);
});

for (const operation of [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "findOneAndReplace",
  "replaceOne",
  "findOneAndDelete",
  "deleteOne",
  "deleteMany"
] as const) {
  auditLogSchema.pre(operation, function auditLogImmutableOnQuery() {
    throw new Error(AUDIT_LOG_IMMUTABLE_MESSAGE);
  });
}

addTenantOwnership(auditLogSchema, { allowReadOnlyAuditAppend: true });

export const AuditLog = mongoose.model<IAuditLog>("AuditLog", auditLogSchema);
