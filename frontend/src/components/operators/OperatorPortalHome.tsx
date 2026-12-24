"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FiArrowRight,
  FiCalendar,
  FiCreditCard,
  FiImage,
  FiMapPin,
  FiMessageSquare,
  FiPlus
} from "react-icons/fi";
import type { IconType } from "react-icons";
import OperatorPageLoading from "@/components/operators/OperatorLoadingState";
import { useReportOperatorWorkspaceIssue } from "@/components/operators/OperatorWorkspaceAvailabilityBoundary";
import { getOperatorSession, type OperatorSession } from "@/lib/operatorDirectory";
import { getOperatorHome, type OperatorHomeData } from "@/lib/operatorHome";
import { loadOperatorBannerImage } from "@/lib/operatorSettings";

const panel = "portal-theme-surface min-w-0 rounded-2xl border border-slate-200 bg-white shadow-sm";
const number = (value: number) => new Intl.NumberFormat("en-IN").format(value);
const money = (minor: number, currency = "INR") => new Intl.NumberFormat("en-IN", {
  style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2
}).format(minor / 100);
const dayLabel = (value: string) => new Date(`${value}T12:00:00.000Z`).toLocaleDateString("en-IN", {
  day: "numeric", month: "short", timeZone: "Asia/Kolkata"
});
const dateLabel = (value: string | null) => value ? new Date(value).toLocaleDateString("en-IN", {
  day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata"
}) : "-";
const titleCase = (value: string) => value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

type Tone = "indigo" | "teal" | "amber" | "sky";
type KpiItem = { label: string; value: string; hint: string; tone: Tone; detail?: string };

const toneStyles: Record<Tone, { label: string; value: string; meta: string }> = {
  indigo: { label: "text-[#0D1282]/70", value: "text-[#0D1282]", meta: "text-slate-500" },
  teal: { label: "text-[#303978]", value: "text-[#1C257E]", meta: "text-slate-500" },
  amber: { label: "text-[#0D1282]/75", value: "text-[#0D1282]", meta: "text-slate-600" },
  sky: { label: "text-slate-500", value: "text-slate-900", meta: "text-slate-500" }
};

