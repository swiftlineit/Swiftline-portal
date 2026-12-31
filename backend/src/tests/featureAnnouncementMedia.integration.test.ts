import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";
import express, { type Request, type ErrorRequestHandler } from "express";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { FeatureAnnouncement } from "../models/featureAnnouncement.model.js";
import { Tenant } from "../models/tenant.model.js";
import { featureAnnouncementRouter } from "../routes/featureAnnouncement.routes.js";
import { announcementInputSchema } from "../services/featureAnnouncement.service.js";
import { announcementMediaUploadError, announcementImageMaxBytes, announcementVideoMaxBytes } from "../services/featureAnnouncementMedia.service.js";
import { runWithTenantContext } from "../services/tenantScope.service.js";
import { deleteObject, objectExists } from "../services/storage/storage.service.js";

const databaseName = `sl_announcement_test_${Date.now()}`;
const tenantId = new mongoose.Types.ObjectId();
const otherTenantId = new mongoose.Types.ObjectId();
const actorId = new mongoose.Types.ObjectId();
const uploadedKeys = new Set<string>();
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
// A file-type fixture: an MP4 ftyp box, without a playable movie payload.
const mp4Header = Buffer.from([0, 0, 0, 24, ...Buffer.from("ftypisom"), 0, 0, 0, 0, ...Buffer.from("isommp42")]);
let server: Server;
let base: string;
let saved: { id: string; contentBlocks: Array<{ type: string; imageId?: string; videoId?: string; text?: string; alt?: string }>; revision: number };
const draft = {
  title: "Happy New Year 2027!", summary: "Here is to new journeys together.", body: "Wishing your team a successful year.",
  roles: ["client"], targetHrefs: ["/client/dashboard"], videoUrl: null, status: "DRAFT", startsAt: null, endsAt: null,
  contentBlocks: [{ type: "image", fileIndex: 0, alt: "New Year GIF" }, { type: "video", fileIndex: 0, alt: "New Year video" }, { type: "text", text: "Wishing your team a successful year." }]
};

async function request(path: string, init: RequestInit = {}, role: string | null = "operations", otherTenant = false) {
  return fetch(`${base}${path}`, { ...init, headers: { ...(role ? { "x-test-role": role } : {}), ...(otherTenant ? { "x-test-tenant": "other" } : {}), ...init.headers } });
}

function form(payload: unknown, files: Array<{ field: string; name: string; type: string; data: Buffer }>) {
  const data = new FormData();
  data.append("announcement", JSON.stringify(payload));
  for (const file of files) data.append(file.field, new Blob([new Uint8Array(file.data)], { type: file.type }), file.name);
  return data;
}

before(async () => {
  const target = new URL(env.MONGODB_URI);
  assert.equal(target.hostname, "127.0.0.1", "This suite must use local MongoDB.");
  assert.equal(env.NODE_ENV, "test");
  assert.equal(env.STORAGE_DRIVER, "local");
  assert.equal(env.MAIL_DRIVER, "noop");
  await mongoose.connect(env.MONGODB_URI, { dbName: databaseName, serverSelectionTimeoutMS: 5000 });
  await Tenant.create({ _id: tenantId, kind: "SWIFTLINE", status: "ACTIVE", companyName: "Announcement Test", slug: "swiftline" });
  const app = express();
  app.use(express.json());
  // Test identities only; the router's real authentication requirement, role,
  // publication-window and tenant-scoped database checks still execute.
  app.use((req, _res, next) => {
    const role = req.header("x-test-role");
    if (role) (req as Request & { user: unknown }).user = { _id: actorId, role };
    runWithTenantContext({ tenantId: req.header("x-test-tenant") === "other" ? otherTenantId : tenantId, kind: "SWIFTLINE" }, next);
  });
  app.use("/announcements", featureAnnouncementRouter);
  const errors: ErrorRequestHandler = (error: Error, _req, res, _next) => { res.status(500).json({ message: error.message }); };
  app.use(errors);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}/announcements`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  for (const key of uploadedKeys) await deleteObject(key);
  if (mongoose.connection.readyState === 1) {
    assert.equal(mongoose.connection.name, databaseName);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test("GIF and uploaded video persist together, retain separate IDs, and are privately served", async () => {
  const response = await request("/manage", { method: "POST", body: form(draft, [
    { field: "images", name: "greeting.gif", type: "image/gif", data: gif },
    { field: "videos", name: "greeting.mp4", type: "video/mp4", data: mp4Header }
  ]) });
  assert.equal(response.status, 201, await response.clone().text());
  saved = (await response.json()).data.announcement;
  assert.deepEqual(saved.contentBlocks.map((block) => block.type), ["image", "video", "text"]);
  const item = await runWithTenantContext({ tenantId, kind: "SWIFTLINE" }, () => FeatureAnnouncement.findById(saved.id).orFail().exec());
  assert.equal(item.images[0]!.mimeType, "image/gif");
  assert.equal(item.videos[0]!.mimeType, "video/mp4");
  [...item.images, ...item.videos].forEach((media) => uploadedKeys.add(media.storageKey));
  for (const [field, mediaId, bytes, type] of [
    ["images", saved.contentBlocks[0]!.imageId!, gif, "image/gif"],
    ["videos", saved.contentBlocks[1]!.videoId!, mp4Header, "video/mp4"]
  ] as const) {
    const media = await request(`/${saved.id}/${field}/${mediaId}`);
    assert.equal(media.status, 200);
    assert.equal(media.headers.get("content-type"), type);
    assert.match(media.headers.get("cache-control") ?? "", /private, no-store/);
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), bytes);
    assert.equal((await request(`/${saved.id}/${field}/${mediaId}`, {}, "client")).status, 404);
    assert.equal((await request(`/${saved.id}/${field}/${mediaId}`, {}, "operations", true)).status, 404);
  }
});

test("media and announcement management require the permitted role and tenant", async () => {
  assert.equal((await request("/manage", {}, null)).status, 401);
  assert.equal((await request("/manage", {}, "client")).status, 403);
  assert.equal((await request(`/${saved.id}/videos/${saved.contentBlocks[1]!.videoId}`, {}, null)).status, 401);
  const foreign = await request(`/manage/${saved.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...draft, contentBlocks: saved.contentBlocks }) }, "operations", true);
  assert.equal(foreign.status, 404);
  const foreignMultipart = await request(`/manage/${saved.id}`, { method: "PATCH", body: form({ ...draft, contentBlocks: saved.contentBlocks }, []) }, "operations", true);
  assert.equal(foreignMultipart.status, 404);
});

