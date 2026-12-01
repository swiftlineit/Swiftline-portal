import mongoose from "mongoose";
import { AuditLog, type AuditAction, type AuditEntityType } from "../../models/auditLog.model.js";

type RecordAuditInput = {
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: mongoose.Types.ObjectId;
  performedBy: mongoose.Types.ObjectId;
  businessAccountId?: mongoose.Types.ObjectId | null;
  metadata?: Record<string, unknown>;
  performedAt?: Date;
  session?: mongoose.ClientSession | null;
};

/**
 * Single entry point for new audit writes.
 *
 * The actor snapshot is filled by the model's save hook. Auditing is deliberately
 * best-effort: the business operation has already succeeded (or is committing in
 * the caller's transaction), and a failed audit insert must not turn a successful
 * payment or access change into a user-facing error. The failure is logged so it
 * can be investigated and backfilled.
 */
export async function recordAudit(input: RecordAuditInput): Promise<void> {
  try {
    await AuditLog.create([{
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      performedBy: input.performedBy,
      businessAccountId: input.businessAccountId ?? null,
      performedAt: input.performedAt ?? new Date(),
      metadata: input.metadata ?? {}
    }], input.session ? { session: input.session } : undefined);
  } catch (error) {
    console.error(`Audit log write failed for ${input.action}:`, error);
  }
}
