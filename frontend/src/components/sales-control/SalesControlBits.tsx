import type { ReactNode } from "react";
import { FiChevronLeft, FiChevronRight } from "react-icons/fi";

export function SalesMetricCard({
  label,
  value,
  hint,
  icon,
  accent = "blue",
  valueFirst = false,
  align = "left"
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  accent?: "blue" | "teal" | "amber" | "slate";
  valueFirst?: boolean;
  align?: "left" | "right";
}) {
  const accents = {
    blue: "bg-blue-50 text-blue-900",
    teal: "bg-teal-50 text-teal-800",
    amber: "bg-amber-50 text-amber-800",
    slate: "bg-slate-100 text-slate-700"
  };

  if (valueFirst) {
    const alignmentClass = align === "right" ? "lg:text-right" : "lg:text-left";
    return (
      <div className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 ${alignmentClass}`}>
        <div className="text-3xl font-semibold leading-none tracking-tight text-slate-900">{value}</div>
        <p className="mt-2.5 text-sm font-medium text-slate-700">{label}</p>
        {hint ? <div className="mt-1 text-xs leading-5 text-slate-500">{hint}</div> : null}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
        {icon ? (
          <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${accents[accent]}`}>
            {icon}
          </span>
        ) : null}
      </div>
      <div className="mt-3 text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">{value}</div>
      {hint ? <div className="mt-1 text-xs leading-5 text-slate-500">{hint}</div> : null}
    </div>
  );
}

export function SalesPagination({
  page,
  pages,
  total,
  onPage
}: {
  page: number;
  pages: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (total === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-sm text-slate-600">
      <span>
        Page {page} of {Math.max(1, pages)} · {total} record{total === 1 ? "" : "s"}
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
          className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <FiChevronLeft className="size-4" />
          Previous
        </button>
        <button
          type="button"
          onClick={() => onPage(page + 1)}
          disabled={page >= pages}
          className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Next
          <FiChevronRight className="size-4" />
        </button>
      </div>
    </div>
  );
}
