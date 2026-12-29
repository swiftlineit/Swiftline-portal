"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { FiChevronDown, FiX } from "react-icons/fi";
import { toast } from "react-toastify";
import { getClientDashboard } from "@/lib/clientDashboard";
import { listShipments, type ShipmentListItem } from "@/lib/shipmentsList";
import { createTicketDraft, getTicketDraft, saveTicketDraft, submitTicketDraft } from "@/lib/supportTicketDrafts";
import { createSupportTicket, listSupportTickets, openTicketStatuses, requiresRelatedShipment, ticketCategories, type TicketCategory } from "@/lib/supportTickets";
import { useDialog } from "@/lib/useDialog";
import { requestLeave, useUnsavedChanges } from "@/lib/useUnsavedChanges";
import TicketShipmentContext from "./TicketShipmentContext";
import InfoTooltip from "@/components/ui/InfoTooltip";

function ticketDraftSnapshot(input: {
  businessAccountId: string;
  category: TicketCategory;
  relatedShipmentDraftId?: string | null;
  subject: string;
  description: string;
}) {
  return JSON.stringify({
    businessAccountId: input.businessAccountId,
    category: input.category,
    relatedShipmentDraftId: input.relatedShipmentDraftId ?? "",
    subject: input.subject.trim(),
    description: input.description.trim(),
  });
}

