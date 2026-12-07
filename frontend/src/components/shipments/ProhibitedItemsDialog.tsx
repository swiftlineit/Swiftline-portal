"use client";

import { FiX } from "react-icons/fi";
import { useDialog } from "@/lib/useDialog";
import { prohibitedItems } from "@/lib/prohibitedItems";

// Split the list into a long-label column and a short-label column so the two
// columns finish at a similar height instead of leaving a ragged edge.
const sortedLengths = [...prohibitedItems]
  .map((item) => item.length)
  .sort((a, b) => a - b);
const medianLength = sortedLengths[Math.floor(sortedLengths.length / 2)];
const longerItems = prohibitedItems.filter((item) => item.length >= medianLength);
const shorterItems = prohibitedItems.filter((item) => item.length < medianLength);

/**
 * Full restricted-goods reminder, shown on demand so the booking sidebar stays
 * compact. The short reminder button stays visible next to the booking actions.
 */
export function ProhibitedItemsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useDialog<HTMLDivElement>(open, onClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-3 sm:items-center sm:p-4"
      onMouseDown={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="prohibited-items-title"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-xl outline-none"
      >
        <div className="flex items-start gap-3 border-b border-amber-200 bg-amber-50 px-4 py-4">
          <div className="min-w-0 flex-1">
            <h2
              id="prohibited-items-title"
              className="text-base font-semibold text-amber-950"
            >
              Prohibited Items Reminder
            </h2>
            <p className="mt-1 text-xs leading-5 text-amber-800">
              These items are prohibited or restricted and must not be shipped
              without approval. Incorrect declarations can lead to inspection,
              delays, or penalties.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close prohibited items reminder"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-amber-800 transition hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700"
          >
            <FiX aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <div className="grid flex-1 gap-x-6 gap-y-1.5 overflow-y-auto px-4 py-4 sm:grid-cols-2">
          {[longerItems, shorterItems].map((column, index) => (
            <ul key={index} className="space-y-1.5">
              {column.map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-2 text-xs font-medium leading-5 text-slate-700"
                >
                  <span
                    aria-hidden="true"
                    className="mt-2 size-1.5 shrink-0 rounded-full bg-red-500"
                  />
                  <span className="min-w-0 break-words">{item}</span>
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
    </div>
  );
}
