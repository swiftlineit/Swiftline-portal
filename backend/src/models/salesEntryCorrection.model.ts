import mongoose from "mongoose";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";
import { salesDatePattern } from "./salesEntry.model.js";
import { salesMonthPattern } from "./salesTarget.model.js";

export interface ISalesEntryCorrection extends mongoose.Document, TenantOwnedFields {
  entryId: mongoose.Types.ObjectId;
  employeeId: mongoose.Types.ObjectId;
  month: string;
  businessDate: string;
  correctedClientName: string;
  correctedBoxes: number;
  correctedPaymentMinor: number;
  correctedTotalMarginMinor?: number | null;
  reason: string;
  correctedBy: mongoose.Types.ObjectId;
  correctedAt: Date;
}

/**
 * Append-only admin correction. Reports resolve an entry to its latest
 * correction; earlier corrections stay as history and are never overwritten.
 */
const salesEntryCorrectionSchema = new mongoose.Schema<ISalesEntryCorrection>(
  {
    entryId: { type: mongoose.Schema.Types.ObjectId, ref: "SalesEntry", required: true, index: true },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    month: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (value: string) => salesMonthPattern.test(value),
        message: "Month must be in YYYY-MM format."
      }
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
    correctedClientName: { type: String, required: true, trim: true, maxlength: 150 },
    correctedBoxes: {
      type: Number,
      required: true,
      min: [0, "Corrected boxes cannot be negative."],
      validate: { validator: Number.isInteger, message: "Corrected boxes must be a whole number." }
    },
    correctedPaymentMinor: {
      type: Number,
      required: true,
      min: [0, "Corrected payment cannot be negative."],
      validate: { validator: Number.isInteger, message: "Corrected payment must be stored in paise." }
    },
    // Optional only so legacy entries without a recorded margin can be
    // corrected without inventing one; when present it must be valid paise.
    correctedTotalMarginMinor: {
      type: Number,
      required: false,
      default: null,
      validate: {
        validator: (value: number | null | undefined) =>
          value == null || (Number.isInteger(value) && value >= 0 && value <= 1_000_000_000_000),
        message: "Corrected total margin achieved must be stored in paise."
      }
    },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    correctedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    correctedAt: { type: Date, required: true, default: Date.now }
  },
  { timestamps: false }
);

salesEntryCorrectionSchema.index(
  { tenantId: 1, entryId: 1, correctedAt: -1 },
  { name: "tenant_sales_correction_entry_time" }
);
salesEntryCorrectionSchema.index(
  { tenantId: 1, employeeId: 1, month: 1, correctedAt: -1 },
  { name: "tenant_sales_correction_employee_month" }
);

const SALES_CORRECTION_IMMUTABLE_MESSAGE = "Sales corrections are append-only and cannot be changed.";

salesEntryCorrectionSchema.pre("save", function salesCorrectionImmutableOnSave() {
  if (!this.isNew) throw new Error(SALES_CORRECTION_IMMUTABLE_MESSAGE);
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
  salesEntryCorrectionSchema.pre(operation, function salesCorrectionImmutableOnQuery() {
    throw new Error(SALES_CORRECTION_IMMUTABLE_MESSAGE);
  });
}

addTenantOwnership(salesEntryCorrectionSchema);

export const SalesEntryCorrection = mongoose.model<ISalesEntryCorrection>(
  "SalesEntryCorrection",
  salesEntryCorrectionSchema
);
