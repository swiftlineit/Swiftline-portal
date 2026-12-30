"use client";

import PageLoadingRegion from "@/components/PageLoadingRegion";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { DashboardLoading } from "@/components/DashboardShell";
import QuoteDetail from "@/components/quotes/QuoteDetail";
import { getShipmentQuote, type ShipmentQuote } from "@/lib/shipmentQuotes";
import { OPERATIONS_AREA } from "@/lib/roles";
import { useAdminUser } from "@/lib/useAdminUser";

export default function AdminQuoteDetailPage() {
  const { user, loading } = useAdminUser(OPERATIONS_AREA);
  const params = useParams<{ quoteId: string }>();
  const [quote, setQuote] = useState<ShipmentQuote | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!user || !params.quoteId) return;
    getShipmentQuote("admin", params.quoteId)
      .then((result) => setQuote(result.quote))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Unable to load this quote."));
  }, [params.quoteId, user]);
  if (loading || !user) return <DashboardLoading />;
  return (
      <div className="mx-auto max-w-7xl">
        <Link href="/dashboard/quote-requests" className="mb-4 inline-block text-sm font-semibold text-blue-900 hover:underline">Back to quote requests</Link>
        {error ? <div className="border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">{error}</div> : null}
        {quote ? <QuoteDetail quote={quote} audience="admin" /> : !error ? <PageLoadingRegion className="text-sm font-semibold text-slate-500">Loading quote...</PageLoadingRegion> : null}
      </div>
  );
}
