"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  FiAlertCircle,
  FiCheck,
  FiCheckCircle,
  FiClock,
  FiRefreshCw,
  FiX,
} from "react-icons/fi";
import { toast } from "react-toastify";
import { DashboardLoading } from "@/components/DashboardShell";
import Pagination from "@/components/ui/Pagination";
import WalletTopUpVerificationPanel from "@/components/payments/WalletTopUpVerificationPanel";
import WalletRecoveryVerificationPanel from "@/components/payments/WalletRecoveryVerificationPanel";
import { listWalletRecoveries, listWalletTopUps, type WalletTopUpCounts } from "@/lib/wallet";
import { formatDashboardDateTime } from "@/lib/dateFormat";
import { formatPaymentMoney } from "@/lib/paymentPresentation";
import { OPERATIONS_AREA } from "@/lib/roles";
import { useAdminUser } from "@/lib/useAdminUser";
import {
  bulkReviewRefundPayouts,
  listRefundPayouts,
  reviewRefundPayout,
  type RefundPayout,
} from "@/lib/refundPayouts";
import {
  bulkReviewQrPayments,
  listQrPaymentVerification,
  reviewQrPayment,
  type QrVerificationPayment,
} from "@/lib/qrPayments";

const tabs = [
  { key: "SUBMITTED", label: "Awaiting review" },
  { key: "APPROVED", label: "Approved" },
  { key: "REJECTED", label: "Rejected" },
] as const;

const refundTabs = [
  { key: "PENDING_VERIFICATION", label: "Awaiting verification" },
  { key: "VERIFIED", label: "Verified" },
  { key: "REJECTED", label: "Rejected" },
] as const;

type ReviewTarget = {
  ids: string[];
  decision: "APPROVE" | "REJECT";
};

const PAGE_SIZE = 20;

/** Shared styling so every action, chip and field on the page matches. */
const rejectButtonClass =
  "inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 text-xs font-bold text-rose-700 transition hover:bg-rose-50";
const verifyButtonClass =
  "inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white transition hover:bg-emerald-800";
const clearButtonClass =
  "inline-flex h-9 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-50";
const chipClass =
  "inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide";
const fieldClass =
  "w-full rounded-xl border border-slate-300 bg-white text-sm outline-none transition focus:border-[#0D1282] focus:ring-2 focus:ring-[#0D1282]/20";
const summaryBoxClass =
  "rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm";
const modalCancelClass =
  "h-10 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50";
const modalCloseClass =
  "grid h-8 w-8 shrink-0 place-items-center rounded-full border border-slate-200 text-slate-500 transition hover:bg-slate-50";

function queueToggleClass(active: boolean) {
  return `inline-flex h-9 items-center gap-2 rounded-lg px-4 text-sm font-semibold transition ${
    active
      ? "bg-[#0D1282] text-white shadow-sm"
      : "text-slate-600 hover:bg-white hover:text-slate-900"
  }`;
}

function statusTabClass(active: boolean) {
  return `inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm transition ${
    active
      ? "bg-[#0D1282]/10 font-semibold text-[#0D1282]"
      : "font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
  }`;
}

function statusCountClass(active: boolean) {
  return `rounded-full px-1.5 py-0.5 text-[11px] font-bold ${
    active ? "bg-[#0D1282]/15 text-[#0D1282]" : "bg-slate-100 text-slate-600"
  }`;
}

/** Retry a temporary badge failure without presenting an unknown count as zero. */
async function readQueueCounts<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    await new Promise(resolve => window.setTimeout(resolve, 750));
    return read();
  }
}

