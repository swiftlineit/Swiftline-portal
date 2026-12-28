import mongoose from "mongoose";
import { QrPaymentReference } from "../../models/qrPaymentReference.model.js";
import { normalizeQrPaymentReference } from "../../models/shipmentQrPayment.model.js";
import { getTenantIdForWrite } from "../tenantScope.service.js";
import { operatorPaymentsActive } from "../operatorPaymentPolicy.service.js";

/** Call in the same transaction as the payment submission. The unique index handles races. */
export async function claimQrReference(
  utr: string,
  ownerKey: string,
  session: mongoose.ClientSession,
) {
  // The readiness flag alone is not proof that the database enforces uniqueness.
  // Read metadata outside the caller's transaction; listIndexes is not a transaction command.
  const indexes = await QrPaymentReference.collection.listIndexes().toArray().catch((error: { code?: number }) => {
    if (error.code === 26) return [];
    throw error;
  });
  const protectedReference = indexes.some(index => index.unique === true
    && !index.sparse && !index.partialFilterExpression
    && Object.keys(index.key).length === 2
    && index.key.tenantId === 1 && index.key.normalizedReference === 1);
  if (!protectedReference) {
    throw Object.assign(new Error(`Payment verification is temporarily unavailable. Contact ${operatorPaymentsActive() ? "your operator" : "Swiftline"} before retrying.`), { statusCode: 503 });
  }
  const tenantId = await getTenantIdForWrite();
  const normalizedReference = normalizeQrPaymentReference(utr);
  const existing = await QrPaymentReference.findOne({
    tenantId,
    normalizedReference,
  })
    .session(session)
    .exec();
  if (existing) {
    if (existing.ownerKey !== ownerKey)
      throw Object.assign(
        new Error("That UTR has already been submitted for another payment."),
        { statusCode: 409 },
      );
    return;
  }
  await QrPaymentReference.create(
    [{ tenantId, normalizedReference, ownerKey }],
    { session },
  );
}

/** Only rejected, never-approved submissions may release their reference claim. */
export async function releaseQrReference(
  utr: string,
  ownerKey: string,
  session: mongoose.ClientSession,
) {
  await QrPaymentReference.deleteOne({
    normalizedReference: normalizeQrPaymentReference(utr),
    ownerKey,
  })
    .session(session)
    .exec();
}
