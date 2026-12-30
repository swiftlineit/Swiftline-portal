import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { attachUser, requireRole } from "../middleware/auth.middleware.js";
import { allowedBranchIds } from "../middleware/branchAccess.middleware.js";
import { operationsUser } from "../middleware/operationsBranchAccess.middleware.js";
import { resolveClientScope } from "../utils/clientScope.js";
import { clientActionQueues, readActionQueue, staffActionQueues, summarizeActionQueues } from "../services/dashboardActions.service.js";

export const dashboardActionsRouter = Router();
dashboardActionsRouter.use(attachUser, requireRole("admin", "operations", "finance", "delivery", "hr", "client"));

async function queuesFor(request: Request, response: Response) {
  const user = operationsUser(request)!;
  if (user.role === "client") {
    const scope = await resolveClientScope(request);
    if (!scope.ok) { response.status(scope.status).json({ success: false, message: scope.message }); return null; }
    const query = new URLSearchParams({ businessAccountId: String(scope.businessAccountId) });
    if (scope.branchIds.length === 1) query.set("branchId", String(scope.branchIds[0]));
    return { queues: await clientActionQueues(scope, user._id), audience: "client" as const, query: query.toString() };
  }
  const branches = allowedBranchIds(request);
  return { queues: await staffActionQueues({ userId: user._id, role: user.role,
    branchIds: branches === null ? null : branches.map((value) => new mongoose.Types.ObjectId(value)) }), audience: "staff" as const, query: "" };
}

dashboardActionsRouter.get("/", async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  const context = await queuesFor(request, response);
  if (!context) return;
  response.json({ success: true, ...await summarizeActionQueues(context.queues, context.audience, context.query) });
});

dashboardActionsRouter.get("/:taskId", async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  const page = z.coerce.number().int().min(1).max(100000).default(1).safeParse(request.query.page);
  if (!page.success) return response.status(400).json({ success: false, message: "Select a valid page." });
  const context = await queuesFor(request, response);
  if (!context) return;
  const result = await readActionQueue(context.queues, String(request.params.taskId), page.data);
  if (!result) return response.status(404).json({ success: false, message: "This action queue is not available to your login." });
  return response.json({ success: true, ...result });
});
