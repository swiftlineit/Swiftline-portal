"use client";

import { useEffect, useState } from "react";
import {
  getOperatorSession,
  type OperatorSession,
} from "@/lib/operatorDirectory";
import { operatorPaymentRequest } from "@/lib/operatorPayments";
import { OperatorLoadingIndicator } from "./OperatorLoadingState";
import BusinessWallet from "./OperatorBusinessWallet";
import AccountTransactions from "./OperatorPaymentLedger";
import Verification from "./OperatorPaymentVerification";
import AccountSelect, { type PaymentAccount } from "./OperatorPaymentAccountSelect";
import { card, button } from "./OperatorPaymentUi";

export default function OperatorPaymentsPage({
  operatorSlug,
}: {
  operatorSlug: string;
}) {
  const [operator, setOperator] = useState<OperatorSession | null>(null);
  const [accounts, setAccounts] = useState<PaymentAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState<PaymentAccount | null>(null);
  const accountId = selectedAccount?._id ?? "";
  const [pages, setPages] = useState(1);
  const [error, setError] = useState("");
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [financialRevision, setFinancialRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void getOperatorSession(operatorSlug)
      .then(async (session) => {
        if (!active) return;
        setOperator(session);
        if (!session.operator.paymentsActive) return;
        const result = await operatorPaymentRequest<{
          accounts: PaymentAccount[];
          pagination: { totalPages: number };
        }>(
          operatorSlug,
          "accounts?page=1&search=",
        );
        if (active) {
          setAccounts(result.accounts);
          setPages(result.pagination.totalPages);
          setSelectedAccount((current) => result.accounts.find((row) => row._id === current?._id) ?? result.accounts[0] ?? null);
          setError("");
        }
      })
      .catch((caught: Error) => {
        if (active) setError(caught.message);
      }).finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
    };
  }, [operatorSlug]);
  const client = operator?.membership.role === "CLIENT";
  const readOnly = operator?.access.readOnly !== false;
  return (
    <main className="w-full min-w-0 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
            Payments
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {client
              ? "Wallet funds and payment history."
              : "Branch collections, wallets and verification."}
          </p>
        </div>
        {!client && operator?.operator.paymentsActive && !loading ? (
          <div className="ml-auto w-full min-w-0 sm:w-80">
            <AccountSelect key={operatorSlug} slug={operatorSlug} initialAccounts={accounts} initialPages={pages} selected={selectedAccount} onSelect={setSelectedAccount} />
          </div>
        ) : null}
        {client && operator?.operator.paymentsActive && accountId && !readOnly && !loading ? (
          <button type="button" className={button} onClick={() => setTopUpOpen(true)}>Add wallet funds</button>
        ) : null}
      </header>
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}
      {loading ? (
        <OperatorLoadingIndicator label="Loading payments" className="min-h-[45vh]" />
      ) : !operator || !operator.operator.paymentsActive ? (
        <section className={card}>
          <p className="text-sm text-slate-600">
            Payments are awaiting the operator wallet launch. Branch QR accounts
            can be configured before activation.
          </p>
        </section>
      ) : (
        <>
          {accountId ? (
            <>
              <BusinessWallet
                key={`${operatorSlug}:${accountId}`}
                slug={operatorSlug}
                id={accountId}
                canTopUp={Boolean(client && !readOnly)}
                topUpOpen={topUpOpen}
                onCloseTopUp={() => setTopUpOpen(false)}
                refreshKey={financialRevision}
                onChanged={() => setFinancialRevision((value) => value + 1)}
              />
              <AccountTransactions
                key={`ledger:${operatorSlug}:${accountId}`}
                slug={operatorSlug}
                id={accountId}
                refreshKey={financialRevision}
              />
            </>
          ) : null}
          {!client ? (
            <Verification
              slug={operatorSlug}
              onReviewed={() => setFinancialRevision((value) => value + 1)}
              canReview={
                !readOnly &&
                ["OPERATOR_ADMIN", "OPERATIONS"].includes(
                  operator.membership.role,
                )
              }
            />
          ) : null}
        </>
      )}
    </main>
  );
}
