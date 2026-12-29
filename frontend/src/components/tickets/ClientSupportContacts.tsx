"use client";

import { useEffect, useState } from "react";
import { FiMail, FiPhone, FiUser } from "react-icons/fi";
import { getClientSupportContacts, type ClientSupportContacts as SupportContacts } from "@/lib/supportTickets";

const contactLink = "inline-flex max-w-full items-start gap-2 break-all text-sm font-medium text-[#0D1282] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0D1282]";
const cardStyle = "min-w-0 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6";
const contactIcon = "mt-0.5 h-4 w-4 shrink-0 text-slate-400";
const followUpContact = { name: "Annu Yadav", phone: "+91 70271 16600", email: "swiftlineannu@gmail.com" };

export default function ClientSupportContacts() {
  const [contacts, setContacts] = useState<SupportContacts | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    getClientSupportContacts().then((result) => {
      if (active) { setContacts(result); setError(""); }
    }).catch(() => {
      if (active) setError("Your account manager details could not be loaded.");
    });
    return () => { active = false; };
  }, [retry]);

  return (
    <section aria-label="Support contacts" className="mb-6">
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {contacts ? contacts.accounts.map((account) => {
          const manager = account.manager ?? followUpContact;
          return (
            <article key={account.id} className={cardStyle}>
              <h2 className="font-semibold text-slate-950">Dedicated account manager</h2>
              <div className="mt-4 space-y-2">
                <p className="flex items-start gap-2 font-semibold text-slate-800"><FiUser aria-hidden="true" className={contactIcon} /><span className="min-w-0 break-words">{manager.name}</span></p>
                <p><a className={contactLink} href={`mailto:${manager.email}`}><FiMail aria-hidden="true" className={contactIcon} /><span className="min-w-0">{manager.email}</span></a></p>
                {manager.phone ? (
                  <p><a className={contactLink} href={`tel:${manager.phone.replace(/[^+\d]/g, "")}`}><FiPhone aria-hidden="true" className={contactIcon} /><span className="min-w-0">{manager.phone}</span></a></p>
                ) : <p className="text-sm text-slate-500">Mobile number unavailable. Please contact us by email.</p>}
              </div>
            </article>
          );
        }) : (
          <article className={cardStyle}>
            <h2 className="font-semibold text-slate-950">Dedicated account manager</h2>
            <p role="status" className="mt-4 text-sm text-slate-500">{error || "Loading your account manager details…"}</p>
            {error ? <button type="button" className="mt-3 text-sm font-semibold text-[#0D1282] hover:underline" onClick={() => { setError(""); setRetry((value) => value + 1); }}>Try again</button> : null}
          </article>
        )}
        <article className={cardStyle}>
          <h2 className="font-semibold text-slate-950">Escalation manager</h2>
          <div className="mt-4 space-y-2">
            <p className="flex items-start gap-2 font-semibold text-slate-800"><FiUser aria-hidden="true" className={contactIcon} /><span className="min-w-0 break-words">{contacts?.escalationManager.name || "Jaiveer"}</span></p>
            <p><a className={contactLink} href="mailto:jaiveer@swiftlineindia.com"><FiMail aria-hidden="true" className={contactIcon} /><span className="min-w-0">jaiveer@swiftlineindia.com</span></a></p>
          </div>
        </article>
        <article className={cardStyle}>
          <h2 className="font-semibold text-slate-950">Call us &amp; email us</h2>
          <p className="mt-2 text-sm text-slate-500">Get in touch with Swiftline support.</p>
          <div className="mt-4 space-y-2">
            <p><a className={contactLink} href="tel:+919817717689"><FiPhone aria-hidden="true" className={contactIcon} /><span className="min-w-0">+91 98177 17689</span></a></p>
            <p><a className={contactLink} href="mailto:info@swiftlinefreight.com"><FiMail aria-hidden="true" className={contactIcon} /><span className="min-w-0">info@swiftlinefreight.com</span></a></p>
          </div>
        </article>
      </div>
    </section>
  );
}

export function TicketSupportChannels({
  accountId,
  showSpecializedContacts,
}: {
  accountId?: string;
  showSpecializedContacts: boolean;
}) {
  const [contacts, setContacts] = useState<SupportContacts | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    getClientSupportContacts().then((result) => {
      if (active) { setContacts(result); setError(""); }
    }).catch(() => {
      if (active) setError("Your account manager details could not be loaded.");
    });
    return () => { active = false; };
  }, [retry]);

  const account = accountId
    ? contacts?.accounts.find((item) => item.id === accountId)
    : contacts?.accounts[0];
  const manager = contacts ? (account ? account.manager ?? followUpContact : followUpContact) : null;

  return (
    <>
      <article className={cardStyle}>
        <h2 className="font-semibold text-slate-950">Dedicated account manager</h2>
        {manager ? (
          <div className="mt-4 space-y-2">
            <p className="flex items-start gap-2 font-semibold text-slate-800"><FiUser aria-hidden="true" className={contactIcon} /><span className="min-w-0 break-words">{manager.name}</span></p>
            <p><a className={contactLink} href={`mailto:${manager.email}`}><FiMail aria-hidden="true" className={contactIcon} /><span className="min-w-0">{manager.email}</span></a></p>
            {manager.phone ? (
              <p><a className={contactLink} href={`tel:${manager.phone.replace(/[^+\d]/g, "")}`}><FiPhone aria-hidden="true" className={contactIcon} /><span className="min-w-0">{manager.phone}</span></a></p>
            ) : <p className="text-sm text-slate-500">Mobile number unavailable. Please contact us by email.</p>}
          </div>
        ) : (
          <>
            <p role="status" className="mt-4 text-sm text-slate-500">{error || "Loading your account manager details…"}</p>
            {error ? <button type="button" className="mt-3 text-sm font-semibold text-[#0D1282] hover:underline" onClick={() => { setError(""); setRetry((value) => value + 1); }}>Try again</button> : null}
          </>
        )}
      </article>
      <article className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="space-y-3">
          {showSpecializedContacts ? (
            <>
              <div>
                <h2 className="text-sm font-semibold text-slate-950">Accounts &amp; billing</h2>
                <p className="mt-0.5 text-xs text-slate-500">Invoices, payments and reconciliation</p>
                <p className="mt-1.5"><a className={contactLink} href="mailto:Accounts@swiftlineindia.com"><FiMail aria-hidden="true" className={contactIcon} /><span className="min-w-0">Accounts@swiftlineindia.com</span></a></p>
              </div>
              <div className="border-t border-slate-100 pt-3">
                <h2 className="text-sm font-semibold text-slate-950">Claims &amp; general enquiries</h2>
                <p className="mt-0.5 text-xs text-slate-500">Claims, complaints and other queries</p>
                <p className="mt-1.5"><a className={contactLink} href="mailto:info@swiftlinefreight.com"><FiMail aria-hidden="true" className={contactIcon} /><span className="min-w-0">info@swiftlinefreight.com</span></a></p>
              </div>
            </>
          ) : null}
          <div className={showSpecializedContacts ? "border-t border-slate-100 pt-3" : ""}>
            <h2 className="text-sm font-semibold text-slate-950">Managing Director / Director&apos;s Office</h2>
            <p className="mt-0.5 text-xs text-slate-500">Director-level escalations and matters</p>
            <p className="mt-1.5"><a className={contactLink} href="mailto:director@swiftlineindia.com"><FiMail aria-hidden="true" className={contactIcon} /><span className="min-w-0">director@swiftlineindia.com</span></a></p>
          </div>
        </div>
      </article>
    </>
  );
}
