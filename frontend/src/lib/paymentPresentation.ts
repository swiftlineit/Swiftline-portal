export function formatPaymentMoney(minor: number, currency = "INR") {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 2 }).format(minor / 100);
}

/** External refunds are payouts, not deductions from the customer's wallet. */
export function paymentLedgerAmountPrefix(transactionType: string, direction: "CREDIT" | "DEBIT" | "NONE") {
  if (["MANUAL_SHIPMENT_REFUND", "RAZORPAY_REFUND", "CASH_REFUND", "CASH_REFUND_RECORDED"].includes(transactionType)) return "";
  return direction === "CREDIT" ? "+" : direction === "DEBIT" ? "−" : "";
}

export function paymentActivityLabel(value: string) {
  const onlinePaymentActivityLabels: Record<string, string> = {
    TOP_UP_SUCCESS: "Wallet funds added",
    SHIPMENT_PAYMENT_RESERVED: "Funds held for booking",
    SHIPMENT_PAYMENT_COMPLETED: "Wallet booking payment",
    SHIPMENT_PAYMENT_RELEASED: "Booking hold released",
    AMENDMENT_PAYMENT_RESERVED: "Funds held for amendment",
    AMENDMENT_PAYMENT_COMPLETED: "Wallet amendment payment",
    AMENDMENT_PAYMENT_RELEASED: "Amendment hold released",
    AMENDMENT_ADJUSTMENT_CREDITED: "Amendment refund to wallet",
    SHIPMENT_CANCELLATION_REFUND: "Cancellation refund to wallet",
    RAZORPAY_BOOKING_PAYMENT: "Online booking payment",
    RAZORPAY_AMENDMENT_PAYMENT: "Online amendment payment",
    RAZORPAY_REFUND: "Payment refund",
    STATIC_QR_PAYMENT: "Static QR payment",
    CASH_RECEIPT_RECORDED: "Cash receipt recorded",
    SHIPMENT_CASH_RECEIPT: "Cash receipt recorded",
    CASH_REFUND: "Cash refund recorded",
    CASH_REFUND_RECORDED: "Cash refund recorded",
    HISTORICAL_SHIPMENT_PAYMENT: "Previous shipment payment",
    HISTORICAL_LABEL_CHARGE_COMPLETED: "Previous booking payment",
    HISTORICAL_SHIPMENT_PAYMENT_COMPLETED: "Previous booking payment",
    HISTORICAL_AMENDMENT_PAYMENT_COMPLETED: "Previous amendment payment",
    HISTORICAL_LABEL_CHARGE_REVERSED: "Previous booking refund",
    HISTORICAL_AMENDMENT_ADJUSTMENT_CREDITED: "Previous amendment refund",
    HISTORICAL_SHIPMENT_CANCELLATION_REFUND: "Previous cancellation refund",
    MANUAL_SHIPMENT_REFUND: "Shipment refund paid",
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
    BUSINESS_WALLET: "Business wallet",
    HISTORICAL_WALLET: "Previous wallet",
    UPI: "UPI transfer",
    BANK_TRANSFER: "Bank transfer",
    BUSINESS_ACCOUNT: "Business account"
  };
  return sourceLabels[normalized] ?? value;
}
