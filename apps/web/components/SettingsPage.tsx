"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Globe,
  Info,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Server,
  Shield,
  Smartphone,
  SlidersHorizontal,
  Sun,
  Trash2,
  Wifi,
  WifiOff,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  Field,
  Panel,
  PanelHeader,
  Slider,
  Toggle,
  cn,
  inputClass,
  selectClass,
} from "@openprint/ui";
import { usePrinter, type DaemonStatus } from "@/state/PrinterContext";
import { useSettings, type ThemePreference } from "@/state/SettingsContext";
import { WELCOME_BLOCKS, useWorkspace } from "@/state/WorkspaceContext";
import { useToast } from "@/state/ToastContext";
import { clearLocalData } from "@/lib/idb";

const THEMES: Array<{
  id: ThemePreference;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "System", icon: Monitor },
];

const DAEMON_TONE: Record<DaemonStatus, "neutral" | "accent" | "success" | "error"> = {
  unknown: "neutral",
  checking: "accent",
  online: "success",
  offline: "error",
};

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

type ServiceWorkerStatus = "active" | "waiting" | "none";

interface BrowserInfo {
  indexedDb: boolean;
  serviceWorkerSupported: boolean;
  serviceWorkerStatus: ServiceWorkerStatus;
  online: boolean;
}

function prettyJson(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function TestIdToggle({
  checked,
  onChange,
  testId,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  testId: string;
  label: React.ReactNode;
}) {
  return (
    <span
      data-testid={testId}
      className="inline-flex cursor-pointer"
      onClick={(event) => {
        if (event.target === event.currentTarget) onChange(!checked);
      }}
    >
      <Toggle checked={checked} onChange={onChange} label={label} />
    </span>
  );
}

function InfoRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  tone?: "muted" | "success" | "warning" | "error";
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/60 py-1.5 last:border-b-0">
      <span className="shrink-0 text-[11px] uppercase tracking-wide text-muted">{label}</span>
      <span
        className={cn(
          "min-w-0 break-words text-right font-mono text-[11px] text-fg",
          tone === "muted" && "text-muted",
          tone === "success" && "text-success",
          tone === "warning" && "text-warning",
          tone === "error" && "text-error",
        )}
      >
        {value}
      </span>
    </div>
  );
}

