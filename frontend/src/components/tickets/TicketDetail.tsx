"use client";

import Link from "next/link";
import PageLoadingRegion from "@/components/PageLoadingRegion";
import { useCallback, useEffect, useState } from "react";
import { FiChevronDown, FiMessageSquare, FiShield, FiUser } from "react-icons/fi";
import { IoMdSend } from "react-icons/io";
import { toast } from "react-toastify";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import {
  getSupportTicket,
  getSupportTicketContext,
  replySupportTicket,
  claimableTicketCategories,
  ticketLabel,
  ticketPriorities,
  ticketStatuses,
  ticketStatusLabels,
  updateSupportTicket,
  type SupportTicket,
  type TicketAudience,
  type TicketPriority,
  type TicketStatus,
} from "@/lib/supportTickets";
import { TicketPriorityBadge, TicketStatusBadge } from "./TicketStatusBadge";
import TicketShipmentContext from "./TicketShipmentContext";
import { TicketSupportChannels } from "./ClientSupportContacts";

/**
 * The first-response clock.
 *
 * Shows the deadline and recorded outcome on the ticket detail page.
 *
 * "Escalated" is only claimed when Swiftline was genuinely alerted- the
 * sweeper stamps that, so an overdue ticket the job has not reached yet reads
 * as exceeded but not yet escalated, which is the truth.
 */
function TicketSla({ sla }: { sla: SupportTicket["sla"] }) {
  if (!sla) return null;

  if (sla.breached) {
    return (
      <span className="inline-flex items-center rounded-4xl border border-red-200 bg-red-50 px-3 py-1 text-xs font-semibold uppercase text-red-700">
        {sla.escalatedAt ? "SLA exceeded- escalated" : "SLA exceeded"}
      </span>
    );
  }

  if (!sla.open) {
    return (
      <span className="text-xs font-medium text-emerald-700">
        First response met{sla.firstRespondedAt ? ` · ${formatDashboardDateTime(sla.firstRespondedAt)}` : ""}
      </span>
    );
  }

  return (
    <span className="text-xs font-medium text-slate-500">
      First response due: {formatDashboardDateTime(sla.firstResponseDueAt)}
    </span>
  );
}

