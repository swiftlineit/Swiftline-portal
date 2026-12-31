import { Router, type Request, type Response, type NextFunction } from "express";
import mongoose from "mongoose";
import { attachUser, requireAuthenticated } from "../middleware/auth.middleware.js";
import { featureAnnouncementUpload } from "../middleware/featureAnnouncementUpload.middleware.js";
import { AuditLog } from "../models/auditLog.model.js";
import { FeatureAnnouncement, FeatureAnnouncementView, announcementRoles, type AnnouncementRole, type IFeatureAnnouncement } from "../models/featureAnnouncement.model.js";
import { allowedRolesForTarget, announcementInputSchema, announcementTargets, announcementTextFromBlock, canonicalVideoUrl } from "../services/featureAnnouncement.service.js";
import { getTenantIdForWrite } from "../services/tenantScope.service.js";
import { announcementMediaUploadError } from "../services/featureAnnouncementMedia.service.js";
import { assertValidStorageKey, featureAnnouncementImageKey, featureAnnouncementVideoKey } from "../services/storage/keys.js";
import { deleteObject, putObject, StorageObjectNotFoundError, streamObjectToResponse } from "../services/storage/storage.service.js";

type Actor = { _id: mongoose.Types.ObjectId; role: AnnouncementRole };
const actor = (request: Request) => (request as Request & { user: Actor }).user;
const safe = (handler: (request: Request, response: Response) => Promise<void>) =>
  (request: Request, response: Response, next: NextFunction) => { void handler(request, response).catch(next); };
const validId = (id: unknown): id is string => typeof id === "string" && mongoose.isValidObjectId(id);

function serializeTextBlock(block: Extract<IFeatureAnnouncement["contentBlocks"][number], { type: "text" }>) {
  const runs = block.runs?.map((run) => run.type === "list"
    ? { type: "list" as const, style: run.style, items: [...run.items] }
    : run.type === "heading"
      ? { type: "heading" as const, level: run.level, text: run.text }
      : { type: "paragraph" as const, text: run.text });
  return { type: "text" as const, text: block.text ?? "", ...(runs?.length ? { runs } : {}) };
}

function serializeContentBlock(block: IFeatureAnnouncement["contentBlocks"][number]) {
  if (block.type === "image") return { type: "image" as const, imageId: String(block.imageId), alt: block.alt ?? "" };
  if (block.type === "video") return { type: "video" as const, videoId: String(block.videoId), alt: block.alt ?? "" };
  return serializeTextBlock(block);
}

function announcementTargetHrefs(item: IFeatureAnnouncement): string[] {
  if (item.targetHrefs?.length) return [...item.targetHrefs];
  return [...new Set([
    ...(item.targetHref ? [item.targetHref] : []),
    ...(item.clientTargetHref ? [item.clientTargetHref] : [])
  ])];
}

function dto(item: IFeatureAnnouncement, seen = false, role?: AnnouncementRole, seenHrefs: string[] = []) {
  const targetHrefs = announcementTargetHrefs(item);
  const contentBlocks = item.contentBlocks?.length
    ? item.contentBlocks.map(serializeContentBlock)
    : [{ type: "text" as const, text: item.body }];
  const roleTargets = role ? targetHrefs.filter((href) => allowedRolesForTarget(href).includes(role)) : [];
  const targetHref = roleTargets[0] ?? targetHrefs[0] ?? "";
  return {
    id: String(item._id), title: item.title, summary: item.summary, body: item.body, contentBlocks,
    targetHref, targetHrefs, seenHrefs: seenHrefs.filter((href) => targetHrefs.includes(href)),
    clientTargetHref: targetHrefs.find((href) => href.startsWith("/client/")) ?? null, roles: item.roles, videoUrl: item.videoUrl,
    status: item.status, startsAt: item.startsAt, endsAt: item.endsAt,
    revision: item.revision, seen, createdAt: item.createdAt, updatedAt: item.updatedAt
  };
}

function contentBlockSnapshot(blocks: IFeatureAnnouncement["contentBlocks"]) {
  return JSON.stringify(blocks.map(serializeContentBlock));
}

