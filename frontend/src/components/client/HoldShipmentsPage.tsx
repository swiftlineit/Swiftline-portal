"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  FiAlertTriangle,
  FiArrowRight,
  FiCheckCircle,
  FiCreditCard,
  FiFileText,
  FiSearch,
  FiShield,
  FiTool
} from "react-icons/fi";
import { ClientDashboardLoading } from "@/components/client/ClientDashboardShell";
import { getClientDashboard } from "@/lib/clientDashboard";
import {
  listClientHolds,
  severityStyles,
  type ClientAction,
  type ClientHold,
  type ShipmentException,
  type ShipmentHoldCategory
} from "@/lib/clientOverview";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { useClientUser } from "@/lib/useClientUser";

/**
 * The Hold Shipments page.
 *
 * A hold is more specific than an exception: the shipment has been deliberately
 * stopped and something has to happen before it moves again. This page answers
 * the three questions a customer actually has- what is held, why, and what do I
 * do- and keeps anything that is not a hold in a secondary section so the old
 * Exceptions and Action Required information is not lost.
 */

function useAccountId() {
  const [accountId, setAccountId] = useState("");
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    let active = true;

    getClientDashboard()
      .then((dashboard) => {
        if (!active) return;
        const account = dashboard.accounts.find((item) => item.dashboardAccess.state === "READY")
          ?? dashboard.accounts[0];
        setAccountId(account?.account.id ?? "");
      })
      .catch(() => undefined)
      .finally(() => { if (active) setResolved(true); });

    return () => { active = false; };
  }, []);

  return { accountId, resolved };
}

const categoryStyles: Record<ShipmentHoldCategory, string> = {
  PAYMENT: "border-rose-200 bg-rose-50 text-rose-700",
  CUSTOMS: "border-indigo-200 bg-indigo-50 text-indigo-700",
  DOCUMENTATION: "border-amber-200 bg-amber-50 text-amber-800",
  OPERATIONAL: "border-slate-200 bg-slate-50 text-slate-600"
};

const categoryIcons: Record<ShipmentHoldCategory, typeof FiAlertTriangle> = {
  PAYMENT: FiCreditCard,
  CUSTOMS: FiShield,
  DOCUMENTATION: FiFileText,
  OPERATIONAL: FiTool
};

const categoryOrder: ShipmentHoldCategory[] = ["PAYMENT", "CUSTOMS", "DOCUMENTATION", "OPERATIONAL"];

/** One brand colour and one button size, used for every action on the page. */
const outlineButton =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-4xl border border-[#0D1282]/30 px-4 text-xs font-semibold text-[#0D1282] transition hover:bg-[#0D1282]/5";

function PageHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold text-slate-950">{title}</h1>
      <p className="mt-1 text-sm text-slate-500">{description}</p>
    </div>
  );
}

function LoadError({ message }: { message: string }) {
  return (
    <p className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
      <FiAlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      {message}
    </p>
  );
}

