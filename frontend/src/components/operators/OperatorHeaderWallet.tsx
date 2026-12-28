"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FiCreditCard } from "react-icons/fi";
import { getOperatorWallet, operatorPaymentRequest } from "@/lib/operatorPayments";
import { formatPaymentMoney } from "@/lib/paymentPresentation";

export default function OperatorHeaderWallet({ slug }: { slug: string }) {
  const pathname = usePathname();
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    let generation = 0;
    async function refresh() {
      const request = ++generation;
      try {
        const result = await operatorPaymentRequest<{ accounts: { _id: string }[] }>(slug, "accounts");
        const account = result.accounts[0];
        const wallet = account ? await getOperatorWallet(slug, account._id) : null;
        if (active && request === generation) setBalance(wallet?.wallet.availableMinor ?? null);
      } catch {
        if (active && request === generation) setBalance(null);
      }
    }
    function onUpdate(event: Event) {
      if ((event as CustomEvent<{ slug: string }>).detail?.slug === slug) void refresh();
    }
    function onVisible() {
      if (document.visibilityState === "visible") void refresh();
    }
    void refresh();
    window.addEventListener("operator-wallet-updated", onUpdate);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.removeEventListener("operator-wallet-updated", onUpdate);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [slug, pathname]);

  if (balance === null) return null;
  return (
    <Link href={`/portal/${encodeURIComponent(slug)}/payments`} aria-label={`Available wallet balance ${formatPaymentMoney(balance)}`} className="flex min-h-10 shrink-0 items-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-2.5 text-white transition hover:bg-white/10 sm:px-3">
      <FiCreditCard aria-hidden className="hidden h-4 w-4 text-[#F0DE36] min-[400px]:block" />
      <span className="min-w-0">
        <span className="hidden text-[10px] text-[#AEB4D9] sm:block">Wallet</span>
        <span className="block whitespace-nowrap text-xs font-semibold tabular-nums">{formatPaymentMoney(balance)}</span>
      </span>
    </Link>
  );
}
