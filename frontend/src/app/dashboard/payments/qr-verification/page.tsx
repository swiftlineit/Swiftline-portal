import QrPaymentVerificationClient from "./QrPaymentVerificationClient";

type SearchParams = {
  queue?: string | string[];
};

export default async function QrPaymentVerificationPage({
  searchParams
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  return (
    <QrPaymentVerificationClient
      initialQueue={params.queue === "refunds" ? "refunds" : "qr"}
    />
  );
}
