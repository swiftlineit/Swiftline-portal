import OperatorPaymentsPage from "@/components/operators/OperatorPaymentsPage";

export default async function OperatorPaymentsRoute({ params }: { params: Promise<{ operatorSlug: string }> }) {
  const { operatorSlug } = await params;
  return <OperatorPaymentsPage key={operatorSlug} operatorSlug={operatorSlug} />;
}