export function SettingsPage() {
  const { settings, updateSettings, resetSettings } = useSettings();
  const { profile, profiles, setProfileId, webBluetooth, checkDaemon, daemonStatus, daemonInfo, clearHistory } =
    usePrinter();
  const { resetStudio } = useWorkspace();
  const { toast } = useToast();

  const [confirmClear, setConfirmClear] = React.useState(false);
  const clearTimerRef = React.useRef<number | null>(null);
  const [browserInfo, setBrowserInfo] = React.useState<BrowserInfo>({
    indexedDb: false,
    serviceWorkerSupported: false,
    serviceWorkerStatus: "none",
    online: true,
  });
  const installPromptRef = React.useRef<BeforeInstallPromptEvent | null>(null);
  const [installPromptAvailable, setInstallPromptAvailable] = React.useState(false);

  React.useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) window.clearTimeout(clearTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    const indexedDb = typeof indexedDB !== "undefined";
    const serviceWorkerSupported = typeof navigator !== "undefined" && "serviceWorker" in navigator;
    const online = typeof navigator !== "undefined" ? navigator.onLine : true;
    setBrowserInfo((prev) => ({
      ...prev,
      indexedDb,
      serviceWorkerSupported,
      online,
    }));

    let cancelled = false;
    const readRegistration = async () => {
      if (!serviceWorkerSupported) return;
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        if (cancelled) return;
        const status: ServiceWorkerStatus = !registration
          ? "none"
          : registration.active
            ? "active"
            : registration.waiting
              ? "waiting"
              : "none";
        setBrowserInfo((prev) => ({ ...prev, serviceWorkerStatus: status }));
      } catch {
        if (!cancelled) setBrowserInfo((prev) => ({ ...prev, serviceWorkerStatus: "none" }));
      }
    };
    void readRegistration();

    const onOnline = () => setBrowserInfo((prev) => ({ ...prev, online: true }));
    const onOffline = () => setBrowserInfo((prev) => ({ ...prev, online: false }));
    const onServiceWorkerChange = () => {
      void readRegistration();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    if (serviceWorkerSupported) {
      navigator.serviceWorker.addEventListener("controllerchange", onServiceWorkerChange);
    }
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      if (serviceWorkerSupported) {
        navigator.serviceWorker.removeEventListener("controllerchange", onServiceWorkerChange);
      }
    };
  }, []);

  React.useEffect(() => {
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      installPromptRef.current = event as BeforeInstallPromptEvent;
      setInstallPromptAvailable(true);
    };
    const onAppInstalled = () => {
      installPromptRef.current = null;
      setInstallPromptAvailable(false);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  const handleInstall = async () => {
    const promptEvent = installPromptRef.current;
    if (!promptEvent) return;
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      toast(choice.outcome === "accepted" ? "App installation accepted." : "App installation dismissed.", "info");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      installPromptRef.current = null;
      setInstallPromptAvailable(false);
    }
  };

  const handleClearHistory = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      if (clearTimerRef.current !== null) window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = window.setTimeout(() => {
        setConfirmClear(false);
        clearTimerRef.current = null;
      }, 4000);
      return;
    }
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    setConfirmClear(false);
    try {
      await clearHistory();
      toast("Print history and stored content cleared.", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const handleResetAll = async () => {
    try {
      await clearLocalData();
      if (typeof window !== "undefined") {
        try {
          window.localStorage.removeItem("openprint-studio-draft-v1");
        } catch {
          /* storage unavailable */
        }
      }
      resetSettings();
      resetStudio(WELCOME_BLOCKS, "Untitled composition");
      toast("All local data reset. Reloading…", "success");
      if (typeof window !== "undefined") {
        window.setTimeout(() => window.location.reload(), 350);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const swLabel = browserInfo.serviceWorkerSupported ? browserInfo.serviceWorkerStatus : "unsupported";

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 px-4 py-5">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-fg">Settings</h1>
          <p className="text-[12px] text-muted">
            Local preferences stored in this browser. No accounts, cloud services or telemetry.
          </p>
        </div>

        <Panel data-testid="settings-appearance">
          <PanelHeader
            title="Appearance"
            subtitle="Interface theme"
            icon={<Palette className="h-4 w-4" />}
          />
          <div className="space-y-2.5 p-3">
            <div className="flex flex-wrap gap-1.5">
              {THEMES.map((theme) => {
                const Icon = theme.icon;
                const active = settings.theme === theme.id;
                return (
                  <Button
                    key={theme.id}
                    size="sm"
                    variant={active ? "default" : "outline"}
                    data-testid={`settings-theme-${theme.id}`}
                    onClick={() => updateSettings({ theme: theme.id })}
                    aria-pressed={active}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {theme.label}
                  </Button>
                );
              })}
            </div>
            <p className="text-[11px] leading-5 text-muted">
              System follows your operating system color scheme and updates when it changes.
            </p>
          </div>
        </Panel>

        <Panel data-testid="settings-privacy">
          <PanelHeader
            title="Privacy & local data"
            subtitle="Everything is processed in this browser"
            icon={<Shield className="h-4 w-4" />}
          />
          <div className="space-y-3 p-3">
            <div className="space-y-1.5">
              <TestIdToggle
                testId="settings-retain"
                checked={settings.retainContent}
                onChange={(value) => updateSettings({ retainContent: value })}
                label="Retain rendered content locally"
              />
              <p className="text-[11px] leading-5 text-muted">
                All processing happens locally in this browser: no accounts, cloud services or telemetry. When this is
                off, new jobs do not store their raster or thumbnails, and retained rasters for finished jobs are purged.
              </p>
            </div>

            <div className="border-t border-border pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-fg">Print history & stored content</div>
                  <p className="text-[11px] leading-4 text-muted">
                    Finished jobs, thumbnails and stored rasters are removed. Active and queued jobs are preserved.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="settings-clear-history"
                  onClick={() => void handleClearHistory()}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {confirmClear ? "Click again to confirm" : "Clear print history & stored content"}
                </Button>
              </div>
            </div>

            <div className="border-t border-border pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-fg">Reset all local data</div>
                  <p className="text-[11px] leading-4 text-muted">
                    Removes settings, studio drafts, custom templates, print history and all stored rasters, then reloads
                    the app.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="settings-reset-all"
                  onClick={() => void handleResetAll()}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset all local data
                </Button>
              </div>
            </div>
          </div>
        </Panel>

        <Panel data-testid="settings-paper">
          <PanelHeader
            title="Paper & safety limits"
            subtitle="Guardrails applied before anything is transmitted"
            icon={<SlidersHorizontal className="h-4 w-4" />}
          />
          <div className="space-y-4 p-3">
            <Field
              label="Maximum paper per job"
              right={`${(settings.maxPaperMm / 10).toFixed(0)} cm`}
              hint="Jobs whose estimated paper length exceeds this limit are rejected before transmission."
            >
              <div className="flex items-center gap-3">
                <Slider
                  className="flex-1"
                  min={200}
                  max={5000}
                  step={100}
                  value={settings.maxPaperMm}
                  onValueChange={(value) => updateSettings({ maxPaperMm: value })}
                  aria-label="Maximum paper per job in millimetres"
                  data-testid="settings-max-paper"
                />
                <span className="w-16 shrink-0 text-right font-mono text-[11px] text-fg">
                  {settings.maxPaperMm} mm
                </span>
              </div>
            </Field>

            <div className="space-y-1.5 border-t border-border pt-3">
              <TestIdToggle
                testId="settings-warn-long-jobs"
                checked={settings.warnLongJobs}
                onChange={(value) => updateSettings({ warnLongJobs: value })}
                label="Warn before long or dense jobs"
              />
              <p className="text-[11px] leading-5 text-muted">
                Shows a warning before jobs longer than 500 mm or denser than 35% black. The hard paper limit above still
                rejects oversized jobs before transmission.
              </p>
            </div>

            <label className="block space-y-1 border-t border-border pt-3">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Default printer profile</span>
              <select
                className={selectClass}
                value={profile.id}
                onChange={(event) => setProfileId(event.target.value)}
              >
                {profiles.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.protocol} · {item.widthPx}px
                  </option>
                ))}
              </select>
              <p className="text-[11px] leading-4 text-muted">
                The profile can also be switched in Devices or the Print panel.
              </p>
            </label>
          </div>
        </Panel>

        <Panel data-testid="settings-daemon">
          <PanelHeader
            title="Local daemon & remote fallback"
            subtitle="Optional bridge for browsers without Web Bluetooth"
            icon={<Server className="h-4 w-4" />}
            actions={
              <Badge tone={DAEMON_TONE[daemonStatus]} data-testid="settings-daemon-status">
                {daemonStatus}
              </Badge>
            }
          />
          <div className="space-y-3 p-3">
            <p className="text-[11px] leading-5 text-muted">
              Optional fallback for Safari, mobile browsers, Bluetooth Classic printers, and hardware Web Bluetooth
              cannot reach. The default URL is <code className="font-mono text-fg">http://127.0.0.1:8732</code>. The
              daemon binds to localhost and requires a Bearer token. Remote access is disabled by default; never expose an
              unauthenticated endpoint.
            </p>
            <div className="rounded-md border border-border bg-bg/60 p-2 font-mono text-[10.5px] leading-5 text-muted">
              <div>
                <span className="text-fg">openprint serve</span>
              </div>
              <div>
                <span className="text-fg">openprint serve --port 8732</span>
              </div>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Daemon URL</span>
              <input
                className={inputClass}
                type="url"
                value={settings.daemonUrl}
                onChange={(event) => updateSettings({ daemonUrl: event.target.value })}
                placeholder="http://127.0.0.1:8732"
                data-testid="settings-daemon-url"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Bearer token</span>
              <input
                className={inputClass}
                type="password"
                value={settings.daemonToken}
                onChange={(event) => updateSettings({ daemonToken: event.target.value })}
                placeholder="Bearer token from openprint serve"
                autoComplete="off"
                data-testid="settings-daemon-token"
              />
            </label>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                data-testid="settings-daemon-check"
                disabled={daemonStatus === "checking"}
                onClick={() => void checkDaemon()}
              >
                <RefreshCw className={cn("h-3.5 w-3.5", daemonStatus === "checking" && "animate-spin")} />
                Check daemon
              </Button>
              {daemonStatus === "online" ? (
                <span className="flex items-center gap-1 text-[11px] text-success">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Online
                </span>
              ) : null}
              {daemonStatus === "offline" ? (
                <span className="flex items-center gap-1 text-[11px] text-error">
                  <XCircle className="h-3.5 w-3.5" /> Offline
                </span>
              ) : null}
            </div>
            {daemonInfo !== null ? (
              <pre className="thin-scroll max-h-52 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[10.5px] leading-5 text-fg">
                {prettyJson(daemonInfo)}
              </pre>
            ) : null}
          </div>
        </Panel>

        <Panel data-testid="settings-browser">
          <PanelHeader
            title="Browser & offline"
            subtitle="Capabilities detected in this browser"
            icon={<Globe className="h-4 w-4" />}
          />
          <div className="space-y-3 p-3">
            <div className="grid grid-cols-1 gap-x-5 sm:grid-cols-2">
              <div>
                <InfoRow
                  label="Web Bluetooth"
                  value={webBluetooth.supported ? "Supported" : webBluetooth.reason ?? "Unsupported"}
                  tone={webBluetooth.supported ? "success" : "warning"}
                />
                <InfoRow
                  label="Secure context"
                  value={webBluetooth.secureContext ? "Yes" : "No"}
                  tone={webBluetooth.secureContext ? "success" : "warning"}
                />
                <InfoRow
                  label="IndexedDB"
                  value={browserInfo.indexedDb ? "Available" : "Unavailable"}
                  tone={browserInfo.indexedDb ? "success" : "warning"}
                />
              </div>
              <div>
                <InfoRow
                  label="Service worker"
                  value={swLabel}
                  tone={swLabel === "active" ? "success" : "muted"}
                />
                <InfoRow
                  label="Network"
                  value={
                    <span className="inline-flex items-center gap-1">
                      {browserInfo.online ? (
                        <Wifi className="h-3 w-3 text-success" />
                      ) : (
                        <WifiOff className="h-3 w-3 text-warning" />
                      )}
                      {browserInfo.online ? "Online" : "Offline"}
                    </span>
                  }
                  tone={browserInfo.online ? "success" : "warning"}
                />
              </div>
            </div>
            <p className="text-[11px] leading-5 text-muted">
              The service worker registers in production builds only; offline capability is available after the first
              production load. The emulator and all local processing work offline. Web Bluetooth requires https or
              localhost and a user gesture to open the device chooser.
            </p>
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              {installPromptAvailable ? (
                <Button
                  size="sm"
                  variant="accent"
                  data-testid="settings-install"
                  onClick={() => void handleInstall()}
                >
                  <Download className="h-3.5 w-3.5" />
                  Install app
                </Button>
              ) : (
                <p className="flex items-center gap-2 text-[11px] leading-5 text-muted">
                  <Smartphone className="h-3.5 w-3.5 shrink-0" />
                  Install from your browser menu (Add to Home Screen / Install OpenPrint)
                </p>
              )}
            </div>
          </div>
        </Panel>

        <Panel data-testid="settings-about">
          <PanelHeader
            title="About"
            subtitle="OpenPrint Studio 0.1.0"
            icon={<Info className="h-4 w-4" />}
          />
          <div className="space-y-3 p-3">
            <div className="grid grid-cols-1 gap-x-5 sm:grid-cols-2">
              <div>
                <InfoRow label="Version" value="0.1.0" />
                <InfoRow label="Mode" value="Local-first, in-browser" />
                <InfoRow label="Telemetry" value="None" tone="muted" />
              </div>
              <div>
                <InfoRow label="Web Bluetooth" value={webBluetooth.supported ? "Supported" : "Unsupported"} />
                <InfoRow label="IndexedDB" value={browserInfo.indexedDb ? "Available" : "Unavailable"} />
                <InfoRow label="Service worker" value={swLabel} />
              </div>
            </div>
            <div className="rounded-md border border-border bg-bg/60 p-2.5 text-[11px] leading-5 text-muted">
              <div className="mb-1 font-medium text-fg">Supported protocols</div>
              C9 / MXW01 family (22 21 frames) and the common 51 78 family (GB01, GB02, GB03, GT01, MX10 and compatible
              printers).
            </div>
            <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-[11px] leading-5 text-fg">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
              <p className="text-muted">
                OpenPrint is not affiliated with printer manufacturers or the iPrint / Fun Print apps. Hardware behavior
                varies by model and firmware. No telemetry or cloud services are used; all printing data stays on this
                device.
              </p>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
