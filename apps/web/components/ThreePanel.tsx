"use client";

import * as React from "react";
import { cn } from "@openprint/ui";

export type ThreePanelSide = "left" | "center" | "right";

export function ThreePanel({
  left,
  center,
  right,
  leftLabel = "Content",
  centerLabel = "Preview",
  rightLabel = "Print",
  mobileSide,
  onMobileSideChange,
}: {
  left: React.ReactNode;
  center: React.ReactNode;
  right: React.ReactNode;
  leftLabel?: string;
  centerLabel?: string;
  rightLabel?: string;
  /** Optional controlled active panel on small screens (below xl). */
  mobileSide?: ThreePanelSide;
  onMobileSideChange?: (side: ThreePanelSide) => void;
}) {
  const [internalSide, setInternalSide] = React.useState<ThreePanelSide>("center");
  const activeSide = mobileSide ?? internalSide;
  const setActiveSide = React.useCallback(
    (side: ThreePanelSide) => {
      if (onMobileSideChange) onMobileSideChange(side);
      else setInternalSide(side);
    },
    [onMobileSideChange],
  );
  const tabs: Array<{ id: ThreePanelSide; label: string }> = [
    { id: "left", label: leftLabel },
    { id: "center", label: centerLabel },
    { id: "right", label: rightLabel },
  ];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className="flex shrink-0 items-center gap-1.5 border-b border-border bg-surface p-2 xl:hidden"
        role="tablist"
        aria-label="Workspace panels"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeSide === tab.id}
            aria-pressed={activeSide === tab.id}
            data-testid={`mobile-tab-${tab.id}`}
            onClick={() => setActiveSide(tab.id)}
            className={cn(
              "flex h-10 min-w-0 flex-1 touch-manipulation items-center justify-center gap-1.5 truncate rounded-lg px-2 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
              activeSide === tab.id ? "bg-fg text-bg shadow-sm" : "bg-surface-2/70 text-muted active:bg-surface-2",
            )}
          >
            <span className="truncate">{tab.label}</span>
          </button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 xl:grid-cols-[minmax(244px,290px)_minmax(0,1fr)_minmax(286px,332px)]">
        <aside
          className={cn(
            "min-h-0 min-w-0 flex-col border-r border-border bg-surface",
            activeSide === "left" ? "flex" : "hidden",
            "xl:flex",
          )}
          aria-label={leftLabel}
        >
          <div className="panel-scroll flex min-h-0 flex-1 flex-col">{left}</div>
        </aside>
        <section
          className={cn("min-h-0 min-w-0 flex-col bg-bg", activeSide === "center" ? "flex" : "hidden", "xl:flex")}
          aria-label={centerLabel}
        >
          <div className="panel-scroll flex min-h-0 flex-1 flex-col">{center}</div>
        </section>
        <aside
          className={cn(
            "min-h-0 min-w-0 flex-col border-l border-border bg-surface",
            activeSide === "right" ? "flex" : "hidden",
            "xl:flex",
          )}
          aria-label={rightLabel}
        >
          <div className="panel-scroll flex min-h-0 flex-1 flex-col">{right}</div>
        </aside>
      </div>
    </div>
  );
}

/** Standard section wrapper used inside side panels. */
export function SideSection({
  title,
  action,
  children,
  className,
  defaultOpen = true,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <section className={cn("border-b border-border px-3 py-3", className)}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-[36px] touch-manipulation items-center gap-1.5 py-1 text-left font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted hover:text-fg sm:min-h-0 sm:py-0"
          aria-expanded={open}
        >
          <span className={cn("inline-block transition-transform", open ? "rotate-90" : "")} aria-hidden>
            ›
          </span>
          {title}
        </button>
        {action ? <div className="flex items-center gap-1">{action}</div> : null}
      </div>
      {open ? <div className="space-y-3">{children}</div> : null}
    </section>
  );
}