function TableSkeleton({ columns }: { columns: number }) {
  return (
    <>
      {[0, 1, 2, 3].map((row) => (
        <tr key={row} className="border-b border-slate-100 last:border-b-0">
          {Array.from({ length: columns }, (_, cell) => (
            <td key={cell} className="px-4 py-4">
              <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

function HoldCategoryChip({ category, label }: { category: ShipmentHoldCategory; label: string }) {
  const Icon = categoryIcons[category];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${categoryStyles[category]}`}>
      <Icon aria-hidden="true" className="h-3 w-3" />
      {label}
    </span>
  );
}

/**
 * An upload action lands on the shipment's supporting-documents panel rather
 * than the top of the detail page, so the customer does not have to hunt for it.
 * Other destinations (claims, tickets, statements) are left untouched.
 */
function supportingDocumentsHref(href: string) {
  if (!href.startsWith("/client/shipments/") || href.includes("#")) return href;
  return `${href}#supporting-documents`;
}

function isDocumentAction(label: string) {
  return /upload/i.test(label);
}

/** Filter pill shared by "All holds" and every category so they always match. */
function FilterChip({
  active,
  onClick,
  icon: Icon,
  label,
  count
}: {
  active: boolean;
  onClick: () => void;
  icon?: typeof FiAlertTriangle;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex h-10 items-center gap-2 rounded-full border px-4 text-xs font-semibold capitalize transition ${
        active
          ? "border-[#0D1282] bg-[#0D1282] text-white"
          : "border-slate-300 bg-white text-slate-600 hover:border-slate-400 hover:bg-slate-50"
      }`}
    >
      {Icon ? <Icon aria-hidden="true" className="h-3.5 w-3.5" /> : null}
      {label}
      <span className={`min-w-5 rounded-full px-1.5 py-0.5 text-center text-[10px] ${active ? "bg-white/20" : "bg-slate-100 text-slate-600"}`}>
        {count}
      </span>
    </button>
  );
}

export function ClientHoldsPage() {
  const { user, loading } = useClientUser();
  const { accountId, resolved } = useAccountId();
  const [holds, setHolds] = useState<ClientHold[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [otherExceptions, setOtherExceptions] = useState<ShipmentException[]>([]);
  const [otherActions, setOtherActions] = useState<ClientAction[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"" | ShipmentHoldCategory>("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!accountId) return;
    let active = true;

    listClientHolds({ businessAccountId: accountId })
      .then((result) => {
        if (!active) return;
        setHolds(result.holds);
        setCounts(result.holdCountsByCategory);
        setOtherExceptions(result.otherExceptions);
        setOtherActions(result.otherActions);
        setError("");
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "Hold shipments could not be loaded.");
      })
      .finally(() => { if (active) setBusy(false); });

    return () => { active = false; };
  }, [accountId]);

  if (loading || !user) return <ClientDashboardLoading />;

  const term = search.trim().toLowerCase();
  const visible = holds.filter((hold) => {
    if (categoryFilter && hold.category !== categoryFilter) return false;
    if (!term) return true;
    return hold.awb.toLowerCase().includes(term)
      || hold.reasonLabel.toLowerCase().includes(term)
      || hold.problem.toLowerCase().includes(term);
  });

  const totalHolds = holds.length;
  const showEmpty = resolved && !busy && !visible.length;
  const otherIssueCount = otherExceptions.length + otherActions.length;
  const otherRows = [
    ...otherActions.map((action) => ({
      id: `action-${action.id}`,
      awb: action.awb,
      label: action.label,
      detail: action.detail,
      severity: action.severity,
      chipLabel: "Your action",
      requiredAction: "",
      href: isDocumentAction(action.actionLabel)
        ? supportingDocumentsHref(action.href)
        : action.href,
      buttonLabel: action.actionLabel
    })),
    ...otherExceptions.map((item) => ({
      id: `exception-${item.id}`,
      awb: item.awb,
      label: item.label,
      detail: item.problem,
      severity: item.severity,
      chipLabel: item.assignedTeam,
      requiredAction: item.requiredAction,
      href: item.href,
      buttonLabel: "View"
    }))
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeading
        title="Hold Shipments"
        description="Shipments Swiftline has paused, why they are paused, and what clears each one."
      />

      {error ? <div className="mb-5"><LoadError message={error} /></div> : null}

      <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter holds by category">
          <FilterChip
            active={categoryFilter === ""}
            onClick={() => setCategoryFilter("")}
            label="All holds"
            count={totalHolds}
          />
          {categoryOrder.map((category) => (
            <FilterChip
              key={category}
              active={categoryFilter === category}
              onClick={() => setCategoryFilter(categoryFilter === category ? "" : category)}
              icon={categoryIcons[category]}
              label={category.toLowerCase()}
              count={counts[category] ?? 0}
            />
          ))}
        </div>

        <label className="relative block w-full lg:w-80">
          <span className="sr-only">Search holds</span>
          <FiSearch aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search AWB, reason or problem"
            className="h-10 w-full rounded-xl border border-slate-300 pl-10 pr-3 text-sm transition focus:border-[#0D1282] focus:outline-none focus:ring-2 focus:ring-[#0D1282]/15"
          />
        </label>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="w-full min-w-260 text-left text-sm">
          <thead className="bg-slate-100 text-xs font-semibold uppercase text-slate-600">
            <tr>
              <th className="px-4 py-3">AWB</th>
              <th className="px-4 py-3">Category</th>
              <th className="px-4 py-3">Reason</th>
              <th className="px-4 py-3">Last update</th>
              <th className="px-4 py-3">Required action</th>
              <th className="px-4 py-3">Charges</th>
              <th className="px-4 py-3 text-right">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {busy ? (
              <TableSkeleton columns={7} />
            ) : showEmpty ? (
              <tr>
                <td colSpan={7} className="px-4 py-14 text-center">
                  <FiCheckCircle aria-hidden="true" className="mx-auto h-8 w-8 text-emerald-500" />
                  <p className="mt-3 text-sm font-semibold text-slate-800">
                    {holds.length ? "No holds match this filter" : "No shipments on hold"}
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                    {holds.length
                      ? "Clear the search or choose another category to see the rest."
                      : "Every shipment is moving normally. When Swiftline places a shipment on hold it appears here with the reason and the action that clears it."}
                  </p>
                </td>
              </tr>
            ) : (
              visible.map((hold) => {
                const tone = severityStyles[hold.severity];
                return (
                  <tr key={hold.id} className="align-top hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <span className="font-semibold text-slate-900">{hold.awb || "-"}</span>
                    </td>
                    <td className="px-4 py-3">
                      <HoldCategoryChip category={hold.category} label={hold.categoryLabel} />
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">{hold.reasonLabel}</p>
                      {hold.problem && hold.problem !== hold.reasonLabel ? (
                        <p className="mt-0.5 text-xs text-slate-500">{hold.problem}</p>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                      {formatDashboardDateTime(hold.lastUpdateAt)}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${tone.chip}`}>
                        {hold.severity === "CRITICAL" ? "Action needed" : "In review"}
                      </span>
                      <p className="mt-1.5 max-w-64 text-slate-700">{hold.requiredAction}</p>
                      {hold.category === "DOCUMENTATION" ? (
                        <Link
                          href={supportingDocumentsHref(hold.href)}
                          className="mt-2 inline-flex items-center gap-1 rounded-full bg-[#0D1282] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0D1282]/90"
                        >
                          <FiFileText aria-hidden="true" className="h-3.5 w-3.5" />
                          Upload documents
                        </Link>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <p className={`max-w-48 text-xs ${hold.category === "PAYMENT" ? "font-semibold text-rose-700" : "text-slate-500"}`}>
                        {hold.chargesNote}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link href={hold.href} className={outlineButton}>
                        View
                        <FiArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                      </Link>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <section className="mt-8" aria-label="Other shipment issues">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-950">Other shipment issues</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Delivery problems, claims, invoices and anything else waiting on you that is not a hold.
            </p>
          </div>
          <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600">
            {otherIssueCount}
          </span>
        </div>

        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full min-w-220 text-left text-sm">
            <thead className="bg-slate-100 text-xs font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">AWB</th>
                <th className="px-4 py-3">Issue</th>
                <th className="px-4 py-3">Required action</th>
                <th className="px-4 py-3 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {busy ? (
                <TableSkeleton columns={4} />
              ) : !otherIssueCount ? (
                <tr>
                  <td colSpan={4} className="px-4 py-14 text-center">
                    <FiCheckCircle aria-hidden="true" className="mx-auto h-8 w-8 text-emerald-500" />
                    <p className="mt-3 text-sm font-semibold text-slate-800">Nothing else needs your attention</p>
                    <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                      Delivery failures, address confirmations, claims, overdue statements and support replies
                      appear here when they need you.
                    </p>
                  </td>
                </tr>
              ) : (
                otherRows.map((row) => {
                  const tone = severityStyles[row.severity];
                  return (
                    <tr key={row.id} className="align-top hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <span className="font-semibold text-slate-900">{row.awb || "-"}</span>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-800">{row.label}</p>
                        {row.detail ? (
                          <p className="mt-0.5 max-w-lg text-xs text-slate-500">{row.detail}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${tone.chip}`}>
                          {row.chipLabel}
                        </span>
                        {row.requiredAction ? (
                          <p className="mt-1.5 max-w-64 text-slate-700">{row.requiredAction}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link href={row.href} className={outlineButton}>
                          {row.buttonLabel}
                          <FiArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}