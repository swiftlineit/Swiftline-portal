import { z } from "zod";
import { announcementRoles, announcementStatuses, type FeatureAnnouncementTextRun } from "../models/featureAnnouncement.model.js";
import { env } from "../config/env.js";

// Keep this list aligned with staff and client destinations exposed to announcement authors.
export const announcementTargets = [
  "/dashboard", "/dashboard/shipments?view=all", "/dashboard/shipments?status=ON_HOLD", "/dashboard/tracking", "/dashboard/dpd-labels",
  "/dashboard/amendments", "/dashboard/payments/qr-verification",
  "/dashboard/cancellations", "/dashboard/shipment-manifests", "/dashboard/operations-manifests",
  "/dashboard/flight-linehauls", "/dashboard/operations-scans", "/dashboard/cash-receipts", "/dashboard/pickups", "/dashboard/drivers",
  "/dashboard/pod", "/dashboard/operations-advisory", "/dashboard/flight-cost-drafts",
  "/dashboard/swiftline-routes", "/dashboard/quote-requests", "/dashboard/counter-sales",
  "/dashboard/sales-control", "/dashboard/sales-control/admin",
  "/dashboard/country-rate-card", "/dashboard/finance/profitability", "/dashboard/business-accounts",
  "/dashboard/branches", "/dashboard/users", "/dashboard/activity",
  ...(env.OPERATOR_PORTAL_ENABLED ? ["/dashboard/operators"] as const : []),
  "/dashboard/tickets", "/dashboard/claims",
  "/client/dashboard", "/client/dpd-labels", "/client/dpd-labels#drafts", "/client/shipments",
  "/client/address-book", "/client/tracking", "/client/holds", "/client/pickups", "/client/manifests", "/client/pods",
  "/client/documents", "/client/customs", "/client/get-quote",
  "/client/quotes", "/client/rate-card", "/client/rate-calculator", "/client/serviceability",
  "/client/payments", "/client/claims", "/client/tickets",
  "/client/profile", "/client/team", "/client/activity", "/client/operations-calendar"
] as const;

const operationsOnly = new Set<string>([
  "/dashboard/amendments", "/dashboard/cancellations", "/dashboard/shipment-manifests",
  "/dashboard/operations-manifests", "/dashboard/flight-linehauls", "/dashboard/operations-scans",
  "/dashboard/cash-receipts", "/dashboard/payments/qr-verification", "/dashboard/pickups", "/dashboard/drivers", "/dashboard/pod", "/dashboard/operations-advisory",
  "/dashboard/flight-cost-drafts", "/dashboard/swiftline-routes", "/dashboard/quote-requests",
  "/dashboard/business-accounts", "/dashboard/tickets", "/dashboard/dpd-labels"
]);
const shipmentView = new Set<string>(["/dashboard/shipments?view=all", "/dashboard/shipments?status=ON_HOLD", "/dashboard/tracking"]);
const operationsFinance = new Set<string>(["/dashboard/counter-sales", "/dashboard/country-rate-card"]);

export function allowedRolesForTarget(target: string): readonly (typeof announcementRoles)[number][] {
  if (target.startsWith("/client/")) return ["client"];
  if (target === "/dashboard") return ["admin", "operations", "finance", "delivery", "hr"];
  if (operationsOnly.has(target)) return ["admin", "operations"];
  if (shipmentView.has(target)) return ["admin", "operations", "delivery"];
  if (operationsFinance.has(target)) return ["admin", "operations", "finance"];
  if (target === "/dashboard/finance/profitability") return ["admin", "finance"];
  if (target === "/dashboard/branches") return ["admin", "operations", "finance", "hr"];
  if (target === "/dashboard/users") return ["admin", "hr"];
  if (target === "/dashboard/sales-control") return ["admin", "operations", "finance", "delivery", "hr"];
  if (target === "/dashboard/sales-control/admin") return ["admin"];
  if (target === "/dashboard/operators") return ["admin"];
  if (target === "/dashboard/claims") return ["admin", "operations", "finance", "delivery"];
  return ["admin"];
}

export function canonicalVideoUrl(input: string | null): string | null {
  if (!input) return null;
  let url: URL;
  const markdownLink = input.trim().match(/^\[[^\]]+\]\((https:\/\/[^)]+)\)$/);
  try { url = new URL(markdownLink?.[1] ?? input); } catch { throw new Error("Enter a valid YouTube or Vimeo URL."); }
  if (url.protocol !== "https:") throw new Error("Video links must use HTTPS.");
  const host = url.hostname.toLowerCase();
  let id: string | undefined;
  if (host === "youtu.be") id = url.pathname.slice(1);
  if (host === "www.youtube.com" || host === "youtube.com" || host === "m.youtube.com" || host === "www.youtube-nocookie.com") {
    id = url.pathname === "/watch" ? url.searchParams.get("v") ?? undefined : url.pathname.match(/^\/(?:embed|shorts)\/([\w-]+)$/)?.[1];
  }
  if (id && /^[\w-]{11}$/.test(id)) return `https://www.youtube-nocookie.com/embed/${id}`;
  if (host === "vimeo.com" || host === "www.vimeo.com" || host === "player.vimeo.com") {
    id = url.pathname.match(/^\/(?:video\/)?(\d+)$/)?.[1];
    if (id) return `https://player.vimeo.com/video/${id}`;
  }
  throw new Error("Use a standard YouTube or Vimeo video URL.");
}

const announcementTextRunSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("paragraph"), text: z.string().max(2000) }),
  z.object({ type: z.literal("heading"), level: z.union([z.literal(2), z.literal(3)]), text: z.string().max(2000) }),
  z.object({
    type: z.literal("list"),
    style: z.enum(["ordered", "bullet"]),
    items: z.array(z.string().max(2000)).min(1).max(500)
  })
]);

const announcementContentBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().max(2000), runs: z.array(announcementTextRunSchema).max(500).optional() }),
  z.object({
    type: z.literal("image"),
    imageId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    fileIndex: z.number().int().min(0).max(3).optional(),
    alt: z.string().trim().max(200).default("")
  }).refine((block) => Boolean(block.imageId) !== (block.fileIndex !== undefined), {
    message: "Each guide image must reference an existing image or an uploaded file."
  }),
  z.object({
    type: z.literal("video"),
    videoId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    fileIndex: z.number().int().min(0).max(3).optional(),
    alt: z.string().trim().max(200).default("")
  }).refine((block) => Boolean(block.videoId) !== (block.fileIndex !== undefined), {
    message: "Each guide video must reference an existing video or an uploaded file."
  })
]);

export function announcementTextFromRuns(runs: FeatureAnnouncementTextRun[]) {
  return runs.map((run) => run.type === "list" ? run.items.join("\n") : run.text).join("\n");
}

export function announcementTextFromBlock(block: { text: string; runs?: FeatureAnnouncementTextRun[] }) {
  return block.runs?.length ? announcementTextFromRuns(block.runs) : block.text;
}

export const announcementInputSchema = z.object({
  title: z.string().trim().max(100).optional(),
  summary: z.string().trim().max(180).optional(),
  body: z.string().trim().max(2000).optional(),
  contentBlocks: z.array(announcementContentBlockSchema).max(9).optional(),
  targetHrefs: z.array(z.enum(announcementTargets)).optional(),
  targetHref: z.enum(announcementTargets).optional(),
  clientTargetHref: z.enum(announcementTargets).nullable().optional(),
  roles: z.array(z.enum(announcementRoles)).min(1).max(announcementRoles.length),
  videoUrl: z.string().trim().max(300).nullable().optional(),
  status: z.enum(announcementStatuses),
  startsAt: z.string().datetime({ offset: true }).nullable(),
  endsAt: z.string().datetime({ offset: true }).nullable()
}).superRefine((value, context) => {
  const title = value.title?.trim() ?? "";
  if (title && title.length < 3) {
    context.addIssue({ code: "custom", path: ["title"], message: "Title must be at least 3 characters." });
  }
  const summary = value.summary?.trim() ?? "";
  if (summary && summary.length < 10) {
    context.addIssue({ code: "custom", path: ["summary"], message: "Summary must be at least 10 characters." });
  }
  if (value.contentBlocks) {
    const mediaBlocks = value.contentBlocks.filter((block) => block.type !== "text");
    const text = value.contentBlocks.filter((block) => block.type === "text").map((block) => announcementTextFromBlock(block).trim()).filter(Boolean).join("\n\n");
    if (mediaBlocks.length > 4) {
      context.addIssue({ code: "custom", path: ["contentBlocks"], message: "An announcement can include up to four images or videos." });
    }
    if (text.length > 2000) {
      context.addIssue({ code: "custom", path: ["contentBlocks"], message: "Details must be 2,000 characters or fewer." });
    }
    for (const type of ["image", "video"] as const) {
      const blocks = mediaBlocks.filter((block) => block.type === type);
      const fileIndexes = blocks.filter((block) => block.fileIndex !== undefined).map((block) => block.fileIndex);
      const savedIds = blocks.map((block) => block.type === "image" ? block.imageId : block.videoId).filter(Boolean);
      if (new Set(fileIndexes).size !== fileIndexes.length || new Set(savedIds).size !== savedIds.length) {
        context.addIssue({ code: "custom", path: ["contentBlocks"], message: "Each guide image or video can only be placed once." });
      }
    }
  }
  const hrefs = [...new Set([
    ...(value.targetHrefs ?? []),
    ...(value.targetHref ? [value.targetHref] : []),
    ...(value.clientTargetHref ? [value.clientTargetHref] : [])
  ])];
  if (!hrefs.length) {
    context.addIssue({ code: "custom", path: ["targetHrefs"], message: "Select at least one menu destination." });
  }
  if (hrefs.some((href) => !value.roles.some((role) => allowedRolesForTarget(href).includes(role)))) {
    context.addIssue({ code: "custom", path: ["targetHrefs"], message: "Every selected menu destination must be available to at least one selected role." });
  }
  if (value.roles.some((role) => !hrefs.some((href) => allowedRolesForTarget(href).includes(role)))) {
    context.addIssue({ code: "custom", path: ["targetHrefs"], message: "Every selected role must have access to at least one selected menu destination." });
  }
  if (value.status === "PUBLISHED" && !value.startsAt) {
    context.addIssue({ code: "custom", path: ["startsAt"], message: "A publication time is required." });
  }
  if (value.status === "PUBLISHED" && !value.endsAt) {
    context.addIssue({ code: "custom", path: ["endsAt"], message: "An end time is required." });
  }
  if (value.status === "PUBLISHED" && value.endsAt && Date.parse(value.endsAt) <= Date.now()) {
    context.addIssue({ code: "custom", path: ["endsAt"], message: "End time must be in the future." });
  }
  if (value.startsAt && value.endsAt && Date.parse(value.endsAt) <= Date.parse(value.startsAt)) {
    context.addIssue({ code: "custom", path: ["endsAt"], message: "End time must follow publication time." });
  }
});
