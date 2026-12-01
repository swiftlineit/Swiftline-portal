import mongoose from "mongoose";
import { connectDatabase } from "../config/database.js";
import { AuditLog } from "../models/auditLog.model.js";
import { AddressBookEntry } from "../models/addressBookEntry.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { CancellationFeeInvoice } from "../models/cancellationFeeInvoice.model.js";
import { CashReceipt } from "../models/cashReceipt.model.js";
import { Claim } from "../models/claim.model.js";
import { DpdShipment } from "../models/dpdShipment.model.js";
import { PickupRequest } from "../models/pickupRequest.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentCancellation } from "../models/shipmentCancellation.model.js";
import { ShipmentCreditNote } from "../models/shipmentCreditNote.model.js";
import { ShipmentDirectPayment } from "../models/shipmentDirectPayment.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { ShipmentInvoice } from "../models/shipmentInvoice.model.js";
import { SupportTicket } from "../models/supportTicket.model.js";
import { Tenant } from "../models/tenant.model.js";
import { runWithTenantContext } from "../services/tenantScope.service.js";

/**
 * Fills `businessAccountId` on audit rows written before the Activity page had
 * an account filter. The values come from the event's own metadata or from the
 * entity it points at; nothing is guessed. Rows whose account cannot be proven
 * are left unlinked and stay visible only in the unfiltered feed.
 *
 * Updates use the raw collection intentionally: AuditLog refuses updates through
 * Mongoose to keep the audit trail append-only. This one-time metadata backfill
 * is the narrow exception, and it does not change any recorded fact.
 */
type LeanAuditLog = {
  _id: mongoose.Types.ObjectId;
  action: string;
  entityType: string;
  entityId: mongoose.Types.ObjectId;
  metadata?: Record<string, unknown> | null;
};

const BATCH_SIZE = 500;

function objectId(value: unknown): mongoose.Types.ObjectId | null {
  return typeof value === "string" && mongoose.Types.ObjectId.isValid(value)
    ? new mongoose.Types.ObjectId(value)
    : null;
}

function directBusinessAccount(entity: { businessAccountId?: unknown } | null) {
  return entity?.businessAccountId instanceof mongoose.Types.ObjectId ? entity.businessAccountId : null;
}

async function resolveBusinessAccountId(
  log: LeanAuditLog,
  cache: Map<string, Promise<mongoose.Types.ObjectId | null>>
): Promise<mongoose.Types.ObjectId | null> {
  const metadata = log.metadata ?? {};
  const metadataId = objectId(metadata.businessAccountId);
  if (metadataId) return metadataId;

  const metadataAccountId = typeof metadata.accountId === "string" ? metadata.accountId.trim() : "";
  const cacheKey = `${log.entityType}:${String(log.entityId)}`;
  const cached = cache.get(cacheKey);
  if (cached && !metadataAccountId) return cached;

  const resolve = async (): Promise<mongoose.Types.ObjectId | null> => {
    if (metadataAccountId) {
      const account = await BusinessAccount.findOne({ accountId: metadataAccountId }).select("_id").lean().exec();
      if (account?._id) return account._id as mongoose.Types.ObjectId;
    }

    switch (log.entityType) {
      case "BUSINESS_ACCOUNT":
        return log.entityId;
      case "SHIPMENT_DIRECT_PAYMENT": {
        const payment = await ShipmentDirectPayment.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(payment);
      }
      case "SHIPMENT_AMENDMENT": {
        const amendment = await ShipmentAmendment.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(amendment);
      }
      case "SHIPMENT_CANCELLATION": {
        const cancellation = await ShipmentCancellation.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(cancellation);
      }
      case "CASH_RECEIPT": {
        const receipt = await CashReceipt.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(receipt);
      }
      case "CLAIM": {
        const claim = await Claim.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(claim);
      }
      case "SUPPORT_TICKET": {
        const ticket = await SupportTicket.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(ticket);
      }
      case "PICKUP_REQUEST": {
        const pickup = await PickupRequest.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(pickup);
      }
      case "ADDRESS_BOOK_ENTRY": {
        const entry = await AddressBookEntry.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(entry);
      }
      case "SHIPMENT_CREDIT_NOTE": {
        const note = await ShipmentCreditNote.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(note);
      }
      case "CANCELLATION_FEE_INVOICE": {
        const invoice = await CancellationFeeInvoice.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(invoice);
      }
      case "SHIPMENT_INVOICE": {
        const invoice = await ShipmentInvoice.findById(log.entityId).select("businessAccountId").lean().exec();
        return directBusinessAccount(invoice);
      }
      case "SHIPMENT_DRAFT":
      case "SHIPMENT": {
        const draft = await ShipmentDraft.findById(log.entityId).select("businessAccountId").lean().exec();
        if (draft?.businessAccountId instanceof mongoose.Types.ObjectId) return draft.businessAccountId;
        const shipment = await DpdShipment.findById(log.entityId).select("shipmentDraftId").lean().exec();
        if (!shipment?.shipmentDraftId) return null;
        const linkedDraft = await ShipmentDraft.findById(shipment.shipmentDraftId).select("businessAccountId").lean().exec();
        return directBusinessAccount(linkedDraft);
      }
      case "DPD_SHIPMENT": {
        const shipment = await DpdShipment.findById(log.entityId).select("shipmentDraftId").lean().exec();
        if (!shipment?.shipmentDraftId) return null;
        const draft = await ShipmentDraft.findById(shipment.shipmentDraftId).select("businessAccountId").lean().exec();
        return directBusinessAccount(draft);
      }
      default:
        return null;
    }
  };

  const promise = resolve();
  cache.set(cacheKey, promise);
  return promise;
}

