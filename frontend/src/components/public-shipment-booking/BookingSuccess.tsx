"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "react-toastify";
import { apiUrl } from "@/lib/api";
import {
  startPublicBooking,
  type PublicBooking,
} from "@/lib/publicShipmentBooking";
import { PublicStaticQrPaymentDialog } from "@/components/payments/StaticQrPaymentDialog";

export default function BookingSuccess({
  booking,
  token = "",
}: {
  booking: PublicBooking;
  token?: string;
}) {
  const shipment = booking.shipment;
  const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : "";
  const paymentRejected = booking.paymentVerificationStatus === "REJECTED";
  const [startingNewBooking, setStartingNewBooking] = useState(false);
  const [retryingPayment, setRetryingPayment] = useState(false);

  async function startAnotherBooking() {
    if (startingNewBooking) return;
    setStartingNewBooking(true);
    try {
      // A completed booking deliberately keeps its secure cookie so invoice and
      // label downloads remain available. Replace that cookie with a fresh
      // server-side session before returning to the form.
      await startPublicBooking();
      window.location.replace("/book-shipment-online");
    } catch {
      toast.error("A new booking could not be started. Please try again.");
      setStartingNewBooking(false);
    }
  }

  return (
    <section className="mx-auto max-w-3xl rounded-2xl border border-emerald-200 bg-white p-6 text-center shadow-sm sm:p-10">
      <div
        className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-2xl font-bold text-emerald-700"
        aria-hidden="true"
      >
        ✓
      </div>
      <p className={`mt-5 text-xs font-bold uppercase tracking-[0.16em] ${paymentRejected ? "text-rose-700" : "text-emerald-700"}`}>
        {paymentRejected ? "Payment rejected - action needed" : booking.paymentPendingVerification ? "Shipment booked - payment pending verification" : "Payment received - Shipment booked"}
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
        {paymentRejected ? "We could not verify this payment" : "Your shipment is ready"}
      </h1>
      <p className="mt-3 text-sm leading-6 text-slate-600">
        {paymentRejected
          ? "Your shipment is booked, but the UPI reference could not be matched. Contact Swiftline support with your UTR before the shipment is cancelled."
          : booking.paymentPendingVerification
            ? "We sent the invoice, tracking link and Swiftline parcel labels to your sender email. Operations is verifying your UPI reference; no further payment is needed."
            : "We sent the invoice, payment receipt, tracking link and Swiftline parcel labels to your sender email."}
      </p>
      {paymentRejected ? (
        <div className="mx-auto mt-4 max-w-lg rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-950">
          Payment was <strong>not verified</strong>. {booking.paymentRejectionReason || "The branch could not match this reference to its bank statement."} Submit the correct UTR below, or contact support.
        </div>
      ) : booking.paymentPendingVerification ? (
        <div className="mx-auto mt-4 max-w-lg rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
          Payment is marked <strong>pending verification</strong>. Keep your UTR handy. We will notify you after the branch bank account confirms the transfer.
        </div>
      ) : null}
      <div className="mx-auto mt-6 max-w-md rounded-xl bg-slate-50 p-5 text-center">
        <p className="text-xs font-semibold text-slate-500">
          AWB / tracking number
        </p>
        <p className="mt-1 text-xl font-bold text-slate-950">
          {shipment?.trackingNumber || "Being finalised"}
        </p>
        <p className="mt-3 text-xs text-slate-500">
          Booking reference {booking.reference}
        </p>
      </div>
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <Link
          href={
            shipment?.trackingNumber
              ? `/track/${encodeURIComponent(shipment.trackingNumber)}`
              : "/track"
          }
          className="inline-flex h-11 items-center justify-center rounded-lg bg-[#0D1282] px-4 text-sm font-bold text-white hover:bg-[#080d64]"
        >
          Track shipment
        </Link>
        <a
          href={apiUrl(
            `/api/v1/public/shipment-bookings/status/invoice${tokenQuery}`,
          )}
          className="inline-flex h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 hover:bg-slate-50"
        >
          Download invoice
        </a>
        <Link
          href={`/book-shipment-online/status/labels${tokenQuery}`}
          className="inline-flex h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 hover:bg-slate-50"
        >
          Download Swiftline labels
        </Link>
        {paymentRejected ? (
          <button
            type="button"
            onClick={() => setRetryingPayment(true)}
            className="inline-flex h-11 items-center justify-center rounded-lg border border-[#0D1282] bg-white px-4 text-sm font-bold text-[#0D1282] transition hover:bg-slate-50"
          >
            Submit corrected UTR
          </button>
        ) : (
          <button
            type="button"
            onClick={startAnotherBooking}
            disabled={startingNewBooking}
            className="inline-flex h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
          >
            {startingNewBooking
              ? "Starting new booking�?�"
              : "Back to book shipment"}
          </button>
        )}
      </div>
      {paymentRejected ? (
        <PublicStaticQrPaymentDialog
          open={retryingPayment}
          onClose={() => setRetryingPayment(false)}
          onBooked={() => window.location.reload()}
        />
      ) : null}
      <p className="mt-5 text-xs leading-5 text-slate-500">
        Changes, cancellations and rebooking are handled by Swiftline staff. Do
        not create another payment for the same booking.
      </p>
    </section>
  );
}
