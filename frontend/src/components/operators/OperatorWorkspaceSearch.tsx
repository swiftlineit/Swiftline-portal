"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { FiArrowUpRight, FiFileText, FiPackage, FiSearch, FiX } from "react-icons/fi";
import { navigationFor, quickActionsFor } from "@/components/operators/OperatorWorkspaceNavigation";
import type { OperatorSession } from "@/lib/operatorDirectory";
import { listOperatorClientBookedShipments, listOperatorStaffBookedShipments } from "@/lib/operatorShipments";

type SearchResult = { path: string; label: string; description: string; kind: "page" | "shipment" };
type ShipmentResults = { key: string; results: SearchResult[]; failed: boolean };

export default function OperatorWorkspaceSearch({ operatorSlug, session }: {
  operatorSlug: string;
  session: OperatorSession | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [openedPath, setOpenedPath] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [retry, setRetry] = useState(0);
  const [shipments, setShipments] = useState<ShipmentResults | null>(null);
  const available = session?.operator.slug === operatorSlug ? session : null;
  const open = openedPath === pathname && Boolean(available);
  const term = query.trim();
  const base = `/portal/${encodeURIComponent(operatorSlug)}`;
  const scope = available ? JSON.stringify([
    available.operator.id, operatorSlug, available.membership, available.access
  ]) : "";
  const requestKey = JSON.stringify([scope, term, retry]);
  const canSearchShipments = open && term.length >= 2;
  const currentShipments = shipments?.key === requestKey ? shipments : null;
  const loading = canSearchShipments && !currentShipments;

  const destinations = available ? [
    ...navigationFor(available, operatorSlug).flatMap((group) => group.links),
    ...quickActionsFor(available, operatorSlug),
    ...(available.access.mode === "MEMBER" && !available.access.readOnly
      && ["OPERATOR_ADMIN", "OPERATIONS"].includes(available.membership.role)
      ? [{ label: "Company settings", path: `${base}/settings` }] : []),
    ...(available.access.mode === "MEMBER" ? [{ label: "My profile", path: `${base}/profile` }] : [])
  ] : [];
  const tokens = term.toLowerCase().split(/\s+/).filter((token) => Boolean(token) && token !== "page" && token !== "pages");
  const pages: SearchResult[] = tokens.length ? destinations
    .filter((item, index, items) => items.findIndex((other) => other.path === item.path) === index)
    .filter((item) => tokens.every((token) => `${item.label} ${item.path.slice(base.length).replaceAll("-", " ")}`.toLowerCase().includes(token)))
    .slice(0, 8)
    .map((item) => ({ ...item, kind: "page", description: "Open page" })) : [];
  const shipmentMatches = canSearchShipments ? currentShipments?.results ?? [] : [];
  const results = [...pages, ...shipmentMatches];
  const selectedIndex = activeIndex >= 0 && activeIndex < results.length ? activeIndex : -1;

  useEffect(() => {
    function outsidePress(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpenedPath(null);
    }
    document.addEventListener("pointerdown", outsidePress);
    return () => document.removeEventListener("pointerdown", outsidePress);
  }, []);

  useEffect(() => {
    if (!canSearchShipments || !available) return;
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(async () => {
      const input = { page: 1, pageSize: 5, search: term };
      try {
        let matches: SearchResult[];
        if (available.membership.role === "CLIENT") {
          const response = await listOperatorClientBookedShipments(operatorSlug, input, controller.signal);
          matches = response.shipments.slice(0, 5).map((row) => ({
            kind: "shipment", path: `${base}/shipments/${encodeURIComponent(row.id)}`,
            label: row.swiftlineTrackingNumber || row.awbNumbers?.[0] || "Booked shipment",
            description: [row.consignee, row.statusLabel || row.status?.replaceAll("_", " ")].filter(Boolean).join(" · ")
          }));
        } else {
          const response = await listOperatorStaffBookedShipments(operatorSlug, input, controller.signal);
          matches = response.shipments.slice(0, 5).map((row) => ({
            kind: "shipment", path: `${base}/shipments/${encodeURIComponent(row.draft._id)}`,
            label: row.shipment?.swiftlineTrackingNumber || row.shipment?.parcelNumbers?.[0] || "Booked shipment",
            description: [row.draft.consigneeEnteredAddress.companyName || row.draft.consigneeEnteredAddress.contactName,
              (row.currentEvent?.status || row.shipment?.status || row.draft.bookingState).replaceAll("_", " ")].filter(Boolean).join(" · ")
          }));
        }
        if (active) setShipments({ key: requestKey, results: matches, failed: false });
      } catch {
        if (active) setShipments({ key: requestKey, results: [], failed: true });
      }
    }, 300);
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [canSearchShipments, available, operatorSlug, base, term, requestKey]);

  function choose(result: SearchResult) {
    setOpenedPath(null);
    setQuery("");
    setActiveIndex(-1);
    router.push(result.path);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setOpenedPath(null);
      setActiveIndex(-1);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpenedPath(pathname);
      if (results.length) setActiveIndex(event.key === "ArrowDown"
        ? (selectedIndex + 1) % results.length
        : (selectedIndex <= 0 ? results.length : selectedIndex) - 1);
    } else if (event.key === "Enter" && open && results.length) {
      event.preventDefault();
      choose(results[selectedIndex < 0 ? 0 : selectedIndex]!);
    }
  }

  useEffect(() => {
    if (open && selectedIndex >= 0) document.getElementById(`${listId}-${selectedIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex, listId]);

  return (
    <div ref={rootRef} className="relative w-full max-w-xl" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpenedPath(null);
    }}>
      <div className="flex h-11 items-center gap-2 rounded-xl border border-white/20 bg-white/[0.08] px-3 text-white focus-within:border-[#F0DE36] focus-within:ring-2 focus-within:ring-[#F0DE36]/25">
        <FiSearch aria-hidden="true" className="h-4 w-4 shrink-0 text-[#CDD1F2]" />
        <input ref={inputRef} type="search" role="combobox" aria-label="Search pages and shipments" aria-autocomplete="list"
          aria-expanded={open && Boolean(term)} aria-controls={open && term ? listId : undefined}
          aria-describedby={open && !term ? `${listId}-hint` : undefined}
          aria-activedescendant={open && selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined}
          autoComplete="off" spellCheck={false} maxLength={100} value={query} disabled={!available}
          placeholder="Search pages or shipments…"
          className="min-w-0 flex-1 border-0 bg-transparent text-sm text-white outline-none placeholder:text-[#CDD1F2] [&::-webkit-search-cancel-button]:hidden"
          onFocus={() => setOpenedPath(pathname)} onKeyDown={onKeyDown}
          onChange={(event) => { setQuery(event.target.value); setOpenedPath(pathname); setActiveIndex(-1); }} />
        {query ? <button type="button" aria-label="Clear workspace search" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#CDD1F2] hover:bg-white/10 hover:text-white"
          onClick={() => { setQuery(""); setActiveIndex(-1); inputRef.current?.focus(); }}><FiX aria-hidden="true" /></button> : null}
      </div>
      {open && term ? (
        <div className="portal-theme-surface absolute left-0 right-0 top-full z-50 mt-2 max-h-[min(65dvh,28rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white text-slate-900 shadow-xl">
          <div id={listId} role="listbox" aria-label="Workspace search results">
            {(["page", "shipment"] as const).map((kind) => {
              const entries = results.map((result, index) => ({ result, index })).filter(({ result }) => result.kind === kind);
              return entries.length ? <div key={kind} role="group" aria-label={kind === "page" ? "Pages" : "Shipments"} className="p-1.5">
                <p aria-hidden="true" className="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">{kind === "page" ? "Pages" : "Shipments"}</p>
                {entries.map(({ result, index }) => <button key={result.path} id={`${listId}-${index}`} type="button" role="option" aria-selected={selectedIndex === index}
                  tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(result)}
                  className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left ${selectedIndex === index ? "bg-slate-100" : "hover:bg-slate-50"}`}>
                  {kind === "page" ? <FiFileText aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" /> : <FiPackage aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" />}
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{result.label}</span><span className="block truncate text-xs text-slate-500">{result.description}</span></span>
                  <FiArrowUpRight aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400" />
                </button>)}
              </div> : null;
            })}
          </div>
          <div role="status" aria-live="polite" className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
            {term.length < 2 ? "Type at least 2 characters to search booked shipments." : loading ? "Searching shipments…"
              : currentShipments?.failed ? "Could not search shipments. Page navigation is still available."
                : results.length ? `${pages.length} ${pages.length === 1 ? "page" : "pages"} · ${shipmentMatches.length} ${shipmentMatches.length === 1 ? "shipment" : "shipments"} shown` : "No matching pages or shipments."}
            {currentShipments?.failed && canSearchShipments ? <button type="button" onClick={() => { setRetry((value) => value + 1); inputRef.current?.focus(); }} className="ml-2 font-semibold text-[#0D1282] underline">Retry shipment search</button> : null}
          </div>
        </div>
      ) : open ? (
        <p id={`${listId}-hint`} role="status" className="portal-theme-surface absolute left-0 right-0 top-full z-50 mt-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500 shadow-lg">
          Search pages or shipments.
        </p>
      ) : null}
    </div>
  );
}
