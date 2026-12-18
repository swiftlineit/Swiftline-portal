import mongoose from "mongoose";
import {
  addTenantOwnership,
  type TenantOwnedFields,
} from "./plugins/tenantOwnedSchema.plugin.js";

export interface IQrPaymentReference
  extends mongoose.Document, TenantOwnedFields {
  normalizedReference: string;
  ownerKey: string;
}
// A single namespace prevents the same bank transfer funding a shipment and a wallet.
const schema = new mongoose.Schema<IQrPaymentReference>(
  {
    normalizedReference: { type: String, required: true, maxlength: 120 },
    ownerKey: { type: String, required: true, maxlength: 180 },
  },
  { timestamps: true },
);
schema.index(
  { tenantId: 1, normalizedReference: 1 },
  { unique: true, name: "tenant_bank_reference_once" },
);
addTenantOwnership(schema);
export const QrPaymentReference = mongoose.model<IQrPaymentReference>(
  "QrPaymentReference",
  schema,
);
