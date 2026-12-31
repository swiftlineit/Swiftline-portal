import { expect, test, type Page, type Route } from "playwright/test";
import { readFileSync } from "node:fs";
import type { FeatureAnnouncement, FeatureAnnouncementContentBlock } from "../src/lib/featureAnnouncements";

const announcementId = "507f1f77bcf86cd799439011";
const imageId = "507f1f77bcf86cd799439012";
const videoId = "507f1f77bcf86cd799439013";
const animatedGif = readFileSync("public/success circle check.gif");

function json(route: Route, payload: unknown) {
  const origin = route.request().headers().origin;
  return route.fulfill({ contentType: "application/json", headers: origin ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" } : {}, body: JSON.stringify(payload) });
}

async function fixture(page: Page) {
  const state = { items: [] as FeatureAnnouncement[], saves: [] as { blocks: FeatureAnnouncementContentBlock[]; images: number; videos: number }[], video: Buffer.alloc(0), videoReads: 0 };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": request.headers().origin || "*", "access-control-allow-credentials": "true", "access-control-allow-methods": "GET,POST,PATCH,OPTIONS", "access-control-allow-headers": "authorization,content-type" } });
    if (pathname.endsWith("/auth/refresh")) return json(route, { success: true, accessToken: "announcement-browser-fixture" });
    if (pathname.endsWith("/auth/me")) return json(route, { success: true, user: { name: "Announcement Reviewer", email: "fixture@example.test", role: "operations", hasSeenWelcome: true, assignedBranches: [] } });
    if (pathname.endsWith("/auth/client-workspaces")) return json(route, { success: true, swiftline: true, operators: [] });
    if (pathname.endsWith("/feature-announcements/manage/targets")) return json(route, { success: true, data: { targets: [{ href: "/client/dashboard", roles: ["client"] }] } });
    if (/\/feature-announcements\/manage(?:\/[^/]+)?$/.test(pathname)) {
      if (request.method() === "GET") return json(route, { success: true, data: { announcements: state.items, nextCursor: null } });
      const form = await new Request("http://fixture.test/", { method: "POST", headers: request.headers(), body: new Uint8Array(request.postDataBuffer()!) }).formData();
      const input = JSON.parse(String(form.get("announcement")));
      const files = form.getAll("videos");
      if (files[0] instanceof File) state.video = Buffer.from(await files[0].arrayBuffer());
      const blocks = input.contentBlocks.map((block: FeatureAnnouncementContentBlock & { fileIndex?: number }) => {
        if (block.type === "text") return block;
        if (block.type === "image") return { type: "image", imageId: block.imageId || imageId, alt: block.alt };
        return { type: "video", videoId: block.videoId || videoId, alt: block.alt };
      });
      state.saves.push({ blocks, images: form.getAll("images").length, videos: files.length });
      const item: FeatureAnnouncement = { ...input, id: announcementId, contentBlocks: blocks, targetHref: "/client/dashboard", targetHrefs: ["/client/dashboard"], seenHrefs: [], seen: false, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      state.items = [item];
      return json(route, { success: true, data: { announcement: item } });
    }
    if (pathname.includes(`/feature-announcements/${announcementId}/images/`)) return route.fulfill({ contentType: "image/gif", body: animatedGif, headers: { "access-control-allow-origin": request.headers().origin || "*", "access-control-allow-credentials": "true" } });
    if (pathname.includes(`/feature-announcements/${announcementId}/videos/`)) {
      state.videoReads += 1;
      return route.fulfill({ contentType: "video/webm", body: state.video, headers: { "access-control-allow-origin": request.headers().origin || "*", "access-control-allow-credentials": "true" } });
    }
    if (pathname.endsWith("/feature-announcements/mine")) return json(route, { success: true, data: { announcements: [] } });
    return json(route, { success: true, data: { announcements: [] }, notifications: [], unreadCount: 0, disruptions: [], entries: [], updates: [], branches: [], pauses: [], items: [], total: 0, workspaces: [] });
  });
  await page.goto("/dashboard/operations-advisory?tab=whats-new");
  await expect(page.locator(".ql-editor")).toBeVisible();
  return state;
}

async function silentVideo(page: Page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64; canvas.height = 36;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#0d1282"; context.fillRect(0, 0, 64, 36);
    const stream = canvas.captureStream(10);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const parts: Blob[] = [];
    const finished = new Promise<Blob>((resolve) => {
      recorder.ondataavailable = (event) => parts.push(event.data);
      recorder.onstop = () => resolve(new Blob(parts, { type: "video/webm" }));
    });
    recorder.start();
    await new Promise((resolve) => setTimeout(resolve, 350));
    recorder.stop();
    const blob = await finished;
    stream.getTracks().forEach((track) => track.stop());
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  return Buffer.from(bytes);
}

test("GIF and short video insert at the cursor, play, save and reopen without losing references", async ({ page }, info) => {
  const state = await fixture(page);
  await page.getByPlaceholder("A faster way to book shipments").fill("Happy New Year 2027!");
  await page.getByPlaceholder("A quick overview of what changed and why it helps.").fill("Here is to new journeys together.");
  const editor = page.locator(".ql-editor");
  await editor.fill("Wishing your team a successful year.");
  await page.getByLabel("Choose guide images or videos to insert").setInputFiles([
    { name: "greeting.gif", mimeType: "image/gif", buffer: animatedGif },
    { name: "greeting.webm", mimeType: "video/webm", buffer: await silentVideo(page) }
  ]);
  await expect(editor.locator("img")).toHaveCount(1);
  await expect(editor.locator("video")).toHaveCount(1);
  await expect(page.getByText("2 / 4 media files", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const video = dialog.locator("video");
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
  await video.evaluate((element: HTMLVideoElement) => { element.loop = true; return element.play(); });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.screenshot({ path: info.outputPath("media-preview.png") });
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Save announcement", exact: true }).click();
  await expect.poll(() => state.saves.length).toBe(1);
  expect(state.saves[0]).toMatchObject({ images: 1, videos: 1 });
  expect(state.saves[0]!.blocks.map((block) => block.type)).toEqual(expect.arrayContaining(["text", "image", "video"]));
  await page.reload();
  await page.getByRole("button", { name: /Happy New Year 2027!/ }).click();
  await expect(editor.locator("img")).toHaveCount(1);
  await expect(editor.locator("video")).toHaveCount(1);
  await editor.click();
  await editor.press("Control+End");
  await editor.press("Enter");
  await editor.pressSequentially("Another successful year together.");
  await page.getByRole("button", { name: "Save announcement", exact: true }).click();
  await expect.poll(() => state.saves.length).toBe(2);
  expect(state.saves[1]).toMatchObject({ images: 0, videos: 0 });
  expect(state.saves[1]!.blocks).toEqual(expect.arrayContaining([{ type: "video", videoId, alt: "greeting" }, { type: "image", imageId, alt: "greeting" }]));
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const readsBeforeClick = state.videoReads;
  await expect(dialog.getByRole("button", { name: /Load video/ })).toBeVisible();
  expect(state.videoReads).toBe(readsBeforeClick);
  await dialog.getByRole("button", { name: /Load video/ }).click();
  await expect.poll(() => state.videoReads).toBe(readsBeforeClick + 1);
  await expect.poll(() => dialog.locator("video").evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await editor.locator("video").click({ position: { x: 8, y: 8 } });
  await page.getByRole("button", { name: "Remove selected media", exact: true }).click();
  await expect(editor.locator("video")).toHaveCount(0);
  await expect(editor.locator("img")).toHaveCount(1);
  await page.getByRole("button", { name: "Save announcement", exact: true }).click();
  await expect.poll(() => state.saves.length).toBe(3);
  expect(state.saves[2]!.blocks.some((block) => block.type === "video")).toBe(false);
  expect(state.saves[2]!.blocks.some((block) => block.type === "image")).toBe(true);
});

test("editor rejects unsupported, oversized and excess media and retains YouTube previews", async ({ page }) => {
  await fixture(page);
  const input = page.getByLabel("Choose guide images or videos to insert");
  await input.setInputFiles({ name: "unsupported.mov", mimeType: "video/quicktime", buffer: Buffer.from("invalid") });
  await expect(page.getByText("Choose JPG, PNG, WebP, or GIF images, or MP4 or WebM videos.", { exact: true })).toBeVisible();
  await input.setInputFiles({ name: "large.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(page.getByText("Images must be 5 MB or smaller; videos must be 10 MB or smaller. Empty files are not supported.", { exact: true })).toBeVisible();
  await input.setInputFiles(Array.from({ length: 5 }, (_, index) => ({ name: `image-${index}.gif`, mimeType: "image/gif", buffer: animatedGif })));
  await expect(page.getByText("An announcement can include up to four images or videos.", { exact: true })).toBeVisible();
  await expect(page.locator(".ql-editor img, .ql-editor video")).toHaveCount(0);
  await page.getByPlaceholder("A faster way to book shipments").fill("Video help");
  await page.getByPlaceholder("https://www.youtube.com/watch?v=…").fill("https://youtu.be/abcdefghijk");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Play tutorial video", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog").locator("iframe")).toHaveCount(0);
});