async function writeAudit(action: "FEATURE_ANNOUNCEMENT_CREATED" | "FEATURE_ANNOUNCEMENT_UPDATED" | "FEATURE_ANNOUNCEMENT_STATUS_CHANGED", item: IFeatureAnnouncement, by: mongoose.Types.ObjectId, previousStatus?: string) {
  await AuditLog.create({
    action, entityType: "FEATURE_ANNOUNCEMENT", entityId: item._id,
    performedBy: by, performedAt: new Date(),
    metadata: { status: item.status, previousStatus, revision: item.revision, roles: item.roles, targetHrefs: announcementTargetHrefs(item), startsAt: item.startsAt, endsAt: item.endsAt }
  });
}

export const featureAnnouncementRouter = Router();
featureAnnouncementRouter.use(attachUser, requireAuthenticated, (request, response, next) => {
  const role = (request as Request & { user?: { role?: string } }).user?.role;
  if (!role || !(announcementRoles as readonly string[]).includes(role)) {
    return response.status(403).json({ success: false, message: "This account does not have access to feature announcements." });
  }
  return next();
});
featureAnnouncementRouter.use((_request, response, next) => { response.setHeader("Cache-Control", "private, no-store"); next(); });

function requireAnnouncementManager(request: Request, response: Response, next: NextFunction) {
  const role = actor(request).role;
  if (role !== "admin" && role !== "operations") {
    return response.status(403).json({
      success: false,
      message: "Only admin or operations users can manage announcements. Sign in with an authorized staff account."
    });
  }
  return next();
}

featureAnnouncementRouter.get("/mine", safe(async (request, response) => {
  const user = actor(request);
  const now = new Date();
  const items = await FeatureAnnouncement.find({ status: "PUBLISHED", roles: user.role, startsAt: { $lte: now }, endsAt: { $gt: now } })
    .sort({ startsAt: -1, _id: -1 }).limit(50).exec();
  const views = await FeatureAnnouncementView.find({ userId: user._id, announcementId: { $in: items.map((item) => item._id) } }).select("announcementId seenRevision seenHrefs").lean().exec();
  const seen = new Map(views.map((view) => [String(view.announcementId), view]));
  response.json({ success: true, data: { announcements: items.map((item) => {
    const view = seen.get(String(item._id));
    return dto(item, (view?.seenRevision ?? 0) >= item.revision, user.role, [...(view?.seenHrefs ?? [])]);
  }) } });
}));

featureAnnouncementRouter.post("/:id/seen", safe(async (request, response) => {
  const user = actor(request);
  if (!validId(request.params.id)) { response.status(400).json({ success: false, message: "Invalid announcement." }); return; }
  const now = new Date();
  const item = await FeatureAnnouncement.findOne({ _id: request.params.id, status: "PUBLISHED", roles: user.role, startsAt: { $lte: now }, endsAt: { $gt: now } }).exec();
  if (!item) { response.status(404).json({ success: false, message: "Announcement is unavailable." }); return; }
  const requestedHref = typeof request.body?.targetHref === "string" ? request.body.targetHref : null;
  if (requestedHref !== null && !announcementTargetHrefs(item).includes(requestedHref)) {
    response.status(400).json({ success: false, message: "That menu destination is not part of this announcement." }); return;
  }
  if (requestedHref !== null) {
    try {
      await FeatureAnnouncementView.updateOne(
        { userId: user._id, announcementId: item._id },
        { $addToSet: { seenHrefs: requestedHref }, $set: { seenAt: now }, $setOnInsert: { userId: user._id, announcementId: item._id, seenRevision: 0 } },
        { upsert: true }
      );
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === 11000)) throw error;
      await FeatureAnnouncementView.updateOne({ userId: user._id, announcementId: item._id }, { $addToSet: { seenHrefs: requestedHref }, $set: { seenAt: now } });
    }
    response.json({ success: true, data: { id: String(item._id), revision: item.revision, targetHref: requestedHref } });
    return;
  }
  try {
    await FeatureAnnouncementView.updateOne(
      { userId: user._id, announcementId: item._id },
      { $max: { seenRevision: item.revision }, $set: { seenAt: now }, $setOnInsert: { userId: user._id, announcementId: item._id } },
      { upsert: true }
    );
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === 11000)) throw error;
    await FeatureAnnouncementView.updateOne({ userId: user._id, announcementId: item._id }, { $max: { seenRevision: item.revision }, $set: { seenAt: now } });
  }
  response.json({ success: true, data: { id: String(item._id), revision: item.revision } });
}));

