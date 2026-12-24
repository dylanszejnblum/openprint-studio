"use client";

import * as React from "react";
import {
  AlertTriangle,
  Bluetooth,
  ChevronRight,
  CircleStop,
  Cpu,
  Loader2,
  PlugZap,
  Printer,
  RefreshCw,
  Unplug,
  X,
} from "lucide-react";
import { estimatePaper, type PackedBitmap } from "@openprint/protocol";
import type { RasterSettings } from "@openprint/raster";
import {
  Badge,
  Button,
  Divider,
  EmptyState,
  Field,
  Kbd,
  Slider,
  Toggle,
  cn,
  selectClass,
} from "@openprint/ui";
import { formatBytes, formatDuration, formatMm } from "@/lib/format";
import { usePrinter } from "@/state/PrinterContext";
import { useToast } from "@/state/ToastContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import { SideSection } from "./ThreePanel";

export interface PrintPanelProps {
  bitmap: PackedBitmap | null;
  label: string;
  source?: string;
  contentType?: string;
  textPreview?: string;
  rasterSettings?: RasterSettings;
  extraControls?: React.ReactNode;
  extraControlsTitle?: string;
}

const STATUS_LABELS: Record<string, string> = {
  pending: "Queued",
  rendering: "Rendering",
  ready: "Ready",
  transmitting: "Sending",
  transmitted: "Transmitted",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

function statusTone(status: string): "neutral" | "accent" | "success" | "warning" | "error" {
  if (status === "completed" || status === "transmitted") return "success";
  if (status === "failed") return "error";
  if (status === "transmitting" || status === "rendering") return "accent";
  if (status === "pending" || status === "ready") return "warning";
  return "neutral";
}

export function PrintPanel({
  bitmap,
  label,
  source = "studio",
  contentType = "application/x-openprint-composition",
  textPreview,
  rasterSettings,
  extraControls,
  extraControlsTitle = "Rendering",
}: PrintPanelProps) {
  const printer = usePrinter();
  const { toast } = useToast();
  const { navigate } = useWorkspace();
  const {
    state,
    profile,
    profiles,
    setProfileId,
    encodeControls,
    setEncodeControls,
    connect,
    disconnect,
    reconnect,
    queueJobs,
    queuePaused,
    setQueuePaused,
    enqueuePrint,
    cancelJob,
    client,
    mode,
  } = printer;
  const [submitting, setSubmitting] = React.useState(false);
  const connected = state.connection === "connected";
  const connecting = state.connection === "connecting" || state.connection === "reconnecting";

  const opts = React.useMemo(
    () => ({
      density: encodeControls.density,
      energy: encodeControls.energy,
      speed: encodeControls.speed,
      feedRows: encodeControls.feedRows,
      rle: encodeControls.rle,
      quality: encodeControls.quality,
    }),
    [encodeControls],
  );

  const estimate = React.useMemo(() => {
    if (!bitmap) return null;
    try {
      if (bitmap.width !== profile.widthPx) return null;
      return estimatePaper(bitmap, profile, opts);
    } catch {
      return null;
    }
  }, [bitmap, profile, opts]);

  const widthMismatch = bitmap !== null && bitmap.width !== profile.widthPx;
  const pendingCount = queueJobs.filter((j) => j.status === "pending" || j.status === "ready").length;

  const doPrint = React.useCallback(async () => {
    if (!bitmap) {
      toast("Nothing to print yet.", "info");
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      if (!client.connected) {
        await connect();
        if (!client.connected) return;
      }
      await enqueuePrint(bitmap, {
        label,
        source,
        contentType,
        textPreview,
        rasterSettings: rasterSettings as Record<string, unknown> | undefined,
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setSubmitting(false);
    }
  }, [bitmap, submitting, client, connect, enqueuePrint, label, source, contentType, textPreview, rasterSettings, toast]);

  const printRef = React.useRef(doPrint);
  printRef.current = doPrint;
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        const target = event.target as HTMLElement | null;
        if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
        event.preventDefault();
        void printRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const recentJobs = React.useMemo(() => {
    const active = queueJobs.filter((j) => j.status === "transmitting" || j.status === "rendering");
    const queued = queueJobs.filter((j) => j.status === "pending" || j.status === "ready");
    const done = queueJobs.filter((j) => !active.includes(j) && !queued.includes(j)).slice(-4).reverse();
    return [...active, ...queued, ...done].slice(0, 6);
  }, [queueJobs]);

  return (
    <div className="flex min-h-0 flex-col">
      {extraControls ? (
        <SideSection title={extraControlsTitle}>{extraControls}</SideSection>
      ) : null}

      <SideSection title="Printer">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "inline-block h-2 w-2 shrink-0 rounded-full",
                connected ? (mode === "emulator" ? "bg-[#8f7bff]" : "bg-success") : connecting ? "bg-warning" : "bg-muted/50",
              )}
            />
            <div className="min-w-0">
              <div className="truncate text-[12px] font-medium text-fg">
                {connected
                  ? mode === "emulator"
                    ? "OpenPrint Emulator"
                    : state.device?.name ?? (mode === "daemon" ? "Daemon printer" : "BLE printer")
                  : connecting
                    ? "Connecting…"
                    : "Not connected"}
              </div>
              <div className="truncate font-mono text-[10px] text-muted">
                {connected
                  ? `${profile.protocol} · ${mode === "emulator" ? "simulated" : mode === "daemon" ? "local daemon" : "BLE"}`
                  : mode === "emulator"
                    ? "Virtual printer ready"
                    : mode === "daemon"
                      ? "Local daemon → BLE"
                      : "Web Bluetooth"}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {mode === "emulator" ? (
              <Badge tone="simulated">Sim</Badge>
            ) : mode === "daemon" ? (
              <Badge tone={connected ? "success" : "neutral"}>Bridge</Badge>
            ) : (
              <Badge tone={connected ? "success" : "neutral"}>BLE</Badge>
            )}
          </div>
        </div>

        {mode === "bluetooth" && !printer.webBluetooth.supported ? (
          <div className="rounded-md border border-warning/40 bg-warning/10 p-2 text-[11px] leading-4 text-fg">
            {printer.webBluetooth.reason}
          </div>
        ) : null}

        <Field label="Printer profile" htmlFor="print-profile">
          <select
            id="print-profile"
            className={selectClass}
            value={profile.id}
            onChange={(e) => setProfileId(e.target.value)}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        {profile.id === "c9-mxw01" || profile.id === "generic-cat" ? (
          <p className="text-[11px] leading-4 text-muted">{profile.notes}</p>
        ) : null}

        <div className="flex items-center gap-1.5">
          {!connected ? (
            <Button variant="outline" size="sm" className="flex-1" onClick={() => void connect()} disabled={connecting} data-testid="connect-printer">
              {connecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : mode === "emulator" ? <PlugZap className="h-3.5 w-3.5" /> : <Bluetooth className="h-3.5 w-3.5" />}
              {connecting ? "Connecting" : mode === "emulator" ? "Reconnect emulator" : mode === "daemon" ? "Connect via daemon" : "Connect printer"}
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" className="flex-1" onClick={() => void disconnect()} data-testid="disconnect-printer">
                <Unplug className="h-3.5 w-3.5" /> Disconnect
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={() => void reconnect()} aria-label="Reconnect printer" title="Reconnect">
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={() => navigate("devices")}
          className="flex w-full items-center justify-between text-[11px] text-muted hover:text-fg"
        >
          Device dashboard, feed &amp; diagnostics
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </SideSection>

      <SideSection title="Output estimate">
        {estimate ? (
          <div className="space-y-2">
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 font-mono text-[11px]">
              <dt className="text-muted">Printable width</dt>
              <dd className="text-right text-fg">{estimate.paperWidthMm.toFixed(1)} mm</dd>
              <dt className="text-muted">Raster</dt>
              <dd className="text-right text-fg">
                {bitmap!.width} × {bitmap!.height} px
              </dd>
              <dt className="text-muted">Paper length</dt>
              <dd className="text-right font-semibold text-fg">{formatMm(estimate.paperLengthMm)}</dd>
              <dt className="text-muted">Rows incl. feed</dt>
              <dd className="text-right text-fg">{estimate.rows}</dd>
              <dt className="text-muted">Transmission</dt>
              <dd className="text-right text-fg">{formatBytes(estimate.bytes)}</dd>
              <dt className="text-muted">Est. duration</dt>
              <dd className="text-right text-fg">{formatDuration(estimate.estimatedSeconds)}</dd>
              <dt className="text-muted">Black coverage</dt>
              <dd className="text-right text-fg">{estimate.blackPercent.toFixed(1)}%</dd>
            </dl>
            {widthMismatch ? (
              <div className="flex gap-1.5 rounded-md border border-error/40 bg-error/10 p-2 text-[11px] leading-4 text-fg">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error" />
                Raster width {bitmap!.width}px does not match the profile width {profile.widthPx}px. Re-render before printing.
              </div>
            ) : null}
            {estimate.highDensity ? (
              <div className="flex gap-1.5 rounded-md border border-warning/40 bg-warning/10 p-2 text-[11px] leading-4 text-fg">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                High density ({estimate.blackPercent.toFixed(0)}% black): thermal head may run hot. Consider a lighter dithering setting.
              </div>
            ) : null}
            {estimate.longJob ? (
              <div className="flex gap-1.5 rounded-md border border-warning/40 bg-warning/10 p-2 text-[11px] leading-4 text-fg">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                Long job ({formatMm(estimate.paperLengthMm)}). Check paper roll length before printing.
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-[11px] text-muted">Render content to see paper consumption and transmission estimates.</p>
        )}
      </SideSection>

      <SideSection title="Encode settings">
        {mode === "daemon" ? (
          <p className="text-[11px] leading-4 text-muted">
            In Local daemon mode the daemon&apos;s configured profile controls energy, speed, feed and density. The web UI
            uploads the exact 1-bit raster shown in the preview, so what you see is still what is transmitted.
          </p>
        ) : profile.protocol === "mxw01" ? (
          <>
            <Field label="Intensity" htmlFor="encode-density" right={`${encodeControls.density} / 255`}>
              <Slider
                id="encode-density"
                min={0}
                max={255}
                value={encodeControls.density}
                onValueChange={(v) => setEncodeControls({ density: v })}
              />
            </Field>
            <p className="text-[11px] leading-4 text-muted">
              MXW01 <code className="font-mono">A2</code> intensity byte. Reference value 93 (0x5D). Higher is darker; hardware
              tolerances vary, so adjust with the test print.
            </p>
          </>
        ) : (
          <>
            <Field label="Thermal energy" htmlFor="encode-energy" right={String(encodeControls.energy)}>
              <Slider
                id="encode-energy"
                min={4000}
                max={30000}
                step={500}
                value={encodeControls.energy}
                onValueChange={(v) => setEncodeControls({ energy: v })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Speed" htmlFor="encode-speed" right={String(encodeControls.speed)}>
                <Slider
                  id="encode-speed"
                  min={10}
                  max={40}
                  value={encodeControls.speed}
                  onValueChange={(v) => setEncodeControls({ speed: v })}
                />
              </Field>
              <Field label="Feed rows" htmlFor="encode-feed" right={String(encodeControls.feedRows)}>
                <Slider
                  id="encode-feed"
                  min={0}
                  max={200}
                  step={8}
                  value={encodeControls.feedRows}
                  onValueChange={(v) => setEncodeControls({ feedRows: v })}
                />
              </Field>
            </div>
            <div className="flex items-center justify-between gap-2">
              <Field label="Quality byte" htmlFor="encode-quality" className="flex-1">
                <select
                  id="encode-quality"
                  className={selectClass}
                  value={encodeControls.quality}
                  onChange={(e) => setEncodeControls({ quality: Number(e.target.value) })}
                >
                  {[0x31, 0x32, 0x33, 0x34, 0x35].map((q) => (
                    <option key={q} value={q}>
                      Quality {q - 0x30} (0x{q.toString(16).toUpperCase()})
                    </option>
                  ))}
                </select>
              </Field>
              <div className="pt-4">
                <Toggle checked={encodeControls.rle} onChange={(v) => setEncodeControls({ rle: v })} label="RLE" />
              </div>
            </div>
            <p className="text-[11px] leading-4 text-muted">
              Energy, speed and quality are firmware-dependent. Defaults follow documented reference sequences;
              OpenPrint never sweeps unknown hardware.
            </p>
          </>
        )}
      </SideSection>

      <div className="sticky bottom-0 space-y-2 border-t border-border bg-surface/95 px-3 py-3 backdrop-blur">
        {state.busy ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[10px] text-muted">
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3 w-3 animate-spin" /> Transmitting {Math.round(state.progress * 100)}%
              </span>
              <span>{formatBytes(state.bytesTransmitted)}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-accent transition-[width] duration-150" style={{ width: `${Math.round(state.progress * 100)}%` }} />
            </div>
          </div>
        ) : null}
        <Button
          variant="accent"
          size="md"
          className="w-full justify-between"
          onClick={() => void doPrint()}
          disabled={!bitmap || submitting || widthMismatch || state.busy || connect === undefined}
          data-testid="print-button"
        >
          <span className="flex items-center gap-2">
            {submitting || connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
            {!connected ? "Connect & print" : "Print"}
            {estimate ? <span className="font-mono text-[11px] opacity-80">· {formatMm(estimate.paperLengthMm)}</span> : null}
          </span>
          <Kbd className="hidden border-transparent bg-black/10 text-current sm:inline-flex">⌘↵</Kbd>
        </Button>
        <div className="flex items-center justify-between gap-2">
          {state.busy ? (
            <Button variant="danger" size="sm" className="flex-1" onClick={() => client.cancelCurrent()} data-testid="stop-printing">
              <CircleStop className="h-3.5 w-3.5" /> Stop printing
            </Button>
          ) : (
            <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted">
              <Cpu className="h-3 w-3" />
              {mode === "emulator"
                ? "Simulated output — no physical printing"
                : mode === "daemon"
                  ? "Transmitted via local daemon → BLE"
                  : "Direct browser → BLE GATT"}
            </div>
          )}
        </div>
      </div>

      <SideSection
        title={`Queue${queueJobs.length ? ` (${queueJobs.length})` : ""}`}
        action={
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setQueuePaused(!queuePaused)}
              className="rounded px-1.5 py-0.5 font-mono text-[10px] text-muted hover:bg-surface-2 hover:text-fg"
              title={queuePaused ? "Resume queue" : "Pause queue"}
            >
              {queuePaused ? "Resume" : "Pause"}
            </button>
            <button
              type="button"
              onClick={() => navigate("history")}
              className="flex items-center rounded px-1 py-0.5 font-mono text-[10px] text-muted hover:bg-surface-2 hover:text-fg"
            >
              History <ChevronRight className="h-3 w-3" />
            </button>
          </div>
        }
      >
        {queuePaused ? (
          <div className="rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[11px] text-fg">
            Queue paused — {pendingCount} job{pendingCount === 1 ? "" : "s"} waiting.
          </div>
        ) : null}
        {recentJobs.length === 0 ? (
          <EmptyState title="No print jobs yet" description="Render something and press Print. Jobs are tracked locally." />
        ) : (
          <ul className="space-y-1.5" data-testid="queue-list">
            {recentJobs.map((job) => (
              <li key={job.id} className="rounded-md border border-border bg-bg p-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[12px] text-fg">{String((job.meta as { label?: string } | undefined)?.label ?? job.source)}</div>
                    <div className="font-mono text-[10px] text-muted">
                      {job.paperLengthMm ? formatMm(job.paperLengthMm) : "—"} · {job.profileId}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Badge tone={statusTone(job.status)}>{STATUS_LABELS[job.status] ?? job.status}</Badge>
                    {job.status === "pending" || job.status === "ready" || job.status === "transmitting" ? (
                      <button
                        type="button"
                        aria-label="Cancel job"
                        className="rounded p-0.5 text-muted hover:bg-surface-2 hover:text-error"
                        onClick={() => cancelJob(job.id)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
                {job.status === "transmitting" ? (
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full bg-accent" style={{ width: `${Math.round(job.progress * 100)}%` }} />
                  </div>
                ) : null}
                {job.error ? <div className="mt-1 text-[10px] leading-4 text-error">{job.error}</div> : null}
              </li>
            ))}
          </ul>
        )}
        <Divider className="mt-1" />
        <p className="pt-1 text-[10px] leading-4 text-muted">
          Completed = printer acknowledged (MXW01 <code className="font-mono">AA</code>). Transmitted = bytes sent; the 51 78
          family has no completion acknowledgment.
        </p>
      </SideSection>
    </div>
  );
}

export { STATUS_LABELS, statusTone };
