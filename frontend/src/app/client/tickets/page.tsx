"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  FiPlus,
  FiSearch,
  FiChevronDown,
} from "react-icons/fi";
import {
  ClientDashboardLoading,
} from "@/components/client/ClientDashboardShell";
import TicketTable from "@/components/tickets/TicketTable";
import ClientSupportContacts from "@/components/tickets/ClientSupportContacts";
import RaiseTicketModal from "@/components/tickets/RaiseTicketModal";
import {
  listSupportTickets,
  ticketCategories,
  ticketStatuses,
  ticketStatusLabels,
  type SupportTicket,
} from "@/lib/supportTickets";
import { deleteTicketDraft, listTicketDrafts, type SupportTicketDraft } from "@/lib/supportTicketDrafts";
import { useClientUser } from "@/lib/useClientUser";

export default function ClientTicketsPage() {
  return <Suspense fallback={<ClientDashboardLoading />}><ClientTicketsContent /></Suspense>;
}

function ClientTicketsContent() {
  const { user, loading } = useClientUser();
  const searchParams = useSearchParams();
  const raiseTicketOpen = searchParams.get("raise") === "1";

  function openRaiseTicket(draftId?: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("raise", "1");
    if (draftId) params.set("draftId", draftId);
    else params.delete("draftId");
    window.history.replaceState(null, "", `/client/tickets?${params.toString()}`);
  }

  function closeRaiseTicket() {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("raise");
    params.delete("draftId");
    window.history.replaceState(null, "", `/client/tickets${params.size ? `?${params.toString()}` : ""}`);
  }
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [dataLoading, setDataLoading] = useState(true);
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<SupportTicketDraft[]>([]);
  const [deletingDraftId, setDeletingDraftId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setDataLoading(true);
    setError("");
    try {
      const result = await listSupportTickets("client", {
        page,
        status,
        category,
        search,
      });
      setTickets(result.tickets);
      setTotalPages(result.pagination.totalPages);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Support tickets could not be loaded.",
      );
    } finally {
      setDataLoading(false);
    }
  }, [category, page, search, status]);

  useEffect(() => {
    if (user) void Promise.resolve().then(load);
  }, [load, user]);

  const loadDrafts = useCallback(async () => {
    try {
      setDrafts(await listTicketDrafts());
    } catch {
      setDrafts([]);
    }
  }, []);

  useEffect(() => {
    if (user) void Promise.resolve().then(loadDrafts);
  }, [loadDrafts, user]);

  async function removeDraft(id: string) {
    setDeletingDraftId(id);
    try {
      await deleteTicketDraft(id);
      setDrafts((current) => current.filter((draft) => draft.id !== id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Draft could not be deleted.");
    } finally {
      setDeletingDraftId(null);
    }
  }

  if (loading || !user) return <ClientDashboardLoading />;

  return (
      <div className="mx-auto max-w-8xl">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-950">Help-Desk</h1>
            <p className="mt-1 text-sm text-slate-500">
              Contact Swiftline and follow the progress of your requests.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openRaiseTicket()}
            className="inline-flex rounded-4xl h-10  tracking-wide items-center gap-2 bg-blue-950 px-4 text-sm  text-white hover:bg-blue-900"
          >
            <FiPlus />
            Raise Ticket
          </button>
        </div>

        <ClientSupportContacts />

        {drafts.length ? (
          <section className="mb-5 rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold text-slate-950">Saved drafts</h2>
                <p className="mt-1 text-xs text-slate-600">Resume a ticket without losing the details you entered.</p>
              </div>
              <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-slate-600">{drafts.length}</span>
            </div>
            <div className="mt-3 grid gap-2">
              {drafts.map((draft) => (
                <div key={draft.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-white px-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{draft.subject || "Untitled ticket"}</p>
                    <p className="mt-1 text-xs text-slate-500">Updated {new Date(draft.updatedAt).toLocaleString()}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => openRaiseTicket(draft.id)} className="rounded-xl bg-blue-950 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-900">Resume</button>
                    <button type="button" disabled={deletingDraftId === draft.id} onClick={() => void removeDraft(draft.id)} className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-600 hover:border-red-300 hover:text-red-700 disabled:opacity-50">Delete</button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <div className="mb-5 grid gap-3 border border-slate-200 bg-white rounded-2xl p-4 md:grid-cols-[minmax(220px,1fr)_220px_220px]">
          <label className="relative">
            <span className="sr-only">Search tickets</span>
            <FiSearch className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Search ticket number or subject"
              className="h-10 w-full border rounded-xl border-slate-300 pl-10 pr-3 text-sm outline-none focus:border-blue-900"
            />
          </label>
          <div className="relative">
            <select
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
              className="h-10 w-full appearance-none border border-slate-300 bg-white px-3 pr-9 rounded-xl text-sm"
            >
              <option value="">All Status</option>
              {ticketStatuses.map((value) => (
                <option key={value} value={value}>
                  {ticketStatusLabels[value]}
                </option>
              ))}
            </select>
            <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
          </div>
          <div className="relative">
            <select
              value={category}
              onChange={(event) => {
                setCategory(event.target.value);
                setPage(1);
              }}
              className="h-10 w-full appearance-none border border-slate-300 rounded-xl bg-white px-3 pr-9 text-sm"
            >
              <option value="">All categories</option>
              {ticketCategories.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <FiChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
          </div>
        </div>
        {error ? (
          <div className="mb-5 border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
            {error}
          </div>
        ) : null}
        <TicketTable
          tickets={tickets}
          audience="client"
          loading={dataLoading}
        />
        {totalPages > 1 ? (
          <Pagination page={page} totalPages={totalPages} onChange={setPage} />
        ) : null}
        {raiseTicketOpen ? (
          <RaiseTicketModal draftId={searchParams.get("draftId")} onClose={closeRaiseTicket} onDraftSaved={() => void loadDrafts()} />
        ) : null}
      </div>
  );
}

function Pagination({
  page,
  totalPages,
  onChange,
}: {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
}) {
  return (
    <div className="mt-4 flex items-center justify-end gap-3">
      <button
        disabled={page === 1}
        onClick={() => onChange(page - 1)}
        className="h-9 border border-slate-300 px-3 text-sm font-semibold disabled:opacity-40"
      >
        Previous
      </button>
      <span className="text-sm text-slate-600">
        Page {page} of {totalPages}
      </span>
      <button
        disabled={page === totalPages}
        onClick={() => onChange(page + 1)}
        className="h-9 border border-slate-300 px-3 text-sm font-semibold disabled:opacity-40"
      >
        Next
      </button>
    </div>
  );
}
