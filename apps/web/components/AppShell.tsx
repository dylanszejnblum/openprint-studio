"use client";

import * as React from "react";
import {
  Bluetooth,
  BluetoothOff,
  ChevronRight,
  Dices,
  FileText,
  History,
  Image as ImageIcon,
  Layers,
  LayoutTemplate,
  Monitor,
  Moon,
  MoreHorizontal,
  Settings2,
  Sun,
  TerminalSquare,
  WifiOff,
  X,
} from "lucide-react";
import { cn } from "@openprint/ui";
import { usePrinter } from "@/state/PrinterContext";
import { useSettings } from "@/state/SettingsContext";
import { useWorkspace, type PageId } from "@/state/WorkspaceContext";
import { StudioPage } from "./StudioPage";
import { DocumentsPage } from "./DocumentsPage";
import { ImagesPage } from "./ImagesPage";
import { PlaygroundPage } from "./PlaygroundPage";
import { TemplatesPage } from "./TemplatesPage";
import { HistoryPage } from "./HistoryPage";
import { DevicesPage } from "./DevicesPage";
import { DeveloperPage } from "./DeveloperPage";
import { SettingsPage } from "./SettingsPage";

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV: NavItem[] = [
  { id: "studio", label: "Studio", icon: Layers },
  { id: "documents", label: "Documents", icon: FileText },
  { id: "images", label: "Images", icon: ImageIcon },
  { id: "playground", label: "Playground", icon: Dices },
  { id: "templates", label: "Templates", icon: LayoutTemplate },
  { id: "history", label: "History", icon: History },
  { id: "devices", label: "Devices", icon: Bluetooth },
  { id: "developer", label: "Developer", icon: TerminalSquare },
  { id: "settings", label: "Settings", icon: Settings2 },
];

const MOBILE_PRIMARY: PageId[] = ["studio", "images", "documents", "playground"];

function BrandMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden className="shrink-0">
      <rect width="22" height="22" rx="5" fill="currentColor" />
      <path d="M6.5 4.5h9v13l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1v-13z" fill="#faf7f0" />
      <rect x="8.2" y="7" width="5.6" height="1.2" rx="0.6" fill="#161618" />
      <rect x="8.2" y="9.6" width="4" height="1.2" rx="0.6" fill="#161618" />
      <rect x="8.2" y="12.2" width="5.6" height="1.4" rx="0.7" fill="#f77416" />
      <circle cx="7.2" cy="5.3" r="1.1" fill="#f77416" />
    </svg>
  );
}

function ConnectionPill() {
  const { state, mode, profile } = usePrinter();
  const { navigate } = useWorkspace();
  const connected = state.connection === "connected";
  const connecting = state.connection === "connecting" || state.connection === "reconnecting";
  const label = connected
    ? mode === "emulator"
      ? "Emulator (simulated)"
      : mode === "daemon"
        ? state.device?.name ?? "Daemon printer"
        : state.device?.name ?? "BLE printer"
    : connecting
      ? "Connecting…"
      : mode === "bluetooth"
        ? "Bluetooth not connected"
        : mode === "daemon"
          ? "Daemon not connected"
          : "Emulator offline";
  return (
    <button
      type="button"
      onClick={() => navigate("devices")}
      className={cn(
        "flex h-10 min-w-0 shrink touch-manipulation items-center gap-2 rounded-md border px-2.5 text-left text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 sm:px-2.5 xl:h-8",
        connected
          ? mode === "emulator"
            ? "border-[#8f7bff]/40 bg-[#8f7bff]/10 hover:bg-[#8f7bff]/15"
            : "border-success/40 bg-success/10 hover:bg-success/15"
          : "border-border bg-surface hover:bg-surface-2",
      )}
      title="Open device dashboard"
      data-testid="connection-pill"
    >
      {connected ? (
        mode === "emulator" ? (
          <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#8f7bff]" />
        ) : (
          <Bluetooth className="h-3.5 w-3.5 shrink-0 text-success" />
        )
      ) : (
        <BluetoothOff className="h-3.5 w-3.5 shrink-0 text-muted" />
      )}
      <span className="min-w-0 max-w-[112px] truncate font-medium text-fg sm:max-w-[170px]">{label}</span>
      <span className="hidden shrink-0 font-mono text-[10px] uppercase tracking-wide text-muted sm:inline">
        {connected ? (mode === "emulator" ? "sim" : profile.protocol === "mxw01" ? "mxw01" : "51 78") : "offline"}
      </span>
    </button>
  );
}

