import QrPaymentVerificationClient from "./QrPaymentVerificationClient";

type SearchParams = {
  queue?: string | string[];
};

export default async function QrPaymentVerificationPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  return (
    <QrPaymentVerificationClient
      key={typeof params.queue === "string" ? params.queue : "qr"}
      initialQueue={
        params.queue === "wallet"
          ? "wallet"
          : params.queue === "refunds"
            ? "refunds"
            : params.queue === "recoveries"
              ? "recoveries"
              : "qr"
      }
    />
  );
}
