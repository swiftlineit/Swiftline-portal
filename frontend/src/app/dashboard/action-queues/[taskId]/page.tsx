import DashboardActionQueue from "@/components/dashboard/DashboardActionQueue";

export default async function Page({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  return <DashboardActionQueue key={taskId} taskId={taskId} />;
}
