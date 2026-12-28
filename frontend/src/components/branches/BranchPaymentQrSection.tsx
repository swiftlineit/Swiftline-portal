"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  FiCheckCircle,
  FiImage,
  FiUpload,
  FiXCircle,
} from "react-icons/fi";
import { toast } from "react-toastify";
import {
  listBranchQrConfiguration,
  saveBranchQrConfiguration,
  uploadBranchQrImage,
  type BranchQrConfiguration,
} from "@/lib/qrPayments";
import { formatDashboardDateTime } from "@/lib/dateFormat";

type Slot = "PRIMARY" | "BACKUP";

type Draft = {
  isActive: boolean;
  payeeName: string;
  upiId: string;
  instructions: string;
};

const emptyDraft: Draft = {
  isActive: true,
  payeeName: "",
  upiId: "",
  instructions: "",
};

function toDraft(account?: BranchQrConfiguration): Draft {
  if (!account) return emptyDraft;
  return {
    isActive: account.isActive,
    payeeName: account.payeeName,
    upiId: account.upiId,
    instructions: account.instructions,
  };
}

function AccountCard({
  branchId,
  operatorSlug,
  slot,
  account,
  onSaved,
}: {
  branchId: string;
  operatorSlug?: string;
  slot: Slot;
  account?: BranchQrConfiguration;
  onSaved: (accounts: BranchQrConfiguration[]) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(account));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function save() {
    if (draft.isActive && (!draft.payeeName.trim() || !draft.upiId.trim())) {
      toast.error("Payee name and UPI ID are required for an active account.");
      return;
    }
    setSaving(true);
    try {
      const result = await saveBranchQrConfiguration({
        branchId,
        operatorSlug,
        slot,
        ...draft,
      });
      onSaved(result.accounts);
      toast.success(
        slot === "PRIMARY"
          ? "Primary QR account saved."
          : "Backup QR account saved.",
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "The QR account could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function upload(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      const result = await uploadBranchQrImage({ branchId, slot, file, operatorSlug });
      onSaved(result.accounts);
      toast.success("QR image uploaded.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "The QR image could not be uploaded.",
      );
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-[#0D1282]">
              {slot === "PRIMARY" ? "Primary QR account" : "Backup QR account"}
            </h3>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${account?.isActive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}
            >
              {account?.isActive ? (
                <FiCheckCircle className="h-3 w-3" />
              ) : (
                <FiXCircle className="h-3 w-3" />
              )}
              {account?.isActive ? "Active" : "Inactive"}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {slot === "PRIMARY"
              ? "Shown first to every customer paying this branch by UPI QR."
              : "Used as an alternate collection account. Customers can switch to it."}
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-700">
          <input
            type="checkbox"
            checked={draft.isActive}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                isActive: event.target.checked,
              }))
            }
            className="h-4 w-4 rounded border-slate-300 text-[#0D1282]"
          />
          Available for collection
        </label>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[180px_1fr]">
        <div>
          <div className="grid aspect-square w-full place-items-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-50 p-2">
            {account?.image?.dataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={account.image.dataUrl}
                alt={`${slot.toLowerCase()} payment QR`}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="text-center text-slate-400">
                <FiImage className="mx-auto h-7 w-7" />
                <p className="mt-2 text-xs font-semibold">No QR image</p>
              </div>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(event) => void upload(event.target.files?.[0])}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className="mt-2 inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <FiUpload className="h-3.5 w-3.5" />{" "}
            {uploading
              ? "Uploading..."
              : account?.image
                ? "Replace image"
                : "Upload image"}
          </button>
          {account?.image?.uploadedAt ? (
            <p className="mt-1 text-center text-[11px] text-slate-400">
              Updated {formatDashboardDateTime(account.image.uploadedAt)}
            </p>
          ) : null}
        </div>

        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-slate-700">
              Payee name
            </span>
            <input
              value={draft.payeeName}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  payeeName: event.target.value,
                }))
              }
              maxLength={160}
              className="h-10 w-full rounded-lg border border-slate-300 px-3 text-sm outline-none focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/20"
              placeholder="Swiftline Logistics Pvt Ltd"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-slate-700">
              UPI ID
            </span>
            <input
              value={draft.upiId}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  upiId: event.target.value,
                }))
              }
              maxLength={160}
              className="h-10 w-full rounded-lg border border-slate-300 px-3 font-mono text-sm outline-none focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/20"
              placeholder="swiftline.branch@bank"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-slate-700">
              Customer instructions{" "}
              <span className="font-normal text-slate-400">(optional)</span>
            </span>
            <textarea
              value={draft.instructions}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  instructions: event.target.value,
                }))
              }
              rows={3}
              maxLength={600}
              className="w-full rounded-lg border border-slate-300 p-3 text-sm outline-none focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/20"
              placeholder="Pay the exact invoice amount and enter the UTR from your UPI app."
            />
          </label>
          <div className="flex items-center justify-end gap-3 pt-1">
            
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0D1282] px-4 text-sm font-bold text-white hover:bg-[#0a0d63] disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save account"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export default function BranchPaymentQrSection({
  branchId,
  operatorSlug,
}: {
  branchId: string;
  operatorSlug?: string;
}) {
  const [accounts, setAccounts] = useState<BranchQrConfiguration[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listBranchQrConfiguration(branchId, operatorSlug);
      setAccounts(result.accounts);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Branch QR details could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [branchId, operatorSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* <div className="ml-4 ">
          <h2 className="text-base font-bold text-[#0D1282]">
            Static UPI QR accounts
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            {operatorSlug ? "Collection accounts for this operator branch." : "Customers scan these accounts on the website, client portal, and staff booking screen. Only one primary and one backup are allowed."}
          </p>
        </div> */}
       
      </div>
      {loading && !accounts.length ? (
        <div className="grid min-h-40 place-items-center rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-500">
          Loading QR accounts...
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          <AccountCard
            key={`PRIMARY-${accounts.find((item) => item.slot === "PRIMARY")?.updatedAt ?? "none"}`}
            branchId={branchId}
            operatorSlug={operatorSlug}
            slot="PRIMARY"
            account={accounts.find((item) => item.slot === "PRIMARY")}
            onSaved={setAccounts}
          />
          <AccountCard
            key={`BACKUP-${accounts.find((item) => item.slot === "BACKUP")?.updatedAt ?? "none"}`}
            branchId={branchId}
            operatorSlug={operatorSlug}
            slot="BACKUP"
            account={accounts.find((item) => item.slot === "BACKUP")}
            onSaved={setAccounts}
          />
        </div>
      )}
    </div>
  );
}
