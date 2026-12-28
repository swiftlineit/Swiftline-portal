"use client";

export const card = "rounded-xl border border-slate-200 bg-white p-4 sm:p-5";

export const input =
  "min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none disabled:opacity-60";

export const button =
  "min-h-11 rounded-lg bg-[#0D1282] px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50";

export function Pager({
  page,
  pages,
  onChange,
}: {
  page: number;
  pages: number;
  onChange: (value: number) => void;
}) {
  return pages > 1 ? (
    <nav
      aria-label="Payments pagination"
      className="flex items-center justify-between gap-3 pt-4 text-sm"
    >
      <button
        className={button}
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        Previous
      </button>
      <span>
        {page} / {pages}
      </span>
      <button
        className={button}
        disabled={page >= pages}
        onClick={() => onChange(page + 1)}
      >
        Next
      </button>
    </nav>
  ) : null;
}
