import mongoose from "mongoose";
import { addTenantOwnership, type TenantOwnedFields } from "./plugins/tenantOwnedSchema.plugin.js";

export const salesMonthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface ISalesTarget extends mongoose.Document, TenantOwnedFields {
  employeeId: mongoose.Types.ObjectId;
  month: string;
  targetBoxes: number;
  marginPerBoxMinor: number;
  createdBy: mongoose.Types.ObjectId;
  updatedBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * One target per employee per month. A missing row means "not assigned", which
 * is deliberately different from a zero target: contribution cannot be computed
 * until an admin supplies both a box target and a margin.
 */
const salesTargetSchema = new mongoose.Schema<ISalesTarget>(
  {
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
    targetBoxes: {
      type: Number,
      required: true,
      min: [1, "Target boxes must be at least 1."],
      validate: { validator: Number.isInteger, message: "Target boxes must be a whole number." }
    },
    marginPerBoxMinor: {
      type: Number,
      required: true,
      min: [0, "Margin per box cannot be negative."],
      validate: { validator: Number.isInteger, message: "Margin per box must be stored in paise." }
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }
  },
  { timestamps: true }
);

salesTargetSchema.index(
  { tenantId: 1, employeeId: 1, month: 1 },
  { unique: true, name: "tenant_sales_target_employee_month_unique" }
);
salesTargetSchema.index({ tenantId: 1, month: 1 }, { name: "tenant_sales_target_month" });

addTenantOwnership(salesTargetSchema);

export const SalesTarget = mongoose.model<ISalesTarget>("SalesTarget", salesTargetSchema);