const serveMedia = (type: "image" | "video") => safe(async (request, response) => {
  const id = request.params.id;
  const mediaId = request.params[type === "image" ? "imageId" : "videoId"];
  const notFound = () => { response.status(404).json({ success: false, message: type === "image" ? "Image not found." : "Video not found." }); };
  if (!validId(id) || !validId(mediaId)) { notFound(); return; }
  const item = await FeatureAnnouncement.findById(id).exec();
  if (!item) { notFound(); return; }

  const user = actor(request);
  const manager = user.role === "admin" || user.role === "operations";
  const now = new Date();
  const activeForUser = item.status === "PUBLISHED"
    && item.roles.includes(user.role)
    && item.startsAt !== null && item.startsAt <= now
    && item.endsAt !== null && item.endsAt > now;
  if (!manager && !activeForUser) { notFound(); return; }

  const media = (type === "image" ? item.images : item.videos)?.find((entry) => String(entry._id) === mediaId);
  if (!media) { notFound(); return; }
  try {
    assertValidStorageKey(media.storageKey);
    await streamObjectToResponse({ response, key: media.storageKey, contentType: media.mimeType, filename: media.originalName, disposition: "inline" });
  } catch (error) {
    if (error instanceof StorageObjectNotFoundError) { notFound(); return; }
    throw error;
  }
});
featureAnnouncementRouter.get("/:id/images/:imageId", serveMedia("image"));
featureAnnouncementRouter.get("/:id/videos/:videoId", serveMedia("video"));

featureAnnouncementRouter.use("/manage", requireAnnouncementManager);
featureAnnouncementRouter.get("/manage/targets", (_request, response) => {
  response.json({ success: true, data: { targets: announcementTargets.map((href) => ({ href, roles: allowedRolesForTarget(href) })) } });
});
featureAnnouncementRouter.get("/manage", safe(async (request, response) => {
  const before = request.query.before;
  if (before !== undefined && !validId(before)) { response.status(400).json({ success: false, message: "Invalid announcement cursor." }); return; }
  const items = await FeatureAnnouncement.find(before ? { _id: { $lt: before } } : {}).sort({ _id: -1 }).limit(51).exec();
  const page = items.slice(0, 50);
  response.json({ success: true, data: { announcements: page.map((item) => dto(item)), nextCursor: items.length > 50 ? String(page[page.length - 1]!._id) : null } });
}));

function parseInput(request: Request, response: Response) {
  let payload: unknown = request.body;
  if (typeof request.body?.announcement === "string") {
    try { payload = JSON.parse(request.body.announcement); }
    catch { response.status(400).json({ success: false, message: "Announcement details could not be read." }); return null; }
  }
  const result = announcementInputSchema.safeParse(payload);
  if (!result.success) {
    response.status(400).json({ success: false, message: result.error.issues[0]?.message ?? "Invalid announcement." });
    return null;
  }
  try {
    const targetHrefs = [...new Set([
      ...(result.data.targetHrefs ?? []),
      ...(result.data.targetHref ? [result.data.targetHref] : []),
      ...(result.data.clientTargetHref ? [result.data.clientTargetHref] : [])
    ])];
    const providedBlocks = result.data.contentBlocks ?? [];
    const contentBlocks = providedBlocks.length
      ? providedBlocks.map((block) => block.type === "text"
        ? { ...block, text: announcementTextFromBlock(block) }
        : block)
      : (result.data.body?.trim() ? [{ type: "text" as const, text: result.data.body ?? "" }] : []);
    const body = contentBlocks.filter((block) => block.type === "text").map((block) => block.text.trim()).filter(Boolean).join("\n\n");
    return {
      ...result.data,
      title: result.data.title ?? "",
      summary: result.data.summary ?? "",
      targetHrefs,
      body,
      contentBlocks,
      videoUrl: canonicalVideoUrl(result.data.videoUrl ?? null)
    };
  }
  catch (error) { response.status(400).json({ success: false, message: error instanceof Error ? error.message : "Invalid video URL." }); return null; }
}

function uploadedMedia(request: Request) {
  const files = request.files as Record<string, Express.Multer.File[]> | undefined;
  return { images: files?.images ?? [], videos: files?.videos ?? [] };
}

