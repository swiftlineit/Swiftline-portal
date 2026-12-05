"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { listMyAnnouncements, markAnnouncementSeen, type FeatureAnnouncement } from "@/lib/featureAnnouncements";
import WhatsNewModal from "./WhatsNewModal";

/** True when the current location has opened a badge's menu destination (including its child pages). */
function matchesTargetHref(href: string, pathname: string, search: string) {
  const [path, query] = href.split("#")[0].split("?");
  if (pathname !== path && !pathname.startsWith(`${path}/`)) return false;
  if (!query) return true;
  return search === `?${query}`;
}

/** One prompt on dashboard entry; polling only updates badges while work is in progress. */
export function useWhatsNew(home: "/dashboard" | "/client/dashboard", allowPrompt = true, ready = true) {
  const pathname = usePathname();
  const [announcements, setAnnouncements] = useState<FeatureAnnouncement[]>([]);
  const [queue, setQueue] = useState<FeatureAnnouncement[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const previousPath = useRef<string | null>(null);
  const active = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const items = await listMyAnnouncements();
      if (active.current) { setAnnouncements(items); setNow(Date.now()); }
      return items;
    } catch { return null; }
  }, []);

  useEffect(() => {
    if (!ready) return;
    active.current = true;
    const initial = window.setTimeout(() => { void refresh(); }, 0);
    const interval = window.setInterval(() => { void refresh(); }, 60_000);
    return () => { active.current = false; window.clearTimeout(initial); window.clearInterval(interval); };
  }, [refresh, ready]);

  useEffect(() => {
    const nextEnd = announcements
      .map((item) => item.endsAt ? Date.parse(item.endsAt) : null)
      .filter((end): end is number => end !== null && end > now)
      .sort((left, right) => left - right)[0];
    if (nextEnd === undefined) return;
    const timeout = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextEnd - now + 1));
    return () => window.clearTimeout(timeout);
  }, [announcements, now]);

  useEffect(() => {
    if (!ready) return;
    const entered = pathname === home && previousPath.current !== home;
    previousPath.current = pathname;
    if (!entered || !allowPrompt) return;
    let cancelled = false;
    void refresh().then((items) => {
      if (!cancelled) {
        const unread = items?.filter((item) => !item.seen && Boolean(item.title?.trim()));
        if (unread?.length) setQueue(unread);
      }
    });
    return () => { cancelled = true; };
  }, [pathname, home, allowPrompt, ready, refresh]);

  const seen = useCallback(async (item: FeatureAnnouncement) => {
    try {
      await markAnnouncementSeen(item.id);
      setAnnouncements((current) => current.map((entry) => entry.id === item.id && entry.revision === item.revision ? { ...entry, seen: true } : entry));
    } catch { /* Keep the badge so the user can retry next visit. */ }
  }, []);

  const markTargetSeen = useCallback(async (item: FeatureAnnouncement, href: string) => {
    setAnnouncements((current) => current.map((entry) => entry.id === item.id
      ? { ...entry, seenHrefs: [...new Set([...(entry.seenHrefs ?? []), href])] }
      : entry));
    try { await markAnnouncementSeen(item.id, href); }
    catch { /* The next poll restores the badge if the visit was not recorded. */ }
  }, []);

  useEffect(() => {
    if (!ready) return;
    const search = typeof window === "undefined" ? "" : window.location.search;
    const timestamp = Date.now();
    const timers: number[] = [];
    for (const item of announcements) {
      if (item.seen || item.status !== "PUBLISHED") continue;
      if (item.startsAt && Date.parse(item.startsAt) > timestamp) continue;
      if (item.endsAt && Date.parse(item.endsAt) <= timestamp) continue;
      const seenHrefs = new Set(item.seenHrefs ?? []);
      const opened = (item.targetHrefs ?? []).find((href) => !seenHrefs.has(href) && matchesTargetHref(href, pathname, search));
      if (opened) timers.push(window.setTimeout(() => { void markTargetSeen(item, opened); }, 0));
    }
    return () => { timers.forEach((timer) => window.clearTimeout(timer)); };
  }, [pathname, announcements, ready, markTargetSeen]);

  const activeAnnouncements = announcements.filter((item) => item.status === "PUBLISHED"
    && (!item.startsAt || Date.parse(item.startsAt) <= now)
    && (!item.endsAt || Date.parse(item.endsAt) > now));
  const contentfulAnnouncements = activeAnnouncements.filter((item) => Boolean(item.title?.trim()));

  return {
    badgeHrefs: activeAnnouncements.filter((item) => !item.seen).flatMap((item) => {
      const seenHrefs = new Set(item.seenHrefs ?? []);
      return (item.targetHrefs ?? []).filter((href) => !seenHrefs.has(href));
    }),
    unreadCount: contentfulAnnouncements.filter((item) => !item.seen).length,
    available: contentfulAnnouncements.length > 0,
    open: () => { if (contentfulAnnouncements.length) setQueue(contentfulAnnouncements); },
    modal: queue ? <WhatsNewModal items={queue} onSeen={seen} onClose={() => setQueue(null)} /> : null
  };
}
