"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import type { IconType } from "react-icons";
import { FiAlertCircle, FiArrowRight, FiCheckCircle, FiClock, FiMoreVertical } from "react-icons/fi";
import { TbBuildingWarehouse, TbChecklist, TbFileReport, TbMessages, TbPackages, TbReceiptRupee, TbTruckDelivery, TbTruckLoading } from "react-icons/tb";
import { EmptyState, RowsSkeleton, SectionCard, severityStyles } from "@/components/dashboard/DashboardWidgets";
import { actionScopeQuery, getDashboardActions, type ActionScope, type ActionSummary } from "@/lib/dashboardActions";

const categoryIcons: Record<string, IconType> = {
  All: TbChecklist,
  Pickups: TbTruckLoading,
  Shipments: TbPackages,
  Delivery: TbTruckDelivery,
  Accounts: TbBuildingWarehouse,
  Support: TbMessages,
  Payments: TbReceiptRupee,
  Claims: TbFileReport,
};

export default function DashboardActionTasks({ scope }: { scope?: ActionScope }) {
  const key = actionScopeQuery(scope).toString();
  const [state, setState] = useState<{ key: string; data: ActionSummary | null; error: string }>({ key: "", data: null, error: "" });
  const [refreshing, setRefreshing] = useState(false);
  const [category, setCategory] = useState("All");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const data = state.key === key ? state.data : null;
  const error = state.key === key ? state.error : "";

  useEffect(() => {
    if (!menuOpen) return;
    const focusTimer = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    });
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(focusTimer);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    let active = true;
    let running = false;
    let lastLoaded = 0;
    let controller: AbortController | undefined;
    const query = new URLSearchParams(key);
    const selectedScope = query.has("businessAccountId") ? { businessAccountId: query.get("businessAccountId")!, branchId: query.get("branchId") || undefined } : undefined;
    async function load(force = false) {
      if (running || (!force && (document.visibilityState === "hidden" || Date.now() - lastLoaded < 15_000))) return;
      running = true;
      controller = new AbortController();
      setRefreshing(true);
      try {
        const result = await getDashboardActions<ActionSummary>({ scope: selectedScope, signal: controller.signal });
        if (active) setState({ key, data: result, error: "" });
        lastLoaded = Date.now();
      } catch (caught) {
        if (active) setState((previous) => ({ key, data: previous.key === key ? previous.data : null, error: caught instanceof Error ? caught.message : "Action queues could not be loaded." }));
      } finally {
        running = false;
        if (active) setRefreshing(false);
      }
    }
    const onFocus = () => void load();
    void load(true);
    const timer = window.setInterval(onFocus, 60_000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      active = false; controller?.abort(); window.clearInterval(timer);
      window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus);
    };
  }, [key]);

  const categories = ["All", ...new Set(data?.tasks.map((task) => task.category) ?? [])];
  const selectedCategory = categories.includes(category) ? category : "All";
  const tasks = data?.tasks.filter((task) => selectedCategory === "All" || task.category === selectedCategory) ?? [];
  const incomplete = Boolean(error || data?.unavailable.length);

  return (
    <div className="min-w-0 lg:relative">
    <SectionCard icon={FiClock} title="Tasks requiring action" subtitle={scope ? "Actions available to you in this account and branch" : "Your authorized queues, with urgent work first"}
      className="min-h-0 lg:absolute lg:inset-0 [&>header]:flex-nowrap [&>header]:gap-2"
      bodyClassName="flex min-h-0 flex-col overflow-hidden"
      action={
        <div ref={menuRef} className="relative z-20 shrink-0">
          <button ref={menuButtonRef} type="button" onClick={() => setMenuOpen((open) => !open)} aria-label="Filter action tasks" aria-haspopup="menu" aria-controls={menuOpen ? menuId : undefined} aria-expanded={menuOpen} className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border text-[#0D1282] transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D1282] ${menuOpen ? "border-[#0D1282]/20 bg-[#0D1282]/8 shadow-sm" : "border-slate-200/80 bg-white/80 hover:border-[#0D1282]/20 hover:bg-[#0D1282]/5"}`}>
            <FiMoreVertical aria-hidden="true" className="h-4 w-4" />
          </button>
          {menuOpen ? (
            <div id={menuId} role="menu" aria-label="Filter action tasks" onKeyDown={(event) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
              const current = options.indexOf(document.activeElement as HTMLButtonElement);
              const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
              options[next]?.focus();
            }} className="absolute right-0 top-full mt-2 w-56 origin-top-right rounded-2xl border border-slate-200/80 bg-white p-1.5 shadow-[0_12px_36px_-10px_rgba(15,23,42,0.25)] ring-1 ring-slate-900/3">
              <p className="px-3 pb-2 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Show tasks</p>
              {categories.map((item) => {
                const CategoryIcon = categoryIcons[item] ?? TbChecklist;
                const selected = item === selectedCategory;
                return (
                  <button key={item} type="button" role="menuitemradio" aria-checked={selected} onClick={() => { setCategory(item); setMenuOpen(false); menuButtonRef.current?.focus(); }} className={`flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#0D1282] ${selected ? "bg-[#0D1282]/6 font-semibold text-[#0D1282]" : "font-medium text-slate-600 hover:bg-slate-50"}`}>
                    <CategoryIcon aria-hidden="true" className={`h-[18px] w-[18px] shrink-0 ${selected ? "text-[#0D1282]" : "text-slate-400"}`} />
                    <span className="flex-1">{item === "All" ? "All tasks" : item}</span>
                    <span className={`text-[11px] font-medium tabular-nums ${selected ? "text-[#0D1282]/65" : "text-slate-400"}`}>{data?.tasks.filter((task) => item === "All" || task.category === item).length ?? 0}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      }>
      {incomplete ? <div role="status" className="mb-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900"><FiAlertCircle aria-hidden="true" className="mt-0.5 shrink-0" /><span>{error || `Some queues could not be checked: ${data?.unavailable.join(", ")}. It will retry automatically.`}{data && error ? " The counts below are from the last successful check." : ""}</span></div> : null}
      {!data && !error ? <RowsSkeleton rows={5} /> : null}
      {data && data.tasks.length ? <>
        <ul className="min-h-0 max-h-96 flex-1 divide-y divide-slate-100 overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white lg:max-h-none [scrollbar-width:thin] [scrollbar-color:#cbd5e1_transparent] [&::-webkit-scrollbar]:w-1 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300" aria-label="Action queues" aria-busy={refreshing}>
          {tasks.map((task) => <li key={task.id}>
            <Link href={task.href} prefetch={false} className="group flex min-h-14 items-center gap-2.5 px-3 py-2.5 transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#0D1282]">
              <span aria-hidden="true" className={`h-7 w-0.5 shrink-0 rounded-full ${severityStyles[task.tone].rail}`} />
              <span className="min-w-0 flex-1">
                <span className="mb-0.5 flex flex-wrap items-center gap-x-2 text-[9px] font-semibold uppercase tracking-wide text-slate-400"><span>{task.category}</span>{task.tone === "critical" ? <span className="text-red-700">Urgent</span> : null}</span>
                <span className="block text-xs font-semibold leading-4 text-slate-900 group-hover:text-[#0D1282]">{task.label}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5"><span className="inline-flex min-w-7 items-center justify-center rounded-lg bg-[#0D1282]/5 px-2 py-1 text-xs font-bold tabular-nums text-[#0D1282]">{task.count.toLocaleString("en-IN")}</span><FiArrowRight aria-hidden="true" className="hidden h-3 w-3 text-slate-400 sm:block" /></span>
            </Link>
          </li>)}
        </ul>
      </> : null}
      {data && !data.tasks.length && !incomplete ? <EmptyState icon={FiCheckCircle} title="All caught up" message="No tasks are waiting for action within your access." /> : null}
      {!data && error ? <p className="py-6 text-center text-sm text-slate-500">Your pending work could not be checked. It will retry automatically.</p> : null}
    </SectionCard>
    </div>
  );
}
