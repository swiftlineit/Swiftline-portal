"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FiInfo } from "react-icons/fi";

const viewportMargin = 8;

const alignmentClasses = {
  center: "left-1/2 -translate-x-1/2",
  left: "left-0",
  right: "right-0"
} as const;

const arrowClasses = {
  center: "left-1/2 -translate-x-1/2",
  left: "left-3",
  right: "right-3"
} as const;

/**
 * Help bubble shown beside a field, button, or technical term.
 *
 * Opens on hover, keyboard focus, or tap. Portal mode lets table tooltips
 * escape their scroll container; compact mode keeps short labels close to
 * their trigger.
 */
export default function InfoTooltip({
  text,
  className = "",
  placement = "auto",
  portal = false,
  compact = false
}: {
  text: string;
  className?: string;
  /** Position the tooltip bubble relative to its trigger, or choose automatically. */
  placement?: "auto" | "left" | "right";
  /** Render outside scroll containers so the bubble is not clipped. */
  portal?: boolean;
  /** A smaller bubble for short labels such as table status hints. */
  compact?: boolean;
}) {
  // Must match the w-28 / w-56 classes on the bubble.
  const tooltipWidth = compact ? 112 : 224;
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [portalPosition, setPortalPosition] = useState<{ left: number; top?: number; bottom?: number; arrowLeft: number; above: boolean } | null>(null);
  const [alignment, setAlignment] = useState<"center" | "left" | "right">("center");
  const tooltipId = useId();

  /**
   * Keeps the bubble on screen.
   *
   * Centred on its icon it would hang off a narrow viewport whenever the icon
   * sits near an edge- which happens on a phone as soon as a label is even
   * moderately long. Measured on hover and on tap rather than in an effect, so
   * the position is already correct on the first paint that shows it.
   */
  const updateAlignment = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();

    if (!rect) return;

    if (portal) {
      const left = Math.max(viewportMargin, Math.min(rect.left + rect.width / 2 - tooltipWidth / 2, window.innerWidth - tooltipWidth - viewportMargin));
      const above = rect.bottom + (compact ? 40 : 80) > window.innerHeight;
      setPortalPosition({
        left,
        arrowLeft: Math.max(8, Math.min(rect.left + rect.width / 2 - left, tooltipWidth - 8)),
        above,
        ...(above
          ? { bottom: window.innerHeight - rect.top + 6 }
          : { top: rect.bottom + 6 })
      });
      return;
    }

    if (placement === "left" && rect.right - tooltipWidth >= viewportMargin) {
      setAlignment("right");
      return;
    }
    if (placement === "right" && rect.left + tooltipWidth <= window.innerWidth - viewportMargin) {
      setAlignment("left");
      return;
    }

    const iconCentre = rect.left + rect.width / 2;
    const halfWidth = tooltipWidth / 2;

    if (iconCentre - halfWidth < viewportMargin) setAlignment("left");
    else if (iconCentre + halfWidth > window.innerWidth - viewportMargin) setAlignment("right");
    else setAlignment("center");
  }, [portal, compact, tooltipWidth, placement]);

  const visible = open || (portal && (hovered || focused));

  useEffect(() => {
    if (!visible) return;

    function close() {
      setOpen(false);
      setHovered(false);
      setFocused(false);
    }

    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) close();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }

    function handleViewportChange() {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
        close();
      } else {
        updateAlignment();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    if (portal) {
      window.addEventListener("scroll", handleViewportChange, true);
      window.addEventListener("resize", handleViewportChange);
    }

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleViewportChange, true);
      window.removeEventListener("resize", handleViewportChange);
    };
  }, [visible, portal, updateAlignment]);

  const bubble = (
    <span
      id={tooltipId}
      role="tooltip"
      style={portal && portalPosition ? { left: portalPosition.left, top: portalPosition.top, bottom: portalPosition.bottom } : undefined}
      className={`pointer-events-none z-50 max-w-[calc(100vw-2rem)] border text-left text-xs font-medium normal-case ${compact ? "w-28 rounded-lg border-slate-800 bg-slate-900 px-2.5 py-1.5 leading-4 text-white shadow-md" : "w-56 rounded-xl border-slate-200 bg-white px-3 py-2 leading-5 text-slate-700 shadow-xl"} ${portal ? "fixed" : `absolute top-full mt-2 ${alignmentClasses[alignment]} ${open ? "block" : "hidden group-hover:block group-focus-within:block"}`}`}
    >
      <span
        aria-hidden="true"
        style={portal && portalPosition ? { left: portalPosition.arrowLeft } : undefined}
        className={`absolute rotate-45 ${compact ? "h-2 w-2 bg-slate-900" : "h-2.5 w-2.5 border-l border-t border-slate-200 bg-white"} ${portal ? `-translate-x-1/2 ${portalPosition?.above ? "-bottom-1" : "-top-1"}` : `-top-1 ${arrowClasses[alignment]}`}`}
      />
      {text}
    </span>
  );

  return (
    <span
      ref={containerRef}
      onMouseEnter={() => { updateAlignment(); if (portal) setHovered(true); }}
      onMouseLeave={() => { if (portal) setHovered(false); }}
      onFocus={() => { updateAlignment(); if (portal) setFocused(true); }}
      onBlur={() => { if (portal) setFocused(false); }}
      className={`group relative inline-flex items-center ${className}`}
    >
      <button
        type="button"
        aria-label={text}
        aria-expanded={portal ? visible : open}
        aria-describedby={tooltipId}
        onClick={() => {
          updateAlignment();
          setOpen((current) => !current);
        }}
        className="inline-flex h-5 w-5 shrink-0 cursor-help items-center justify-center rounded-full text-slate-400 outline-none transition-colors hover:text-[#0D1282] focus-visible:ring-2 focus-visible:ring-[#F0DE36]/60"
      >
        <FiInfo aria-hidden="true" className="h-3.5 w-3.5" />
      </button>

      {portal ? (visible && portalPosition ? createPortal(bubble, document.body) : null) : bubble}
    </span>
  );
}