async function buildMedia(
  itemId: mongoose.Types.ObjectId,
  input: NonNullable<ReturnType<typeof parseInput>>,
  files: ReturnType<typeof uploadedMedia>,
  existing: Pick<IFeatureAnnouncement, "images" | "videos">,
  response: Response
) {
  const blocks = input.contentBlocks;
  const used = { images: [] as string[], videos: [] as string[] };
  if (blocks.filter((block) => block.type !== "text").length > 4) {
    response.status(400).json({ success: false, message: "An announcement can include up to four images or videos." }); return null;
  }
  for (const type of ["image", "video"] as const) {
    const field = type === "image" ? "images" : "videos";
    const mediaBlocks = blocks.filter((block): block is Exclude<(typeof blocks)[number], { type: "text" }> => block.type !== "text" && block.type === type);
    const usedIds = mediaBlocks.map((block) => block.type === "image" ? block.imageId : block.videoId).filter((id): id is string => Boolean(id));
    const fileIndexes = mediaBlocks.filter((block) => block.fileIndex !== undefined).map((block) => block.fileIndex!);
    if (new Set(usedIds).size !== usedIds.length || files[field].length !== fileIndexes.length || fileIndexes.some((index, position) => index !== position)) {
      response.status(400).json({ success: false, message: "The selected guide images or videos could not be matched to the content." }); return null;
    }
    const existingIds = new Set(existing[field].map((media) => String(media._id)));
    if (usedIds.some((id) => !existingIds.has(id))) {
      response.status(400).json({ success: false, message: "A saved guide image or video is no longer available. Reload the announcement and try again." }); return null;
    }
    used[field] = usedIds;
  }
  for (const file of [...files.images, ...files.videos]) {
    const error = announcementMediaUploadError(file);
    if (error) { response.status(400).json({ success: false, message: error }); return null; }
  }

  const storedImages: IFeatureAnnouncement["images"] = [];
  const storedVideos: IFeatureAnnouncement["videos"] = [];
  const uploadedKeys: string[] = [];
  try {
    for (const file of [...files.images, ...files.videos]) {
      const keyFor = file.fieldname === "images" ? featureAnnouncementImageKey : featureAnnouncementVideoKey;
      const stored = await putObject({ key: keyFor(String(itemId), file.originalname), body: file.buffer, contentType: file.mimetype, originalName: file.originalname });
      uploadedKeys.push(stored.key);
      const metadata = {
        _id: new mongoose.Types.ObjectId(), originalName: file.originalname.slice(0, 200), storageKey: stored.key,
        size: file.size, uploadedAt: new Date()
      };
      if (file.fieldname === "images") storedImages.push({ ...metadata, mimeType: file.mimetype as IFeatureAnnouncement["images"][number]["mimeType"] });
      else storedVideos.push({ ...metadata, mimeType: file.mimetype as IFeatureAnnouncement["videos"][number]["mimeType"] });
    }
  } catch (error) {
    await Promise.all(uploadedKeys.map((key) => deleteObject(key).catch(() => undefined)));
    throw error;
  }

  const contentBlocks = blocks.map((block) => {
    if (block.type === "text") return {
      type: "text" as const,
      text: announcementTextFromBlock(block),
      ...(block.runs?.length ? { runs: block.runs } : {})
    };
    if (block.type === "image") return { type: "image" as const, imageId: block.imageId ? new mongoose.Types.ObjectId(block.imageId) : storedImages[block.fileIndex!]!._id, alt: block.alt };
    return { type: "video" as const, videoId: block.videoId ? new mongoose.Types.ObjectId(block.videoId) : storedVideos[block.fileIndex!]!._id, alt: block.alt };
  });
  return {
    body: contentBlocks.filter((block) => block.type === "text").map((block) => block.text.trim()).filter(Boolean).join("\n\n"),
    contentBlocks,
    images: [...existing.images.filter((image) => used.images.includes(String(image._id))), ...storedImages],
    videos: [...existing.videos.filter((video) => used.videos.includes(String(video._id))), ...storedVideos],
    removedStorageKeys: [...existing.images.filter((image) => !used.images.includes(String(image._id))), ...existing.videos.filter((video) => !used.videos.includes(String(video._id)))].map((media) => media.storageKey),
    uploadedKeys
  };
}

