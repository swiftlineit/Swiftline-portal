import { redirect } from "next/navigation";

// Preserve bookmarked raise/resume links while the form lives on the help desk.
export default async function NewSupportTicketPage({ searchParams }: {
  searchParams: Promise<{ draftId?: string | string[] }>;
}) {
  const { draftId } = await searchParams;
  const id = Array.isArray(draftId) ? draftId[0] : draftId;
  const params = new URLSearchParams({ raise: "1" });
  if (id) params.set("draftId", id);
  redirect(`/client/tickets?${params.toString()}`);
}
