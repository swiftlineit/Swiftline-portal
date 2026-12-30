"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  FiArrowRight,
  FiCheckCircle,
} from "react-icons/fi";
import {
  EmptyState,
  RowsSkeleton,
} from "@/components/dashboard/DashboardWidgets";
import {
  actionScopeQuery,
  getDashboardActions,
  type ActionQueue,
  type ActionScope,
} from "@/lib/dashboardActions";
import { formatDashboardDateTime } from "@/lib/dateFormat";

export default function DashboardActionQueue({
  taskId,
  scope,
}: {
  taskId: string;
  scope?: ActionScope;
}) {
  const [page, setPage] = useState(1);
  const [state, setState] = useState<{
    key: string;
    data: ActionQueue | null;
    error: string;
  }>({ key: "", data: null, error: "" });
  const [loading, setLoading] = useState(true);
  const scopeKey = actionScopeQuery(scope).toString();
  const key = `${taskId}:${scopeKey}:${page}`;
  const data = state.key === key ? state.data : null;
  const error = state.key === key ? state.error : "";
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let running = false;
    const query = new URLSearchParams(scopeKey);
    const selectedScope = query.has("businessAccountId")
      ? {
          businessAccountId: query.get("businessAccountId")!,
          branchId: query.get("branchId") || undefined,
        }
      : undefined;
    async function load() {
      if (running || document.visibilityState === "hidden") return;
      running = true;
      setLoading(true);
      try {
        const result = await getDashboardActions<ActionQueue>({
          taskId,
          page,
          scope: selectedScope,
          signal: controller.signal,
        });
        if (active) {
          if (
            result.pagination.totalPages > 0 &&
            page > result.pagination.totalPages
          )
            setPage(result.pagination.totalPages);
          else setState({ key, data: result, error: "" });
        }
      } catch (caught) {
        if (active)
          setState({
            key,
            data: null,
            error:
              caught instanceof Error
                ? caught.message
                : "This queue could not be loaded.",
          });
      } finally {
        running = false;
        if (active) setLoading(false);
      }
    }
    const onFocus = () => void load();
    void load();
    const timer = window.setInterval(onFocus, 60_000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [taskId, scopeKey, page, key]);

  return (
    <div className="mx-auto w-full max-w-8xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            {data?.queue.category || "Action queue"}
          </p>
          <h1 className="mt-1 text-xl font-bold leading-7 text-slate-950 sm:text-2xl">
            {data?.queue.label || "Tasks requiring action"}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            {data?.queue.detail || "Loading the work available to your login."}
          </p>
        </div>
      </header>
      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          {error}
        </div>
      ) : null}
      {!data && !error ? <RowsSkeleton rows={5} /> : null}
      {data ? (
        <section
          aria-busy={loading}
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
        >
          <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-600">
            {data.pagination.total.toLocaleString("en-IN")} pending{" "}
            {data.pagination.total === 1 ? "record" : "records"}
          </div>
          {data.records.length ? (
            <ul className="divide-y divide-slate-100">
              {data.records.map((record) => (
                <li
                  key={record.id}
                  className="grid grid-cols-2 items-center gap-x-5 gap-y-3 px-4 py-4 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto] md:gap-x-8 lg:px-6"
                >
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-slate-900">
                      {record.reference || "Pending action"}
                    </p>
                    <p className="mt-1 text-[11px] capitalize leading-4 text-slate-400">
                      {record.status.toLowerCase().replaceAll("_", " ")}
                    </p>
                  </div>
                  <p className="min-w-0 break-words text-sm leading-5 text-slate-600">
                    {record.accountName || record.detail}
                  </p>
                  <div className="min-w-0 text-xs leading-5 text-slate-500">
                    {record.at ? <time dateTime={record.at}>{formatDashboardDateTime(record.at)}</time> : null}
                  </div>
                  <Link
                    prefetch={false}
                    href={record.href}
                    className="inline-flex min-h-10 items-center justify-center gap-2 justify-self-end rounded-xl border border-[#0D1282]/20 bg-[#0D1282]/5 px-3 text-xs font-semibold text-[#0D1282] transition hover:bg-[#0D1282]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0D1282] sm:px-4"
                  >
                    {record.actionLabel}
                    <FiArrowRight aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="p-8">
              <EmptyState
                icon={FiCheckCircle}
                title="This queue is clear"
                message="No records currently need this action."
              />
            </div>
          )}
          {data.pagination.totalPages > 1 ? (
            <nav
              aria-label="Action queue pagination"
              className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 p-4"
            >
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((value) => value - 1)}
                className="min-h-10 rounded-lg border px-4 text-sm font-semibold disabled:opacity-40"
              >
                Previous
              </button>
              <span className="text-xs text-slate-500">
                Page {page} of {data.pagination.totalPages}
              </span>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages || loading}
                onClick={() => setPage((value) => value + 1)}
                className="min-h-10 rounded-lg border px-4 text-sm font-semibold disabled:opacity-40"
              >
                Next
              </button>
            </nav>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