export default function TicketDetail({
  audience,
  ticketId,
}: {
  audience: TicketAudience;
  ticketId: string;
}) {
  const [ticket, setTicket] = useState<SupportTicket | null>(null);
  const [admins, setAdmins] = useState<
    Array<{ id: string; name: string; email: string }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState(false);
  const [status, setStatus] = useState<TicketStatus>("OPEN");
  const [priority, setPriority] = useState<TicketPriority>("NORMAL");
  const [assignedTo, setAssignedTo] = useState("");
  const [statusNote, setStatusNote] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [ticketResult, context] = await Promise.all([
        getSupportTicket(audience, ticketId),
        audience === "admin"
          ? getSupportTicketContext()
          : Promise.resolve({ admins: [] }),
      ]);
      setTicket(ticketResult.ticket);
      setStatus(ticketResult.ticket.status);
      setPriority(ticketResult.ticket.priority);
      setAssignedTo(ticketResult.ticket.assignedTo || "");
      setAdmins(context.admins);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "The support ticket could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [audience, ticketId]);
  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const clientReplyLocked = audience === "client" && (ticket?.status === "RESOLVED" || ticket?.status === "CLOSED");

  async function sendReply() {
    if (!reply.trim() || clientReplyLocked) return;
    setBusy(true);
    setError("");
    try {
      const result = await replySupportTicket(
        audience,
        ticketId,
        reply,
        internal,
      );
      setTicket(result.ticket);
      setReply("");
      setInternal(false);
      toast.success(result.message);
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "The reply could not be sent.";
      setError(message);
      toast.error(message);
      // Refresh a stale conversation if support resolved it while the client
      // was typing; the API remains authoritative about whether replies are open.
      if (audience === "client") void load();
    } finally {
      setBusy(false);
    }
  }

  async function saveAdminChanges() {
    setBusy(true);
    setError("");
    try {
      const result = await updateSupportTicket(ticketId, {
        status,
        priority,
        assignedTo: assignedTo || null,
        note: statusNote,
      });
      setTicket(result.ticket);
      setStatusNote("");
      toast.success("Ticket updated.");
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : "The ticket could not be updated.";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  if (loading)
    return (
      <PageLoadingRegion className="text-sm font-semibold text-slate-500">
        Loading support ticket...
      </PageLoadingRegion>
    );
  if (!ticket)
    return (
      <div className="border border-red-200 bg-red-50 p-5 text-sm font-semibold text-red-700">
        {error || "Ticket not found."}
      </div>
    );

  /**
   * Messages and status changes as one stream, oldest first.
   *
   * They were two lists in two places, so working out whether Swiftline replied
   * before or after a ticket was escalated meant reading both and interleaving
   * them by eye. Oldest first because the reply box sits at the bottom, so the
   * thread reads downward into the thing you are about to add to it.
   *
   * On a tie the message comes first. A reply that also moves the ticket writes
   * both at the same instant, and "Under Investigation" reads as the
   * consequence of the message above it rather than as something that happened
   * before anyone spoke.
   */
  const timeline = [
    ...ticket.messages.map((message) => ({
      kind: "MESSAGE" as const,
      key: `message-${message.id}`,
      at: new Date(message.createdAt).getTime(),
      order: 1,
      message
    })),
    ...ticket.statusHistory.map((change, index) => ({
      kind: "STATUS" as const,
      key: `status-${change.changedAt}-${index}`,
      at: new Date(change.changedAt).getTime(),
      order: 0,
      clientEvent: change.fromStatus === null && change.toStatus === "OPEN",
      change
    }))
  ].sort((left, right) => left.at - right.at || right.order - left.order);

  // Loss and damage only. A delivery delay or a POD request names a shipment
  // but has nothing to compensate.
  const claimableCategories = claimableTicketCategories;

  const shipmentHref = ticket.relatedShipmentDraftId
    ? audience === "client"
      ? `/client/shipments/${ticket.relatedShipmentDraftId}`
      : `/dashboard/shipments/${ticket.relatedShipmentDraftId}`
    : "";
  const showSupportChannels = audience === "client" && (
    ticket.category === "BILLING_ISSUE" || ticket.category === "PORTAL_ISSUE" || claimableCategories.includes(ticket.category)
  );
  return (
    <div className="space-y-5 ">
      {error ? (
        <div className="border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
          {error}
        </div>
      ) : null}
      <section className="border border-slate-200 bg-white rounded-2xl max-w-8xl">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 px-5 py-5">
          <div>
            <p className="text-xs font-semibold uppercase text-slate-500">
              {ticket.ticketNumber}
            </p>
            <h1 className="mt-2 text-xl font-semibold  tracking-wide text-red-500">
              {ticket.subject}
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              Raised by {ticket.creator?.name || "Client"} on{" "}
              {formatDashboardDateTime(ticket.createdAt)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex flex-wrap gap-2">
              <TicketPriorityBadge priority={ticket.priority} />
              <TicketStatusBadge status={ticket.status} />
            </div>
            <TicketSla sla={ticket.sla} />
          </div>
        </div>
        <div className="grid gap-px bg-slate-200 sm:grid-cols-2 lg:grid-cols-4">
          <Meta
            label="Customer"
            value={
              ticket.account
                ? `${ticket.account.companyName} (${ticket.account.accountId})`
                : "Unavailable"
            }
          />
          <Meta
            label="Branch"
            value={
              ticket.branch
                ? `${ticket.branch.name} (${ticket.branch.code})`
                : "Unavailable"
            }
          />
          <Meta label="Category" value={ticketLabel(ticket.category)} />
          <Meta
            label="Assigned To"
            value={ticket.assignee?.name || "Unassigned"}
          />
        </div>
      </section>

      {/* Full width rather than in the sidebar: seven fields need the room, and
          both the customer and the agent want them before the conversation. */}
      {ticket.relatedShipment ? (
        <TicketShipmentContext shipment={ticket.relatedShipment} />
      ) : null}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section id="ticket-conversation" className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
            <h2 className="flex items-center gap-2 font-semibold text-slate-950">
              <FiMessageSquare />
              Ticket Timeline
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Every message and every status change, in the order they happened.
            </p>
          </div>
          <div className="space-y-5 bg-slate-50/50 p-4 sm:p-5">
            {timeline.map((entry) => (
              entry.kind === "MESSAGE" ? (
                <article
                  key={entry.key}
                  className={`flex items-start gap-2.5 sm:gap-3 ${entry.message.authorType === "CLIENT" ? "flex-row-reverse" : ""}`}
                >
                  <span aria-hidden="true" className={`mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 bg-white ${entry.message.authorType === "ADMIN" ? "border-blue-200 text-blue-700" : "border-emerald-200 text-emerald-700"}`}>
                    <FiUser className="h-4 w-4" />
                  </span>
                  <div className={`min-w-0 flex-1 rounded-2xl border px-3 py-3 sm:max-w-[85%] sm:flex-initial sm:px-4 ${entry.message.authorType === "CLIENT" ? "rounded-tr-md" : "rounded-tl-md"} ${entry.message.internal ? "border-amber-200 bg-amber-50" : entry.message.authorType === "ADMIN" ? "border-blue-100 bg-blue-50" : "border-emerald-100 bg-emerald-50"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <p className="break-words text-sm font-semibold text-slate-900 [overflow-wrap:anywhere]">
                          {entry.message.authorName}
                        </p>
                        {entry.message.internal ? (
                          <span className="rounded-full border border-amber-300 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
                            Internal Note
                          </span>
                        ) : null}
                      </div>
                      <time dateTime={entry.message.createdAt} className="shrink-0 whitespace-nowrap text-xs text-slate-500">
                        {formatDashboardDateTime(entry.message.createdAt)}
                      </time>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700 [overflow-wrap:anywhere]">
                      {entry.message.message}
                    </p>
                  </div>
                </article>
              ) : (
                /* A status change reads as a line rather than a card, so the eye
                   can tell "somebody said something" from "something happened"
                   without reading either. */
                <div key={entry.key} className={`flex items-start gap-2.5 sm:gap-3 ${entry.clientEvent ? "flex-row-reverse text-right" : ""}`}>
                  <span aria-hidden="true" className="flex h-6 w-9 shrink-0 items-center justify-center">
                    <span className={`h-2 w-2 rounded-full ring-4 ${entry.clientEvent ? "bg-emerald-500 ring-emerald-100" : "bg-blue-500 ring-blue-100"}`} />
                  </span>
                  <div className="min-w-0 max-w-[85%] px-3 sm:px-4">
                    <p className="text-sm font-medium text-slate-700">
                      {ticketStatusLabels[entry.change.toStatus] ?? ticketLabel(entry.change.toStatus)}
                    </p>
                    {entry.change.note ? (
                      <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-slate-500 [overflow-wrap:anywhere]">{entry.change.note}</p>
                    ) : null}
                    <time dateTime={entry.change.changedAt} className="mt-1 block text-xs text-slate-400">
                      {formatDashboardDateTime(entry.change.changedAt)}
                    </time>
                  </div>
                </div>
              )
            ))}
          </div>
          {clientReplyLocked ? (
            <div className="border-t border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 sm:p-5">
              This ticket is {ticket.status === "RESOLVED" ? "resolved" : "closed"}. Replies are disabled. Raise a new ticket if you need further
              assistance.
            </div>
          ) : (
            <div className="border-t border-slate-200 bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="ticket-reply" className="text-xs font-semibold uppercase text-slate-600">
                  {internal ? "Internal Note" : "Reply"}
                </label>
              </div>
              <textarea
                id="ticket-reply"
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                rows={4}
                maxLength={2000}
                placeholder={
                  internal
                    ? "Visible only to Swiftline administrators"
                    : "Write a clear response"
                }
                className="mt-2 block w-full resize-y rounded-xl border border-slate-300 bg-slate-50/50 p-3 text-sm leading-6 outline-none focus:border-blue-900 focus:bg-white focus:ring-2 focus:ring-blue-900/10"
              />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                {audience === "admin" ? (
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={internal}
                      onChange={(event) => setInternal(event.target.checked)}
                    />
                    Internal note
                  </label>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  disabled={busy || !reply.trim()}
                  onClick={() => void sendReply()}
                  className="inline-flex h-10 items-center rounded-4xl gap-2 bg-blue-950 px-4 text-sm font-semibold text-white disabled:bg-slate-400"
                >
                  
                  Send
                  <IoMdSend aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </section>

        <aside className="min-w-0 space-y-5">
          {audience === "admin" ? (
            <section className="border border-slate-200 bg-white rounded-2xl">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 className="font-semibold text-slate-950">Manage Ticket</h2>
              </div>
              <div className="space-y-4 p-5">
                <Control label="Status">
                  <div className="relative">
                    <select
                      value={status}
                      onChange={(event) =>
                        setStatus(event.target.value as TicketStatus)
                      }
                      className="h-10 w-full appearance-none rounded-xl border border-slate-300 bg-white px-3 pr-10 text-sm"
                    >
                      {ticketStatuses.map((value) => (
                        <option key={value} value={value}>
                          {ticketStatusLabels[value]}
                        </option>
                      ))}
                    </select>
                    <FiChevronDown aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  </div>
                </Control>
                <Control label="Priority">
                  <div className="relative">
                    <select
                      value={priority}
                      onChange={(event) =>
                        setPriority(event.target.value as TicketPriority)
                      }
                      className="h-10 w-full appearance-none rounded-xl border border-slate-300 bg-white px-3 pr-10 text-sm"
                    >
                      {ticketPriorities.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <FiChevronDown aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  </div>
                </Control>
                <Control label="Assigned To">
                  <div className="relative">
                    <select
                      value={assignedTo}
                      onChange={(event) => setAssignedTo(event.target.value)}
                      className="h-10 w-full appearance-none rounded-xl border border-slate-300 bg-white px-3 pr-10 text-sm"
                    >
                      <option value="">Unassigned</option>
                      {admins.map((admin) => (
                        <option key={admin.id} value={admin.id}>
                          {admin.name}
                        </option>
                      ))}
                    </select>
                    <FiChevronDown aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  </div>
                </Control>
                <Control label="Update Note">
                  <textarea
                    value={statusNote}
                    onChange={(event) => setStatusNote(event.target.value)}
                    rows={3}
                    maxLength={500}
                    placeholder={
                      ticket.status === "CLOSED" && status === "IN_PROGRESS"
                        ? "Reason for reopening"
                        : "Optional progress note"
                    }
                    className="w-full resize-y border rounded-xl border-slate-300 p-3 text-sm"
                  />
                </Control>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void saveAdminChanges()}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 bg-blue-950 px-4 text-sm font-semibold rounded-4xl text-white disabled:bg-slate-400"
                >
                  Save Changes
                </button>
              </div>
            </section>
          ) : null}
          {shipmentHref ? (
            <section className="border border-slate-200 bg-white p-5 rounded-2xl">
              <p className="text-xs font-semibold uppercase text-slate-500">
                Related Shipment
              </p>
              <Link
                href={shipmentHref}
                className="mt-3 inline-flex font-semibold text-blue-900 hover:text-blue-700"
              >
                Open shipment details
              </Link>

              {/*
                Offered only on the client's own view, and only for the loss and
                damage categories. A ticket is an enquiry; a claim asks for money.
                Raising one does not close the ticket- the two run in parallel
                and can end differently.
              */}
              {audience === "client" && claimableCategories.includes(ticket.category) ? (
                <div className="mt-4 border-t border-slate-200 pt-4">
                  <p className="text-sm text-slate-600">
                    Looking for compensation for this shipment?
                  </p>
                  <Link
                    href={`/client/claims/new?shipmentId=${ticket.relatedShipmentDraftId}&ticketId=${ticket.id}`}
                    className="mt-2 inline-flex items-center gap-2 rounded-4xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    <FiShield aria-hidden="true" className="h-4 w-4" />
                    Raise a claim
                  </Link>
                </div>
              ) : null}
            </section>
          ) : null}
          {audience === "client" ? (
            <TicketSupportChannels
              accountId={ticket.businessAccountId}
              showSpecializedContacts={showSupportChannels}
            />
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-white px-5 py-4">
      <p className="text-xs font-semibold uppercase text-slate-500">{label}</p>
      <p className="mt-2 break-words text-sm font-semibold tracking-wide text-slate-600">
        {value}
      </p>
    </div>
  );
}
function Control({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-xs font-semibold uppercase text-slate-600">
        {label}
      </span>
      <div className="mt-2">{children}</div>
    </label>
  );
}