export default function QrPaymentVerificationPage({
  initialQueue,
}: {
  initialQueue: "qr" | "refunds" | "wallet" | "recoveries";
}) {
  const { user, loading: userLoading } = useAdminUser(OPERATIONS_AREA);
  const [queue, setQueue] = useState<"qr" | "refunds" | "wallet" | "recoveries">(initialQueue);
  const [tab, setTab] = useState<(typeof tabs)[number]["key"]>("SUBMITTED");
  const [qrPage, setQrPage] = useState(1);
  const [payments, setPayments] = useState<QrVerificationPayment[]>([]);
  const [counts, setCounts] = useState<Record<(typeof tabs)[number]["key"], number> | null>(null);
  const [walletTab, setWalletTab] =
    useState<(typeof tabs)[number]["key"]>("SUBMITTED");
  const [walletCounts, setWalletCounts] = useState<WalletTopUpCounts | null>(
    null,
  );
  const [walletRevision, setWalletRevision] = useState(0);
  const [walletLoading, setWalletLoading] = useState(true);
  const [recoveryCount, setRecoveryCount] = useState<number | null>(null);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const [recoveryLoading, setRecoveryLoading] = useState(true);
  const [refundTab, setRefundTab] = useState<
    (typeof refundTabs)[number]["key"]
  >("PENDING_VERIFICATION");
  const [refundPage, setRefundPage] = useState(1);
  const [refunds, setRefunds] = useState<RefundPayout[]>([]);
  const [refundCounts, setRefundCounts] = useState<Record<(typeof refundTabs)[number]["key"], number> | null>(null);
  const [selectedRefundIds, setSelectedRefundIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [reviewTarget, setReviewTarget] = useState<ReviewTarget | null>(null);
  const [reason, setReason] = useState("");
  const [refundTarget, setRefundTarget] = useState<{
    ids: string[];
    decision: "APPROVE" | "REJECT";
  } | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  // Table responses and badge retries share a version so a slow pre-review
  // response cannot overwrite counts already refreshed after a financial action.
  const countVersions = useRef({ qr: 0, refunds: 0, wallet: 0, recoveries: 0 });

  const load = useCallback(
    async (status = tab, page = qrPage) => {
      const version = ++countVersions.current.qr;
      setLoading(true);
      try {
        const data = await listQrPaymentVerification(status, page, PAGE_SIZE);
        const totalPages = Math.max(
          1,
          Math.ceil(data.counts[status] / PAGE_SIZE),
        );
        if (page > totalPages) {
          setQrPage(totalPages);
          return;
        }
        setPayments(data.payments);
        if (version === countVersions.current.qr) setCounts(data.counts);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Payment verification queue could not be loaded.",
        );
      } finally {
        setLoading(false);
      }
    },
    [tab, qrPage],
  );

  const loadRefunds = useCallback(
    async (status = refundTab, page = refundPage) => {
      const version = ++countVersions.current.refunds;
      setLoading(true);
      try {
        const data = await listRefundPayouts(status, page, PAGE_SIZE);
        const totalPages = Math.max(
          1,
          Math.ceil(data.counts[status] / PAGE_SIZE),
        );
        if (page > totalPages) {
          setRefundPage(totalPages);
          return;
        }
        setRefunds(data.payouts);
        if (version === countVersions.current.refunds) setRefundCounts(data.counts);
        setSelectedRefundIds((current) =>
          current.filter((id) =>
            data.payouts.some(
              (payout) =>
                payout.id === id && payout.status === "PENDING_VERIFICATION",
            ),
          ),
        );
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Refund verification queue could not be loaded.",
        );
      } finally {
        setLoading(false);
      }
    },
    [refundTab, refundPage],
  );

  const loadRefundCounts = useCallback(async () => {
    const version = ++countVersions.current.refunds;
    try {
      const data = await readQueueCounts(() => listRefundPayouts("PENDING_VERIFICATION", 1, 1));
      if (version === countVersions.current.refunds) setRefundCounts(data.counts);
    } catch {
      // The badge is secondary; the refunds queue reports its own errors.
    }
  }, []);

  const loadQrCounts = useCallback(async () => {
    const version = ++countVersions.current.qr;
    try {
      const data = await readQueueCounts(() => listQrPaymentVerification("SUBMITTED", 1, 1));
      if (version === countVersions.current.qr) setCounts(data.counts);
    } catch {
      // Queue badges are secondary; opening the queue reports load errors.
    }
  }, []);

  const loadWalletCounts = useCallback(async () => {
    const version = ++countVersions.current.wallet;
    try {
      const data = await readQueueCounts(() => listWalletTopUps("SUBMITTED", 1));
      if (data.counts && version === countVersions.current.wallet) setWalletCounts(data.counts);
    } catch {
      // Keep the last known counts without hiding another queue's table.
    }
  }, []);

  const loadRecoveryCount = useCallback(async () => {
    const version = ++countVersions.current.recoveries;
    try {
      const data = await readQueueCounts(() => listWalletRecoveries(1));
      if (version === countVersions.current.recoveries) setRecoveryCount(data.total);
    } catch {
      // Recoveries report their own load errors when the queue is opened.
    }
  }, []);

  const refreshAllCounts = useCallback(() => Promise.all([
    loadQrCounts(), loadRefundCounts(), loadWalletCounts(), loadRecoveryCount(),
  ]), [loadQrCounts, loadRefundCounts, loadWalletCounts, loadRecoveryCount]);

  const handleWalletCounts = useCallback((next: WalletTopUpCounts) => {
    countVersions.current.wallet++;
    setWalletCounts(next);
    // Rejection of spent provisional funds can add shipment recoveries.
    void loadRecoveryCount();
  }, [loadRecoveryCount]);

  const handleRecoveryCount = useCallback((total: number) => {
    countVersions.current.recoveries++;
    setRecoveryCount(total);
  }, []);

  useEffect(() => {
    if (userLoading || !user) return;
    const timer = window.setTimeout(() => {
      void refreshAllCounts();
      if (queue === "qr") void load(tab);
      else if (queue === "refunds") void loadRefunds(refundTab);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    load,
    loadRefunds,
    refreshAllCounts,
    queue,
    refundTab,
    tab,
    user,
    userLoading,
  ]);

  const eligibleIds = payments
    .filter((payment) => payment.status === "SUBMITTED")
    .map((payment) => payment.id);
  const allSelected =
    eligibleIds.length > 0 &&
    eligibleIds.every((id) => selectedIds.includes(id));
  const eligibleRefundIds = refunds
    .filter((payout) => payout.status === "PENDING_VERIFICATION")
    .map((payout) => payout.id);
  const allRefundsSelected =
    eligibleRefundIds.length > 0 &&
    eligibleRefundIds.every((id) => selectedRefundIds.includes(id));

  function changeTab(nextTab: (typeof tabs)[number]["key"]) {
    setTab(nextTab);
    setQrPage(1);
    setSelectedIds([]);
    setReviewTarget(null);
  }

  function changeRefundTab(nextTab: (typeof refundTabs)[number]["key"]) {
    setRefundTab(nextTab);
    setRefundPage(1);
    setRefundTarget(null);
    setSelectedRefundIds([]);
  }

  function changeQueue(nextQueue: "qr" | "refunds" | "wallet" | "recoveries") {
    if (busy) return;
    setQueue(nextQueue);
    setQrPage(1);
    setRefundPage(1);
    setSelectedIds([]);
    setSelectedRefundIds([]);
    setReviewTarget(null);
    setRefundTarget(null);
    const url = new URL(window.location.href);
    if (nextQueue !== "qr") url.searchParams.set("queue", nextQueue);
    else url.searchParams.delete("queue");
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }

  function togglePayment(id: string) {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  function toggleAll() {
    setSelectedIds(allSelected ? [] : eligibleIds);
  }

  function toggleRefund(id: string) {
    setSelectedRefundIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  function toggleAllRefunds() {
    setSelectedRefundIds(allRefundsSelected ? [] : eligibleRefundIds);
  }

  function openReview(ids: string[], decision: "APPROVE" | "REJECT") {
    if (!ids.length) return;
    setReviewTarget({ ids, decision });
    setReason("");
    setNotes("");
  }

  async function submitReview() {
    if (!reviewTarget) return;
    if (reviewTarget.decision === "REJECT" && reason.trim().length < 3) {
      toast.error(
        "Enter a short reason so the customer can correct the payment.",
      );
      return;
    }
    setBusy(true);
    try {
      const isBulk = reviewTarget.ids.length > 1;
      if (isBulk) {
        const result = await bulkReviewQrPayments({
          paymentIds: reviewTarget.ids,
          decision: reviewTarget.decision,
          rejectionReason: reason,
          internalNotes: notes,
        });
        if (result.succeeded.length > 0) toast.success(result.message);
        if (result.failed.length > 0) {
          toast.error(
            `${result.failed.length} payment${result.failed.length === 1 ? "" : "s"} could not be reviewed. ${result.failed[0].message}`,
          );
        }
        setSelectedIds(result.failed.map((item) => item.id));
      } else {
        const result = await reviewQrPayment({
          paymentId: reviewTarget.ids[0],
          decision: reviewTarget.decision,
          rejectionReason: reason,
          internalNotes: notes,
        });
        toast.success(result.message);
        setSelectedIds([]);
      }
      setReviewTarget(null);
      await load(tab);
      await refreshAllCounts();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "The payments could not be reviewed.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitRefundReview() {
    if (!refundTarget) return;
    if (refundTarget.decision === "REJECT" && refundReason.trim().length < 3) {
      toast.error("Enter a reason for rejecting this payout.");
      return;
    }
    setBusy(true);
    try {
      if (refundTarget.ids.length > 1) {
        const result = await bulkReviewRefundPayouts({
          payoutIds: refundTarget.ids,
          decision: refundTarget.decision,
          rejectionReason: refundReason,
        });
        if (result.succeeded.length > 0) toast.success(result.message);
        if (result.failed.length > 0) {
          toast.error(
            `${result.failed.length} refund${result.failed.length === 1 ? "" : "s"} could not be reviewed. ${result.failed[0].message}`,
          );
        }
        setSelectedRefundIds(result.failed.map((item) => item.id));
      } else {
        const result = await reviewRefundPayout({
          payoutId: refundTarget.ids[0],
          decision: refundTarget.decision,
          rejectionReason: refundReason,
        });
        toast.success(result.message);
        setSelectedRefundIds([]);
      }
      setRefundTarget(null);
      await loadRefunds(refundTab);
      await refreshAllCounts();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "The refund payout could not be reviewed.",
      );
    } finally {
      setBusy(false);
    }
  }

  const targetPayments = reviewTarget
    ? payments.filter((payment) => reviewTarget.ids.includes(payment.id))
    : [];
  const targetRefunds = refundTarget
    ? refunds.filter((payout) => refundTarget.ids.includes(payout.id))
    : [];
  const targetRefundAmountMinor = targetRefunds.reduce(
    (total, payout) => total + payout.amountMinor,
    0,
  );
  const mismatchCount = targetPayments.filter(
    (payment) => payment.amountPaidMinor !== payment.amountMinor,
  ).length;
  const targetAmountMinor = targetPayments.reduce(
    (total, payment) => total + payment.amountMinor,
    0,
  );

  if (userLoading || !user)
    return <DashboardLoading message="Checking access..." />;

  return (
    <div className="space-y-5 text-slate-900">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-950">
            Payment verification
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Verify QR payments, wallet top-ups and refund payouts from one page.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void refreshAllCounts();
            if (queue === "qr") {
              void load(tab);
            } else if (queue === "refunds") {
              void loadRefunds(refundTab);
            } else if (queue === "recoveries") {
              setRecoveryLoading(true);
              setRecoveryRevision((value) => value + 1);
            } else {
              setWalletLoading(true);
              setWalletRevision((value) => value + 1);
            }
          }}
          disabled={busy || (queue === "wallet" ? walletLoading : queue === "recoveries" ? recoveryLoading : loading)}
          className="inline-flex h-10 items-center gap-2 rounded-4xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
        >
          <FiRefreshCw
            className={`h-4 w-4 ${(queue === "wallet" ? walletLoading : queue === "recoveries" ? recoveryLoading : loading) ? "animate-spin" : ""}`}
          />
          Refresh
        </button>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div
          className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1"
          role="tablist"
          aria-label="Payment verification type"
        >
          <button
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={queue === "qr"}
            aria-label="QR payments"
            aria-describedby="qr-queue-count"
            onClick={() => changeQueue("qr")}
            className={queueToggleClass(queue === "qr")}
          >
            QR payments
            <span
              id="qr-queue-count"
              className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${queue === "qr" ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"}`}
            >
              <span className="sr-only">Awaiting review: </span>
              {counts?.SUBMITTED ?? "—"}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={queue === "wallet"}
            aria-label="Wallet top-ups"
            aria-describedby="wallet-queue-count"
            onClick={() => changeQueue("wallet")}
            className={queueToggleClass(queue === "wallet")}
          >
            Wallet top-ups
            <span
              id="wallet-queue-count"
              className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${queue === "wallet" ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"}`}
            >
              <span className="sr-only">Awaiting review: </span>
              {walletCounts?.SUBMITTED ?? "—"}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={queue === "refunds"}
            aria-label="Refunds"
            aria-describedby="refund-queue-count"
            onClick={() => changeQueue("refunds")}
            className={queueToggleClass(queue === "refunds")}
          >
            Refunds
            <span
              id="refund-queue-count"
              className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold ${queue === "refunds" ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"}`}
            >
              <span className="sr-only">Awaiting verification: </span>
              {refundCounts?.PENDING_VERIFICATION ?? "—"}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={queue === "recoveries"}
            aria-label="Payment recoveries"
            aria-describedby="recovery-queue-count"
            onClick={() => changeQueue("recoveries")}
            className={queueToggleClass(queue === "recoveries")}
          >
            Recoveries
            <span id="recovery-queue-count" className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${queue === "recoveries" ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"}`}>
              <span className="sr-only">Open recoveries: </span>{recoveryCount ?? "—"}
            </span>
          </button>
        </div>

        <div
          className="ml-auto inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1"
          role="tablist"
          aria-label={
            queue === "qr"
              ? "QR payment status"
              : queue === "wallet"
                ? "Wallet top-up status"
                : queue === "refunds" ? "Refund status" : "Recovery status"
          }
        >
          {queue === "qr" || queue === "wallet"
            ? tabs.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={
                    (queue === "wallet" ? walletTab : tab) === item.key
                  }
                  aria-label={item.label}
                  aria-describedby={`${queue}-status-count-${item.key}`}
                  disabled={busy}
                  onClick={() =>
                    queue === "wallet"
                      ? setWalletTab(item.key)
                      : changeTab(item.key)
                  }
                  className={statusTabClass(
                    (queue === "wallet" ? walletTab : tab) === item.key,
                  )}
                >
                  {item.label}
                  <span
                    id={`${queue}-status-count-${item.key}`}
                    className={statusCountClass(
                      (queue === "wallet" ? walletTab : tab) === item.key,
                    )}
                  >
                    <span className="sr-only">Requests: </span>
                    {queue === "wallet"
                      ? (walletCounts?.[item.key] ?? "—")
                      : (counts?.[item.key] ?? "—")}
                  </span>
                </button>
              ))
            : queue === "refunds" ? refundTabs.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={refundTab === item.key}
                  aria-label={item.label}
                  aria-describedby={`refund-status-count-${item.key}`}
                  disabled={busy}
                  onClick={() => changeRefundTab(item.key)}
                  className={statusTabClass(refundTab === item.key)}
                >
                  {item.label}
                  <span
                    id={`refund-status-count-${item.key}`}
                    className={statusCountClass(refundTab === item.key)}
                  >
                    <span className="sr-only">Requests: </span>
                    {refundCounts?.[item.key] ?? "—"}
                  </span>
                </button>
              )) : null}
        </div>
      </div>

      {queue === "qr" && selectedIds.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#0D1282]/20 bg-[#0D1282]/5 px-4 py-3">
          <p className="text-sm font-bold text-[#0D1282]">
            {selectedIds.length} payment{selectedIds.length === 1 ? "" : "s"}{" "}
            selected
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className={clearButtonClass}
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => openReview(selectedIds, "REJECT")}
              className={rejectButtonClass}
            >
              <FiX className="h-3.5 w-3.5" /> Reject selected
            </button>
            <button
              type="button"
              onClick={() => openReview(selectedIds, "APPROVE")}
              className={verifyButtonClass}
            >
              <FiCheck className="h-3.5 w-3.5" /> Verify selected
            </button>
          </div>
        </div>
      ) : null}
      {queue === "refunds" && selectedRefundIds.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#0D1282]/20 bg-[#0D1282]/5 px-4 py-3">
          <p className="text-sm font-bold text-[#0D1282]">
            {selectedRefundIds.length} refund
            {selectedRefundIds.length === 1 ? "" : "s"} selected
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedRefundIds([])}
              className={clearButtonClass}
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() =>
                setRefundTarget({ ids: selectedRefundIds, decision: "REJECT" })
              }
              className={rejectButtonClass}
            >
              <FiX className="h-3.5 w-3.5" /> Reject selected
            </button>
            <button
              type="button"
              onClick={() =>
                setRefundTarget({ ids: selectedRefundIds, decision: "APPROVE" })
              }
              className={verifyButtonClass}
            >
              <FiCheck className="h-3.5 w-3.5" /> Verify selected
            </button>
          </div>
        </div>
      ) : null}

      {queue === "wallet" ? (
        <WalletTopUpVerificationPanel
          key={walletTab}
          status={walletTab}
          refreshRevision={walletRevision}
          onCountsChange={handleWalletCounts}
          onLoadingChange={setWalletLoading}
          onBusyChange={setBusy}
        />
      ) : null}
      {queue === "recoveries" ? (
        <WalletRecoveryVerificationPanel
          refreshRevision={recoveryRevision}
          onCountChange={handleRecoveryCount}
          onLoadingChange={setRecoveryLoading}
          onBusyChange={setBusy}
        />
      ) : null}
      {queue === "qr" || queue === "refunds" ? (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {loading ? (
            <div className="grid min-h-52 place-items-center text-sm font-semibold text-slate-500">
              <span className="inline-flex items-center gap-2">
                <FiClock className="h-4 w-4 animate-pulse" /> Loading
                payments...
              </span>
            </div>
          ) : queue === "qr" && payments.length === 0 ? (
            <div className="grid min-h-52 place-items-center p-6 text-center">
              <div>
                <FiCheckCircle className="mx-auto h-8 w-8 text-emerald-500" />
                <p className="mt-3 text-sm font-semibold text-slate-900">
                  {tab === "SUBMITTED"
                    ? "Nothing waiting for review"
                    : "No payments here yet"}
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  {tab === "SUBMITTED"
                    ? "New booking and amendment QR submissions appear here automatically."
                    : "Switch tabs to check other payment states."}
                </p>
              </div>
            </div>
          ) : queue === "refunds" && refunds.length === 0 ? (
            <div className="grid min-h-52 place-items-center p-6 text-center">
              <div>
                <FiCheckCircle className="mx-auto h-8 w-8 text-emerald-500" />
                <p className="mt-3 text-sm font-semibold text-slate-900">
                  {refundTab === "PENDING_VERIFICATION"
                    ? "Nothing awaiting verification"
                    : "No refunds here yet"}
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  Offline cancellation and amendment refund payouts appear in
                  this tab.
                </p>
              </div>
            </div>
          ) : queue === "qr" ? (
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-100 text-xs uppercase text-slate-600">
                  <tr>
                    <th className="w-12 px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label="Select all payments awaiting review"
                        checked={allSelected}
                        disabled={eligibleIds.length === 0}
                        onChange={toggleAll}
                        className="h-4 w-4 rounded border-slate-300 accent-[#0D1282] disabled:opacity-40"
                      />
                    </th>
                    <th className="px-4 py-3 font-semibold">Submitted</th>
                    <th className="px-4 py-3 font-semibold">Payment type</th>
                    <th className="px-4 py-3 font-semibold">Shipment</th>
                    <th className="px-4 py-3 font-semibold">UTR</th>
                    <th className="px-4 py-3 font-semibold">Amount</th>
                    <th className="px-4 py-3 text-right font-semibold">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {payments.map((payment) => (
                    <tr
                      key={payment.id}
                      className={`align-top ${selectedIds.includes(payment.id) ? "bg-[#0D1282]/5" : "hover:bg-slate-50"}`}
                    >
                      <td className="px-4 py-4">
                        <input
                          type="checkbox"
                          aria-label={`Select payment ${payment.utr}`}
                          checked={selectedIds.includes(payment.id)}
                          disabled={payment.status !== "SUBMITTED"}
                          onChange={() => togglePayment(payment.id)}
                          className="h-4 w-4 rounded border-slate-300 accent-[#0D1282] disabled:opacity-40"
                        />
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-xs text-slate-600">
                        <p className="font-semibold text-slate-800">
                          {formatDashboardDateTime(payment.submittedAt)}
                        </p>
                        <p className="mt-1 capitalize">
                          {payment.audience.toLowerCase()} - attempt{" "}
                          {payment.attemptNumber}
                        </p>
                      </td>
                      <td className="px-4 py-4">
                        {payment.paymentPurpose === "SHIPMENT_AMENDMENT" ? (
                          <div className="space-y-1.5">
                            {/* The pill's horizontal padding would otherwise
                              indent its text from the "Review amendment" link
                              and the Payment type heading. Bleeding the pill
                              left by its padding aligns all three text edges. */}
                            <span
                              className={`${chipClass} -ml-2.5 border-amber-200 bg-amber-50 text-amber-800`}
                            >
                              Amendment payment
                            </span>
                            {payment.amendmentId ? (
                              <Link
                                href={`/dashboard/amendments#amendment-${payment.amendmentId}`}
                                className="block text-xs font-semibold text-[#0D1282] hover:underline"
                              >
                                Review amendment
                              </Link>
                            ) : null}
                          </div>
                        ) : (
                          <span
                            className={`${chipClass} -ml-2.5 border-slate-200 bg-slate-50 text-slate-700`}
                          >
                            Shipment booking
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <Link
                          href={`/dashboard/shipments/${payment.shipmentDraftId}`}
                          className="font-semibold text-[#0D1282] hover:underline"
                        >
                          {payment.trackingNumber ||
                            payment.publicReference ||
                            "Shipment"}
                        </Link>
                        <p className="mt-1 text-xs text-slate-500">
                          {payment.consigneeName ||
                            payment.customerName ||
                            payment.customerEmail ||
                            "Consignee not recorded"}
                        </p>
                      </td>
                      <td className="px-4 py-4 font-mono text-xs font-semibold text-slate-800">
                        {payment.utr}
                      </td>
                      <td className="px-4 py-4">
                        <p className="font-semibold text-slate-900">
                          {formatPaymentMoney(
                            payment.amountMinor,
                            payment.currency,
                          )}
                        </p>
                        {payment.amountPaidMinor !== payment.amountMinor ? (
                          <p className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                            <FiAlertCircle className="h-3.5 w-3.5" /> Paid{" "}
                            {formatPaymentMoney(
                              payment.amountPaidMinor,
                              payment.currency,
                            )}
                          </p>
                        ) : (
                          <p className="mt-1 text-xs font-medium text-emerald-700">
                            Amount matches
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-4 text-right">
                        {payment.status === "SUBMITTED" ? (
                          <div className="inline-flex gap-2">
                            <button
                              type="button"
                              onClick={() => openReview([payment.id], "REJECT")}
                              className={rejectButtonClass}
                            >
                              <FiX className="h-3.5 w-3.5" /> Reject
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openReview([payment.id], "APPROVE")
                              }
                              className={verifyButtonClass}
                            >
                              <FiCheck className="h-3.5 w-3.5" /> Verify
                            </button>
                          </div>
                        ) : (
                          <span
                            className={`${chipClass} ${payment.status === "APPROVED" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}`}
                          >
                            {payment.status}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-100 text-xs uppercase text-slate-600">
                  <tr>
                    <th className="w-12 px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label="Select all refunds awaiting verification"
                        checked={allRefundsSelected}
                        disabled={eligibleRefundIds.length === 0}
                        onChange={toggleAllRefunds}
                        className="h-4 w-4 rounded border-slate-300 accent-[#0D1282] disabled:opacity-40"
                      />
                    </th>
                    <th className="px-4 py-3 font-semibold">Refund</th>
                    <th className="px-4 py-3 font-semibold">
                      Business account
                    </th>
                    <th className="px-4 py-3 font-semibold">
                      Amount and method
                    </th>
                    <th className="px-4 py-3 font-semibold">Recorded</th>
                    <th className="px-4 py-3 text-right font-semibold">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {refunds.map((payout) => (
                    <tr
                      key={payout.id}
                      className={`align-top ${selectedRefundIds.includes(payout.id) ? "bg-[#0D1282]/5" : "hover:bg-slate-50"}`}
                    >
                      <td className="px-4 py-4">
                        <input
                          type="checkbox"
                          aria-label={`Select refund for ${payout.shipmentNumber || payout.shipmentDraftId}`}
                          checked={selectedRefundIds.includes(payout.id)}
                          disabled={payout.status !== "PENDING_VERIFICATION"}
                          onChange={() => toggleRefund(payout.id)}
                          className="h-4 w-4 rounded border-slate-300 accent-[#0D1282] disabled:opacity-40"
                        />
                      </td>
                      <td className="px-4 py-4">
                        <p className="font-semibold text-slate-900">
                          {payout.purpose === "AMENDMENT"
                            ? "Amendment refund"
                            : "Cancellation refund"}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Link
                            href={`/dashboard/shipments/${payout.shipmentDraftId}`}
                            className="text-xs font-semibold text-[#0D1282] hover:underline"
                          >
                            {payout.shipmentNumber || "number pending"}
                          </Link>
                          {payout.purpose === "AMENDMENT" &&
                          payout.amendmentId ? (
                            <Link
                              href={`/dashboard/amendments#amendment-${payout.amendmentId}`}
                              className="text-xs font-semibold text-[#0D1282] hover:underline"
                            >
                              Review amendment
                            </Link>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-4 font-medium text-slate-800">
                        {payout.businessAccountName || "—"}
                      </td>
                      <td className="px-4 py-4">
                        <p className="font-semibold text-slate-900">
                          {formatPaymentMoney(
                            payout.amountMinor,
                            payout.currency,
                          )}
                        </p>
                        <p className="mt-1 text-xs text-slate-600">
                          {payout.method}
                          {payout.reference ? ` - ${payout.reference}` : ""}
                        </p>
                        {payout.note ? (
                          <p className="mt-1 text-xs text-slate-500">
                            {payout.note}
                          </p>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-xs text-slate-600">
                        {formatDashboardDateTime(payout.recordedAt)}
                      </td>
                      <td className="px-4 py-4 text-right">
                        {payout.status === "PENDING_VERIFICATION" ? (
                          <div className="inline-flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setRefundReason("");
                                setRefundTarget({
                                  ids: [payout.id],
                                  decision: "REJECT",
                                });
                              }}
                              className={rejectButtonClass}
                            >
                              <FiX className="h-3.5 w-3.5" /> Reject
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRefundReason("");
                                setRefundTarget({
                                  ids: [payout.id],
                                  decision: "APPROVE",
                                });
                              }}
                              className={verifyButtonClass}
                            >
                              <FiCheck className="h-3.5 w-3.5" /> Verify
                            </button>
                          </div>
                        ) : (
                          <span
                            className={`${chipClass} ${payout.status === "VERIFIED" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}`}
                          >
                            {payout.status}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {!loading && queue === "qr" && payments.length > 0 ? (
        <Pagination
          page={qrPage}
          totalPages={Math.max(1, Math.ceil((counts?.[tab] ?? payments.length) / PAGE_SIZE))}
          total={counts?.[tab] ?? payments.length}
          onPageChange={setQrPage}
        />
      ) : null}
      {!loading && queue === "refunds" && refunds.length > 0 ? (
        <Pagination
          page={refundPage}
          totalPages={Math.max(
            1,
            Math.ceil((refundCounts?.[refundTab] ?? refunds.length) / PAGE_SIZE),
          )}
          total={refundCounts?.[refundTab] ?? refunds.length}
          onPageChange={setRefundPage}
        />
      ) : null}

      {reviewTarget ? (
        <div
          className="fixed inset-0 z-[90] grid place-items-center bg-slate-950/55 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 p-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#0D1282]">
                  {reviewTarget.decision === "APPROVE"
                    ? "Verify payments"
                    : "Reject payments"}
                </p>
                <h2 className="mt-1 text-lg font-bold text-slate-950">
                  {reviewTarget.ids.length === 1
                    ? targetPayments[0]?.trackingNumber ||
                      targetPayments[0]?.utr ||
                      "Payment"
                    : `Review ${reviewTarget.ids.length} payments`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
                className={modalCloseClass}
                aria-label="Close"
              >
                <FiX className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-5">
              <div className={summaryBoxClass}>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Payments</span>
                  <strong>{targetPayments.length}</strong>
                </div>
                <div className="mt-2 flex justify-between gap-3">
                  <span className="text-slate-500">Total expected</span>
                  <strong>
                    {formatPaymentMoney(
                      targetAmountMinor,
                      targetPayments[0]?.currency || "INR",
                    )}
                  </strong>
                </div>
                {reviewTarget.decision === "APPROVE" ? (
                  <div className="mt-2 flex justify-between gap-3">
                    <span className="text-slate-500">Amount mismatches</span>
                    <strong
                      className={
                        mismatchCount ? "text-amber-700" : "text-emerald-700"
                      }
                    >
                      {mismatchCount}
                    </strong>
                  </div>
                ) : null}
              </div>
              {targetPayments.length > 1 ? (
                <div className="mt-3 max-h-36 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                  {targetPayments.map((payment) => (
                    <div
                      key={payment.id}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-800">
                          {payment.trackingNumber ||
                            payment.publicReference ||
                            "Shipment"}
                        </p>
                        <p className="truncate text-slate-500">
                          {payment.consigneeName ||
                            payment.customerName ||
                            "Consignee not recorded"}{" "}
                          - <span className="font-mono">{payment.utr}</span>
                        </p>
                      </div>
                      <strong className="shrink-0 text-slate-900">
                        {formatPaymentMoney(
                          payment.amountPaidMinor,
                          payment.currency,
                        )}
                      </strong>
                    </div>
                  ))}
                </div>
              ) : targetPayments[0] ? (
                <div className={`mt-3 ${summaryBoxClass}`}>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Expected</span>
                    <strong>
                      {formatPaymentMoney(
                        targetPayments[0].amountMinor,
                        targetPayments[0].currency,
                      )}
                    </strong>
                  </div>
                  <div className="mt-2 flex justify-between gap-3">
                    <span className="text-slate-500">Customer says paid</span>
                    <strong
                      className={
                        targetPayments[0].amountPaidMinor ===
                        targetPayments[0].amountMinor
                          ? "text-emerald-700"
                          : "text-amber-700"
                      }
                    >
                      {formatPaymentMoney(
                        targetPayments[0].amountPaidMinor,
                        targetPayments[0].currency,
                      )}
                    </strong>
                  </div>
                  <div className="mt-2 flex justify-between gap-3">
                    <span className="text-slate-500">UTR</span>
                    <strong className="font-mono text-xs">
                      {targetPayments[0].utr}
                    </strong>
                  </div>
                </div>
              ) : null}
              {reviewTarget.decision === "APPROVE" && mismatchCount > 0 ? (
                <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold leading-5 text-amber-950">
                  {mismatchCount} payment{mismatchCount === 1 ? "" : "s"} do not
                  match the expected amount. Those will be left awaiting review;
                  reject them and ask the customer to pay the balance.
                </p>
              ) : null}
              {reviewTarget.decision === "REJECT" ? (
                <label className="mt-4 block">
                  <span className="mb-1 block text-xs font-bold text-slate-700">
                    Reason shown to the customer
                  </span>
                  <textarea
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    rows={3}
                    maxLength={500}
                    className={`${fieldClass} p-3`}
                    placeholder="Example: UTR not found in the branch account, or amount short by INR 250."
                  />
                </label>
              ) : null}
              <label className="mt-4 block">
                <span className="mb-1 block text-xs font-bold text-slate-700">
                  Internal note{" "}
                  <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <input
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  maxLength={1000}
                  className={`${fieldClass} h-10 px-3`}
                  placeholder="Bank statement reference, caller name, etc."
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 p-5">
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
                className={modalCancelClass}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submitReview()}
                disabled={busy}
                className={`h-10 rounded-xl px-4 text-sm font-bold text-white transition disabled:opacity-50 ${reviewTarget.decision === "APPROVE" ? "bg-emerald-700 hover:bg-emerald-800" : "bg-rose-700 hover:bg-rose-800"}`}
              >
                {busy
                  ? "Saving..."
                  : reviewTarget.ids.length > 1
                    ? reviewTarget.decision === "APPROVE"
                      ? "Verify all"
                      : "Reject all"
                    : reviewTarget.decision === "APPROVE"
                      ? "Mark fully paid"
                      : "Reject payment"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {refundTarget ? (
        <div
          className="fixed inset-0 z-[90] grid place-items-center bg-slate-950/55 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 p-5">
              <h2 className="text-lg font-bold text-slate-950">
                {refundTarget.decision === "APPROVE"
                  ? "Verify refund payouts"
                  : "Reject refund payouts"}
              </h2>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className={modalCloseClass}
                aria-label="Close"
              >
                <FiX className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-5">
              <div className={summaryBoxClass}>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Refunds</span>
                  <strong>{targetRefunds.length}</strong>
                </div>
                <div className="mt-2 flex justify-between gap-3">
                  <span className="text-slate-500">Total amount</span>
                  <strong>
                    {formatPaymentMoney(
                      targetRefundAmountMinor,
                      targetRefunds[0]?.currency || "INR",
                    )}
                  </strong>
                </div>
              </div>
              {targetRefunds.length === 1 ? (
                <p className="mt-3 text-sm text-slate-600">
                  {targetRefunds[0].purpose === "AMENDMENT"
                    ? "Amendment refund"
                    : "Cancellation refund"}{" "}
                  via {targetRefunds[0].method}.
                </p>
              ) : null}
              {refundTarget.decision === "REJECT" ? (
                <label className="mt-4 block">
                  <span className="mb-1 block text-xs font-bold text-slate-700">
                    Rejection reason
                  </span>
                  <textarea
                    value={refundReason}
                    onChange={(event) => setRefundReason(event.target.value)}
                    rows={3}
                    className={`${fieldClass} p-3`}
                  />
                </label>
              ) : (
                <p className="mt-3 text-sm text-slate-600">
                  This confirms the payout was made. The linked cancellation or
                  amendment workflow will resume immediately.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 p-5">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className={modalCancelClass}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void submitRefundReview()}
                disabled={busy}
                className={`h-10 rounded-xl px-4 text-sm font-bold text-white transition disabled:opacity-50 ${refundTarget.decision === "APPROVE" ? "bg-emerald-700 hover:bg-emerald-800" : "bg-rose-700 hover:bg-rose-800"}`}
              >
                {busy
                  ? "Saving..."
                  : refundTarget.decision === "APPROVE"
                    ? "Verify"
                    : "Reject"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