test("save/reopen keeps both saved media references and publication gates viewers", async () => {
  const published = { ...draft, status: "PUBLISHED", startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(), contentBlocks: saved.contentBlocks };
  const update = await request(`/manage/${saved.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(published) });
  assert.equal(update.status, 200, await update.clone().text());
  const current = (await update.json()).data.announcement;
  assert.deepEqual(current.contentBlocks, saved.contentBlocks);
  const path = `/${saved.id}/videos/${saved.contentBlocks[1]!.videoId}`;
  assert.equal((await request(path, {}, "client")).status, 200);
  assert.equal((await request(path, {}, "finance")).status, 404);
  const changedBlocks = current.contentBlocks.map((block: { type: string; alt?: string }) => block.type === "video" ? { ...block, alt: "Updated video description" } : block);
  const changed = await request(`/manage/${saved.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...published, contentBlocks: changedBlocks }) });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).data.announcement.revision, current.revision + 1);
});

test("rejects spoofed files, wrong fields, oversize images, and missing saved videos", async () => {
  for (const file of [
    { field: "videos", name: "spoof.mp4", type: "video/mp4", data: Buffer.from("<script>not video</script>") },
    { field: "images", name: "wrong.mp4", type: "video/mp4", data: mp4Header },
    { field: "images", name: "large.gif", type: "image/gif", data: Buffer.concat([gif, Buffer.alloc(announcementImageMaxBytes)]) }
  ]) {
    const payload = { ...draft, contentBlocks: [{ type: file.field === "images" ? "image" : "video", fileIndex: 0, alt: "Invalid media" }] };
    const response = await request("/manage", { method: "POST", body: form(payload, [file]) });
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, file.name === "spoof.mp4" ? /does not match/ : file.name === "large.gif" ? /5 MB/ : /Choose/);
  }
  const missing = await request(`/manage/${saved.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...draft, contentBlocks: [{ type: "video", videoId: new mongoose.Types.ObjectId().toHexString(), alt: "Unavailable" }] }) });
  assert.equal(missing.status, 400);
});

test("removing a video deletes its stored object and invalidates its URL", async () => {
  const item = await runWithTenantContext({ tenantId, kind: "SWIFTLINE" }, () => FeatureAnnouncement.findById(saved.id).orFail().exec());
  const key = item.videos[0]!.storageKey;
  assert.equal(await objectExists(key), true);
  const response = await request(`/manage/${saved.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...draft, contentBlocks: saved.contentBlocks.filter((block) => block.type !== "video") }) });
  assert.equal(response.status, 200);
  assert.equal(await objectExists(key), false);
  assert.equal((await request(`/${saved.id}/videos/${saved.contentBlocks[1]!.videoId}`)).status, 404);
});

test("mixed-media validation bounds counts, references and file sizes while accepting legacy images", () => {
  assert.equal(announcementInputSchema.safeParse(draft).success, true);
  assert.equal(announcementInputSchema.safeParse({ ...draft, contentBlocks: [{ type: "image", fileIndex: 0, alt: "Legacy screenshot" }] }).success, true);
  assert.equal(announcementInputSchema.safeParse({ ...draft, contentBlocks: Array.from({ length: 5 }, (_, i) => ({ type: i % 2 ? "image" : "video", fileIndex: Math.floor(i / 2), alt: "Media" })) }).success, false);
  assert.equal(announcementInputSchema.safeParse({ ...draft, contentBlocks: [{ type: "video", videoId: actorId.toHexString(), fileIndex: 0 }] }).success, false);
  assert.equal(announcementInputSchema.safeParse({ ...draft, contentBlocks: [{ type: "video", videoId: actorId.toHexString() }, { type: "video", videoId: actorId.toHexString() }] }).success, false);
  assert.match(announcementMediaUploadError({ fieldname: "videos", mimetype: "video/mp4", size: announcementVideoMaxBytes + 1, buffer: mp4Header }) ?? "", /10 MB/);
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);
  assert.equal(announcementMediaUploadError({ fieldname: "videos", mimetype: "video/webm", size: webm.length, buffer: webm }), null);
  assert.notEqual(announcementMediaUploadError({ fieldname: "videos", mimetype: "video/mp4", size: webm.length, buffer: webm }), null);
});