featureAnnouncementRouter.post("/manage", featureAnnouncementUpload, safe(async (request, response) => {
  const input = parseInput(request, response);
  if (!input) return;
  if (input.status === "ARCHIVED" || input.status === "PAUSED") { response.status(400).json({ success: false, message: "Create a draft before pausing or archiving." }); return; }
  const by = actor(request)._id;
  const tenantId = await getTenantIdForWrite();
  const item = new FeatureAnnouncement({
    ...input,
    targetHrefs: input.targetHrefs,
    targetHref: input.targetHrefs.find((href) => !href.startsWith("/client/")) ?? input.targetHrefs[0] ?? "",
    clientTargetHref: input.targetHrefs.find((href) => href.startsWith("/client/")) ?? null,
    tenantId, startsAt: input.startsAt ? new Date(input.startsAt) : null, endsAt: input.endsAt ? new Date(input.endsAt) : null, createdBy: by, updatedBy: by
  });
  const media = await buildMedia(item._id, input, uploadedMedia(request), { images: [], videos: [] }, response);
  if (!media) return;
  item.set({ body: media.body, contentBlocks: media.contentBlocks, images: media.images, videos: media.videos });
  try { await item.save(); }
  catch (error) { await Promise.all(media.uploadedKeys.map((key) => deleteObject(key).catch(() => undefined))); throw error; }
  await writeAudit("FEATURE_ANNOUNCEMENT_CREATED", item, by);
  response.status(201).json({ success: true, data: { announcement: dto(item) } });
}));

featureAnnouncementRouter.patch("/manage/:id", featureAnnouncementUpload, safe(async (request, response) => {
  if (!validId(request.params.id)) { response.status(400).json({ success: false, message: "Invalid announcement." }); return; }
  const input = parseInput(request, response);
  if (!input) return;
  const item = await FeatureAnnouncement.findById(request.params.id).exec();
  if (!item) { response.status(404).json({ success: false, message: "Announcement not found in this workspace." }); return; }
  if (item.status === "ARCHIVED") { response.status(409).json({ success: false, message: "Archived announcements cannot be changed." }); return; }
  if (item.status === "DRAFT" && input.status === "PAUSED") { response.status(400).json({ success: false, message: "Publish before pausing an announcement." }); return; }
  const media = await buildMedia(item._id, input, uploadedMedia(request), { images: item.images ?? [], videos: item.videos ?? [] }, response);
  if (!media) return;
  const previousStatus = item.status;
  const contentChanged = item.title !== input.title || item.summary !== input.summary || item.body !== media.body || item.videoUrl !== input.videoUrl || JSON.stringify(announcementTargetHrefs(item)) !== JSON.stringify(input.targetHrefs) || JSON.stringify([...item.roles].sort()) !== JSON.stringify([...input.roles].sort()) || contentBlockSnapshot(item.contentBlocks ?? []) !== contentBlockSnapshot(media.contentBlocks);
  if (contentChanged && (item.status === "PUBLISHED" || input.status === "PUBLISHED")) item.revision += 1;
  item.set({
    ...input,
    targetHrefs: input.targetHrefs,
    targetHref: input.targetHrefs.find((href) => !href.startsWith("/client/")) ?? input.targetHrefs[0] ?? "",
    clientTargetHref: input.targetHrefs.find((href) => href.startsWith("/client/")) ?? null,
    body: media.body, contentBlocks: media.contentBlocks, images: media.images, videos: media.videos, startsAt: input.startsAt ? new Date(input.startsAt) : null, endsAt: input.endsAt ? new Date(input.endsAt) : null, updatedBy: actor(request)._id
  });
  try { await item.save(); }
  catch (error) { await Promise.all(media.uploadedKeys.map((key) => deleteObject(key).catch(() => undefined))); throw error; }
  await Promise.all(media.removedStorageKeys.map((key) => deleteObject(key).catch(() => undefined)));
  await writeAudit(previousStatus !== item.status ? "FEATURE_ANNOUNCEMENT_STATUS_CHANGED" : "FEATURE_ANNOUNCEMENT_UPDATED", item, actor(request)._id, previousStatus);
  response.json({ success: true, data: { announcement: dto(item) } });
}));
