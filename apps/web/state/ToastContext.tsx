"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { cn } from "@openprint/ui";

export type ToastTone = "info" | "success" | "warning" | "error";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  toast: (message: string, tone?: ToastTone) => void;
  dismiss: (id: number) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

let nextToastId = 1;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = React.useState<ToastItem[]>([]);
  const timers = React.useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = React.useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const toast = React.useCallback(
    (message: string, tone: ToastTone = "info") => {
      const id = nextToastId++;
      setToasts((prev) => [...prev.slice(-4), { id, message, tone }]);
      const timer = setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        timers.current.delete(id);
      }, tone === "error" ? 8000 : 4500);
      timers.current.set(id, timer);
    },
    [],
  );

  const value = React.useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-[calc(9rem+env(safe-area-inset-bottom))] right-3 z-[100] flex w-[min(380px,calc(100vw-1.5rem))] flex-col gap-2 sm:right-4 xl:bottom-4" aria-live="polite">
        {toasts.map((t) => {
          const Icon =
            t.tone === "success" ? CheckCircle2 : t.tone === "warning" ? AlertTriangle : t.tone === "error" ? XCircle : Info;
          return (
            <div
              key={t.id}
              role="status"
              className={cn(
                "toast-in pointer-events-auto flex items-start gap-2 rounded-lg border bg-surface px-3 py-2.5 text-[12px] leading-5 shadow-panel",
                t.tone === "error" ? "border-error/40" : t.tone === "success" ? "border-success/40" : t.tone === "warning" ? "border-warning/40" : "border-border",
              )}
            >
              <Icon
                className={cn(
                  "mt-0.5 h-4 w-4 shrink-0",
                  t.tone === "error" ? "text-error" : t.tone === "success" ? "text-success" : t.tone === "warning" ? "text-warning" : "text-muted",
                )}
              />
              <div className="min-w-0 flex-1 whitespace-pre-wrap break-words text-fg">{t.message}</div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => dismiss(t.id)}
                className="rounded p-0.5 text-muted hover:bg-surface-2 hover:text-fg"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = React.useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
