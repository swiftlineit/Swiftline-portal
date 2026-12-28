"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { operatorPaymentRequest } from "@/lib/operatorPayments";
import type { PaymentsLedgerRow } from "@/lib/prepaidLedger";
import { formatPaymentMoney as money } from "@/lib/paymentPresentation";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { card, Pager } from "./OperatorPaymentUi";

export default function AccountTransactions({
  slug,
  id,
  refreshKey,
}: {
  slug: string;
  id: string;
  refreshKey: number;
}) {
  const [page, setPage] = useState(1);
  const [walletOnly, setWalletOnly] = useState(false);
  const [data, setData] = useState<{
    transactions: PaymentsLedgerRow[];
    pagination: { totalPages: number };
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void operatorPaymentRequest<{
      transactions: PaymentsLedgerRow[];
      pagination: { totalPages: number };
    }>(
      slug,
      `accounts/${encodeURIComponent(id)}/ledger?page=${page}&walletOnly=${walletOnly ? "1" : "0"}`,
    )
      .then((result) => {
        if (active) {
          setData(result);
          setError("");
        }
      })
      .catch((caught: Error) => {
        if (active) setError(caught.message);
      });
    return () => {
      active = false;
    };
  }, [slug, id, page, walletOnly, refreshKey]);
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Transactions</h2>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={walletOnly}
            onChange={(event) => {
              setWalletOnly(event.target.checked);
              setPage(1);
              setData(null);
            }}
          />
          Wallet activity only
        </label>
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-rose-700">
          {error}
        </p>
      ) : !data ? (
        <p role="status" className="py-6 text-sm text-slate-500">
          Loading transactions…
        </p>
      ) : (
        <>
          <div className="mt-4 overflow-x-auto">
            <table className="operator-payment-table w-full min-w-[600px] text-left text-sm">
              <thead className="border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="py-3 pr-4">Activity</th>
                  <th className="py-3 pr-4">Reference</th>
                  <th className="py-3 pr-4 text-right">Amount</th>
                  <th className="py-3">Available after</th>
                </tr>
              </thead>
              <tbody>
                {data.transactions.map((row) => (
                  <tr key={row._id} className="border-b border-slate-100">
                    <td className="py-4 pr-4">
                      <p className="font-medium">
                        {row.transactionType.toLowerCase().replaceAll("_", " ")}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {formatDashboardDateTime(row.createdAt)}
                        {row.status
                          ? ` · ${row.status.toLowerCase().replaceAll("_", " ")}`
                          : ""}
                      </p>
                    </td>
                    <td className="max-w-56 break-all py-4 pr-4">
                      {row.reference || "—"}
                      {row.shipmentDraftId ? (
                        <Link
                          className="mt-1 block text-xs text-[#0D1282] underline"
                          href={`/portal/${encodeURIComponent(slug)}/shipments/${row.shipmentDraftId}`}
                        >
                          Shipment and documents
                        </Link>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap py-4 pr-4 text-right font-semibold tabular-nums">
                      {row.direction === "DEBIT"
                        ? "−"
                        : row.direction === "CREDIT"
                          ? "+"
                          : ""}
                      {money(row.amountMinor)}
                    </td>
                    <td className="py-4">
                      {row.cashBalanceAfterMinor != null &&
                      row.reservedBalanceAfterMinor != null
                        ? money(
                            row.cashBalanceAfterMinor -
                              row.reservedBalanceAfterMinor,
                          )
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.transactions.length ? (
              <p className="py-6 text-sm text-slate-500">
                No transactions yet.
              </p>
            ) : null}
          </div>
          <Pager
            page={page}
            pages={data.pagination.totalPages}
            onChange={(value) => {
              setPage(value);
              setData(null);
            }}
          />
        </>
      )}
    </section>
  );
}
