import type { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { requestStaffEmailOtp, verifyStaffEmailOtp } from "../services/staffEmailVerification.service.js";

const requestSchema = z.object({ email: z.string().trim().email("Enter a valid email address.").max(120) });
const verifySchema = requestSchema.extend({ code: z.string().regex(/^\d{6}$/, "Enter the six-digit email code.") });

function actorId(request: Request) {
  const user = (request as Request & { user?: { _id?: unknown } }).user;
  return user?._id && mongoose.Types.ObjectId.isValid(String(user._id)) ? new mongoose.Types.ObjectId(String(user._id)) : null;
}

export async function requestStaffEmailVerification(request: Request, response: Response) {
  const actor = actorId(request);
  if (!actor) return response.status(401).json({ success: false, message: "Unauthorized" });
  const parsed = requestSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ success: false, message: parsed.error.issues[0]?.message });
  response.setHeader("Cache-Control", "no-store");
  return response.json(await requestStaffEmailOtp(parsed.data.email, actor));
}

export async function verifyStaffEmailVerification(request: Request, response: Response) {
  const actor = actorId(request);
  if (!actor) return response.status(401).json({ success: false, message: "Unauthorized" });
  const parsed = verifySchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ success: false, message: parsed.error.issues[0]?.message });
  response.setHeader("Cache-Control", "no-store");
  return response.json(await verifyStaffEmailOtp(parsed.data.email, parsed.data.code, actor));
}
