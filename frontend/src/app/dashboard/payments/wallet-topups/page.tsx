import { redirect } from "next/navigation";

/** Preserve existing bookmarks while keeping every verification queue on one page. */
export default function WalletTopUpVerificationPage() {
  redirect("/dashboard/payments/qr-verification?queue=wallet");
}
