"use client";

import * as React from "react";
import {
  AlertTriangle,
  Bluetooth,
  Cable,
  CheckCircle2,
  Info,
  ListChecks,
  Printer,
  RefreshCw,
  RotateCcw,
  Server,
  Terminal,
  Trash2,
  Unplug,
  XCircle,
} from "lucide-react";
import { hex, resolveProfile, type PackedBitmap, type PrinterProfile } from "@openprint/protocol";
import {
  Badge,
  Button,
  Panel,
  PanelHeader,
  Toggle,
  cn,
  inputClass,
  selectClass,
} from "@openprint/ui";
import { usePrinter, type DaemonStatus } from "@/state/PrinterContext";
import { useSettings } from "@/state/SettingsContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import { formatBytes, formatDateTime, formatTime } from "@/lib/format";
import { PaperPreview } from "./PaperPreview";

const EVIDENCE_TONE: Record<PrinterProfile["evidence"], "neutral" | "accent" | "success"> = {
  documented: "neutral",
  "community-tested": "accent",
  "hardware-verified": "success",
};

const DAEMON_TONE: Record<DaemonStatus, "neutral" | "accent" | "success" | "error"> = {
  unknown: "neutral",
  checking: "accent",
  online: "success",
  offline: "error",
};

const JOB_STATUS_TONE: Record<string, "neutral" | "accent" | "success" | "warning" | "error"> = {
  pending: "neutral",
  rendering: "accent",
  ready: "accent",
  transmitting: "accent",
  transmitted: "success",
  completed: "success",
  failed: "error",
  cancelled: "neutral",
};

function connectionTone(connection: string): "neutral" | "accent" | "success" | "error" | "warning" {
  if (connection === "connected") return "success";
  if (connection === "connecting" || connection === "reconnecting") return "warning";
  if (connection === "error") return "error";
  return "neutral";
}

function findFirmware(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 3) return null;
  const record = value as Record<string, unknown>;
  for (const [key, entry] of Object.entries(record)) {
    if (/firmware/i.test(key)) {
      if (typeof entry === "string" && entry.trim()) return entry;
      if (typeof entry === "number") return String(entry);
    }
  }
  for (const entry of Object.values(record)) {
    const nested = findFirmware(entry, depth + 1);
    if (nested) return nested;
  }
  return null;
}

function prettyValue(value: unknown): string {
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

const PRINTER_SERVICE_UUIDS: Record<string, true> = {
  "0000ae30-0000-1000-8000-00805f9b34fb": true,
  "0000af30-0000-1000-8000-00805f9b34fb": true,
};
const PRINTER_NAME_HINT = /(print|thermal|mini|pocket|mxw|c9|gt0|gb0|sc0|mx1|mx0|yt0|pd0|phomemo|paperang)/i;

/** Rank BLE devices that look like supported printers so random peripherals do not drown the picker. */
function isLikelyPrinter(device: { name?: string | null; service_uuids?: string[] }): boolean {
  const services = (device.service_uuids ?? []).map((uuid) => uuid.toLowerCase());
  if (services.some((uuid) => PRINTER_SERVICE_UUIDS[uuid] === true)) return true;
  const name = device.name?.trim();
  if (!name) return false;
  if (resolveProfile({ name }).id !== "generic-cat") return true;
  return PRINTER_NAME_HINT.test(name);
}

function DataRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  tone?: "muted" | "error" | "success";
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/60 py-1.5 last:border-b-0">
      <span className="shrink-0 text-[11px] uppercase tracking-wide text-muted">{label}</span>
      <span
        className={cn(
          "min-w-0 break-words text-right font-mono text-[11.5px] text-fg",
          tone === "muted" && "text-muted",
          tone === "error" && "text-error",
          tone === "success" && "text-success",
        )}
      >
        {value}
      </span>
    </div>
  );
}

