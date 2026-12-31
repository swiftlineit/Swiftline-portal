"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  FiChevronDown,
  FiMinus,
  FiPlus,
  FiX,
} from "react-icons/fi";
import { toast } from "react-toastify";
import { ShipmentFieldLabel } from "@/components/shipments/ShipmentFormControls";
import {
  fetchHsCodeSuggestions,
  minHsCodeQueryLength,
  type HsCodeSuggestion,
} from "@/lib/hsCodes";
import {
  createEmptyParcelItem,
  getHsnCodeError,
  getParcelItemAmount,
  getParcelItemAmountError,
  getPositiveNumberError,
  maxParcelItems,
  maxShipmentItemQuantity,
  maxShipmentItemUnitRate,
  sanitizeParcelItemDescription,
  parcelItemUnitTypeValues,
  type ParcelItem,
} from "@/lib/parcelItems";
import { findRestrictedCategories } from "@/lib/restrictedGoods";

/**
 * Per-parcel contents: one row per distinct good. Each row becomes a single line
 * on the customs (shipment) invoice, so it carries the HS code, unit of measure,
 * quantity and unit rate that document needs. Amount is derived (qty x rate) and
 * shown read-only so it can never disagree with its inputs.
 *
 * Restricted descriptions highlight red and raise a toast on blur. The joined
 * descriptions become the parcel's contentsDescription on save, which is what the
 * EDI export, manifest, carrier payload and labels keep reading.
 *
 * `requireHsnCode` follows the shipment's CSB type: CSB-V clears on the full
 * customs checklist and needs a code on every line, CSB-IV does not. A code that
 * IS entered is format-checked either way.
 * `enforceItemValueLimit` follows the CSB route's per-item value rule: CSB-IV
 * keeps the existing limit while CSB-V allows higher item values.
 */
