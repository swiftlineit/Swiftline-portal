import type { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { BranchPaymentQr, branchPaymentQrSlotValues } from "../models/branchPaymentQr.model.js";
import { isSupportedImage } from "../services/storage/fileSignature.js";
import { branchPaymentQrKey } from "../services/storage/keys.js";
import { deleteObject, putObject } from "../services/storage/storage.service.js";
import {
  listBranchPaymentQrs,
  setBranchPaymentQrImage,
  upsertBranchPaymentQr
} from "../services/prepaid/shipmentQrPayments.service.js";

const slotSchema = z.enum(branchPaymentQrSlotValues);
const upsertSchema = z.object({
  isActive: z.boolean().default(true),
  payeeName: z.string().trim().max(160).default(""),
  upiId: z.string().trim().max(160).default(""),
  instructions: z.string().trim().max(600).default("")
});

function userId(request: Request) {
  const id = (request as Request & { user?: { _id?: unknown } }).user?._id;
  return id && mongoose.Types.ObjectId.isValid(String(id)) ? new mongoose.Types.ObjectId(String(id)) : null;
}

function branchId(request: Request) {
  const id = String(request.params.branchId ?? "");
  return mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null;
}

export async function listBranchPaymentQrConfiguration(request: Request, response: Response) {
  const id = branchId(request);
  if (!id) return response.status(404).json({ success: false, message: "Branch not found" });
  const rows = await listBranchPaymentQrs(id, true);
  return response.status(200).json({ success: true, accounts: rows });
}

export async function saveBranchPaymentQrConfiguration(request: Request, response: Response) {
  const branch = branchId(request);
  const actor = userId(request);
  const slot = slotSchema.safeParse(request.params.slot);
  const parsed = upsertSchema.safeParse(request.body ?? {});
  if (!branch || !actor) return response.status(actor ? 404 : 401).json({ success: false, message: actor ? "Branch not found" : "Unauthorized" });
  if (!slot.success || !parsed.success) {
    return response.status(400).json({ success: false, message: "Check the QR account details." });
  }
  if (parsed.data.isActive && (!parsed.data.payeeName || !parsed.data.upiId)) {
    return response.status(400).json({ success: false, message: "Payee name and UPI ID are required for an active collection account." });
  }
  if (parsed.data.upiId && !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/.test(parsed.data.upiId)) {
    return response.status(400).json({ success: false, message: "Enter a valid UPI ID, for example name@bank." });
  }
  try {
    await upsertBranchPaymentQr({ branchId: branch, slot: slot.data, ...parsed.data, userId: actor });
    const rows = await listBranchPaymentQrs(branch, true);
    return response.status(200).json({ success: true, accounts: rows });
  } catch (error) {
    return response.status((error as { statusCode?: number }).statusCode ?? 500).json({
      success: false,
      message: error instanceof Error ? error.message : "The QR account could not be saved."
    });
  }
}

export async function uploadBranchPaymentQrImage(request: Request, response: Response) {
  const branch = branchId(request);
  const actor = userId(request);
  const slot = slotSchema.safeParse(request.params.slot);
  if (!branch || !actor) return response.status(actor ? 404 : 401).json({ success: false, message: actor ? "Branch not found" : "Unauthorized" });
  if (!slot.success) return response.status(400).json({ success: false, message: "Select a valid QR account." });
  const files = (request.files as Record<string, Express.Multer.File[]> | undefined)?.["images"];
  const file = files?.[0];
  if (!file) return response.status(400).json({ success: false, message: "Choose a QR image to upload." });
  if (!isSupportedImage(file.buffer)) {
    return response.status(400).json({ success: false, message: "The QR image must be a valid JPG, PNG, or WebP file." });
  }
  const previous = await BranchPaymentQr.findOne({ branchId: branch, slot: slot.data }).select("image").lean().exec();
  const storageKey = branchPaymentQrKey(String(branch), file.originalname || "payment-qr.png");
  await putObject({ key: storageKey, body: file.buffer, contentType: file.mimetype, originalName: file.originalname });
  try {
    await setBranchPaymentQrImage({
      branchId: branch,
      slot: slot.data,
      userId: actor,
      image: { storageKey, fileName: file.originalname || "payment-qr", mimeType: file.mimetype }
    });
  } catch (error) {
    void deleteObject(storageKey).catch(() => undefined);
    throw error;
  }
  if (previous?.image?.storageKey && previous.image.storageKey !== storageKey) {
    void deleteObject(previous.image.storageKey).catch(() => undefined);
  }
  const rows = await listBranchPaymentQrs(branch, true);
  return response.status(200).json({ success: true, accounts: rows });
}
