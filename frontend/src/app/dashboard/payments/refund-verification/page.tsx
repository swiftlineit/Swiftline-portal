import { redirect } from "next/navigation";

export default function RefundVerificationRedirect() {
  redirect("/dashboard/payments/qr-verification?queue=refunds");
}
