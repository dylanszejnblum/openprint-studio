"use client";

import * as React from "react";
import { ToastProvider, useToast } from "@/state/ToastContext";
import { SettingsProvider } from "@/state/SettingsContext";
import { WorkspaceProvider } from "@/state/WorkspaceContext";
import { PrinterProvider } from "@/state/PrinterContext";

function PwaRegistrar() {
  const { toast } = useToast();
  React.useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof window !== "undefined" && (window.__OPENPRINT_DAEMON__ || window.__TAURI_INTERNALS__)) return;
    if (!("serviceWorker" in navigator)) return;
    let cancelled = false;
    const register = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        if (cancelled) return;
        if (registration.waiting) registration.waiting.postMessage({ type: "SKIP_WAITING" });
      } catch (error) {
        console.warn("Service worker registration failed", error);
      }
    };
    void register();
    const onOffline = () => toast("You are offline. OpenPrint keeps working with cached assets and the emulator.", "info");
    const onOnline = () => toast("Back online.", "info");
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [toast]);
  return null;
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <SettingsProvider>
        <WorkspaceProvider>
          <PrinterProvider>
            <PwaRegistrar />
            {children}
          </PrinterProvider>
        </WorkspaceProvider>
      </SettingsProvider>
    </ToastProvider>
  );
}
