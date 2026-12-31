import { matchesDeclaredType } from "./storage/fileSignature.js";

export const announcementImageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export const announcementVideoTypes = ["video/mp4", "video/webm"] as const;
export const announcementImageMaxBytes = 5 * 1024 * 1024;
export const announcementVideoMaxBytes = 10 * 1024 * 1024;

export function announcementMediaUploadError(file: Pick<Express.Multer.File, "fieldname" | "mimetype" | "size" | "buffer">): string | null {
  const image = file.fieldname === "images";
  const allowed: readonly string[] = image ? announcementImageTypes : announcementVideoTypes;
  if ((!image && file.fieldname !== "videos") || !allowed.includes(file.mimetype)) {
    return "Choose JPG, PNG, WebP, or GIF images, or MP4 or WebM videos.";
  }
  if (file.size < 1 || file.size > (image ? announcementImageMaxBytes : announcementVideoMaxBytes)) {
    return image ? "Each guide image must be 5 MB or smaller." : "Each guide video must be 10 MB or smaller.";
  }
  if (!matchesDeclaredType(file.buffer, file.mimetype)) return "An uploaded guide image or video does not match its file type.";
  return null;
}
