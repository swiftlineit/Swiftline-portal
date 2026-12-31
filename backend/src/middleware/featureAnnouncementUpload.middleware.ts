import { AsyncResource } from "node:async_hooks";
import type { RequestHandler } from "express";
import { createMemoryUpload } from "./memoryUpload.js";
import { announcementImageTypes, announcementVideoTypes, announcementVideoMaxBytes } from "../services/featureAnnouncementMedia.service.js";

const upload = createMemoryUpload({
  field: [{ name: "images", maxCount: 4 }, { name: "videos", maxCount: 4 }],
  maxBytes: announcementVideoMaxBytes,
  maxFiles: 4,
  accept: { images: announcementImageTypes, videos: announcementVideoTypes },
  messages: {
    tooLarge: (field) => field === "images" ? "Each guide image must be 5 MB or smaller." : "Each guide video must be 10 MB or smaller.",
    tooMany: "An announcement can include up to four images or videos.",
    unexpectedField: "Upload guide images using images and videos using videos.",
    wrongType: "Choose JPG, PNG, WebP, or GIF images, or MP4 or WebM videos.",
    failed: "Guide media upload failed."
  }
});

// Multipart stream callbacks can run outside the request's async context.
// Retain the authenticated tenant (including read-only support restrictions).
export const featureAnnouncementUpload: RequestHandler = (request, response, next) => {
  upload(request, response, AsyncResource.bind(next));
};
