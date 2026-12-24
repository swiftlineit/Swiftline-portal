"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FiChevronDown, FiChevronLeft, FiChevronRight, FiGrid, FiX } from "react-icons/fi";
import { useOperatorWorkspaceSession } from "@/components/operators/OperatorWorkspaceAvailabilityBoundary";
import {
  navigationFor,
  navigationLinkIsActive,
  quickActionsFor
} from "@/components/operators/OperatorWorkspaceNavigation";
import { loadOperatorCompanyLogo, OPERATOR_BRANDING_UPDATED_EVENT, type OperatorBrandingUpdate } from "@/lib/operatorSettings";
import { getOperatorSession, type OperatorSession } from "@/lib/operatorDirectory";
import { useDialog } from "@/lib/useDialog";

export default function OperatorWorkspaceSidebar({
  operatorSlug,
  mobileOpen = false,
  onMobileClose
}: {
  operatorSlug: string;
  mobileOpen?: boolean;
  onMobileClose?: () => void;
}) {
  const pathname = usePathname();
  const workspaceSession = useOperatorWorkspaceSession();
  const [fetchedSession, setFetchedSession] = useState<{ slug: string; session: OperatorSession | null } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [logoUrl, setLogoUrl] = useState("");
  const [logoVersion, setLogoVersion] = useState(0);
  const drawerRef = useDialog<HTMLElement>(mobileOpen, () => onMobileClose?.());

  useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [mobileOpen]);

  useEffect(() => {
    if (workspaceSession) return;
    let active = true;
    const controller = new AbortController();
    getOperatorSession(operatorSlug, controller.signal).then((result) => {
      if (active) setFetchedSession({ slug: operatorSlug, session: result });
    }).catch(() => {
      if (active) setFetchedSession({ slug: operatorSlug, session: null });
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [operatorSlug, workspaceSession]);

  useEffect(() => {
    function refreshBranding(event: Event) {
      if ((event as CustomEvent<OperatorBrandingUpdate>).detail?.operatorSlug === operatorSlug) {
        setLogoVersion((version) => version + 1);
      }
    }
    window.addEventListener(OPERATOR_BRANDING_UPDATED_EVENT, refreshBranding);
    return () => window.removeEventListener(OPERATOR_BRANDING_UPDATED_EVENT, refreshBranding);
  }, [operatorSlug]);

  useEffect(() => {
    let active = true;
    let objectUrl = "";
    loadOperatorCompanyLogo(operatorSlug).then((url) => {
      if (!active) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      objectUrl = url ?? "";
      setLogoUrl(url ?? "");
    }).catch(() => {
      if (active) setLogoUrl("");
    });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [operatorSlug, logoVersion]);

  useEffect(() => {
    if (!onMobileClose) return;
    const desktop = window.matchMedia("(min-width: 64rem)");
    const closeIfDesktop = () => {
      if (desktop.matches) onMobileClose();
    };
    desktop.addEventListener("change", closeIfDesktop);
    return () => desktop.removeEventListener("change", closeIfDesktop);
  }, [onMobileClose]);

  const session = workspaceSession ?? (fetchedSession?.slug === operatorSlug ? fetchedSession.session : null);
  const isDrawer = typeof onMobileClose === "function";
  const expanded = isDrawer && mobileOpen ? true : sidebarOpen;
  const groups = session ? navigationFor(session, operatorSlug) : [];
  const quickActions = session ? quickActionsFor(session, operatorSlug) : [];
  const base = `/portal/${encodeURIComponent(operatorSlug)}`;

  const rowBase = "group relative flex h-11 w-full items-center rounded-lg text-sm font-medium transition-colors duration-200";
  const rowLayout = expanded ? "justify-start gap-3 px-3" : "justify-center px-0";

  const asideClass = isDrawer
    ? [
        "flex min-h-0 flex-col overflow-hidden border-r border-white/10 bg-[#12185A]",
        "fixed inset-y-0 left-0 z-50 w-72 transition-transform duration-300",
        mobileOpen ? "translate-x-0 visible" : "-translate-x-full invisible",
        "lg:static lg:z-auto lg:h-full lg:shrink-0 lg:visible lg:translate-x-0 lg:transition-all",
        sidebarOpen ? "lg:w-60" : "lg:w-20"
      ].join(" ")
    : `flex h-full min-h-0 w-20 shrink-0 flex-col overflow-hidden border-r border-white/10 bg-[#12185A] transition-all duration-300 ${sidebarOpen ? "w-60" : "w-20"}`;

  return (
    <>
      {isDrawer ? (
        <div
          aria-hidden="true"
          onClick={onMobileClose}
          className={`fixed inset-0 z-40 bg-slate-950/50 transition-opacity duration-300 lg:hidden ${
            mobileOpen ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        />
      ) : null}

      <aside
        ref={drawerRef}
        id="operator-workspace-sidebar"
        data-portal-theme-sidebar
        role={mobileOpen ? "dialog" : undefined}
        aria-modal={mobileOpen ? true : undefined}
        aria-label="Operator workspace sidebar"
        tabIndex={-1}
        className={asideClass}
      >
        <div className={`flex h-20 shrink-0 items-center border-b border-white/10 px-3 ${expanded ? "justify-between gap-3" : "justify-center"}`}>
          {expanded ? (
            <Link href={base} aria-label="Workspace home" className="flex min-w-0 items-center gap-3" onClick={() => { if (isDrawer) onMobileClose?.(); }}>
              {logoUrl ? (
                <Image src={logoUrl} alt="" width={48} height={48} unoptimized className="h-11 w-11 shrink-0 rounded-xl bg-white object-contain p-1" />
              ) : (
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F0DE36] text-sm font-bold text-[#0D1282]">
                  OP
                </span>
              )}
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-white">Operator portal</span>
                <span className="mt-1 block truncate text-[10px] text-[#AEB4E8]">Workspace navigation</span>
              </span>
            </Link>
          ) : null}

          {isDrawer ? (
            <button
              type="button"
              onClick={onMobileClose}
              aria-label="Close menu"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/15 bg-white/[0.04] text-lg font-semibold text-white transition-colors duration-200 hover:border-white/25 hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-white/25 lg:hidden"
            >
              <FiX aria-hidden="true" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => setSidebarOpen((current) => !current)}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Open sidebar"}
            className={`h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/15 bg-white/[0.04] text-lg font-semibold text-white transition-colors duration-200 hover:border-white/25 hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-white/25 ${isDrawer ? "hidden lg:flex" : "flex"}`}
          >
            {sidebarOpen ? <FiChevronLeft aria-hidden="true" /> : <FiChevronRight aria-hidden="true" />}
          </button>
        </div>

        <nav
          aria-label="Operator workspace navigation"
          className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-3 py-5 scrollbar-none [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
        >
          {groups.map((group, groupIndex) => {
            const holdsCurrentPage = group.links.some((link) => navigationLinkIsActive(pathname, link));
            const isOpen = expanded ? (openGroups[group.label] ?? true) : false;
            return (
              <div key={group.label} className="pb-2">
                {expanded ? (
                  <button
                    type="button"
                    onClick={() => setOpenGroups((current) => ({ ...current, [group.label]: !isOpen }))}
                    aria-expanded={isOpen}
                    aria-controls={`operator-navigation-group-${groupIndex}`}
                    className={`flex h-9 w-full items-center justify-between rounded-lg px-3 text-[11px] font-semibold uppercase tracking-[0.14em] transition-colors ${
                      holdsCurrentPage ? "text-white" : "text-[#AEB4E8] hover:bg-white/[0.06] hover:text-white"
                    }`}
                  >
                    <span>{group.label}</span>
                    <FiChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`} />
                  </button>
                ) : null}

                <div id={`operator-navigation-group-${groupIndex}`} hidden={expanded && !isOpen} className="mt-1 space-y-0.5">
                  {group.links.map((link) => {
                    const Icon = link.icon;
                    const active = navigationLinkIsActive(pathname, link);
                    return (
                      <Link
                        key={link.path}
                        href={link.path}
                        aria-label={link.label === "Shipments" ? "All shipments" : expanded ? undefined : link.label}
                        aria-current={active ? "page" : undefined}
                        title={expanded ? undefined : link.label}
                        onClick={() => { if (isDrawer) onMobileClose?.(); }}
                        className={`${rowBase} ${rowLayout} ${
                          active
                            ? "bg-white/12 font-semibold text-white ring-1 ring-inset ring-white/10"
                            : "text-[#CDD1F2] hover:bg-white/[0.07] hover:text-white"
                        }`}
                      >
                        <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${active ? "text-white" : "text-[#AEB4E8] group-hover:text-white"}`} />
                        {expanded ? <span className="min-w-0 flex-1 truncate">{link.label}</span> : null}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {quickActions.length ? (
            <div className="mt-3 border-t border-white/10 pt-4">
              {expanded ? <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#8F96CC]">Quick actions</p> : null}
              <div className="mt-2 space-y-1.5">
                {quickActions.map((action) => {
                  const Icon = action.icon;
                  return (
                    <Link
                      key={action.path}
                      href={action.path}
                      aria-label={expanded ? undefined : action.label}
                      title={expanded ? undefined : action.label}
                      onClick={() => { if (isDrawer) onMobileClose?.(); }}
                      className={`${rowBase} ${rowLayout} ${
                        action.primary
                          ? "bg-[#F0DE36] text-[#0D1282] shadow-sm hover:bg-[#e5d331]"
                          : "border border-white/15 text-[#CDD1F2] hover:bg-white/[0.07] hover:text-white"
                      }`}
                    >
                      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                      {expanded ? <span className="min-w-0 flex-1 truncate text-sm font-semibold">{action.label}</span> : null}
                    </Link>
                  );
                })}
              </div>
            </div>
          ) : null}
        </nav>

        <div className="hidden shrink-0 border-t border-white/10 p-3 lg:block">
          <div className={`flex items-center gap-2.5 ${expanded ? "justify-start" : "justify-center"}`}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#AEB4E8]">
              <FiGrid aria-hidden="true" className="h-4 w-4" />
            </span>
            {expanded ? (
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[#CDD1F2]">Swiftline operator workspace</p>
                <p className="mt-0.5 truncate text-[10px] text-[#8F96CC]">{operatorSlug}</p>
              </div>
            ) : null}
          </div>
        </div>
      </aside>
    </>
  );
}
