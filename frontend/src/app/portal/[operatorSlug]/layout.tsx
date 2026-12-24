import type { ReactNode } from "react";
import OperatorSupportBoundary from "@/components/operators/OperatorSupportBoundary";
import OperatorWorkspaceAvailabilityBoundary from "@/components/operators/OperatorWorkspaceAvailabilityBoundary";
import OperatorWorkspaceShell from "@/components/operators/OperatorWorkspaceShell";
import "./operator-workspace.css";

export default async function OperatorPortalLayout({
  children,
  params
}: {
  children: ReactNode;
  params: Promise<{ operatorSlug: string }>;
}) {
  const { operatorSlug } = await params;
  return (
    <OperatorWorkspaceAvailabilityBoundary operatorSlug={operatorSlug}>
      <OperatorWorkspaceShell operatorSlug={operatorSlug}>
        <OperatorSupportBoundary operatorSlug={operatorSlug}>
          {children}
        </OperatorSupportBoundary>
      </OperatorWorkspaceShell>
    </OperatorWorkspaceAvailabilityBoundary>
  );
}
