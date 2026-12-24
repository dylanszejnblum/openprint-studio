"use client";

import * as React from "react";
import { DEFAULT_PROFILE_ID } from "@openprint/protocol";
import { lsGet, lsSet } from "@/lib/idb";

export type ThemePreference = "light" | "dark" | "system";
export type TransportMode = "emulator" | "bluetooth" | "daemon";

export interface AppSettings {
  theme: ThemePreference;
  /** Persist job bitmaps/templates/history content locally. When off, no content is retained. */
  retainContent: boolean;
  /** Hard cap on estimated paper per job, in millimetres. Prevents accidental waste. */
  maxPaperMm: number;
  /** Warn before printing jobs longer than 500 mm or denser than 35% black. */
  warnLongJobs: boolean;
  daemonUrl: string;
  daemonToken: string;
  defaultProfileId: string;
  transportMode: TransportMode;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "system",
  retainContent: true,
  maxPaperMm: 2000,
  warnLongJobs: true,
  daemonUrl: "http://127.0.0.1:8732",
  daemonToken: "",
  defaultProfileId: DEFAULT_PROFILE_ID,
  transportMode: "emulator",
};

const SETTINGS_KEY = "openprint-settings";
const TRANSPORT_KEY = "openprint-transport-mode";

interface SettingsContextValue {
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  resetSettings: () => void;
}

const SettingsContext = React.createContext<SettingsContextValue | null>(null);

function loadSettings(): AppSettings {
  const stored = lsGet<Partial<AppSettings>>(SETTINGS_KEY, {});
  const mode = lsGet<TransportMode | null>(TRANSPORT_KEY, null);
  const base: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...stored,
    transportMode: mode === "bluetooth" || mode === "emulator" || mode === "daemon" ? mode : stored.transportMode ?? DEFAULT_SETTINGS.transportMode,
  };
  // Tauri desktop shell: always use the embedded daemon (native BLE transport, no browser chooser).
  const injected = typeof window !== "undefined" ? window.__OPENPRINT_DAEMON__ : undefined;
  if (injected?.url) {
    return {
      ...base,
      transportMode: "daemon",
      daemonUrl: injected.url,
      daemonToken: injected.token || base.daemonToken,
    };
  }
  return base;
}

function applyTheme(theme: ThemePreference) {
  if (typeof document === "undefined") return;
  const prefersDark = typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const dark = theme === "dark" || (theme === "system" && prefersDark);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
}

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = React.useState<AppSettings>(DEFAULT_SETTINGS);

  React.useEffect(() => {
    const loaded = loadSettings();
    setSettings(loaded);
    applyTheme(loaded.theme);
  }, []);

  React.useEffect(() => {
    applyTheme(settings.theme);
    if (settings.theme !== "system" || typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => applyTheme("system");
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [settings.theme]);

  const updateSettings = React.useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      lsSet(SETTINGS_KEY, next);
      try {
        localStorage.setItem("openprint-theme", next.theme);
      } catch {
        /* ignore */
      }
      if (patch.transportMode) {
        try {
          localStorage.setItem(TRANSPORT_KEY, patch.transportMode);
        } catch {
          /* ignore */
        }
      }
      return next;
    });
  }, []);

  const resetSettings = React.useCallback(() => {
    setSettings(DEFAULT_SETTINGS);
    lsSet(SETTINGS_KEY, DEFAULT_SETTINGS);
    try {
      localStorage.setItem("openprint-theme", DEFAULT_SETTINGS.theme);
      localStorage.setItem(TRANSPORT_KEY, DEFAULT_SETTINGS.transportMode);
    } catch {
      /* ignore */
    }
  }, []);

  const value = React.useMemo(() => ({ settings, updateSettings, resetSettings }), [settings, updateSettings, resetSettings]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const ctx = React.useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within SettingsProvider");
  return ctx;
}