export default function RaiseTicketModal({
  draftId: requestedDraftId,
  onClose,
  onDraftSaved,
}: {
  draftId: string | null;
  onClose: () => void;
  onDraftSaved: () => void;
}) {
  const router = useRouter();
  // Saving a new draft updates the URL without reinitializing this open form.
  const [initialDraftId] = useState(requestedDraftId);
  const [draftId, setDraftId] = useState(initialDraftId);
  const [draftVersion, setDraftVersion] = useState(1);
  const [businessAccountId, setBusinessAccountId] = useState("");
  const [category, setCategory] = useState<TicketCategory>("TRACKING_ISSUE");
  const [relatedShipmentDraftId, setRelatedShipmentDraftId] = useState("");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [shipments, setShipments] = useState<ShipmentListItem[]>([]);
  const [blockedShipments, setBlockedShipments] = useState<Map<string, string>>(new Map());
  const [pageLoading, setPageLoading] = useState(true);
  const [shipmentsLoading, setShipmentsLoading] = useState(false);
  const [shipmentError, setShipmentError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [closing, setClosing] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [error, setError] = useState("");
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);

  const currentSnapshot = ticketDraftSnapshot({ businessAccountId, category, relatedShipmentDraftId, subject, description });
  const hasUnsavedWork = !submitted && savedSnapshot !== null && currentSnapshot !== savedSnapshot;
  const busy = submitting || savingDraft || closing;

  async function persistDraft() {
    if (!businessAccountId) throw new Error("Your business account is unavailable. Please contact support.");
    setSavingDraft(true);
    try {
      const payload = { businessAccountId, category, subject: subject.trim(), description: description.trim(), relatedShipmentDraftId: relatedShipmentDraftId || null };
      const saved = draftId
        ? await saveTicketDraft(draftId, { ...payload, version: draftVersion })
        : await createTicketDraft(payload);
      setDraftId(saved.id);
      setDraftVersion(saved.version);
      setSavedSnapshot(ticketDraftSnapshot(payload));
      window.history.replaceState(null, "", `/client/tickets?raise=1&draftId=${encodeURIComponent(saved.id)}`);
      onDraftSaved();
      toast.success("Draft saved.");
      return saved;
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Draft could not be saved.";
      setError(message);
      toast.error(message);
      throw caught;
    } finally {
      setSavingDraft(false);
    }
  }

  useUnsavedChanges(hasUnsavedWork, {
    label: "support ticket",
    saveDraft: async () => { await persistDraft(); },
  });

  async function close() {
    if (busy) return;
    setClosing(true);
    try {
      if (await requestLeave()) onClose();
    } finally {
      setClosing(false);
    }
  }

  const dialogRef = useDialog<HTMLDivElement>(true, () => { void close(); });

  useEffect(() => {
    let cancelled = false;
    void Promise.all([getClientDashboard(), initialDraftId ? getTicketDraft(initialDraftId) : Promise.resolve(null)])
      .then(([result, draft]) => {
        if (cancelled) return;
        const active = result.accounts.filter((item) => item.membership.status === "active");
        const account = draft
          ? active.find((item) => item.account.id === draft.businessAccountId)
          : active[0];
        if (!account) throw new Error("Your business account is unavailable. Please contact support.");
        const initial = draft ?? {
          businessAccountId: account.account.id,
          category: "TRACKING_ISSUE" as TicketCategory,
          relatedShipmentDraftId: "",
          subject: "",
          description: "",
        };
        setBusinessAccountId(account.account.id);
        setCategory(initial.category);
        setRelatedShipmentDraftId(initial.relatedShipmentDraftId ?? "");
        setSubject(initial.subject);
        setDescription(initial.description);
        if (draft) setDraftVersion(draft.version);
        setSavedSnapshot(ticketDraftSnapshot(initial));
      })
      .catch((caught) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "Ticket details could not be loaded.");
      })
      .finally(() => { if (!cancelled) setPageLoading(false); });
    return () => { cancelled = true; };
  }, [initialDraftId]);

  useEffect(() => {
    if (!businessAccountId) return;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      setShipmentsLoading(true);
      try {
        const [shipmentResult, ticketResult] = await Promise.all([
          listShipments("client", { businessAccountId, limit: 50 }),
          listSupportTickets("client", { limit: 100 }),
        ]);
        if (cancelled) return;
        setShipments(shipmentResult.shipments);
        setBlockedShipments(new Map(ticketResult.tickets
          .filter((ticket) => ticket.relatedShipmentDraftId && openTicketStatuses.includes(ticket.status))
          .map((ticket) => [ticket.relatedShipmentDraftId as string, ticket.ticketNumber])));
      } catch {
        if (!cancelled) setShipmentError("Shipments could not be loaded. Close this form and try again.");
      } finally {
        if (!cancelled) setShipmentsLoading(false);
      }
    });
    return () => { cancelled = true; };
  }, [businessAccountId]);

  const selectedShipment = useMemo(() => {
    const shipment = shipments.find((item) => item.id === relatedShipmentDraftId);
    if (!shipment) return null;
    return {
      awb: shipment.swiftlineTrackingNumber,
      origin: shipment.branch.name ? `${shipment.branch.name}${shipment.branch.code ? ` (${shipment.branch.code})` : ""}` : "",
      destination: shipment.destination,
      consignee: shipment.consignee,
      bookedAt: shipment.createdAt,
      statusLabel: shipment.statusLabel,
      lastScan: shipment.lastScan,
      service: shipment.serviceInfo,
    };
  }, [shipments, relatedShipmentDraftId]);

  const shipmentRequired = requiresRelatedShipment(category);
  const missingShipment = shipmentRequired && !relatedShipmentDraftId;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || pageLoading || !businessAccountId) return;
    setAttemptedSubmit(true);
    setError("");
    if (missingShipment || subject.trim().length < 5 || description.trim().length < 10) return;
    setSubmitting(true);
    try {
      const result = draftId
        ? await (async () => { await persistDraft(); return submitTicketDraft(draftId); })()
        : await createSupportTicket({ businessAccountId, category, subject: subject.trim(), description: description.trim(), relatedShipmentDraftId: relatedShipmentDraftId || null });
      setSubmitted(true);
      toast.success(`${result.ticket.ticketNumber} raised successfully.`);
      router.push(`/client/tickets/${result.ticket.id}`);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "The ticket could not be raised.";
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1282]/30 p-3 backdrop-blur-sm sm:p-6">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="raise-ticket-title" tabIndex={-1}
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none sm:max-h-[calc(100dvh-3rem)]">
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div>
            <h2 id="raise-ticket-title" className="text-lg font-semibold text-slate-950">Raise Ticket</h2>
            <p className="mt-1 text-sm text-slate-500">Share the details so our team can help.</p>
          </div>
          <button type="button" aria-label="Close raise ticket" disabled={submitting || savingDraft} onClick={() => void close()}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-400 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-900/30 disabled:opacity-50">
            <FiX className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-5 [scrollbar-color:#cbd5e1_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300 [&::-webkit-scrollbar-thumb:hover]:bg-slate-400 [&::-webkit-scrollbar-track]:bg-transparent sm:px-6">
            {error ? <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
            {pageLoading ? <p role="status" className="mb-4 text-sm text-slate-500">Loading ticket details…</p> : null}
            <fieldset disabled={pageLoading || busy || !businessAccountId} className="min-w-0 space-y-4 disabled:opacity-60">
              <Field label="Category" htmlFor="ticket-category" required>
                <div className="relative">
                  <select id="ticket-category" value={category} onChange={(event) => setCategory(event.target.value as TicketCategory)} className={inputClass}>
                    {ticketCategories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                  <FiChevronDown className={chevronClass} aria-hidden="true" />
                </div>
              </Field>
              <div>
                <Field label="Related Shipment" htmlFor="ticket-shipment" required={shipmentRequired}
                  tooltip="Shipments with a ticket still in progress cannot be selected."
                  error={attemptedSubmit && missingShipment ? "Select the shipment this issue relates to." : ""}>
                  <div className="relative">
                    <select id="ticket-shipment" value={relatedShipmentDraftId} disabled={shipmentsLoading || Boolean(shipmentError)}
                      aria-invalid={attemptedSubmit && missingShipment} aria-describedby={attemptedSubmit && missingShipment ? "ticket-shipment-error" : undefined}
                      onChange={(event) => setRelatedShipmentDraftId(event.target.value)} className={inputClass}>
                      <option value="">{shipmentsLoading ? "Loading shipments…" : "Select a shipment"}</option>
                      {shipments.map((shipment) => {
                        const openTicket = blockedShipments.get(shipment.id);
                        const label = shipment.swiftlineTrackingNumber || `AWB Pending - ${shipment.consignee || "Shipment"}`;
                        return <option key={shipment.id} value={shipment.id} disabled={Boolean(openTicket)}>{openTicket ? `${label} - ${openTicket} open` : label}</option>;
                      })}
                    </select>
                    <FiChevronDown className={chevronClass} aria-hidden="true" />
                  </div>
                </Field>
                {shipmentError ? <p role="alert" className="mt-2 text-xs text-red-600">{shipmentError}</p> : null}
                {!shipmentsLoading && !shipmentError && businessAccountId && !shipments.length ? <p className="mt-2 text-xs text-slate-500">No booked shipments available.</p> : null}
                {selectedShipment ? <TicketShipmentContext shipment={selectedShipment} compact className="mt-3" /> : null}
              </div>
              <Field label="Subject" htmlFor="ticket-subject" required error={attemptedSubmit && subject.trim().length < 5 ? "Enter at least 5 characters." : ""}>
                <input id="ticket-subject" value={subject} maxLength={120} onChange={(event) => setSubject(event.target.value)}
                  aria-invalid={attemptedSubmit && subject.trim().length < 5} aria-describedby={attemptedSubmit && subject.trim().length < 5 ? "ticket-subject-error" : undefined}
                  placeholder="Short summary of the issue" className={inputClass} />
              </Field>
              <Field label="Description" htmlFor="ticket-description" required error={attemptedSubmit && description.trim().length < 10 ? "Enter at least 10 characters." : ""}>
                <textarea id="ticket-description" value={description} maxLength={2000} rows={4} onChange={(event) => setDescription(event.target.value)}
                  aria-invalid={attemptedSubmit && description.trim().length < 10} aria-describedby={attemptedSubmit && description.trim().length < 10 ? "ticket-description-error" : undefined}
                  placeholder="Explain the issue and include any useful details."
                  className="w-full resize-y rounded-xl border border-slate-300 p-3 text-sm outline-none focus:border-blue-900" />
                <p className="mt-1 text-right text-xs text-slate-400">{description.length}/2000</p>
              </Field>
            </fieldset>
          </div>
          <div className="flex shrink-0 justify-end gap-3 border-t border-slate-200 px-5 py-4 sm:px-6">
            <button type="button" disabled={busy || pageLoading || !businessAccountId} onClick={() => { void persistDraft().catch(() => {}); }}
              className="h-11 rounded-full border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:border-blue-900 hover:text-blue-900 disabled:opacity-50">
              {savingDraft ? "Saving…" : "Save Draft"}
            </button>
            <button type="submit" disabled={busy || pageLoading || !businessAccountId}
              className="h-11 rounded-full bg-blue-950 px-5 text-sm font-semibold text-white hover:bg-blue-900 disabled:opacity-50">
              {submitting ? "Submitting…" : "Raise Ticket"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const inputClass = "h-11 w-full appearance-none rounded-xl border border-slate-300 bg-white px-3 pr-9 text-sm outline-none focus:border-blue-900 disabled:bg-slate-50";
const chevronClass = "pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400";

function Field({ label, htmlFor, required = false, error, tooltip, children }: {
  label: string;
  htmlFor: string;
  required?: boolean;
  error?: string;
  tooltip?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <label htmlFor={htmlFor} className="text-sm font-semibold text-slate-700">{label}{required ? <span className="ml-1 text-red-600" aria-hidden="true">*</span> : null}</label>
        {tooltip ? <InfoTooltip text={tooltip} /> : null}
      </div>
      <div className="mt-1.5">{children}</div>
      {error ? <p id={`${htmlFor}-error`} className="mt-1 text-xs font-medium text-red-600">{error}</p> : null}
    </div>
  );
}