function ThemeButton() {
  const { settings, updateSettings } = useSettings();
  const order = ["light", "dark", "system"] as const;
  const next = order[(order.indexOf(settings.theme) + 1) % order.length];
  const Icon = settings.theme === "light" ? Sun : settings.theme === "dark" ? Moon : Monitor;
  return (
    <button
      type="button"
      onClick={() => updateSettings({ theme: next })}
      className="flex h-10 w-10 shrink-0 touch-manipulation items-center justify-center rounded-md border border-border bg-surface text-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 xl:h-8 xl:w-8"
      aria-label={`Theme: ${settings.theme}. Switch to ${next}.`}
      title={`Theme: ${settings.theme} (click for ${next})`}
      data-testid="theme-toggle"
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

function OfflineBadge() {
  const [online, setOnline] = React.useState(true);
  React.useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  if (online) return null;
  return (
    <span className="hidden items-center gap-1 rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-warning md:inline-flex">
      <WifiOff className="h-3 w-3" /> Offline
    </span>
  );
}

function MobileNav({
  page,
  navigate,
  onMore,
}: {
  page: PageId;
  navigate: (page: PageId) => void;
  onMore: () => void;
}) {
  const morePages = NAV.filter((item) => !MOBILE_PRIMARY.includes(item.id));
  const moreActive = morePages.some((item) => item.id === page);
  const primary = NAV.filter((item) => MOBILE_PRIMARY.includes(item.id));
  return (
    <nav
      className="flex shrink-0 items-stretch gap-0.5 border-t border-border bg-surface/95 px-1.5 pb-[calc(0.25rem+env(safe-area-inset-bottom))] pt-1.5 backdrop-blur xl:hidden"
      aria-label="Mobile navigation"
    >
      {primary.map((item) => {
        const Icon = item.icon;
        const active = page === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => navigate(item.id)}
            aria-current={active ? "page" : undefined}
            data-testid={`mnav-${item.id}`}
            className={cn(
              "flex h-14 flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-lg text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
              active ? "bg-surface-2 text-accent" : "text-muted active:bg-surface-2",
            )}
          >
            <Icon className="h-[18px] w-[18px]" />
            <span>{item.label}</span>
          </button>
        );
      })}
      <button
        type="button"
        onClick={onMore}
        data-testid="mnav-more"
        aria-haspopup="dialog"
        aria-expanded={false}
        className={cn(
          "flex h-14 flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-lg text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
          moreActive ? "bg-surface-2 text-accent" : "text-muted active:bg-surface-2",
        )}
      >
        <MoreHorizontal className="h-[18px] w-[18px]" />
        <span>More</span>
      </button>
    </nav>
  );
}

function MoreSheet({
  page,
  navigate,
  onClose,
}: {
  page: PageId;
  navigate: (page: PageId) => void;
  onClose: () => void;
}) {
  const pages = NAV.filter((item) => !MOBILE_PRIMARY.includes(item.id));
  const { state } = usePrinter();
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[90] flex items-end bg-black/45 xl:hidden"
      role="dialog"
      aria-modal="true"
      aria-label="More sections"
      onClick={onClose}
    >
      <div
        className="w-full rounded-t-2xl border-t border-border bg-surface px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 shadow-panel"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-border" aria-hidden />
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">More sections</span>
          <button
            type="button"
            aria-label="Close menu"
            onClick={onClose}
            className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {pages.map((item) => {
            const Icon = item.icon;
            const active = page === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onClose();
                  navigate(item.id);
                }}
                data-testid={`mnav-sheet-${item.id}`}
                className={cn(
                  "flex h-12 touch-manipulation items-center gap-3 rounded-lg px-2.5 text-left transition-colors active:bg-surface-2",
                  active ? "bg-surface-2" : "hover:bg-surface-2/70",
                )}
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-bg">
                  <Icon className="h-4 w-4 text-muted" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-fg">{item.label}</span>
                  <span className="block truncate text-[11px] text-muted">
                    {item.id === "devices"
                      ? state.connection === "connected"
                        ? `Connected · ${state.device?.name ?? "printer"}`
                        : "Printer connection & profiles"
                      : item.id === "templates"
                        ? "Ready-made printable layouts"
                        : item.id === "history"
                          ? "Local queue and print history"
                          : item.id === "developer"
                            ? "GATT, packets and raster inspector"
                            : "Theme, privacy, daemon and limits"}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function AppShell() {
  const { page, navigate } = useWorkspace();
  const [moreOpen, setMoreOpen] = React.useState(false);

  // Close the mobile "More" sheet whenever the active page changes.
  React.useEffect(() => {
    setMoreOpen(false);
  }, [page]);

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col bg-bg text-fg">
      <header className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-2 sm:gap-2 sm:px-2.5 xl:h-12">
        <button
          type="button"
          onClick={() => navigate("studio")}
          className="flex h-10 shrink-0 touch-manipulation items-center gap-2 rounded-md px-1 text-left hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 xl:py-1"
          aria-label="OpenPrint Studio home"
        >
          <BrandMark />
          <span className="block leading-tight">
            <span className="block text-[13px] font-semibold tracking-tight">OpenPrint Studio</span>
            <span className="hidden font-mono text-[9px] uppercase tracking-[0.14em] text-muted sm:block">
              Programmable thermal output
            </span>
          </span>
        </button>

        <nav className="mx-1 hidden min-w-0 flex-1 items-center gap-0.5 overflow-x-auto xl:flex" aria-label="Main navigation">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = page === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                aria-current={active ? "page" : undefined}
                data-testid={`nav-${item.id}`}
                className={cn(
                  "flex h-8 shrink-0 touch-manipulation items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
                  active ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface-2/60 hover:text-fg",
                )}
                title={item.label}
              >
                <Icon className={cn("h-3.5 w-3.5", active ? "text-accent" : "")} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2">
          <OfflineBadge />
          <ConnectionPill />
          <ThemeButton />
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-hidden">
        {page === "studio" ? <StudioPage /> : null}
        {page === "documents" ? <DocumentsPage /> : null}
        {page === "images" ? <ImagesPage /> : null}
        {page === "playground" ? <PlaygroundPage /> : null}
        {page === "templates" ? <TemplatesPage /> : null}
        {page === "history" ? <HistoryPage /> : null}
        {page === "devices" ? <DevicesPage /> : null}
        {page === "developer" ? <DeveloperPage /> : null}
        {page === "settings" ? <SettingsPage /> : null}
      </main>

      <MobileNav page={page} navigate={navigate} onMore={() => setMoreOpen(true)} />
      {moreOpen ? <MoreSheet page={page} navigate={navigate} onClose={() => setMoreOpen(false)} /> : null}
    </div>
  );
}
