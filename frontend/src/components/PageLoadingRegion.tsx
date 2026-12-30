"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Centers page loading content below any shell controls and page headings. */
export default function PageLoadingRegion({ children, className = "", fullPage = false, announce = true }: {
  children: ReactNode;
  className?: string;
  fullPage?: boolean;
  announce?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || fullPage) return;
    const scroller = element.closest<HTMLElement>("[data-dashboard-scroll]");
    let frame = 0;
    const measure = () => {
      const top = element.getBoundingClientRect().top;
      const bottom = scroller
        ? scroller.getBoundingClientRect().bottom - parseFloat(getComputedStyle(scroller).paddingBottom) - scroller.scrollTop
        : window.innerHeight;
      element.style.minHeight = `${Math.max(0, bottom - top)}px`;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    if (scroller) observer.observe(scroller);
    if (element.parentElement) observer.observe(element.parentElement);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [fullPage]);

  return (
    <div ref={ref} {...(announce ? { role: "status", "aria-live": "polite" as const, "aria-busy": true } : {})}
      className={`flex w-full flex-col items-center justify-center gap-3 text-center ${fullPage ? "min-h-dvh" : "min-h-48"} ${className}`}>
      {children}
    </div>
  );
}