export function DevicesPage() {
  const {
    client,
    state,
    mode,
    profile,
    profiles,
    setProfileId,
    webBluetooth,
    connect,
    disconnect,
    reconnect,
    refreshStatus,
    feed,
    testPrint,
    queueJobs,
    cancelAll,
    activeJobId,
    virtualOutput,
    paperOutSim,
    setPaperOutSim,
    daemonStatus,
    daemonInfo,
    checkDaemon,
    daemonDevices,
    scanningDaemon,
    scanDaemonDevices,
    connectDaemonDevice,
  } = usePrinter();
  const { settings, updateSettings } = useSettings();
  const { navigate } = useWorkspace();
  const [selectedDaemonDevice, setSelectedDaemonDevice] = React.useState("");
  const [showAllDaemonDevices, setShowAllDaemonDevices] = React.useState(false);

  const realDaemonDevices = React.useMemo(
    () => daemonDevices.filter((device) => !device.simulated),
    [daemonDevices],
  );
  const likelyDaemonDevices = React.useMemo(
    () => realDaemonDevices.filter(isLikelyPrinter),
    [realDaemonDevices],
  );
  const otherDaemonDevices = React.useMemo(
    () => realDaemonDevices.filter((device) => !isLikelyPrinter(device)),
    [realDaemonDevices],
  );
  const visibleDaemonDevices = React.useMemo(
    () => (showAllDaemonDevices ? realDaemonDevices : likelyDaemonDevices),
    [showAllDaemonDevices, realDaemonDevices, likelyDaemonDevices],
  );
  React.useEffect(() => {
    if (visibleDaemonDevices.some((device) => device.id === selectedDaemonDevice)) return;
    if (visibleDaemonDevices.length > 0) {
      setSelectedDaemonDevice(visibleDaemonDevices[0].id);
    } else if (selectedDaemonDevice) {
      setSelectedDaemonDevice("");
    }
  }, [visibleDaemonDevices, selectedDaemonDevice]);

  const selectedDevice = visibleDaemonDevices.find((device) => device.id === selectedDaemonDevice) ?? null;
  const selectedSelector = selectedDevice ? selectedDevice.name?.trim() || selectedDevice.id : "";
  const selectedSuggestedProfile = selectedDevice?.name?.trim()
    ? resolveProfile({ name: selectedDevice.name.trim() })
    : null;

  const connected = state.connection === "connected";
  const transportMode = settings.transportMode;
  const activeQueueLength = queueJobs.filter(
    (job) => job.status === "pending" || job.status === "ready" || job.status === "transmitting",
  ).length;
  const recentJobs = queueJobs.slice(-5).reverse();
  const recentLogs = state.logs.slice(-12);
  const status = state.status;

  const firmware = findFirmware(daemonInfo);
  const deviceName = connected
    ? state.device?.name ?? (mode === "emulator" ? "OpenPrint Emulator (simulated)" : "Unnamed device")
    : "Not connected";

  const battery =
    status.batteryPercent !== undefined && status.batteryPercent !== null
      ? `${status.batteryPercent}%`
      : "Not exposed";
  const temperature =
    status.temperatureC !== undefined && status.temperatureC !== null
      ? `${status.temperatureC} °C`
      : "Not exposed";
  const paper =
    status.paperOut !== undefined && status.paperOut !== null
      ? status.paperOut
        ? "Out of paper"
        : "OK (reported)"
      : "Not exposed";
  const paused =
    status.paused !== undefined && status.paused !== null
      ? status.paused
        ? "Paused"
        : "Not paused"
      : "Not exposed";
  const busy =
    status.busy !== undefined && status.busy !== null
      ? status.busy
        ? "Busy"
        : "Idle"
      : "Not exposed";

  const feedUnsupported = profile.protocol === "mxw01";

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-fg">Devices</h1>
            <p className="text-[12px] text-muted">
              Connect a physical printer over Web Bluetooth, through the local daemon bridge, or use the simulated emulator. Only reported values are shown.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={mode === "emulator" ? "simulated" : "accent"}>
              {mode === "emulator" ? "Emulator" : mode === "daemon" ? "Local daemon" : "Web Bluetooth"}
            </Badge>
            <Badge tone={connectionTone(state.connection)} data-testid="device-connection-status">
              {state.connection}
            </Badge>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {transportMode === "daemon" ? (
            <Panel className="lg:col-span-2" data-testid="pairing-walkthrough">
              <PanelHeader
                title="Pairing walkthrough"
                subtitle="Four steps from power-on to a test print"
                icon={<ListChecks className="h-4 w-4" />}
                actions={<Badge tone={connected ? "success" : "accent"}>{connected ? "Paired" : "Walkthrough"}</Badge>}
              />
              <div className="grid grid-cols-1 gap-3 p-3 md:grid-cols-2">
                <div className="space-y-1.5 rounded-md border border-border bg-bg/60 p-2.5">
                  <div className="flex items-center gap-2 text-[12px] font-medium text-fg">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-bold text-white">1</span>
                    Prepare the printer
                  </div>
                  <ul className="ml-7 list-disc space-y-1 text-[11.5px] leading-5 text-muted">
                    <li>Charge it, load a 57–58 mm roll and press the power button.</li>
                    <li>
                      Disconnect it from the phone app (iPrint / Fun Print / Tiny Print). Most units accept only one BLE
                      connection at a time.
                    </li>
                    <li>Keep it within about 1 m of this computer.</li>
                    <li>
                      Windows: turn Bluetooth on and, if the printer does not appear or connect, pair it in Settings →
                      Bluetooth &amp; devices → Add device → Bluetooth.
                    </li>
                  </ul>
                </div>

                <div className="space-y-2 rounded-md border border-border bg-bg/60 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px] font-medium text-fg">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-bold text-white">2</span>
                      Find your printer
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      data-testid="walkthrough-scan"
                      disabled={scanningDaemon || connected || state.connection === "connecting"}
                      onClick={() => {
                        setShowAllDaemonDevices(false);
                        void scanDaemonDevices();
                      }}
                    >
                      <RefreshCw className={cn("h-3.5 w-3.5", scanningDaemon && "animate-spin")} />
                      {scanningDaemon ? "Scanning…" : "Scan nearby"}
                    </Button>
                  </div>
                  {connected ? (
                    <p className="text-[11.5px] leading-5 text-success">
                      Connected to {state.device?.name ?? "printer"}. Disconnect in the Connection card if you need to scan
                      for a different printer.
                    </p>
                  ) : realDaemonDevices.length === 0 ? (
                    <p className="text-[11.5px] leading-5 text-muted">
                      Press <span className="font-medium text-fg">Scan nearby</span> to scan for nearby BLE printers
                      (takes up to ~8 seconds). Printers appear here with signal strength and a suggested profile.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {visibleDaemonDevices.length === 0 ? (
                        <p className="text-[11.5px] leading-5 text-muted">
                          No printer-like device found. Make sure it is powered on and disconnected from the phone app,
                          or show all nearby BLE devices.
                        </p>
                      ) : (
                        <div className="space-y-1" role="radiogroup" aria-label="Nearby BLE printers">
                          {visibleDaemonDevices.map((device) => {
                            const label = device.name?.trim() || "Unnamed BLE device";
                            const likely = isLikelyPrinter(device);
                            const suggested = resolveProfile({ name: label });
                            const checked = selectedDaemonDevice === device.id;
                            return (
                              <label
                                key={device.id}
                                className={cn(
                                  "flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-[11.5px]",
                                  checked ? "border-accent bg-accent/10" : "border-border bg-bg",
                                )}
                                title={device.id}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <input
                                    type="radio"
                                    name="daemon-device"
                                    value={device.id}
                                    checked={checked}
                                    onChange={() => setSelectedDaemonDevice(device.id)}
                                  />
                                  <span className={cn("truncate font-medium", likely ? "text-fg" : "text-muted")}>{label}</span>
                                </span>
                                <span className="shrink-0 font-mono text-[10px] text-muted">
                                  {device.rssi !== null && device.rssi !== undefined ? `${device.rssi} dBm · ` : ""}
                                  {likely ? suggested.name : "other device"}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                      {otherDaemonDevices.length > 0 ? (
                        <button
                          type="button"
                          className="text-[10.5px] text-muted underline decoration-dotted underline-offset-2 hover:text-fg"
                          data-testid="walkthrough-show-all"
                          onClick={() => setShowAllDaemonDevices((value) => !value)}
                        >
                          {showAllDaemonDevices
                            ? "Show printers only"
                            : `Show all ${realDaemonDevices.length} nearby devices (${otherDaemonDevices.length} other)`}
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>

                <div className="space-y-2 rounded-md border border-border bg-bg/60 p-2.5">
                  <div className="flex items-center gap-2 text-[12px] font-medium text-fg">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-bold text-white">3</span>
                    Connect
                  </div>
                  <p className="text-[11.5px] leading-5 text-muted">
                    The desktop app fills in the daemon URL and token automatically. If you started the daemon manually,
                    paste its bearer token in the Local daemon card below.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="accent"
                      data-testid="walkthrough-connect"
                      disabled={!selectedDevice || connected || state.connection === "connecting"}
                      onClick={() => {
                        if (selectedSelector) void connectDaemonDevice(selectedSelector);
                      }}
                    >
                      <Cable className="h-3.5 w-3.5" />
                      Connect selected printer
                    </Button>
                    {selectedSuggestedProfile && selectedDevice && isLikelyPrinter(selectedDevice) ? (
                      <span className="font-mono text-[10.5px] text-muted">
                        profile: {selectedSuggestedProfile.id}
                      </span>
                    ) : selectedDevice ? (
                      <span className="font-mono text-[10.5px] text-warning">
                        not recognized as a printer — verify with Test print
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] leading-4 text-muted">
                    Approve the Bluetooth permission prompt the first time. On Windows, allow Bluetooth access and pair
                    the printer in Settings → Bluetooth &amp; devices if connection fails. If the device list is empty,
                    power-cycle the printer and scan again.
                  </p>
                </div>

                <div className="space-y-2 rounded-md border border-border bg-bg/60 p-2.5">
                  <div className="flex items-center gap-2 text-[12px] font-medium text-fg">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-bold text-white">4</span>
                    Test print
                  </div>
                  <p className="text-[11.5px] leading-5 text-muted">
                    Print the built-in alignment page and confirm it is crisp, upright and not mirrored. If it looks wrong,
                    pick another model profile in the Printer profile card and connect again.
                  </p>
                  <Button
                    size="sm"
                    data-testid="walkthrough-test-print"
                    disabled={!connected}
                    onClick={() => void testPrint()}
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Test print
                  </Button>
                  {!connected ? (
                    <p className="text-[11px] text-muted">Connect a printer first; Test print unlocks when paired.</p>
                  ) : null}
                </div>
              </div>
            </Panel>
          ) : null}

          <Panel data-testid="connection-card">
            <PanelHeader
              title="Connection"
              subtitle="Transport mode and printer actions"
              icon={<Bluetooth className="h-4 w-4" />}
              actions={<Badge tone={connectionTone(state.connection)}>{state.connection}</Badge>}
            />
            <div className="space-y-3 p-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant={transportMode === "emulator" ? "default" : "outline"}
                  data-testid="mode-emulator"
                  onClick={() => updateSettings({ transportMode: "emulator" })}
                  aria-pressed={transportMode === "emulator"}
                >
                  Emulator (simulated)
                </Button>
                <Button
                  size="sm"
                  variant={transportMode === "bluetooth" ? "default" : "outline"}
                  data-testid="mode-bluetooth"
                  onClick={() => updateSettings({ transportMode: "bluetooth" })}
                  aria-pressed={transportMode === "bluetooth"}
                >
                  <Bluetooth className="h-3.5 w-3.5" />
                  Web Bluetooth
                </Button>
                <Button
                  size="sm"
                  variant={transportMode === "daemon" ? "default" : "outline"}
                  data-testid="mode-daemon"
                  onClick={() => updateSettings({ transportMode: "daemon" })}
                  aria-pressed={transportMode === "daemon"}
                >
                  <Server className="h-3.5 w-3.5" />
                  Local daemon
                </Button>
              </div>

              {transportMode === "daemon" ? (
                <div
                  className="flex items-start gap-2 rounded-md border border-border bg-bg/60 p-2.5 text-[11.5px] leading-5 text-fg"
                  data-testid="daemon-mode-info"
                >
                  <Server className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                  <div>
                    <div className="font-medium text-fg">Browser → local daemon → BLE printer</div>
                    <p className="text-muted">
                      The browser uploads the rendered 1-bit raster to the daemon, which transmits it using its native BLE
                      transport and configured device/profile. No browser Bluetooth chooser is required. In the desktop app
                      the daemon URL and token are filled in automatically.
                    </p>
                    {!settings.daemonToken.trim() ? (
                      <p className="mt-1 text-warning">
                        No daemon bearer token is configured yet. Paste the token printed by{" "}
                        <code className="font-mono text-fg">openprint serve</code> in the Local daemon card below, then press
                        Connect.
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {transportMode === "bluetooth" && !webBluetooth.supported ? (
                <div
                  className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-[11.5px] leading-5 text-fg"
                  data-testid="bluetooth-unsupported"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  <div>
                    <div className="font-medium text-warning">Web Bluetooth unavailable</div>
                    <p className="text-muted">
                      {webBluetooth.reason ?? "This browser or context does not support Web Bluetooth."}
                    </p>
                    <p className="mt-1 text-muted">
                      Fall back to the optional local daemon card below: run{" "}
                      <code className="font-mono text-fg">openprint serve</code> (default{" "}
                      <code className="font-mono text-fg">http://127.0.0.1:8732</code>) and paste the bearer token from its
                      startup banner.
                    </p>
                  </div>
                </div>
              ) : null}

              {transportMode === "bluetooth" && webBluetooth.supported ? (
                <div className="flex items-center gap-2 rounded-md border border-border bg-bg/60 px-2.5 py-2 text-[11px] text-muted">
                  <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                  Web Bluetooth is available in this secure context. Device selection opens a browser chooser.
                </div>
              ) : null}

              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="accent" data-testid="device-connect" onClick={() => void connect()}>
                  <Cable className="h-3.5 w-3.5" />
                  Connect
                </Button>
                <Button size="sm" data-testid="device-disconnect" onClick={() => void disconnect()}>
                  <Unplug className="h-3.5 w-3.5" />
                  Disconnect
                </Button>
                <Button size="sm" data-testid="device-reconnect" onClick={() => void reconnect()}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reconnect
                </Button>
                <Button size="sm" data-testid="device-refresh-status" onClick={() => void refreshStatus()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh status
                </Button>
                <Button size="sm" data-testid="device-test-print" onClick={() => void testPrint()}>
                  <Printer className="h-3.5 w-3.5" />
                  Test print
                </Button>
                <Button
                  size="sm"
                  data-testid="device-feed"
                  disabled={feedUnsupported}
                  title={
                    feedUnsupported
                      ? "Feed is only supported on the common 51 78 family; use blank rows at the end of a job on MXW01."
                      : undefined
                  }
                  onClick={() => void feed(5)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Feed paper
                </Button>
                <Button size="sm" data-testid="device-cancel-queue" onClick={() => cancelAll()}>
                  <Trash2 className="h-3.5 w-3.5" />
                  Cancel queued jobs
                </Button>
                {state.busy ? (
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid="device-stop"
                    onClick={() => client.cancelCurrent()}
                  >
                    Stop printing
                  </Button>
                ) : null}
              </div>
              {feedUnsupported ? (
                <p className="text-[11px] leading-4 text-muted">
                  Feed is only supported on the common 51 78 family. The MXW01/C9 profile does not document a standalone
                  paper-feed command; add trailing blank rows to a job instead.
                </p>
              ) : (
                <p className="text-[11px] leading-4 text-muted">
                  Feed advances the printer by 5 lines (about 120 dot rows) using the documented common 51 78 command.
                </p>
              )}
            </div>
          </Panel>

          <Panel data-testid="profile-card">
            <PanelHeader
              title="Printer profile"
              subtitle="Protocol facts, pacing and evidence"
              icon={<Printer className="h-4 w-4" />}
              actions={<Badge tone={EVIDENCE_TONE[profile.evidence]}>{profile.evidence}</Badge>}
            />
            <div className="space-y-3 p-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Model profile</span>
                <select
                  className={selectClass}
                  value={profile.id}
                  onChange={(event) => setProfileId(event.target.value)}
                  data-testid="profile-select"
                >
                  {profiles.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.protocol}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid grid-cols-2 gap-x-4">
                <DataRow label="Name" value={profile.name} />
                <DataRow label="Protocol" value={profile.protocol} />
                <DataRow label="Evidence" value={profile.evidence} />
                <DataRow label="Head width" value={`${profile.widthPx} px`} />
                <DataRow label="Density" value={`${profile.dpi} dpi`} />
                <DataRow label="Chunk size" value={`${profile.chunkSize} bytes`} />
                <DataRow label="Write delay" value={`${profile.writeDelayMs} ms`} />
                <DataRow label="Flow control" value={profile.flowControl ? "Enabled" : "Disabled"} />
              </div>
              <p className="rounded-md border border-border bg-bg/60 p-2.5 text-[11px] leading-5 text-muted">
                {profile.notes || "No additional notes for this profile."}
              </p>
              <p className="text-[10.5px] leading-4 text-muted">
                Capabilities are intentionally limited to fields documented by the profile. Nothing is inferred from the
                connection alone.
              </p>
            </div>
          </Panel>

          <Panel className="lg:col-span-2" data-testid="dashboard-card">
            <PanelHeader
              title="Device dashboard"
              subtitle="Only values actually reported by the device or daemon"
              icon={<Info className="h-4 w-4" />}
            />
            <div className="grid grid-cols-1 gap-x-6 p-3 sm:grid-cols-2">
              <div>
                <DataRow label="Device" value={deviceName} tone={connected ? undefined : "muted"} />
                <DataRow label="Transport" value={mode === "emulator" ? "Simulated" : mode === "daemon" ? "Local daemon → BLE" : "Bluetooth LE"} />
                <DataRow label="Protocol" value={profile.protocol} />
                <DataRow label="Printer model" value={profile.name} />
                <DataRow
                  label="Firmware"
                  value={firmware ?? "Not exposed by this protocol"}
                  tone={firmware ? undefined : "muted"}
                />
                <DataRow label="Battery" value={battery} tone={battery === "Not exposed" ? "muted" : undefined} />
                <DataRow
                  label="Temperature"
                  value={temperature}
                  tone={temperature === "Not exposed" ? "muted" : undefined}
                />
              </div>
              <div>
                <DataRow label="Paper" value={paper} tone={paper === "Not exposed" ? "muted" : undefined} />
                <DataRow label="Paused" value={paused} tone={paused === "Not exposed" ? "muted" : undefined} />
                <DataRow label="Reported busy" value={busy} tone={busy === "Not exposed" ? "muted" : undefined} />
                <DataRow
                  label="Current job"
                  value={
                    state.busy
                      ? `${Math.round(state.progress * 100)}% · ${formatBytes(state.bytesTransmitted)}`
                      : activeJobId ?? "Idle"
                  }
                />
                <DataRow label="Queue length" value={activeQueueLength} />
                <DataRow
                  label="Bytes transmitted"
                  value={
                    <span title={`${state.bytesTransmitted} bytes`}>{formatBytes(state.bytesTransmitted)}</span>
                  }
                />
                <DataRow
                  label="Last error"
                  value={state.lastError ?? "None"}
                  tone={state.lastError ? "error" : "muted"}
                />
              </div>
            </div>
            <div className="border-t border-border px-3 py-2.5">
              <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">Recent jobs</div>
              {recentJobs.length === 0 ? (
                <p className="text-[11.5px] text-muted">No jobs in the queue yet.</p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {recentJobs.map((job) => {
                    const label =
                      typeof job.meta?.label === "string" && job.meta.label.trim()
                        ? job.meta.label
                        : job.source || job.contentType;
                    return (
                      <li key={job.id} className="flex items-center justify-between gap-2 py-1.5 text-[11.5px]">
                        <div className="flex min-w-0 items-center gap-2">
                          <Badge tone={JOB_STATUS_TONE[job.status] ?? "neutral"}>{job.status}</Badge>
                          <span className="truncate text-fg">{label}</span>
                        </div>
                        <span className="shrink-0 font-mono text-[10.5px] text-muted">{formatDateTime(job.createdAt)}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Panel>

          {mode === "emulator" ? (
            <Panel className="lg:col-span-2" data-testid="emulator-card">
              <PanelHeader
                title="Emulator"
                subtitle="Virtual printer that decodes real protocol frames"
                icon={<Cable className="h-4 w-4" />}
                actions={<Badge tone="simulated">Simulated</Badge>}
              />
              <div className="space-y-3 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#7c5cff]/40 bg-[#7c5cff]/10 px-2.5 py-2">
                  <div className="flex items-center gap-2 text-[11.5px] text-fg">
                    <Badge tone="simulated">Simulated device</Badge>
                    Nothing is sent to physical hardware.
                  </div>
                  <TestIdToggle
                    testId="device-paper-out"
                    checked={paperOutSim}
                    onChange={setPaperOutSim}
                    label="Simulate out of paper"
                  />
                </div>
                <p className="text-[11px] leading-4 text-muted">
                  When out of paper is simulated, the virtual printer rejects jobs or pauses until the condition is cleared.
                  Nothing leaves this browser tab.
                </p>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
                  <div>
                    {virtualOutput?.bitmap ? (
                      <PaperPreview
                        bitmap={virtualOutput.bitmap as PackedBitmap}
                        zoom={2}
                        maxHeightClass="max-h-[420px]"
                      />
                    ) : (
                      <div className="flex min-h-[160px] items-center justify-center rounded-md border border-dashed border-border px-4 py-6 text-center text-[11.5px] text-muted">
                        Print a job to see the reconstructed dots.
                      </div>
                    )}
                  </div>
                  <div>
                    {virtualOutput ? (
                      <div className="space-y-1">
                        <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted">
                          Last reconstructed virtual paper
                        </div>
                        <DataRow label="Mode" value={virtualOutput.mode} />
                        <DataRow
                          label="Rows received"
                          value={`${virtualOutput.rowsReceived} / ${
                            virtualOutput.expectedRows !== null ? virtualOutput.expectedRows : "unknown"
                          }`}
                        />
                        <DataRow label="Density" value={virtualOutput.density !== null ? String(virtualOutput.density) : "Not reported"} />
                        <DataRow label="Feed rows" value={virtualOutput.feedRows} />
                        <DataRow label="Dimensions" value={`${virtualOutput.width} × ${virtualOutput.height} px`} />
                        <DataRow label="Job complete" value={virtualOutput.jobComplete ? "yes" : "no"} />
                        <DataRow label="Simulated" value="true" />
                      </div>
                    ) : (
                      <p className="text-[11.5px] leading-5 text-muted">
                        No reconstructed output yet. Run a test print or send a job while the emulator is connected.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </Panel>
          ) : null}

          <Panel id="daemon-fallback" data-testid="daemon-card">
            <PanelHeader
              title="Local daemon fallback"
              subtitle="Optional bridge for browsers without Web Bluetooth"
              icon={<Server className="h-4 w-4" />}
              actions={<Badge tone={DAEMON_TONE[daemonStatus]} data-testid="daemon-status">{daemonStatus}</Badge>}
            />
            <div className="space-y-3 p-3">
              <p className="text-[11px] leading-5 text-muted">
                Optional fallback for Safari, mobile browsers, Bluetooth Classic printers, or hardware Web Bluetooth cannot
                reach. The daemon binds to localhost, requires a Bearer token, and remote access is disabled by default.
              </p>
              <div className="rounded-md border border-border bg-bg/60 p-2 font-mono text-[10.5px] leading-5 text-muted">
                <div>
                  <span className="text-fg">openprint serve</span> · default http://127.0.0.1:8732
                </div>
                <div>Token: printed in the daemon startup banner</div>
              </div>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Daemon URL</span>
                <input
                  className={inputClass}
                  type="url"
                  value={settings.daemonUrl}
                  onChange={(event) => updateSettings({ daemonUrl: event.target.value })}
                  placeholder="http://127.0.0.1:8732"
                  data-testid="daemon-url"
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
                  data-testid="daemon-token"
                />
              </label>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  data-testid="daemon-check"
                  disabled={daemonStatus === "checking"}
                  onClick={() => void checkDaemon()}
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", daemonStatus === "checking" && "animate-spin")} />
                  Check daemon
                </Button>
                {daemonStatus === "online" ? (
                  <span className="flex items-center gap-1 text-[11px] text-success">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Daemon reachable
                  </span>
                ) : null}
                {daemonStatus === "offline" ? (
                  <span className="flex items-center gap-1 text-[11px] text-error">
                    <XCircle className="h-3.5 w-3.5" /> Daemon unreachable
                  </span>
                ) : null}
              </div>
              {daemonInfo !== null ? (
                <pre className="thin-scroll max-h-48 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[10.5px] leading-5 text-fg">
                  {prettyValue(daemonInfo)}
                </pre>
              ) : null}
            </div>
          </Panel>

          <Panel data-testid="diagnostics-card">
            <PanelHeader
              title="Diagnostics"
              subtitle="Last 12 transport log entries (memory only)"
              icon={<Terminal className="h-4 w-4" />}
              actions={
                <Button size="xs" variant="ghost" onClick={() => navigate("developer")}>
                  Open developer tools
                </Button>
              }
            />
            <div className="p-3">
              {recentLogs.length === 0 ? (
                <p className="text-[11.5px] text-muted">No transport log entries yet. Connect or print to see frames.</p>
              ) : (
                <ul className="thin-scroll max-h-64 space-y-0.5 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[10.5px] leading-5">
                  {recentLogs.map((entry, index) => {
                    const tone =
                      entry.direction === "tx"
                        ? "text-accent"
                        : entry.direction === "rx"
                          ? "text-success"
                          : entry.direction === "error"
                            ? "text-error"
                            : "text-muted";
                    return (
                      <li key={`${entry.timestamp}-${index}`} className="flex items-start gap-2">
                        <span className="shrink-0 text-muted">{formatTime(entry.timestamp)}</span>
                        <span className={cn("w-7 shrink-0 uppercase", tone)}>{entry.direction}</span>
                        <span className="w-12 shrink-0 text-muted">{entry.channel ?? "—"}</span>
                        <span className="min-w-0 flex-1 break-all text-fg">
                          {entry.data && entry.data.length > 0
                            ? `${hex(entry.data.slice(0, 24))}${entry.data.length > 24 ? " …" : ""}`
                            : entry.message}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
