"use client";

import { useEffect, useId, useRef, useState } from "react";
import { FiChevronDown } from "react-icons/fi";
import { operatorBusinessAccountName } from "@/lib/operatorDirectory";
import { operatorPaymentRequest } from "@/lib/operatorPayments";
import { input } from "./OperatorPaymentUi";

export type PaymentAccount = {
  _id: string;
  accountId: string;
  company?: { companyName?: string };
  contact?: { firstName?: string; lastName?: string };
};

export default function OperatorPaymentAccountSelect({
  slug,
  initialAccounts,
  initialPages,
  selected,
  onSelect,
}: {
  slug: string;
  initialAccounts: PaymentAccount[];
  initialPages: number;
  selected: PaymentAccount | null;
  onSelect: (account: PaymentAccount) => void;
}) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [highlighted, setHighlighted] = useState(0);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState({
    query: "",
    page: 1,
    accounts: initialAccounts,
    pages: initialPages,
    error: "",
  });
  const loading = result.query !== query || result.page !== page;
  const accounts = loading || result.error ? [] : result.accounts;
  const activeIndex = Math.min(highlighted, Math.max(0, accounts.length - 1));

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void operatorPaymentRequest<{
        accounts: PaymentAccount[];
        pagination: { totalPages: number };
      }>(slug, `accounts?page=${page}&search=${encodeURIComponent(query)}`)
        .then((data) => {
          if (active)
            setResult({
              query,
              page,
              accounts: data.accounts,
              pages: data.pagination.totalPages,
              error: "",
            });
        })
        .catch((error: unknown) => {
          if (active)
            setResult({
              query,
              page,
              accounts: [],
              pages: 1,
              error:
                error instanceof Error
                  ? error.message
                  : "Unable to load accounts.",
            });
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [slug, query, page, open, retry]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  function choose(account: PaymentAccount) {
    onSelect(account);
    field.current?.focus();
    setOpen(false);
  }

  return (
    <div
      ref={container}
      className="relative min-w-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <label
        htmlFor={id}
        className="mb-1.5 block text-xs font-medium text-slate-600 ml-2"
      >
        Business account
      </label>
      <div className="relative">
        <input
          ref={field}
          id={id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${id}-options`}
          aria-activedescendant={
            open && accounts[activeIndex]
              ? `${id}-option-${activeIndex}`
              : undefined
          }
          className={`${input} pr-10`}
          maxLength={100}
          autoComplete="off"
          placeholder={open ? "Search accounts..." : "Select business account"}
          value={
            open ? query : selected ? operatorBusinessAccountName(selected) : ""
          }
          onFocus={() => {
            setOpen(true);
            setQuery("");
            setPage(1);
            setHighlighted(0);
          }}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
            setHighlighted(0);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setOpen(false);
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
              setHighlighted(
                !open
                  ? 0
                  : event.key === "ArrowDown"
                    ? Math.max(
                        0,
                        Math.min(activeIndex + 1, accounts.length - 1),
                      )
                    : Math.max(0, activeIndex - 1),
              );
            }
            if (event.key === "Enter" && open) {
              event.preventDefault();
              if (accounts[activeIndex]) choose(accounts[activeIndex]);
            }
          }}
        />
        <FiChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
        />
      </div>
      {open ? (
        <div className="absolute right-0 z-30 mt-2 w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          <ul
            id={`${id}-options`}
            role="listbox"
            aria-label="Business accounts"
            aria-busy={loading}
            className="max-h-64 overflow-y-auto"
          >
            {accounts.map((account, index) => (
              <li
                key={account._id}
                id={`${id}-option-${index}`}
                role="option"
                aria-selected={selected?._id === account._id}
                className={`cursor-pointer rounded-lg px-3 py-2.5 text-sm ${index === activeIndex ? "bg-indigo-50 text-[#0D1282]" : "text-slate-700"}`}
                onPointerMove={() => setHighlighted(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(account)}
              >
                {operatorBusinessAccountName(account)}
              </li>
            ))}
          </ul>
          {loading ? (
            <p role="status" className="p-3 text-sm text-slate-500">
              Loading accounts...
            </p>
          ) : result.error ? (
            <div className="p-3 text-sm text-rose-700">
              <p role="alert">{result.error}</p>
              <button
                type="button"
                className="mt-2 underline"
                onClick={() => setRetry((value) => value + 1)}
              >
                Retry
              </button>
            </div>
          ) : !accounts.length ? (
            <p className="p-3 text-sm text-slate-500">No accounts found.</p>
          ) : null}
          {!loading && !result.error && result.pages > 1 ? (
            <div className="flex items-center justify-between border-t border-slate-200 p-2 text-xs">
              <button
                type="button"
                className="min-h-9 px-2 disabled:opacity-40"
                disabled={page <= 1}
                onClick={() => {
                  setPage(page - 1);
                  setHighlighted(0);
                }}
              >
                Previous
              </button>
              <span>
                {page} / {result.pages}
              </span>
              <button
                type="button"
                className="min-h-9 px-2 disabled:opacity-40"
                disabled={page >= result.pages}
                onClick={() => {
                  setPage(page + 1);
                  setHighlighted(0);
                }}
              >
                Next
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
