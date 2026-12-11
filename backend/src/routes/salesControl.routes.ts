import { Router } from "express";
import {
  adminCorrections,
  adminEntries,
  adminHistory,
  adminSummary,
  createCorrection,
  createEmployeeEntry,
  employeeEntries,
  employeeSummary,
  entryCorrections,
  exportReport,
  getTarget,
  listAdminEmployees,
  listTargets,
  targetHistoryEndpoint,
  upsertTarget
} from "../controllers/salesControl.controller.js";
import { attachUser, requireRole } from "../middleware/auth.middleware.js";
import { internalRoleValues } from "../models/user.model.js";

export const salesControlRouter = Router();

salesControlRouter.use(attachUser);

// Every internal staff member has a personal sales workspace.
salesControlRouter.get("/me/summary", requireRole(...internalRoleValues), employeeSummary);
salesControlRouter.get("/me/entries", requireRole(...internalRoleValues), employeeEntries);
salesControlRouter.post("/me/entries", requireRole(...internalRoleValues), createEmployeeEntry);

// Admin-only reporting, targets, CSV, history, and corrections.
salesControlRouter.use("/admin", requireRole("admin"));
salesControlRouter.get("/admin/employees", listAdminEmployees);
salesControlRouter.get("/admin/targets", listTargets);
salesControlRouter.get("/admin/targets/:employeeId", getTarget);
salesControlRouter.put("/admin/targets/:employeeId", upsertTarget);
salesControlRouter.get("/admin/report/summary", adminSummary);
salesControlRouter.get("/admin/report/entries", adminEntries);
salesControlRouter.get("/admin/report/export", exportReport);
salesControlRouter.get("/admin/history", adminHistory);
salesControlRouter.get("/admin/target-history", targetHistoryEndpoint);
salesControlRouter.get("/admin/corrections", adminCorrections);
salesControlRouter.get("/admin/entries/:entryId/corrections", entryCorrections);
salesControlRouter.post("/admin/entries/:entryId/corrections", createCorrection);
