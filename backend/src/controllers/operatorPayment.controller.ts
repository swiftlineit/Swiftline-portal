import type { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { getOperatorContext } from "../middleware/operatorContext.middleware.js";
import { allowedBranchIds } from "../middleware/branchAccess.middleware.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import {
  BusinessAccountMember,
  financialRoles,
} from "../models/businessAccountMember.model.js";
import { accountAccess } from "./wallet.controller.js";
import { listAccountLedger } from "../services/prepaid/accountLedger.service.js";

export async function listOperatorPaymentAccounts(
  request: Request,
  response: Response,
) {
  const context = getOperatorContext(request);
  if (!context)
    return response
      .status(401)
      .json({ success: false, message: "Unauthorized" });
  const query = z
    .object({
      page: z.coerce.number().int().min(1).max(100000).default(1),
      search: z.string().trim().max(100).default(""),
    })
    .parse(request.query);
  const user = (request as Request & { user?: { _id?: unknown } }).user;
  if (!user?._id || !mongoose.isValidObjectId(String(user._id)))
    return response
      .status(401)
      .json({ success: false, message: "Unauthorized" });
  const filter: Record<string, unknown> = {
    tenantId: context.tenantId,
    accountKind: { $ne: "INDIVIDUAL_SENTINEL" },
  };
  if (context.role === "CLIENT") {
    const memberships = await BusinessAccountMember.find({
      tenantId: context.tenantId,
      user: new mongoose.Types.ObjectId(String(user._id)),
      status: "active",
      role: { $in: financialRoles },
    })
      .select("businessAccount")
      .lean()
      .exec();
    filter._id = { $in: memberships.map((member) => member.businessAccount) };
  } else {
    const branches = allowedBranchIds(request);
    if (branches !== null) filter.assignedBranch = { $in: branches };
  }
  if (query.search) {
    const search = new RegExp(
      query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
    filter.$or = [{ accountId: search }, { "company.companyName": search }, { "contact.firstName": search }, { "contact.lastName": search }];
  }
  const [accounts, total] = await Promise.all([
    BusinessAccount.find(filter)
      .select("_id accountId company.companyName contact.firstName contact.lastName assignedBranch status")
      .sort({ _id: 1 })
      .skip((query.page - 1) * 25)
      .limit(25)
      .lean()
      .exec(),
    BusinessAccount.countDocuments(filter),
  ]);
  return response.json({
    success: true,
    accounts,
    pagination: {
      page: query.page,
      totalPages: Math.max(1, Math.ceil(total / 25)),
      total,
    },
  });
}

export async function getOperatorPaymentLedger(
  request: Request,
  response: Response,
) {
  const { account } = await accountAccess(
    request,
    String(request.params.businessAccountId),
  );
  const context = getOperatorContext(request)!;
  const page = z.coerce
    .number()
    .int()
    .min(1)
    .max(100000)
    .parse(request.query.page ?? 1);
  const result = await listAccountLedger({
    tenantId: context.tenantId,
    businessAccountId: new mongoose.Types.ObjectId(String(account._id)),
    page,
    limit: 20,
    walletOnly: request.query.walletOnly === "1",
  });
  return response.json({ success: true, ...result });
}
