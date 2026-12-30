import DashboardActionQueue from "@/components/dashboard/DashboardActionQueue";

export default async function Page({ params, searchParams }: {
  params: Promise<{ taskId: string }>;
  searchParams: Promise<{ businessAccountId?: string; branchId?: string }>;
}) {
  const [{ taskId }, scope] = await Promise.all([params, searchParams]);
  if (!scope.businessAccountId) return <p className="text-sm text-slate-600">Select a business account from your dashboard to open this queue.</p>;
  return <DashboardActionQueue key={`${taskId}:${scope.businessAccountId}:${scope.branchId || ""}`} taskId={taskId} scope={{ businessAccountId: scope.businessAccountId, branchId: scope.branchId }} />;
}
