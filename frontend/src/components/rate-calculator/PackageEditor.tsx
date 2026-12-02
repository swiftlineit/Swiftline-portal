"use client";

import { useState, type ReactNode } from "react";
import { FiChevronDown, FiPlus, FiTrash2 } from "react-icons/fi";
import { maxParcelsPerShipment } from "@/lib/shipmentLimits";

export type PackageInput = {
  id: string;
  weightKg: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
};

let packageIdCounter = 0;

export function createPackageInput(): PackageInput {
  packageIdCounter += 1;
  return {
    id: `package-${packageIdCounter}`,
    weightKg: "",
    lengthCm: "",
    widthCm: "",
    heightCm: ""
  };
}

const CLOSED_BOX = "__closed__";

const dimensionFields: Array<{ key: "lengthCm" | "widthCm" | "heightCm"; label: string; placeholder: string }> = [
  { key: "lengthCm", label: "Length (cm)", placeholder: "0" },
  { key: "widthCm", label: "Width (cm)", placeholder: "0" },
  { key: "heightCm", label: "Height (cm)", placeholder: "0" }
];

function packageSummary(parcel: PackageInput) {
  const weight = parcel.weightKg.trim();
  const dims = [parcel.lengthCm, parcel.widthCm, parcel.heightCm].map((value) => value.trim());
  const filled = (weight ? 1 : 0) + dims.filter(Boolean).length;

  if (weight && dims.every(Boolean)) {
    return `${weight} kg · ${dims[0]} × ${dims[1]} × ${dims[2]} cm`;
  }
  if (filled === 0) return "Add weight and dimensions";
  return `Incomplete — ${filled} of 4 filled`;
}

/**
 * The boxes in the shipment.
 *
 * Every box is priced on its own chargeable weight, so each needs its own
 * weight and dimensions. The list behaves like an accordion- one box open at a
 * time- so a long multi-box shipment stays readable without hiding the inputs
 * of the other boxes, which collapse to a one-line summary that reopens on tap.
 */
export default function PackageEditor({
  packages,
  onChange,
  actions,
  disabled = false
}: {
  packages: PackageInput[];
  onChange: (packages: PackageInput[]) => void;
  /** Rendered opposite the "Add another box" control, e.g. the calculate button. */
  actions?: ReactNode;
  disabled?: boolean;
}) {
  const [openId, setOpenId] = useState<string>(packages[0]?.id ?? CLOSED_BOX);

  // Restored drafts arrive with fresh ids, so an open id can go stale. Resolve
  // it during render: keep the open box if it still exists, otherwise fall back
  // to the first box. The sentinel means the user closed every box.
  const resolvedOpenId =
    openId === CLOSED_BOX
      ? null
      : packages.some((item) => item.id === openId)
        ? openId
        : packages[0]?.id ?? null;

  function updateField(id: string, key: keyof Omit<PackageInput, "id">, value: string) {
    onChange(packages.map((item) => (item.id === id ? { ...item, [key]: value } : item)));
  }

  function addPackage() {
    if (packages.length >= maxParcelsPerShipment) return;
    const next = createPackageInput();
    onChange([...packages, next]);
    setOpenId(next.id);
  }

  function removePackage(id: string) {
    if (packages.length <= 1) return;
    onChange(packages.filter((item) => item.id !== id));
  }

  function togglePackage(id: string) {
    setOpenId(resolvedOpenId === id ? CLOSED_BOX : id);
  }

  return (
    <div className="space-y-2.5">
      {packages.map((parcel, index) => {
        const open = resolvedOpenId === parcel.id;
        const panelId = `package-panel-${parcel.id}`;
        return (
          <div
            key={parcel.id}
            className={`overflow-hidden rounded-xl border transition ${
              open ? "border-blue-200 bg-white shadow-sm" : "border-slate-200 bg-slate-50/60 hover:border-slate-300"
            }`}
          >
            <div className="flex items-center gap-1 pr-2">
              <button
                type="button"
                onClick={() => togglePackage(parcel.id)}
                aria-expanded={open}
                aria-controls={panelId}
                className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2.5 text-left sm:px-3.5"
              >
                <span
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold transition ${
                    open
                      ? "bg-[#0D1282] text-white"
                      : "border border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold text-slate-800">Box {index + 1}</span>
                  <span className="block truncate text-[11px] text-slate-500">{packageSummary(parcel)}</span>
                </span>
                <FiChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                onClick={() => removePackage(parcel.id)}
                disabled={disabled || packages.length <= 1}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                aria-label={`Remove box ${index + 1}`}
                title={`Remove box ${index + 1}`}
              >
                <FiTrash2 className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>

            {open ? (
              <div id={panelId} className="border-t border-slate-100 px-3 pb-3 pt-2.5 sm:px-3.5">
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">Weight (kg)</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      value={parcel.weightKg}
                      disabled={disabled}
                      onChange={(event) => updateField(parcel.id, "weightKg", event.target.value)}
                      placeholder="0"
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-[13px] outline-none focus:border-blue-900 disabled:bg-slate-100"
                    />
                  </label>

                  {dimensionFields.map((field) => (
                    <label key={field.key} className="block">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">{field.label}</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        value={parcel[field.key]}
                        disabled={disabled}
                        onChange={(event) => updateField(parcel.id, field.key, event.target.value)}
                        placeholder={field.placeholder}
                        className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-[13px] outline-none focus:border-blue-900 disabled:bg-slate-100"
                      />
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={addPackage}
          disabled={disabled || packages.length >= maxParcelsPerShipment}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-dashed border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-blue-900 hover:text-blue-900 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <FiPlus className="h-3.5 w-3.5" aria-hidden="true" />
          Add another box
        </button>
        {actions ? <div className="sm:ml-auto">{actions}</div> : null}
      </div>
    </div>
  );
}
