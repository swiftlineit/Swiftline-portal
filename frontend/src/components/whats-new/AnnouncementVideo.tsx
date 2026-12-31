"use client";

import { useEffect, useState } from "react";
import { FiPlay } from "react-icons/fi";
import { announcementVideoPath } from "@/lib/featureAnnouncements";
import { fetchWithAuth } from "@/lib/shipmentsList";

export default function AnnouncementVideo({ announcementId, videoId, alt, previewUrl }: {
  announcementId: string;
  videoId: string;
  alt: string;
  previewUrl?: string;
}) {
  const sourceKey = `${announcementId}:${videoId}:${previewUrl ?? ""}`;
  const [requestedKey, setRequestedKey] = useState<string | null>(null);
  const [loadedVideo, setLoadedVideo] = useState<{ key: string; source: string; failed: boolean } | null>(null);
  const requested = requestedKey === sourceKey;

  useEffect(() => {
    if (!requested || previewUrl) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    const controller = new AbortController();
    void fetchWithAuth(announcementVideoPath(announcementId, videoId), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Guide video is unavailable.");
        const blob = await response.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setLoadedVideo({ key: sourceKey, source: objectUrl, failed: false });
      })
      .catch(() => { if (!cancelled) setLoadedVideo({ key: sourceKey, source: "", failed: true }); });
    return () => { cancelled = true; controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [announcementId, videoId, previewUrl, sourceKey, requested]);

  const source = previewUrl ?? (loadedVideo?.key === sourceKey ? loadedVideo.source : null);
  const failed = loadedVideo?.key === sourceKey && loadedVideo.failed;
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-[#12185A]">
      {source ? <video src={source} aria-label={alt || "Announcement video"} controls playsInline preload="metadata" className="aspect-video w-full object-contain">Your browser does not support video playback.</video> : requested ? (
        <p role="status" className="flex aspect-video items-center justify-center px-4 text-center text-sm text-white">{failed ? "This guide video is unavailable." : "Loading guide video…"}</p>
      ) : (
        <button type="button" onClick={() => setRequestedKey(sourceKey)} className="flex aspect-video w-full flex-col items-center justify-center gap-3 text-white hover:bg-[#252B83] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#F0DE36]">
          <span className="rounded-full bg-[#F0DE36] p-4 text-[#12185A]"><FiPlay aria-hidden="true" className="h-6 w-6" /></span>
          <span className="text-sm font-semibold">Load video{alt ? ` · ${alt}` : ""}</span>
        </button>
      )}
    </div>
  );
}