export function ParcelItemsEditor({
  items,
  onChange,
  revealError = false,
  requireHsnCode = true,
  enforceItemValueLimit = true,
  maxItems = maxParcelItems,
  maxQuantity = maxShipmentItemQuantity,
  maxUnitRate = maxShipmentItemUnitRate,
  controlCorners = "default",
  parcelLabel = "Parcel",
}: {
  items: ParcelItem[];
  onChange: (items: ParcelItem[]) => void;
  revealError?: boolean;
  requireHsnCode?: boolean;
  enforceItemValueLimit?: boolean;
  maxItems?: number;
  maxQuantity?: number;
  maxUnitRate?: number;
  controlCorners?: "default" | "compact";
  parcelLabel?: string;
}) {
  // The description being typed drives the HS code suggestions below it. Only
  // the focused row looks anything up, so one lookup runs at a time.
  const [activeRow, setActiveRow] = useState<number | null>(null);

  // Results are kept with the query they answer, so anything the user has since
  // typed past simply stops being rendered rather than needing to be cleared.
  const [suggestions, setSuggestions] = useState<{
    query: string;
    results: HsCodeSuggestion[];
  }>({ query: "", results: [] });

  const [isOpen, setIsOpen] = useState(false);
  const fieldCornerClass = controlCorners === "compact" ? "rounded" : "rounded-lg";
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const descriptionInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [suggestionPosition, setSuggestionPosition] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const titleId = useId();

  const activeQuery =
    activeRow === null ? "" : (items[activeRow]?.description ?? "").trim();

  const visibleSuggestions =
    activeQuery && suggestions.query === activeQuery ? suggestions.results : [];

  useEffect(() => {
    if (!isOpen || activeRow === null || visibleSuggestions.length === 0) return;

    const updatePosition = () => {
      const input = descriptionInputRefs.current[activeRow];
      if (!input) return;

      const bounds = input.getBoundingClientRect();
      const viewportPadding = 8;
      const width = Math.min(Math.max(bounds.width, 280), window.innerWidth - viewportPadding * 2);
      const left = Math.max(
        viewportPadding,
        Math.min(bounds.left, window.innerWidth - width - viewportPadding),
      );
      const spaceBelow = Math.max(0, window.innerHeight - bounds.bottom - viewportPadding - 4);
      const spaceAbove = Math.max(0, bounds.top - viewportPadding - 4);
      const placeBelow = spaceBelow >= 180 || spaceBelow >= spaceAbove;
      const availableSpace = placeBelow ? spaceBelow : spaceAbove;
      const maxHeight = Math.min(320, availableSpace);
      const estimatedHeight = Math.min(320, Math.max(84, visibleSuggestions.length * 44 + 28));
      const height = Math.min(maxHeight, estimatedHeight);

      setSuggestionPosition({
        top: placeBelow ? bounds.bottom + 4 : Math.max(viewportPadding, bounds.top - height - 4),
        left,
        width,
        maxHeight,
      });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [activeRow, isOpen, visibleSuggestions.length]);

  useEffect(() => {
    if (activeQuery.length < minHsCodeQueryLength) return;

    // Debounced so a lookup follows the typing rather than every keystroke, and
    // cancelled on unmount so a late reply cannot land on a different row.
    let active = true;

    const timer = window.setTimeout(() => {
      void fetchHsCodeSuggestions(activeQuery).then((results) => {
        if (active) {
          setSuggestions({
            query: activeQuery,
            results,
          });
        }
      });
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [activeQuery]);

  function updateItem(
    index: number,
    field: keyof ParcelItem,
    value: string,
  ) {
    onChange(
      items.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item,
      ),
    );
  }

  function addItem() {
    if (items.length >= maxItems) return;

    onChange([...items, createEmptyParcelItem()]);
  }

  function removeItem(index: number) {
    // Always leave one row so the parcel never renders with no contents input.
    if (items.length <= 1) {
      onChange([createEmptyParcelItem()]);
      return;
    }

    onChange(items.filter((_, itemIndex) => itemIndex !== index));
  }

  const closeEditor = useCallback(() => {
    setIsOpen(false);

    window.setTimeout(() => {
      triggerRef.current?.focus();
    }, 0);
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    window.setTimeout(() => {
      closeRef.current?.focus();
    }, 0);

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeEditor();
        return;
      }

      if (event.key !== "Tab" || !dialogRef.current) return;

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex='-1'])",
        ),
      );
      focusable.push(...Array.from(
        document.querySelectorAll<HTMLElement>("[data-hsn-suggestion-option]"),
      ));

      if (!focusable.length) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [closeEditor, isOpen]);

  const declaredTotal = items.reduce(
    (total, item) => total + getParcelItemAmount(item),
    0,
  );

  const enteredItems = items.filter(
    (item) => item.description.trim() || item.hsnCode.trim(),
  );

  const hasPickles = items.some((item) => /\b(?:pickles?|pickels?)\b/i.test(item.description));

  const hasItemError = enteredItems.some((item) =>
    !item.description.trim() ||
    findRestrictedCategories(item.description).length > 0 ||
    Boolean(getHsnCodeError(item.hsnCode, requireHsnCode)) ||
    Boolean(getPositiveNumberError(item.quantity, "Quantity", maxQuantity)) ||
    Boolean(getPositiveNumberError(item.unitRate, "Unit rate", maxUnitRate)) ||
    Boolean(getParcelItemAmountError(item, enforceItemValueLimit))
  );

  const itemSummary = enteredItems.length
    ? enteredItems
        .slice(0, 3)
        .map((item) => item.description.trim() || "Unnamed item")
        .join(", ")
    : "No item details added yet.";

  return (
    <>
      <div
        className={`min-w-0 rounded-xl border p-3 ${
          revealError && (!enteredItems.length || hasItemError)
            ? "border-red-300 bg-red-50/50"
            : "border-slate-200 bg-slate-50/70"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <ShipmentFieldLabel
              required
              tooltip="Each distinct item in this box, with its HS code, quantity and unit rate"
            >
              Contents
            </ShipmentFieldLabel>

            <p
              className="mt-1 truncate text-[13px] font-semibold text-slate-900"
              title={itemSummary}
            >
              {itemSummary}
            </p>

            <p
              className={`mt-1 text-xs ${
                revealError && (!enteredItems.length || hasItemError)
                  ? "font-semibold text-red-700"
                  : "text-slate-500"
              }`}
            >
              {enteredItems.length
                ? `${enteredItems.length} item${
                    enteredItems.length === 1 ? "" : "s"
                  }`
                : "Add the goods inside this parcel"}

              {enteredItems.length > 3 ? " · More items inside" : ""}
            </p>
            {revealError && hasItemError ? (
              <p className="mt-1 text-xs font-semibold text-red-700">Review the highlighted item fields.</p>
            ) : null}
          </div>

          <button
            ref={triggerRef}
            type="button"
            onClick={() => setIsOpen(true)}
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border border-blue-900 bg-white px-2.5 text-xs font-semibold text-blue-900 transition hover:bg-blue-900 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-200"
            aria-haspopup="dialog"
          >
            <FiPlus aria-hidden="true" />
            {enteredItems.length ? "Edit items" : "Add items"}
          </button>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-200 pt-2 text-xs">
          <span className="font-semibold uppercase tracking-wide text-slate-500">
            Box declared value
          </span>

          <span className="font-semibold text-slate-900">
            {declaredTotal.toFixed(2)}
          </span>
        </div>
      </div>

      {isOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              data-portal-theme-scope
              className="fixed inset-0 z-[200] flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
              role="presentation"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  closeEditor();
                }
              }}
            >
              <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-xl border border-slate-200 bg-white shadow-2xl sm:max-w-6xl sm:rounded"
              >
                <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-200 px-4 py-3 sm:px-5">
                  <div className="min-w-0">
                    <p className="mb-0.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-blue-900">
                      {parcelLabel}
                    </p>

                    <h2
                      id={titleId}
                      className="text-base font-semibold tracking-tight text-slate-950 sm:text-lg"
                    >
                      Manage contents
                    </h2>
                  </div>

                     <div className="flex items-center gap-6">
                        <button
                      type="button"
                      onClick={addItem}
                      disabled={items.length >= maxItems}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-900 px-3 text-xs font-semibold text-white transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                    >
                      <FiPlus aria-hidden="true" className="h-3.5 w-3.5" />
                      Add item
                    </button>

                  <button
                    ref={closeRef}
                    type="button"
                    onClick={closeEditor}
                    aria-label="Close item editor"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-200"
                  >
                    <FiX aria-hidden="true" className="h-4 w-4" />
                  </button>
                     </div>
                </header>

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 [scrollbar-color:#94a3b8_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-400 sm:px-5 sm:py-4">
                  {hasPickles ? (
                    <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
                      Please ensure pickles are securely sealed and properly packed. The sender is responsible for any leakage or damage caused by inadequate packaging.
                    </p>
                  ) : null}

                  <div className="mt-3 space-y-2.5">
                    {items.map((item, index) => {
                      const restricted = findRestrictedCategories(
                        item.description,
                      );

                      const hsnError = getHsnCodeError(
                        item.hsnCode,
                        requireHsnCode,
                      );

                      const quantityError = getPositiveNumberError(
                        item.quantity,
                        "Quantity",
                        maxQuantity,
                      );

                      const unitRateError = getPositiveNumberError(
                        item.unitRate,
                        "Unit rate",
                        maxUnitRate,
                      );

                      const amountError = getParcelItemAmountError(item, enforceItemValueLimit);

                      const showDescriptionError = restricted.length > 0;

                      const showHsnError =
                        Boolean(hsnError) &&
                        (revealError || item.hsnCode.trim().length > 0);
                      const showQuantityError = Boolean(quantityError) &&
                        (revealError || item.quantity.trim().length > 0);
                      const showUnitRateError = Boolean(unitRateError) &&
                        (revealError || item.unitRate.trim().length > 0);

                      const rowError = showDescriptionError
                        ? `${restricted.join(
                            ", ",
                          )} is a restricted item and cannot be shipped.`
                        : showHsnError
                          ? hsnError
                            : showQuantityError
                              ? quantityError
                              : showUnitRateError
                                ? unitRateError
                                : amountError;

                      return (
                        <div
                          key={index}
                          className="rounded border border-slate-200 bg-white p-3"
                        >
                          <div className="mb-2.5 flex items-center justify-between gap-3">
                            <p className="text-xs font-semibold text-slate-500">
                              Item {index + 1}
                            </p>

                            <button
                              type="button"
                              onClick={() => removeItem(index)}
                              disabled={
                                items.length <= 1 &&
                                !item.description &&
                                !item.hsnCode
                              }
                              aria-label={`Remove item ${index + 1}`}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-red-600 transition hover:border-red-200 hover:bg-red-50 disabled:cursor-not-allowed disabled:text-red-700 disabled:hover:border-slate-200 disabled:hover:bg-transparent"
                            >
                              <FiMinus
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                              />
                              Remove
                            </button>
                          </div>

                          <div className="grid gap-2.5 lg:grid-cols-[minmax(0,2fr)_minmax(130px,1fr)_120px_100px_120px_120px]">
                            <div className="relative min-w-0">
                              <label
                                className="block text-xs font-semibold text-slate-600"
                                htmlFor={`${titleId}-description-${index}`}
                              >
                                Description
                              </label>

                              <input
                                ref={(element) => {
                                  descriptionInputRefs.current[index] = element;
                                }}
                                id={`${titleId}-description-${index}`}
                                type="text"
                                value={item.description}
                                onChange={(event) =>
                                  updateItem(
                                    index,
                                    "description",
                                    sanitizeParcelItemDescription(
                                      event.target.value,
                                    ).toUpperCase(),
                                  )
                                }
                                onFocus={() => setActiveRow(index)}
                                onBlur={() => {
                                  setActiveRow((current) =>
                                    current === index ? null : current,
                                  );

                                  if (restricted.length) {
                                    toast.error(
                                      `${restricted.join(
                                        ", ",
                                      )} is a restricted item and cannot be shipped.`,
                                      {
                                        toastId: `restricted-${restricted.join(
                                          "-",
                                        )}`,
                                      },
                                    );
                                  }
                                }}
                                placeholder={`Item ${index + 1} description`}
                                title="Letters only - record quantities in the Qty and Unit Rate fields."
                                maxLength={120}
                                role="combobox"
                                aria-autocomplete="list"
                                aria-haspopup="listbox"
                                aria-controls={`${titleId}-suggestions-${index}`}
                                aria-expanded={activeRow === index && visibleSuggestions.length > 0}
                                aria-invalid={showDescriptionError || (revealError && !item.description.trim())}
                                className={`mt-1 h-10 w-full ${fieldCornerClass} border px-3 text-[13px] outline-none transition focus:ring-2 ${
                                  showDescriptionError ||
                                  (revealError && !item.description.trim())
                                    ? "border-red-400 bg-red-50 focus:border-red-500 focus:ring-red-100"
                                    : "border-slate-300 bg-white focus:border-blue-900 focus:ring-blue-100"
                                }`}
                              />

                            </div>

                            <label className="block text-xs font-semibold text-slate-600">
                              HS code{requireHsnCode ? "" : " (optional)"}

                              <input
                                type="text"
                                inputMode="numeric"
                                value={item.hsnCode}
                                onChange={(event) =>
                                  updateItem(
                                    index,
                                    "hsnCode",
                                    event.target.value
                                      .replace(/\D/g, "")
                                      .slice(0, 10),
                                  )
                                }
                                onBlur={() => {
                                  if (hsnError && item.hsnCode.trim()) {
                                    toast.error(hsnError, {
                                      toastId: hsnError,
                                    });
                                  }
                                }}
                                placeholder={
                                  requireHsnCode ? "HS code" : "Optional"
                                }
                                aria-invalid={showHsnError}
                                className={`mt-1 h-10 w-full ${fieldCornerClass} border px-3 text-[13px] outline-none transition focus:ring-2 ${
                                  showHsnError
                                    ? "border-red-400 bg-white focus:border-red-500 focus:ring-red-100"
                                    : "border-slate-300 bg-white focus:border-blue-900 focus:ring-blue-100"
                                }`}
                              />
                            </label>

                            <label className="block text-xs font-semibold text-slate-600">
                              Unit type

                              <div className="relative mt-1">
                                <select
                                  value={item.unitType}
                                  onChange={(event) =>
                                    updateItem(
                                      index,
                                      "unitType",
                                      event.target.value,
                                    )
                                  }
                                className={`h-10 w-full appearance-none ${fieldCornerClass} border border-slate-300 bg-white py-0 pl-3 pr-9 text-[13px] outline-none transition focus:border-blue-900 focus:ring-2 focus:ring-blue-100`}
                                >
                                  {parcelItemUnitTypeValues.map((unit) => (
                                    <option key={unit} value={unit}>
                                      {unit}
                                    </option>
                                  ))}
                                </select>

                                <FiChevronDown
                                  aria-hidden="true"
                                  className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                                />
                              </div>
                            </label>

                            <label className="block text-xs font-semibold text-slate-600">
                              Quantity

                              <input
                                type="number"
                                inputMode="numeric"
                                min="0"
                                max={maxQuantity}
                                step="1"
                                value={item.quantity}
                                onChange={(event) =>
                                  updateItem(
                                    index,
                                    "quantity",
                                    event.target.value,
                                  )
                                }
                                onBlur={() => {
                                  const message = item.quantity.trim() ? quantityError || amountError : amountError;
                                  if (message) {
                                    toast.error(`${parcelLabel} item ${index + 1}: ${message}`, {
                                      toastId: `item-${parcelLabel}-${index}-${message}`,
                                    });
                                  }
                                }}
                                placeholder="Qty"
                                aria-invalid={showQuantityError}
                                className={`mt-1 h-10 w-full ${fieldCornerClass} border px-3 text-[13px] outline-none transition focus:ring-2 ${
                                  showQuantityError
                                    ? "border-red-400 bg-white focus:border-red-500 focus:ring-red-100"
                                    : "border-slate-300 bg-white focus:border-blue-900 focus:ring-blue-100"
                                }`}
                              />
                            </label>

                            <label className="block text-xs font-semibold text-slate-600">
                              Unit rate

                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                max={maxUnitRate}
                                step="0.01"
                                value={item.unitRate}
                                onChange={(event) =>
                                  updateItem(
                                    index,
                                    "unitRate",
                                    event.target.value,
                                  )
                                }
                                onBlur={() => {
                                  const message = item.unitRate.trim() ? unitRateError || amountError : amountError;
                                  if (message) {
                                    toast.error(`${parcelLabel} item ${index + 1}: ${message}`, {
                                      toastId: `item-${parcelLabel}-${index}-${message}`,
                                    });
                                  }
                                }}
                                placeholder="Rate"
                                aria-invalid={showUnitRateError}
                                className={`mt-1 h-10 w-full ${fieldCornerClass} border px-3 text-[13px] outline-none transition focus:ring-2 ${
                                  showUnitRateError
                                    ? "border-red-400 bg-white focus:border-red-500 focus:ring-red-100"
                                    : "border-slate-300 bg-white focus:border-blue-900 focus:ring-blue-100"
                                }`}
                              />
                            </label>

                            <div>
                              <span className="block text-xs font-semibold text-slate-600">
                                Amount
                              </span>

                              <div
                                aria-label={`Item ${index + 1} amount`}
                                aria-invalid={Boolean(amountError)}
                                className={`mt-1 flex h-10 items-center ${fieldCornerClass} border px-3 text-[13px] font-semibold transition ${
                                  amountError
                                    ? "border-red-400 bg-red-50 text-red-700"
                                    : "border-slate-200 bg-slate-50 text-slate-700"
                                }`}
                              >
                                {getParcelItemAmount(item).toFixed(2)}
                              </div>
                            </div>
                          </div>

                          {rowError ? (
                            <p className="mt-2 text-xs font-semibold text-red-600">
                              {rowError}
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/80 px-4 py-2.5 sm:px-5">
                  <span className="text-xs font-medium text-slate-500">
                    {items.length} / {maxItems} items
                    <span className="mx-2 text-slate-300">•</span>
                    Value{" "}
                    <span className="font-semibold text-slate-800">
                      {declaredTotal.toFixed(2)}
                    </span>
                  </span>

                  {/* <button
                    type="button"
                    onClick={closeEditor}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-900 px-4 text-xs font-semibold text-white transition hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-blue-200"
                  >
                    Done
                  </button> */}
                </footer>
              </div>
            </div>,
            document.body,
          )
        : null}
      {isOpen && activeRow !== null && visibleSuggestions.length > 0 && suggestionPosition && typeof document !== "undefined"
        ? createPortal(
            <div
              id={`${titleId}-suggestions-${activeRow}`}
              role="listbox"
              aria-label="Suggested HS codes"
              style={{
                top: suggestionPosition.top,
                left: suggestionPosition.left,
                width: suggestionPosition.width,
                maxHeight: suggestionPosition.maxHeight,
              }}
              className="fixed z-[220] overflow-y-auto overscroll-contain rounded-md border border-slate-200 bg-white py-1 shadow-2xl [scrollbar-width:thin]"
            >
              <div role="presentation" className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Suggested HS codes
              </div>
              {visibleSuggestions.map((suggestion) => (
                <button
                  key={suggestion.code}
                  type="button"
                  role="option"
                  aria-selected={false}
                  data-hsn-suggestion-option
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    updateItem(activeRow, "hsnCode", suggestion.code);
                    setSuggestions({ query: "", results: [] });
                  }}
                  className="flex w-full items-start gap-2 px-3 py-2.5 text-left text-xs transition hover:bg-blue-50 focus:bg-blue-50 focus:outline-none"
                >
                  <span className="shrink-0 font-semibold tabular-nums text-blue-900">{suggestion.code}</span>
                  <span className="text-slate-700">{suggestion.description}</span>
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
