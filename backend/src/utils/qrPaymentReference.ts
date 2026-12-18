/** Bank-reference identity shared by shipment payments, wallet claims and cutover audits. */
export function normalizeQrPaymentReference(value: string) {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}
