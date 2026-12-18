import { FiCheck, FiClock, FiFileText, FiX } from "react-icons/fi";
import { toast } from "react-toastify";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { formatPaymentMoney } from "@/lib/paymentPresentation";
import { openLedgerDocument } from "@/lib/prepaidLedger";
import type { WalletContext } from "@/lib/wallet";

export default function WalletTopUpHistory({
  data,
  businessAccountId,
  page,
  onPageChange,
}: {
  data: WalletContext;
  businessAccountId: string;
  page: number;
  onPageChange: (page: number) => void;
}) {
  const loading = data.pagination.page !== page;
  const rows = loading ? [] : data.topUps;
  return (
    <section aria-label="Wallet top-up history" className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <h2 className="font-semibold text-slate-950">
            Wallet top-up history
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Submitted funds are available while verification is pending. View approved acknowledgements here.
          </p>
        </div>
        <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium tabular-nums text-slate-600">
          {data.pagination.total} requests
        </span>
      </div>
      <div className="flex flex-1 flex-col">
        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 bg-slate-50/70 text-slate-500">
                <tr><th className="px-5 py-3 font-medium">Reference / date</th><th className="px-3 py-3 text-right font-medium">Amount</th><th className="px-3 py-3 font-medium">Status</th><th className="px-5 py-3 text-right font-medium">Receipt</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <tr key={row._id} className="align-top">
                    <td className="min-w-32 max-w-56 px-5 py-4">
                      <p className="break-all font-semibold text-slate-900">{row.utr}</p>
                      <p className="mt-1 text-[11px] text-slate-500">{formatDashboardDateTime(row.createdAt)}</p>
                      {row.status === "REJECTED" && row.rejectionReason ? <p className="mt-2 break-words text-[11px] text-red-700">{row.rejectionReason}</p> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-4 text-right font-semibold tabular-nums text-slate-900">{formatPaymentMoney(row.amountMinor)}</td>
                    <td className="px-3 py-4">
                      <span className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap ${row.status === "APPROVED" ? "bg-emerald-50 text-emerald-800" : row.status === "REJECTED" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}>
                        {row.status === "APPROVED" ? <FiCheck aria-hidden /> : row.status === "REJECTED" ? <FiX aria-hidden /> : <FiClock aria-hidden />}
                        {row.status === "APPROVED" ? "Verified" : row.status === "REJECTED" ? "Rejected" : row.walletPolicyVersion === 2 ? "Available · awaiting review" : "Awaiting verification"}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-right">
                      {row.status === "APPROVED" ? (
                        <button type="button" aria-label={`View acknowledgement for ${row.utr}`} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 font-semibold text-blue-900 hover:bg-slate-50" onClick={() => void openLedgerDocument(`/api/v1/wallet/accounts/${encodeURIComponent(businessAccountId)}/top-ups/${encodeURIComponent(row._id)}/receipt`).catch((error: Error) => toast.error(error.message))}>
                          <FiFileText aria-hidden /> View
                        </button>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {!rows.length ? (
          <div
            role="status"
            className="flex min-h-52 flex-1 flex-col items-center justify-center gap-2 py-8 text-center"
          >
            <FiClock aria-hidden className="mb-1 size-7 text-slate-300" />
            <p className="text-sm font-medium text-slate-700">
              {loading ? "Loading top-ups..." : "No top-up requests yet"}
            </p>
            {!loading ? (
              <p className="max-w-56 text-xs leading-5 text-slate-500">
                Your submitted transfers and their verification status will
                appear here.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/60 px-5 py-3 text-xs text-slate-600">
        <span>
          Page {page} of {data.pagination.totalPages}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={loading || page === 1}
            onClick={() => onPageChange(page - 1)}
            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={loading || page >= data.pagination.totalPages}
            onClick={() => onPageChange(page + 1)}
            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 font-medium disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
}
