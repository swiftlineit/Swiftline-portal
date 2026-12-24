"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import OperatorPortalHeader from "@/components/operators/OperatorPortalHeader";
import OperatorWorkspaceSidebar from "@/components/operators/OperatorWorkspaceSidebar";

export default function OperatorWorkspaceShell({
  operatorSlug,
  children
}: {
  operatorSlug: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const contentRef = useRef<HTMLDivElement>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [pathname]);

  return (
    <div className="operator-workspace portal-theme-shell fixed inset-0 flex h-dvh max-h-dvh flex-col overflow-hidden overscroll-none bg-[#EEEDED]/60">
      <a href="#operator-workspace-content" className="sr-only z-[60] rounded-lg bg-white px-4 py-3 font-semibold text-[#0D1282] focus:not-sr-only focus:absolute focus:left-3 focus:top-3">
        Skip to workspace content
      </a>
      <div data-portal-theme-accent className="h-1 shrink-0 bg-[#0D1282]" />
      <div className="flex min-h-0 flex-1">
        <OperatorWorkspaceSidebar
          operatorSlug={operatorSlug}
          mobileOpen={mobileNavOpen}
          onMobileClose={closeMobileNav}
        />
        <div inert={mobileNavOpen} className="operator-workspace-main flex min-w-0 flex-1 flex-col overflow-hidden">
          <OperatorPortalHeader operatorSlug={operatorSlug} mobileNavOpen={mobileNavOpen} onOpenMenu={() => setMobileNavOpen(true)} />
          <div
            id="operator-workspace-content"
            tabIndex={-1}
            ref={contentRef}
            data-operator-workspace-scroll
            data-portal-theme-scope
            className="operator-workspace-content min-h-0 flex-1 overflow-y-auto overscroll-contain py-5 [overflow-anchor:none] scrollbar-none [-ms-overflow-style:none] sm:py-6 [&::-webkit-scrollbar]:hidden"
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
