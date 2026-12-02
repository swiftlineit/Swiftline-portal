import type { Request, Response } from "express";
import { z } from "zod";
import { shipmentServiceTypeValues } from "../models/shipmentDraft.model.js";
import { maxParcelsPerShipment } from "../services/parcelItems.service.js";
import { RateCardRequiredError } from "../services/shipmentPricing.service.js";
import { ManualShipmentDraftError } from "../services/manualShipmentDraft.service.js";
import {
  buildRateCalculatorEstimate,
  createRateCalculatorDraft,
  listRateCalculatorAccounts,
  RateCalculatorError
} from "../services/clientRateCalculator.service.js";

function getAuthenticatedUserId(request: Request) {
  const user = (request as Request & { user?: { _id?: unknown } }).user;
  return user?._id ? String(user._id) : "";
}

const countryCodeSchema = z.string().trim().regex(/^[A-Za-z]{2}$/, "Enter a valid two-letter country code.");

const parcelSchema = z.object({
  sequence: z.coerce.number().int().positive().optional(),
  weightKg: z.coerce.number().positive("Package weight must be greater than zero.").max(1000, "Package weight must be 1000 kg or less."),
  lengthCm: z.coerce.number().positive("Package length must be greater than zero.").max(1000, "Package length must be 1000 cm or less."),
  widthCm: z.coerce.number().positive("Package width must be greater than zero.").max(1000, "Package width must be 1000 cm or less."),
  heightCm: z.coerce.number().positive("Package height must be greater than zero.").max(1000, "Package height must be 1000 cm or less.")
});

const calculatorBaseSchema = z.object({
  businessAccountId: z.string().trim().min(1).optional(),
  branchId: z.string().trim().min(1).optional(),
  originCountryCode: countryCodeSchema,
  originPostcode: z.string().trim().min(1, "Enter the origin postal code.").max(20),
  destinationCountryCode: countryCodeSchema,
  destinationCountryName: z.string().trim().max(80).optional(),
  destinationPostcode: z.string().trim().min(1, "Enter the destination postal code.").max(20),
  services: z.array(z.enum(shipmentServiceTypeValues)).min(1).max(2).optional(),
  parcels: z.array(parcelSchema).min(1, "Add at least one package.").max(maxParcelsPerShipment)
});

const draftSchema = calculatorBaseSchema.extend({
  serviceType: z.enum(shipmentServiceTypeValues)
});

function invalidResponse(response: Response, error: z.ZodError) {
  return response.status(400).json({
    success: false,
    message: error.issues[0]?.message ?? "Enter valid shipment details.",
    errors: error.issues.map((issue) => issue.message)
  });
}

function routeValidationError(input: {
  originCountryCode: string;
  destinationCountryCode: string;
}) {
  if (input.originCountryCode.toUpperCase() !== "IN") {
    return "All shipments originate in India. Select India as the origin country.";
  }
  if (input.destinationCountryCode.toUpperCase() === "IN") {
    return "Select an international destination. Domestic shipments are not supported by this calculator.";
  }
  return "";
}

/** Lists the accounts and branches this client can quote against. */
export async function getClientRateCalculatorContext(request: Request, response: Response): Promise<Response> {
  const userId = getAuthenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });

  try {
    const accounts = await listRateCalculatorAccounts(userId);
    return response.status(200).json({ success: true, accounts });
  } catch (error) {
    return sendKnownError(response, error);
  }
}

/**
 * Prices one shipment across Courier and Cargo (or the services requested).
 *
 * Read-only: nothing is written and no funds are reserved, so the form may call
 * this on every calculation without side effects.
 */
export async function estimateClientRateCalculator(request: Request, response: Response): Promise<Response> {
  const userId = getAuthenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });

  const parsed = calculatorBaseSchema.safeParse(request.body ?? {});
  if (!parsed.success) return invalidResponse(response, parsed.error);

  const routeError = routeValidationError(parsed.data);
  if (routeError) return response.status(400).json({ success: false, message: routeError });

  try {
    const context = await buildRateCalculatorEstimate({ userId, ...parsed.data });
    return response.status(200).json({ success: true, calculator: context });
  } catch (error) {
    return sendKnownError(response, error);
  }
}

/**
 * Opens a prefilled draft so the customer can complete and book it.
 *
 * The draft is deliberately the same shape a manual booking creates; the only
 * difference is that the origin, destination, service and packages arrive
 * already filled in.
 */
export async function createClientRateCalculatorDraft(request: Request, response: Response): Promise<Response> {
  const userId = getAuthenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: "Unauthorized" });

  const parsed = draftSchema.safeParse(request.body ?? {});
  if (!parsed.success) return invalidResponse(response, parsed.error);

  const routeError = routeValidationError(parsed.data);
  if (routeError) return response.status(400).json({ success: false, message: routeError });

  try {
    const shipmentDraft = await createRateCalculatorDraft({ userId, ...parsed.data });
    return response.status(201).json({ success: true, shipmentDraft });
  } catch (error) {
    return sendKnownError(response, error);
  }
}

function sendKnownError(response: Response, error: unknown): Response {
  if (error instanceof RateCalculatorError) {
    return response.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
  }
  if (error instanceof ManualShipmentDraftError) {
    return response.status(error.statusCode).json({ success: false, message: error.message });
  }
  if (error instanceof RateCardRequiredError) {
    return response.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
  }
  throw error;
}