type TenantScope = { tenantId: mongoose.Types.ObjectId; kind: "SWIFTLINE" | "OPERATOR" };

async function backfillTenant(scope: TenantScope | null, apply: boolean) {
  const base = {
    businessAccountId: null,
    ...(scope ? { tenantId: scope.tenantId } : {})
  };
  const missing = await AuditLog.collection.countDocuments(base);
  const label = scope ? `${scope.kind} ${String(scope.tenantId)}` : "unscoped";
  console.log(`${label}: ${missing} audit rows without a business account.`);
  if (!missing) return { scanned: 0, resolved: 0, unresolved: 0 };

  const cache = new Map<string, Promise<mongoose.Types.ObjectId | null>>();
  let lastId: mongoose.Types.ObjectId | null = null;
  let scanned = 0;
  let resolved = 0;
  let unresolved = 0;

  for (;;) {
    const rows = await AuditLog.collection.find({
      ...base,
      ...(lastId ? { _id: { $gt: lastId } } : {})
    })
      .project({ action: 1, entityType: 1, entityId: 1, metadata: 1 })
      .sort({ _id: 1 })
      .limit(BATCH_SIZE)
      .toArray() as LeanAuditLog[];
    if (!rows.length) break;

    const updates: Array<{ updateOne: { filter: Record<string, unknown>; update: { $set: { businessAccountId: mongoose.Types.ObjectId } } } }> = [];
    for (const row of rows) {
      // Entity models are tenant-owned too, so look them up under the row's own
      // tenant. This keeps operator data from ever resolving against Swiftline.
      const businessAccountId = scope
        ? await runWithTenantContext(scope, () => resolveBusinessAccountId(row, cache))
        : await resolveBusinessAccountId(row, cache);
      if (businessAccountId) {
        resolved += 1;
        updates.push({
          updateOne: {
            filter: { _id: row._id, ...(scope ? { tenantId: scope.tenantId } : {}) },
            update: { $set: { businessAccountId } }
          }
        });
      } else {
        unresolved += 1;
      }
    }

    if (apply && updates.length) {
      await AuditLog.collection.bulkWrite(updates, { ordered: false });
    }

    scanned += rows.length;
    lastId = rows[rows.length - 1]?._id ?? null;
    if (scanned % 5_000 === 0 || scanned === missing) {
      console.log(`  ${label}: scanned ${scanned}/${missing}; linked=${resolved}; unlinked=${unresolved}.`);
    }
  }

  return { scanned, resolved, unresolved };
}

async function backfillAuditBusinessAccountIds() {
  const apply = process.argv.includes("--apply");
  await connectDatabase();

  try {
    const tenants = await Tenant.find({}).select("_id kind").lean().exec();
    console.log(`Audit business-account backfill. Mode: ${apply ? "apply" : "dry run"}.`);
    const scopes: Array<{ tenantId: mongoose.Types.ObjectId; kind: "SWIFTLINE" | "OPERATOR" } | null> =
      tenants.length
        ? tenants.map((tenant) => ({ tenantId: tenant._id, kind: tenant.kind }))
        : [null];

    let resolved = 0;
    let unresolved = 0;
    for (const scope of scopes) {
      const result = await backfillTenant(scope, apply);
      resolved += result.resolved;
      unresolved += result.unresolved;
    }

    console.log(
      apply
        ? `Backfill complete. Linked ${resolved} rows; ${unresolved} remain unlinked.`
        : `Dry run complete. Would link ${resolved} rows; ${unresolved} cannot be proven and would stay unlinked.`
    );
    if (!apply) console.log("Rerun with --apply to write the resolved account ids.");
  } finally {
    await mongoose.disconnect();
  }
}

backfillAuditBusinessAccountIds().catch((error) => {
  console.error("Audit business-account backfill failed.", error);
  process.exitCode = 1;
});
