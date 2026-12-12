import mongoose from "mongoose";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";
import { salesMonthPattern } from "./salesTarget.model.js";

export const salesDatePattern = /^\d{4}-\d{2}-\d{2}$/;

export interface ISalesEntry extends mongoose.Document, TenantOwnedFields {
  employeeId: mongoose.Types.ObjectId;
  clientName: string;
  boxes: number;
  paymentMinor: number;
  totalMarginMinor: number;
  businessDate: string;
  month: string;
  recordedAt: Date;
  createdBy: mongoose.Types.ObjectId;
}

/**
 * An employee's immutable submission. There is intentionally no update or
 * delete route: a mistake is fixed with an admin correction row, so the original
 * shipment record and the reason for every later change remain auditable.
 */
const salesEntrySchema = new mongoose.Schema<ISalesEntry>(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    clientName: { type: String, required: true, trim: true, maxlength: 150 },
    boxes: {
      type: Number,
      required: true,
      min: [1, "Boxes received must be at least 1."],
      validate: { validator: Number.isInteger, message: "Boxes received must be a whole number." }
    },
    paymentMinor: {
      type: Number,
      required: true,
      min: [0, "Payment received cannot be negative."],
      validate: { validator: Number.isInteger, message: "Payment must be stored in paise." }
    },
    // Employee-recorded total margin for this shipment. New entries are
    // required to provide it (0 is valid); legacy documents may not have it.
    totalMarginMinor: {
      type: Number,
      required: true,
      min: [0, "Total margin achieved cannot be negative."],
      max: [1_000_000_000_000, "Total margin achieved is too large."],
      validate: { validator: Number.isInteger, message: "Total margin achieved must be stored in paise." }
    },
    businessDate: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (value: string) => salesDatePattern.test(value),
        message: "Business date must be in YYYY-MM-DD format."
      }
    },
    month: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (value: string) => salesMonthPattern.test(value),
        message: "Month must be in YYYY-MM format."
      }
    },
    recordedAt: { type: Date, required: true, default: Date.now },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }
  },
  { timestamps: false }
);

salesEntrySchema.index(
  { tenantId: 1, employeeId: 1, month: 1, businessDate: 1 },
  { name: "tenant_sales_entry_employee_month_date" }
);
salesEntrySchema.index(
  { tenantId: 1, month: 1, businessDate: 1 },
  { name: "tenant_sales_entry_month_date" }
);
salesEntrySchema.index(
  { tenantId: 1, month: 1, recordedAt: -1 },
  { name: "tenant_sales_entry_month_recorded" }
);

const SALES_ENTRY_IMMUTABLE_MESSAGE = "Sales entries are immutable. Record an admin correction instead.";

salesEntrySchema.pre("save", function salesEntryImmutableOnSave() {
  if (!this.isNew) throw new Error(SALES_ENTRY_IMMUTABLE_MESSAGE);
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
  salesEntrySchema.pre(operation, function salesEntryImmutableOnQuery() {
    throw new Error(SALES_ENTRY_IMMUTABLE_MESSAGE);
  });
}

addTenantOwnership(salesEntrySchema);

export const SalesEntry = mongoose.model<ISalesEntry>("SalesEntry", salesEntrySchema);
