"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FiChevronDown, FiGrid, FiLogOut, FiMenu, FiSettings, FiUser } from "react-icons/fi";
import { logout } from "@/lib/auth";
import { getOperatorProfile, getProfile, loadProfileImageUrl, profileHref, type ProfileUser } from "@/lib/profile";
import { getOperatorSession, type OperatorSession } from "@/lib/operatorDirectory";
import { useOperatorWorkspaceSession } from "@/components/operators/OperatorWorkspaceAvailabilityBoundary";
import NotificationBell from "@/components/NotificationBell";
import PortalThemeToggle from "@/components/PortalThemeToggle";
import OperatorWorkspaceSearch from "@/components/operators/OperatorWorkspaceSearch";
import OperatorHeaderWallet from "@/components/operators/OperatorHeaderWallet";

function initials(value: string) {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return (parts[0]?.slice(0, 2) || "OP").toUpperCase();
}

function formatRole(role: OperatorSession["membership"]["role"]): string {
  return {
    OPERATOR_ADMIN: "Operator administrator",
    OPERATIONS: "Operations",
    FINANCE: "Finance",
    CLIENT: "Business account client"
  }[role];
}

export default function OperatorPortalHeader({
  operatorSlug,
  mobileNavOpen = false,
  onOpenMenu
}: {
  operatorSlug: string;
  mobileNavOpen?: boolean;
  onOpenMenu?: () => void;
}) {
  const router = useRouter();
  const profileMenuRef = useRef<HTMLDetailsElement | null>(null);
  const workspaceSession = useOperatorWorkspaceSession();
  const [operator, setOperator] = useState<OperatorSession | null>(null);
  const [profile, setProfile] = useState<ProfileUser | null>(null);
  const [profileImageUrl, setProfileImageUrl] = useState("");
  const [profileImageVersion, setProfileImageVersion] = useState(0);

  useEffect(() => {
    function closeOnOutsidePress(event: PointerEvent) {
      const menu = profileMenuRef.current;
      if (menu?.open && !menu.contains(event.target as Node | null)) menu.open = false;
    }

    function closeOnEscape(event: KeyboardEvent) {
      const menu = profileMenuRef.current;
      if (event.key !== "Escape" || !menu?.open) return;
      menu.open = false;
      menu.querySelector("summary")?.focus();
      event.preventDefault();
    }

    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const sessionRequest = workspaceSession
      ? Promise.resolve(workspaceSession)
      : getOperatorSession(operatorSlug, controller.signal);

    void sessionRequest.then((session) => {
      if (!active) return;
      setOperator(session);
      const loadProfile = session.membership.role === "CLIENT"
        ? getOperatorProfile(operatorSlug)
        : getProfile();
      void loadProfile.then((result) => {
        if (!active) return;
        setProfile(result.user);
        if (!result.user.hasProfileImage) setProfileImageUrl("");
      }).catch(() => {
        if (active) {
          setProfile(null);
          setProfileImageUrl("");
        }
      });
    }).catch(() => {
      if (active) {
        setOperator(null);
        setProfile(null);
      }
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [operatorSlug, workspaceSession]);

  useEffect(() => {
    const refreshImage = () => setProfileImageVersion((version) => version + 1);
    window.addEventListener("profile-image-updated", refreshImage);
    return () => window.removeEventListener("profile-image-updated", refreshImage);
  }, []);

  useEffect(() => {
    let active = true;
    let objectUrl = "";
    if (!profile?.hasProfileImage) return;

    void loadProfileImageUrl().then((url) => {
      if (!active) {
        URL.revokeObjectURL(url);
        return;
      }
      objectUrl = url;
      setProfileImageUrl(url);
    }).catch(() => {
      if (active) setProfileImageUrl("");
    });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [profile?.hasProfileImage, profileImageVersion]);

  async function handleSignOut() {
    try {
      await logout();
    } finally {
      router.replace("/");
    }
  }

  const profileRole = profile?.role.toLowerCase() === "client" || operator?.membership.role === "CLIENT" ? "client" : "admin";
  const profileUrl = operator?.access.mode === "MEMBER"
    ? `/portal/${encodeURIComponent(operatorSlug)}/profile`
    : profileHref(profileRole);
  const canSwitchWorkspace = operator?.access.mode === "MEMBER"
    && operator.membership.role !== "CLIENT"
    && profileRole === "client";
  const canManageSettings = Boolean(operator
    && ["OPERATOR_ADMIN", "OPERATIONS"].includes(operator.membership.role)
    && operator.access.mode === "MEMBER"
    && !operator.access.readOnly);

  return (
    <header
      data-portal-theme-scope
      data-portal-theme-header
      className="operator-topbar relative z-30 flex min-h-16 shrink-0 items-center border-b border-white/10 bg-[#12185A] sm:h-16 lg:h-20"
    >
      <div
        data-operator-header-content
        className="flex h-full w-full min-w-0 flex-wrap items-center gap-2 px-3 py-3 sm:flex-nowrap sm:px-6 sm:py-0 lg:gap-3 lg:px-8"
      >
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          aria-expanded={mobileNavOpen}
          aria-controls="operator-workspace-sidebar"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/[0.04] text-white transition-colors duration-200 hover:border-white/25 hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-white/25 lg:hidden"
        >
          <FiMenu aria-hidden="true" className="h-5 w-5" />
        </button>

        <div className="order-3 w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
          <OperatorWorkspaceSearch operatorSlug={operatorSlug} session={workspaceSession ?? operator} />
        </div>

        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
          {operator?.membership.role === "CLIENT" && operator.operator.paymentsActive && operator.access.mode === "MEMBER" ? <OperatorHeaderWallet key={`wallet:${operatorSlug}`} slug={operatorSlug} /> : null}
          <div className="origin-right scale-90 sm:scale-100">
            <PortalThemeToggle />
          </div>

          {canManageSettings ? (
            <Link
              href={`/portal/${encodeURIComponent(operatorSlug)}/settings`}
              aria-label="Company settings"
              title="Company settings"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/[0.04] text-white transition hover:border-white/25 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60"
            >
              <FiSettings aria-hidden="true" className="h-[18px] w-[18px]" />
            </Link>
          ) : null}

          {operator?.access.mode === "MEMBER" ? (
            <NotificationBell key={operatorSlug} operatorSlug={operatorSlug} operatorHeader />
          ) : null}

          <details ref={profileMenuRef} className="group relative shrink-0">
            <summary
              aria-label="Account profile and options"
              className="flex h-11 cursor-pointer list-none items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] p-1.5 pl-1.5 text-white transition hover:border-white/25 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60 [&::-webkit-details-marker]:hidden sm:pr-2"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#F0DE36] text-xs font-bold text-[#0D1282]">
                {profileImageUrl ? (
                  <Image src={profileImageUrl} alt="" width={32} height={32} unoptimized className="h-full w-full object-cover" />
                ) : initials(profile?.name || profile?.email || "Operator")}
              </span>
              <span className="hidden min-w-0 text-left xl:block">
                <span title={profile?.email || undefined} className="block max-w-48 truncate text-xs font-semibold text-white">{profile?.email || profile?.name || "My account"}</span>
                <span className="block max-w-40 truncate text-[10px] text-[#AEB4D9]">{operator ? formatRole(operator.membership.role) : "Account"}</span>
              </span>
              <FiChevronDown aria-hidden="true" className="mr-0.5 hidden h-4 w-4 shrink-0 text-[#AEB4D9] transition group-open:rotate-180 sm:block" />
            </summary>

            <div className="absolute right-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
              <div className="border-b border-slate-100 px-4 py-3">
                <p className="truncate text-sm font-semibold text-slate-900">{profile?.name || "Your account"}</p>
                {profile?.email ? <p className="mt-0.5 break-all text-xs text-slate-500">{profile.email}</p> : null}
                {operator ? <p className="mt-1 text-xs text-slate-500">{formatRole(operator.membership.role)}</p> : null}
              </div>
              <nav aria-label="Account options" className="p-1.5">
                <Link href={profileUrl} onClick={() => profileMenuRef.current?.removeAttribute("open")} className="flex min-h-10 items-center gap-2.5 rounded-xl px-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50 hover:text-[#0D1282] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#0D1282]">
                  <FiUser aria-hidden="true" className="h-4 w-4" /> My profile
                </Link>
                {canSwitchWorkspace ? (
                  <Link href="/workspaces" onClick={() => profileMenuRef.current?.removeAttribute("open")} className="flex min-h-10 items-center gap-2.5 rounded-xl px-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50 hover:text-[#0D1282] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#0D1282]">
                    <FiGrid aria-hidden="true" className="h-4 w-4" /> Switch workspace
                  </Link>
                ) : null}
                <button type="button" onClick={() => void handleSignOut()} className="flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm font-medium text-[#D71313] transition hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-rose-700">
                  <FiLogOut aria-hidden="true" className="h-4 w-4" /> Sign out
                </button>
              </nav>
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}
