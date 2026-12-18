"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { IoWalletOutline } from "react-icons/io5";
import { formatPaymentMoney } from "@/lib/paymentPresentation";
import { getWallet, walletBalanceChangedEvent, type WalletSummary } from "@/lib/wallet";

export type ClientWalletAccount = { id: string; name: string };

/** Read-only wallet shortcut; the API remains responsible for financial access. */
export default function ClientWalletBalance({
  accounts,
}: {
  accounts: ClientWalletAccount[];
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const requestedId = searchParams.get("businessAccountId");
  const account = accounts.find((item) => item.id === requestedId) ?? accounts[0];
  const accountId = account?.id;
  const [result, setResult] = useState<{
    accountId: string;
    wallet: WalletSummary | null;
  } | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let active = true;
    let inFlight = false;
    let refreshQueued = false;
    const isVisible = () => document.visibilityState !== "hidden";

    async function refresh() {
      if (!accountId || !isVisible()) return;
      if (inFlight) {
        refreshQueued = true;
        return;
      }
      inFlight = true;
      try {
        do {
          refreshQueued = false;
          try {
            const data = await getWallet(accountId);
            if (active) setResult({ accountId, wallet: data.wallet });
          } catch {
            // Never display a stale balance or pretend a failed request means zero.
            if (active) setResult({ accountId, wallet: null });
          }
        } while (active && refreshQueued && isVisible());
      } finally {
        inFlight = false;
      }
    }

    function handleStorageChange(event: StorageEvent) {
      if (event.key === "swiftline:wallet-balance-changed") void refresh();
    }

    void refresh();
    // Staff approvals happen in another session, so keep the compact header
    // balance current while the dashboard remains open.
    const interval = window.setInterval(() => void refresh(), 10_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(walletBalanceChangedEvent, refresh);
    window.addEventListener("storage", handleStorageChange);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(walletBalanceChangedEvent, refresh);
      window.removeEventListener("storage", handleStorageChange);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [accountId, pathname]);

  if (!account) return null;
  // Keep account switches from briefly displaying another account's balance.
  const wallet = result?.accountId === account.id ? result.wallet : null;
  const amount = wallet
    ? wallet.openingReviewRequired
      ? "Review pending"
      : formatPaymentMoney(wallet.availableMinor, wallet.currency)
    : "—";

  return (
    <Link
      href={`/client/payments?businessAccountId=${encodeURIComponent(account.id)}`}
      aria-label={`Available wallet balance ${amount} for ${account.name}. Open payments`}
      className="group relative inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-4xl border border-slate-300 bg-white px-2.5 text-slate-700 transition-colors hover:border-blue-800 hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:px-3"
    >
      <IoWalletOutline aria-hidden="true" className="h-5 w-5 shrink-0" />
      <span className="whitespace-nowrap text-xs font-semibold leading-4 tabular-nums sm:text-sm">{amount}</span>
      <span className="pointer-events-none absolute left-1/2 top-full z-50 mt-2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white opacity-0 shadow-xl transition-all duration-200 group-hover:translate-y-1 group-hover:opacity-100 group-focus-visible:translate-y-1 group-focus-visible:opacity-100">
        Wallet available
        <span className="absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 bg-slate-900" />
      </span>
    </Link>
  );
}