function Action({ href, icon: Icon, children, primary = false }: {
  href: string; icon: IconType; children: React.ReactNode; primary?: boolean;
}) {
  return <Link href={href} data-portal-theme-dashboard-action={primary ? "primary" : "secondary"} className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition duration-200 ease-out hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D1282] motion-reduce:transition-none motion-reduce:hover:translate-y-0 sm:min-h-11 ${primary ? "border border-slate-300 bg-[#F0DE36] text-[#0D1282] shadow-sm hover:bg-[#e5d331]" : "border border-slate-300 bg-white/90 text-slate-700 hover:border-[#0D1282]/25 hover:bg-white hover:text-[#0D1282]"}`}>
    <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />{children}
  </Link>;
}

function KpiCard({ item }: { item: KpiItem }) {
  const style = toneStyles[item.tone];
  return <article className={`${panel} flex h-full min-h-[8.5rem] flex-col p-4 sm:p-5`}>
    <h2 className={`text-[11px] font-semibold uppercase tracking-[0.06em] ${style.label}`}>{item.label}</h2>
    <p className={`mt-3 break-words text-[clamp(1.6rem,2.1vw,2rem)] font-semibold leading-none tracking-tight tabular-nums ${style.value}`}>{item.value}</p>
    <p className={`mt-auto max-w-full pt-3 text-[11px] leading-4 ${style.meta}`}>{item.detail ?? item.hint}</p>
  </article>;
}

function FeatureCarousel({
  banners,
  images,
  canManage,
  settingsHref
}: {
  banners: OperatorHomeData["banners"];
  images: Record<string, string>;
  canManage: boolean;
  settingsHref: string;
}) {
  const [index, setIndex] = useState(0);
  const safeBanners = banners ?? [];
  const usable = safeBanners.filter((banner) => images[banner.id]);
  const activeIndex = usable.length ? index % usable.length : 0;
  useEffect(() => {
    if (usable.length < 2) return;
    const timer = window.setInterval(() => setIndex((current) => (current + 1) % usable.length), 6500);
    return () => window.clearInterval(timer);
  }, [usable.length]);

  const current = usable[activeIndex];

  return <section aria-label="Workspace banner carousel" className="flex h-full min-h-56 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white/60 shadow-sm sm:min-h-64">
    {current ? <div className="relative min-h-48 flex-1 sm:min-h-56"><Image src={images[current.id]} alt={current.heading || "Workspace banner"} fill unoptimized sizes="(max-width: 1024px) 100vw, 40vw" className="object-cover" /></div> : <div className="flex min-h-48 flex-1 flex-col items-center justify-center bg-slate-50 px-6 py-8 text-center sm:min-h-56">
      <FiImage aria-hidden="true" className="h-7 w-7 text-slate-400" />
      <p className="mt-3 text-sm font-semibold text-slate-700">{canManage ? "Your workspace, your brand" : "Your shipping workspace"}</p>
      <p className="mt-1 max-w-xs text-xs leading-5 text-slate-500">{canManage ? "Add a banner to share company news and updates." : "Manage your shipments and account in one place."}</p>
    </div>}
    {current?.heading || current?.description ? <div className="space-y-1 px-5 py-4 sm:px-6">
      {current.heading ? <h2 className="text-lg font-semibold leading-snug text-slate-950">{current.heading}</h2> : null}
      {current.description ? <p className="text-sm leading-6 text-slate-600">{current.description}</p> : null}
    </div> : null}
    {!safeBanners.length && canManage ? <div className="border-t border-slate-200 px-5 py-3 sm:px-6">
      <Link href={settingsHref} className="inline-flex min-h-9 items-center gap-2 text-sm font-semibold text-[#0D1282] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D1282]"><span>Add a banner</span><FiArrowRight aria-hidden="true" className="size-4" /></Link>
    </div> : null}
    {usable.length > 1 ? <div role="group" aria-label="Choose workspace banner" className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3 sm:px-6">
      {usable.map((banner, dotIndex) => <button key={banner.id} type="button" onClick={() => setIndex(dotIndex)} aria-label={`Show banner ${dotIndex + 1}`} aria-current={activeIndex === dotIndex ? "true" : undefined} className={`h-2 rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D1282] ${activeIndex === dotIndex ? "w-6 bg-[#0D1282]" : "w-2 bg-slate-300 hover:bg-slate-500"}`} />)}
    </div> : null}
  </section>;
}

function BookingTrend({ rows }: { rows: OperatorHomeData["trend"] }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return <section className={`${panel} p-5 sm:p-6`} aria-labelledby="booking-trend-title">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 id="booking-trend-title" className="text-lg font-semibold text-slate-950">Booking activity</h2><p className="mt-1 text-sm text-slate-500">Daily bookings over the last 14 days</p></div>
      <p className="text-lg font-semibold tabular-nums text-[#0D1282]">{number(total)} <span className="text-sm font-medium text-slate-500">shipments</span></p>
    </div>
    <div className="relative mt-6 overflow-x-auto pb-1 [scrollbar-width:thin]"><div className="flex h-40 min-w-[500px] items-end gap-2" role="img" aria-label="Daily shipment bookings for the last 14 days">
      {rows.map((row, index) => <div key={row.day} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2">
        <span className="sr-only">{dayLabel(row.day)}: {number(row.count)} bookings</span>
        <div title={`${dayLabel(row.day)}: ${number(row.count)} bookings`} className="flex h-[122px] w-full items-end overflow-hidden rounded-t-md bg-slate-50"><div className={`w-full rounded-t-md transition-colors ${row.count ? "bg-indigo-600 group-hover:bg-[#0D1282]" : "bg-slate-200"}`} style={{ height: `${row.count ? Math.max(5, row.count / max * 100) : 3}%` }} /></div>
        <span className="whitespace-nowrap text-[11px] text-slate-500">{index % 2 === 0 || index === rows.length - 1 ? dayLabel(row.day) : ""}</span>
      </div>)}
    </div></div>
    {!total ? <p className="mt-2 text-sm text-slate-500">No shipments were booked in this period.</p> : null}
  </section>;
}

function AccountDonut({ rows }: { rows: NonNullable<OperatorHomeData["accountStatuses"]> }) {
  const palette = ["#0D1282", "#3F55B9", "#78A3E1", "#0F766E", "#F59E0B", "#94A3B8"];
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  const stops = rows.filter((row) => row.count > 0).reduce<{ cursor: number; stops: string[] }>((result, row, index) => {
    const next = result.cursor + row.count / Math.max(1, total) * 100;
    return { cursor: next, stops: [...result.stops, `${palette[index % palette.length]} ${result.cursor}% ${next}%`] };
  }, { cursor: 0, stops: [] }).stops;
  const ring = stops.length ? `conic-gradient(${stops.join(",")})` : "conic-gradient(#e2e8f0 0% 100%)";

  return <section className={`${panel} p-5 sm:p-6`}>
    <div><h2 className="text-lg font-semibold text-slate-950">Business accounts</h2><p className="mt-1 text-sm text-slate-500">Current review status</p></div>
    <div className="mt-5 flex flex-wrap items-center justify-center gap-6 sm:justify-start">
      <div className="relative grid size-36 shrink-0 place-items-center rounded-full" style={{ background: ring }} role="img" aria-label={`${number(total)} business accounts by status`}>
        <div className="grid size-[5.25rem] place-items-center rounded-full bg-white text-center"><div><p className="text-xl font-semibold tabular-nums text-slate-950">{number(total)}</p><p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Accounts</p></div></div>
      </div>
      <ul className="min-w-[9rem] flex-1 space-y-2.5">
        {rows.filter((row) => row.count > 0).map((row) => {
          const color = palette[rows.filter((item) => item.count > 0).findIndex((item) => item.status === row.status) % palette.length];
          return <li key={row.status} className="flex items-center justify-between gap-3 text-sm"><span className="flex min-w-0 items-center gap-2 text-slate-600"><span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} /><span className="truncate">{titleCase(row.status)}</span></span><strong className="tabular-nums text-slate-900">{number(row.count)}</strong></li>;
        })}
        {!total ? <li className="text-sm text-slate-500">No business accounts yet.</li> : null}
      </ul>
    </div>
  </section>;
}

function CreditUsage({ credit }: { credit: NonNullable<OperatorHomeData["credit"]> }) {
  const percent = credit.creditLimitMinor > 0 ? Math.min(100, Math.round(credit.usedCreditMinor / credit.creditLimitMinor * 100)) : 0;
  return <section className={`${panel} p-5 sm:p-6`}>
    <div className="flex items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-800"><FiCreditCard aria-hidden="true" /></span><div><h2 className="text-lg font-semibold text-slate-950">Credit usage</h2><p className="mt-1 text-sm text-slate-500">Approved limit currently committed</p></div></div>
    <div className="mt-5 flex items-end justify-between gap-3"><p className="text-3xl font-semibold tracking-tight text-[#0D1282]">{percent}%</p><p className="text-sm text-slate-500">of {money(credit.creditLimitMinor)}</p></div>
    <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-slate-100" role="meter" aria-label="Credit usage" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><div className="h-full rounded-full bg-indigo-600" style={{ width: `${percent}%` }} /></div>
    <div className="mt-5 flex justify-between gap-3 border-t border-slate-100 pt-4 text-sm"><span className="text-slate-600">Committed credit</span><strong className="text-slate-900">{money(credit.usedCreditMinor)}</strong></div>
  </section>;
}

function shipmentTone(status: string) {
  if (["DELIVERED", "SHIPMENT_CANCELLED", "RETURNED"].includes(status)) return "bg-emerald-50 text-emerald-800 ring-emerald-600/20";
  if (["ON_HOLD", "LOST", "DAMAGED"].includes(status)) return "bg-rose-50 text-rose-800 ring-rose-600/20";
  if (["IN_TRANSIT", "OUT_FOR_DELIVERY", "DESTINATION_ARRIVED"].includes(status)) return "bg-sky-50 text-sky-800 ring-sky-600/20";
  return "bg-indigo-50 text-indigo-800 ring-indigo-600/20";
}

function RecentShipments({ rows, base, client }: { rows: OperatorHomeData["recentShipments"]; base: string; client: boolean }) {
  return <section className={`${panel} overflow-hidden`}>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 sm:px-6">
      <div><h2 className="text-lg font-semibold text-slate-950">Recent shipments</h2><p className="mt-0.5 text-sm text-slate-500">{client ? "Your latest bookings" : "Latest bookings across accessible branches"}</p></div>
      <Link href={`${base}/shipments`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-[#0D1282] hover:bg-indigo-50">All shipments <FiArrowRight aria-hidden="true" /></Link>
    </div>
    {rows.length ? <>
      <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[920px] border-collapse text-left text-sm">
        <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600"><tr><th scope="col" className="px-5 py-3">AWB</th><th scope="col" className="px-5 py-3">Consignee</th><th scope="col" className="px-5 py-3">Parcels</th><th scope="col" className="px-5 py-3">Amount</th><th scope="col" className="px-5 py-3">Status</th><th scope="col" className="px-5 py-3">Created</th><th scope="col" className="px-5 py-3">Actions</th></tr></thead>
        <tbody className="divide-y divide-slate-200">{rows.map((shipment) => <tr key={shipment.id} className="hover:bg-slate-50/70">
          <td className="max-w-[17rem] px-5 py-4"><Link href={`${base}/shipments/${encodeURIComponent(shipment.id)}`} className="block truncate font-semibold tabular-nums text-[#0D1282] hover:underline">{shipment.awb}</Link><p className="mt-1 truncate text-xs text-slate-500" title={shipment.accountName}>{shipment.accountName}</p></td>
          <td className="max-w-[17rem] px-5 py-4"><p className="truncate font-medium text-slate-900" title={shipment.consignee}>{shipment.consignee}</p><p className="mt-1 truncate text-xs text-slate-500" title={shipment.destinationCountry}>{shipment.destinationCountry}</p></td>
          <td className="whitespace-nowrap px-5 py-4 text-slate-700">{number(shipment.parcelCount)}</td>
          <td className="whitespace-nowrap px-5 py-4 font-semibold tabular-nums text-slate-900">{money(shipment.bookingAmountMinor, shipment.currency)}</td>
          <td className="px-5 py-4"><span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${shipmentTone(shipment.status)}`}>{titleCase(shipment.status)}</span></td>
          <td className="whitespace-nowrap px-5 py-4 tabular-nums text-slate-600">{dateLabel(shipment.bookedAt)}</td>
          <td className="px-5 py-4"><Link href={`${base}/shipments/${encodeURIComponent(shipment.id)}`} className="font-semibold text-[#0D1282] underline-offset-2 hover:underline">Details</Link></td>
        </tr>)}</tbody>
      </table></div>
      <ul className="divide-y divide-slate-200 md:hidden">{rows.map((shipment) => <li key={shipment.id} className="space-y-3 px-4 py-4">
        <div className="flex items-start justify-between gap-3"><div className="min-w-0"><Link href={`${base}/shipments/${encodeURIComponent(shipment.id)}`} className="break-all font-semibold tabular-nums text-[#0D1282]">{shipment.awb}</Link><p className="mt-1 truncate text-xs text-slate-500">{shipment.accountName}</p></div><span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${shipmentTone(shipment.status)}`}>{titleCase(shipment.status)}</span></div>
        <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm"><dt className="text-slate-500">Consignee</dt><dd className="break-words text-slate-800">{shipment.consignee}<span className="block text-xs text-slate-500">{shipment.destinationCountry}</span></dd><dt className="text-slate-500">Parcels</dt><dd className="text-slate-800">{number(shipment.parcelCount)}</dd><dt className="text-slate-500">Amount</dt><dd className="font-semibold tabular-nums text-slate-800">{money(shipment.bookingAmountMinor, shipment.currency)}</dd><dt className="text-slate-500">Created</dt><dd className="text-slate-700">{dateLabel(shipment.bookedAt)}</dd></dl>
        <Link href={`${base}/shipments/${encodeURIComponent(shipment.id)}`} className="inline-flex min-h-9 items-center font-semibold text-[#0D1282]">Shipment details <FiArrowRight className="ml-1" aria-hidden="true" /></Link>
      </li>)}</ul>
    </> : <p className="px-5 py-12 text-center text-sm text-slate-500">No shipments have been booked in this workspace yet.</p>}
  </section>;
}

export default function OperatorPortalHome({ operatorSlug }: { operatorSlug: string }) {
  const router = useRouter();
  const reportWorkspaceIssue = useReportOperatorWorkspaceIssue();
  const [session, setSession] = useState<OperatorSession | null>(null);
  const [home, setHome] = useState<OperatorHomeData | null>(null);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [bannerImages, setBannerImages] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    Promise.all([getOperatorSession(operatorSlug, controller.signal), getOperatorHome(operatorSlug, controller.signal)]).then(([currentSession, data]) => {
      if (active) { setSession(currentSession); setHome(data); setError(""); }
    }).catch((cause: unknown) => {
      if (!active || controller.signal.aborted) return;
      const requestError = cause && typeof cause === "object" ? cause as { status?: unknown; canonicalSlug?: unknown } : null;
      if (requestError?.status === 409 && typeof requestError.canonicalSlug === "string" && requestError.canonicalSlug && requestError.canonicalSlug !== operatorSlug) {
        router.replace(`/portal/${encodeURIComponent(requestError.canonicalSlug)}`);
        return;
      }
      reportWorkspaceIssue?.(typeof requestError?.status === "number" ? requestError.status : undefined);
      setError(cause instanceof Error ? cause.message : "Unable to load this workspace.");
    });
    return () => { active = false; controller.abort(); };
  }, [operatorSlug, refreshKey, reportWorkspaceIssue, router]);

  useEffect(() => {
    if (!home?.banners?.length) return;
    let active = true;
    const controller = new AbortController();
    let urls: string[] = [];
    void Promise.allSettled(home.banners.map((banner) => loadOperatorBannerImage(operatorSlug, banner.id, controller.signal))).then((results) => {
      const loaded = results.flatMap((result, index) => result.status === "fulfilled" ? [[home.banners[index]!.id, result.value] as const] : []);
      urls = loaded.map(([, url]) => url);
      if (active) setBannerImages(Object.fromEntries(loaded));
      else urls.forEach((url) => URL.revokeObjectURL(url));
    });
    return () => { active = false; controller.abort(); urls.forEach((url) => URL.revokeObjectURL(url)); };
  }, [home?.banners, operatorSlug]);

  if (!session && !error) return <OperatorPageLoading label="Loading workspace overview" />;
  const base = `/portal/${encodeURIComponent(operatorSlug)}`;
  if (error || !session || !home) return <main className="min-h-0 text-slate-900"><div className="px-3 sm:px-6 lg:px-8"><div role="alert" className={`${panel} p-5 sm:p-7`}><h1 className="text-xl font-semibold text-slate-950">Workspace overview unavailable</h1><p className="mt-2 text-sm text-slate-600">{error}</p><button onClick={() => setRefreshKey((key) => key + 1)} type="button" className="mt-4 rounded-xl bg-[#0D1282] px-4 py-2.5 text-sm font-semibold text-white">Try again</button></div></div></main>;

  const role = session.membership.role;
  const client = role === "CLIENT";
  const finance = role === "FINANCE";
  const readOnly = session.access.readOnly;
  const canManageBanners = !readOnly && (role === "OPERATOR_ADMIN" || role === "OPERATIONS");
  const operations = home.operations;
  const kpis: KpiItem[] = client ? [
    { label: "My shipments", value: number(home.shipmentCount), hint: "All booked shipments", detail: `${number(home.bookedToday)} today`, tone: "indigo" },
    { label: "Booked this month", value: number(home.bookedThisMonth), hint: "Bookings since the start of this month", tone: "teal" },
    { label: "Available to book", value: home.credit ? money(home.credit.availableCapacityMinor) : "-", hint: home.credit ? "Credit and advance balance" : "Available with financial access", tone: "sky" },
    { label: "Amount owed", value: home.credit ? money(home.credit.totalOwedMinor) : "-", hint: home.credit ? "Unbilled and invoiced charges" : "Available with financial access", tone: "amber" }
  ] : finance && home.finance ? [
    { label: "Active credit accounts", value: number(home.finance.activeCreditAccounts), hint: "Facilities currently active", tone: "indigo" },
    { label: "Credit reviews", value: number(home.finance.pendingCreditReviews), hint: "Requests awaiting a decision", tone: "amber" },
    { label: "Total owed", value: money(home.finance.outstandingMinor), hint: "Unbilled and invoiced credit", tone: "sky" },
    { label: "Overdue", value: money(home.finance.overdueMinor), hint: `${number(home.finance.overdueStatements)} unpaid statements past due`, tone: "amber" }
  ] : [
    { label: "Booked today", value: number(home.bookedToday), hint: "New bookings today", detail: `${number(home.shipmentCount)} total bookings`, tone: "indigo" },
    { label: "In transit", value: number(home.inTransit), hint: "Latest tracking event shows movement", tone: "teal" },
    { label: "Amendments & cancellations", value: number(operations?.pendingChanges ?? 0), hint: `${number(operations?.pendingAmendments ?? 0)} amendments · ${number(operations?.pendingCancellations ?? 0)} cancellations`, tone: "amber" },
    { label: "Client queries", value: number(operations?.queriesThisWeek ?? 0), hint: "Received in the last 7 days", tone: "sky" }
  ];

  const title = client ? "My workspace" : finance ? "Finance overview" : "Workspace overview";
  const subtitle = client ? "Your shipments and account at a glance." : finance ? "Credit balances and payment priorities for your branches." : "Shipments and client activity across your workspace.";
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

  return <main className="min-h-0 text-slate-900">
    <div className="operator-page-inner space-y-5 sm:space-y-6">
      <section data-portal-theme-dashboard-hero className={`${panel} relative overflow-hidden`}>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute -left-24 -top-28 h-64 w-64 rounded-full bg-[#0D1282]/[0.045] blur-3xl" />
          <div className="absolute left-[38%] -top-24 h-56 w-56 rounded-full bg-[#0D1282]/[0.025] blur-3xl" />
          <div className="absolute -bottom-32 right-[12%] h-64 w-64 rounded-full bg-[#0D1282]/[0.035] blur-3xl" />
        </div>
        <div className="relative grid overflow-hidden xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] xl:items-stretch">
          <div className="flex min-w-0 flex-col justify-center px-5 py-6 sm:px-6 sm:py-7 lg:px-8 lg:py-7">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <FiCalendar aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                {today}
              </span>
            </div>
            <h1 className="mt-3.5 text-[27px] font-semibold leading-[1.12] tracking-[-0.03em] text-slate-700 sm:text-[30px] xl:text-[32px]">{title}</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-600">{subtitle}</p>
            <div className="mt-5 flex flex-wrap items-center gap-2 sm:gap-2.5">
              {!readOnly && !finance ? <Action href={`${base}/shipments/new`} icon={FiPlus} primary>Create shipment</Action> : null}
              {!readOnly ? <Action href={`${base}/tracking`} icon={FiMapPin}>Track shipment</Action> : null}
              {client && !readOnly ? <Action href={`${base}/contact`} icon={FiMessageSquare}>Contact us</Action> : null}
            </div>
          </div>
          <div className="relative min-h-[230px] min-w-0 p-3 sm:p-4 lg:min-h-[260px] lg:p-5">
            <FeatureCarousel banners={home.banners ?? []} images={bannerImages} canManage={canManageBanners} settingsHref={`${base}/settings`} />
          </div>
        </div>
      </section>

      <section aria-label="Workspace overview" className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((item) => <KpiCard key={item.label} item={item} />)}
      </section>

      {client ? <section className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(17rem,0.8fr)]">
        <BookingTrend rows={home.trend} />
        {home.credit ? <CreditUsage credit={home.credit} /> : <section className={`${panel} flex min-h-52 flex-col justify-between p-5 sm:p-6`}><div><h2 className="text-lg font-semibold text-slate-950">Your account</h2><p className="mt-2 text-sm leading-6 text-slate-600">Your shipment activity is shown here. Credit details are available to account members with financial access.</p></div><Link href={`${base}/rate-card`} className="mt-5 inline-flex w-fit items-center gap-1 text-sm font-semibold text-[#0D1282] hover:underline">View rate card <FiArrowRight aria-hidden="true" /></Link></section>}
      </section> : <section className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(19rem,0.9fr)]">
        <BookingTrend rows={home.trend} />
        {finance ? <section className={`${panel} p-5 sm:p-6`}><h2 className="text-lg font-semibold text-slate-950">Credit facilities</h2><p className="mt-1 text-sm text-slate-500">Current account status</p><div className="mt-5 space-y-3">{Object.entries(home.creditStatuses || {}).map(([status, count]) => <div key={status} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2.5"><span className="text-sm text-slate-700">{titleCase(status)}</span><strong className="tabular-nums text-slate-950">{number(count)}</strong></div>)}</div><Link href={`${base}/credit`} className="mt-5 inline-flex items-center gap-1 text-sm font-semibold text-[#0D1282]">Review credit <FiArrowRight aria-hidden="true" /></Link></section> : <AccountDonut rows={home.accountStatuses || []} />}
      </section>}

      <RecentShipments rows={home.recentShipments} base={base} client={client} />
    </div>
  </main>;
}
