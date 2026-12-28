import { redirect } from "next/navigation";

export default async function OperatorCreditRoute({
  params
}: {
  params: Promise<{ operatorSlug: string }>;
}) {
  const { operatorSlug } = await params;
  redirect(`/portal/${encodeURIComponent(operatorSlug)}/payments`);
}
