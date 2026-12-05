export function formatPaymentMoney(minor: number, currency = "INR") {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 2 }).format(minor / 100);
}

export function paymentActivityLabel(value: string) {
  const onlinePaymentActivityLabels: Record<string, string> = {
    RAZORPAY_BOOKING_PAYMENT: "Online booking payment",
    RAZORPAY_AMENDMENT_PAYMENT: "Online amendment payment",
    RAZORPAY_REFUND: "Payment refund",
    STATIC_QR_PAYMENT: "Static QR payment",
    CASH_RECEIPT_RECORDED: "Cash receipt recorded",
    SHIPMENT_CASH_RECEIPT: "Cash receipt recorded",
    CASH_REFUND: "Cash refund recorded",
    CASH_REFUND_RECORDED: "Cash refund recorded",
  };
  const normalized = value.toUpperCase();
  if (onlinePaymentActivityLabels[normalized]) return onlinePaymentActivityLabels[normalized];
  return value.toLowerCase().replaceAll("_", " ");
}

export function paymentVerificationBadge(status: string | null | undefined) {
  if (status === "PENDING_VERIFICATION") return { label: "Payment Verification Pending", tone: "warning" as const };
  if (status === "PAID") return { label: "Payment Verified", tone: "success" as const };
  return null;
}

export function paymentSourceLabel(value: string) {
  const normalized = value.toUpperCase();
  const sourceLabels: Record<string, string> = {
    RAZORPAY: "Online payment",
    DIRECT_RAZORPAY: "Online payment",
    PUBLIC_RAZORPAY: "Online payment",
    STATIC_QR: "Static UPI QR",
    CASH_RECEIPT: "Cash receipt",
    CASH: "Cash",
    BUSINESS_ACCOUNT: "Business account"
  };
  return sourceLabels[normalized] ?? value;
}
