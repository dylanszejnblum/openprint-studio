"use client";

import * as React from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Binary,
  Cable,
  Clock,
  Download,
  FileJson,
  Hash,
  Info,
  Radio,
  Send,
  Server,
  SlidersHorizontal,
  Terminal,
} from "lucide-react";
import {
  cloneProfile,
  crc8,
  describeCommand,
  estimatePaper,
  hex,
  parseFrames,
  type EncodeOptions,
  type PackedBitmap,
  type PaperEstimate,
  type ParsedFrame,
  type PrinterProfile,
} from "@openprint/protocol";
import {
  decodeHex,
  type GattServiceInfo,
  type PrinterClient,
  type ReconstructedOutput,
  type TransportLogEntry,
} from "@openprint/bluetooth";
import { countBit } from "@openprint/raster";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Panel,
  PanelHeader,
  Tabs,
  Toggle,
  cn,
  inputClass,
  selectClass,
  textareaClass,
} from "@openprint/ui";
import { usePrinter, type EncodeControls } from "@/state/PrinterContext";
import { useToast, type ToastTone } from "@/state/ToastContext";
import { useWorkspace, type ActiveOutput } from "@/state/WorkspaceContext";
import { downloadText, clamp, formatBytes, formatTime } from "@/lib/format";
import { PaperPreview } from "./PaperPreview";

const DEV_MODE_KEY = "openprint-developer-mode";

type VirtualOutput = ReconstructedOutput | null;

function truncateHex(data: Uint8Array | undefined, maxBytes: number): string {
  if (!data || data.length === 0) return "—";
  if (data.length <= maxBytes) return hex(data);
  return `${hex(data.slice(0, maxBytes))} …`;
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

function MetaRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/60 py-1.5 last:border-b-0">
      <span className="shrink-0 text-[11px] uppercase tracking-wide text-muted">{label}</span>
      <span className="min-w-0 break-words text-right font-mono text-[11px] text-fg">{value}</span>
    </div>
  );
}

function GattExplorerCard({
  services,
  onRefresh,
}: {
  services: GattServiceInfo[];
  onRefresh: () => void;
}) {
  return (
    <Panel data-testid="dev-gatt-card">
      <PanelHeader
        title="GATT service explorer"
        subtitle={`${services.length} service${services.length === 1 ? "" : "s"} discovered`}
        icon={<Cable className="h-4 w-4" />}
        actions={
          <Button size="xs" variant="ghost" onClick={onRefresh} data-testid="dev-gatt-refresh">
            Refresh
          </Button>
        }
      />
      <div className="p-3">
        {services.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-4 text-[11.5px] leading-5 text-muted">
            No GATT services available. Web Bluetooth devices populate this list after a successful connection. The
            emulator has no real GATT — only a simulated transport.
          </p>
        ) : (
          <div className="thin-scroll max-h-[320px] space-y-2 overflow-auto">
            {services.map((service) => (
              <div key={service.uuid} className="rounded-md border border-border bg-bg/50 p-2">
                <div className="break-all font-mono text-[10.5px] font-medium text-fg">{service.uuid}</div>
                {service.characteristics.length === 0 ? (
                  <div className="mt-1 text-[10.5px] text-muted">No characteristics reported.</div>
                ) : (
                  <ul className="mt-1.5 space-y-1.5">
                    {service.characteristics.map((characteristic) => (
                      <li key={characteristic.uuid} className="flex flex-wrap items-center gap-1.5">
                        <span className="break-all font-mono text-[10px] text-muted">{characteristic.uuid}</span>
                        {characteristic.properties.length === 0 ? (
                          <span className="text-[10px] text-muted">no properties</span>
                        ) : (
                          characteristic.properties.map((property) => (
                            <Badge key={property} tone="neutral">
                              {property}
                            </Badge>
                          ))
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

function NotificationMonitorCard({
  logs,
  profile,
}: {
  logs: TransportLogEntry[];
  profile: PrinterProfile;
}) {
  const rxLogs = React.useMemo(() => logs.filter((entry) => entry.direction === "rx").slice(-30), [logs]);

  const decoded = React.useMemo(
    () =>
      rxLogs.map((log) => {
        let frames: ParsedFrame[] = [];
        let errors: string[] = [];
        if (log.data && log.data.length > 0) {
          try {
            const parsed = parseFrames(log.data, profile.protocol, {
              validateCrc: profile.protocol === "cat-51-78",
            });
            frames = parsed.frames;
            errors = parsed.errors;
          } catch (error) {
            errors = [error instanceof Error ? error.message : String(error)];
          }
        }
        return { log, frames, errors };
      }),
    [rxLogs, profile.protocol],
  );

  return (
    <Panel data-testid="dev-notification-card">
      <PanelHeader
        title="Notification monitor"
        subtitle={`Last ${rxLogs.length} RX notification${rxLogs.length === 1 ? "" : "s"} decoded as ${profile.protocol}`}
        icon={<Radio className="h-4 w-4" />}
      />
      <div className="p-3">
        {decoded.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-4 text-[11.5px] leading-5 text-muted">
            No RX notifications yet. Connect, query status, or run a print to see incoming frames here.
          </p>
        ) : (
          <div className="thin-scroll max-h-[360px] space-y-2 overflow-auto">
            {decoded.map(({ log, frames, errors }, index) => (
              <div
                key={`${log.timestamp}-${index}`}
                className="rounded-md border border-border bg-bg/50 p-2"
              >
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-muted">
                  <Clock className="h-3 w-3" />
                  <span>{formatTime(log.timestamp)}</span>
                  <span>·</span>
                  <span>channel {log.channel ?? "unknown"}</span>
                  <span>·</span>
                  <span>{log.data?.length ?? 0} bytes</span>
                </div>
                {frames.length > 0 ? (
                  <div className="mt-1.5 space-y-1.5">
                    {frames.map((frame, frameIndex) => (
                      <div
                        key={frameIndex}
                        className="rounded border border-border/80 bg-surface p-1.5"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                          <Badge tone={frame.crcValid ? "success" : "error"}>
                            {frame.crcValid ? "CRC OK" : "CRC INVALID"}
                          </Badge>
                          <span className="text-fg">
                            cmd 0x{frame.command.toString(16).padStart(2, "0").toUpperCase()}
                          </span>
                          <span className="text-muted">{describeCommand(profile.protocol, frame.command)}</span>
                          <span className="text-muted">payload {frame.payload.length} B</span>
                        </div>
                        <div
                          className="mt-1 break-all font-mono text-[10px] leading-4 text-muted"
                          title={hex(frame.payload)}
                        >
                          {truncateHex(frame.payload, 32)}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    className="mt-1.5 break-all font-mono text-[10px] leading-4 text-fg"
                    title={log.data ? hex(log.data) : log.message}
                  >
                    {truncateHex(log.data, 48)}
                    {log.message ? <span className="ml-1 text-muted">· {log.message}</span> : null}
                  </div>
                )}
                {frames.length === 0 && errors.length > 0 ? (
                  <div className="mt-1 text-[10px] text-warning">Parse notes: {errors.join("; ")}</div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}

function PacketLogCard({
  logs,
  profile,
  device,
}: {
  logs: TransportLogEntry[];
  profile: PrinterProfile;
  device: unknown;
}) {
  const { toast } = useToast();
  const [direction, setDirection] = React.useState<"all" | "tx" | "rx">("all");
  const recent = React.useMemo(() => logs.slice(-200), [logs]);
  const counts = React.useMemo(
    () => ({
      all: recent.length,
      tx: recent.filter((entry) => entry.direction === "tx").length,
      rx: recent.filter((entry) => entry.direction === "rx").length,
    }),
    [recent],
  );
  const filtered = React.useMemo(
    () => (direction === "all" ? recent : recent.filter((entry) => entry.direction === direction)),
    [recent, direction],
  );

  const exportCapture = () => {
    const capture = {
      exportedAt: new Date().toISOString(),
      profile,
      device,
      entries: logs.map((entry) => ({
        timestamp: entry.timestamp,
        time: new Date(entry.timestamp).toISOString(),
        direction: entry.direction,
        channel: entry.channel ?? null,
        bytes: entry.data?.length ?? 0,
        hex: entry.data ? hex(entry.data) : null,
        message: entry.message,
      })),
    };
    downloadText("openprint-capture.json", JSON.stringify(capture, null, 2));
    toast(`Exported ${logs.length} log entr${logs.length === 1 ? "y" : "ies"}.`, "success");
  };

  return (
    <Panel className="xl:col-span-2" data-testid="dev-packet-log-card">
      <PanelHeader
        title="Packet transmission log"
        subtitle={`Last ${recent.length} of ${logs.length} entries · retained in memory only (max 400)`}
        icon={<Terminal className="h-4 w-4" />}
        actions={
          <Button size="xs" variant="subtle" onClick={exportCapture} data-testid="dev-export-capture">
            <Download className="h-3.5 w-3.5" />
            Export capture
          </Button>
        }
      />
      <div className="space-y-2 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tabs
            tabs={[
              { id: "all", label: `All (${counts.all})` },
              { id: "tx", label: `TX (${counts.tx})` },
              { id: "rx", label: `RX (${counts.rx})` },
            ]}
            value={direction}
            onChange={(id) => setDirection(id as "all" | "tx" | "rx")}
          />
          <span className="font-mono text-[10px] text-muted">
            TX {counts.tx} · RX {counts.rx} · total ${logs.length}
          </span>
        </div>
        {filtered.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-4 text-[11.5px] text-muted">
            No log entries match this filter.
          </p>
        ) : (
          <div className="thin-scroll max-h-[360px] overflow-auto rounded-md border border-border">
            <ul className="divide-y divide-border/60">
              {filtered.map((entry, index) => {
                const DirectionIcon =
                  entry.direction === "tx"
                    ? ArrowUp
                    : entry.direction === "rx"
                      ? ArrowDown
                      : AlertTriangle;
                return (
                  <li
                    key={`${entry.timestamp}-${index}`}
                    className="grid grid-cols-[56px_28px_56px_64px_minmax(0,1fr)] items-start gap-2 px-2 py-1.5 font-mono text-[10.5px] leading-5"
                  >
                    <span className="text-muted">{formatTime(entry.timestamp)}</span>
                    <span
                      className={cn(
                        "flex items-center gap-1 uppercase",
                        entry.direction === "tx"
                          ? "text-accent"
                          : entry.direction === "rx"
                            ? "text-success"
                            : "text-muted",
                      )}
                      title={entry.direction}
                    >
                      <DirectionIcon className="h-3 w-3" />
                      {entry.direction}
                    </span>
                    <span className="text-muted">{entry.channel ?? "—"}</span>
                    <span className="text-muted">{entry.data?.length ?? 0} B</span>
                    <span className="min-w-0 break-all text-fg" title={entry.data ? hex(entry.data) : entry.message}>
                      {entry.data && entry.data.length > 0
                        ? truncateHex(entry.data, 48)
                        : entry.message || "—"}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </Panel>
  );
}

function HexToolsCard({
  client,
  developerMode,
  connected,
  toast,
}: {
  client: PrinterClient;
  developerMode: boolean;
  connected: boolean;
  toast: (message: string, tone?: ToastTone) => void;
}) {
  const [hexInput, setHexInput] = React.useState("");
  const [channel, setChannel] = React.useState<"control" | "data">("control");
  const [hexError, setHexError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [crcInput, setCrcInput] = React.useState("");

  const crcOutcome = React.useMemo(() => {
    try {
      const bytes = decodeHex(crcInput);
      const value = crc8(bytes);
      return { text: `0x${value.toString(16).padStart(2, "0").toUpperCase()}`, error: null as string | null };
    } catch (error) {
      return { text: "—", error: error instanceof Error ? error.message : String(error) };
    }
  }, [crcInput]);

  const handleSend = async () => {
    setHexError(null);
    let bytes: Uint8Array;
    try {
      bytes = decodeHex(hexInput);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setHexError(message);
      toast(message, "error");
      return;
    }
    if (bytes.length === 0) {
      const message = "Enter at least one hex byte to transmit.";
      setHexError(message);
      toast(message, "error");
      return;
    }
    setSending(true);
    try {
      await client.sendRaw(channel, bytes);
      toast(`Sent ${bytes.length} raw byte${bytes.length === 1 ? "" : "s"} on ${channel}.`, "success");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setHexError(message);
      toast(message, "error");
    } finally {
      setSending(false);
    }
  };

  const sendDisabled = !developerMode || !connected || sending;

  return (
    <Panel data-testid="dev-hex-card">
      <PanelHeader
        title="Hex packet editor & checksum inspector"
        subtitle="Raw writes are disabled unless developer mode is on and a transport is connected"
        icon={<Binary className="h-4 w-4" />}
      />
      <div className="grid grid-cols-1 gap-4 p-3 md:grid-cols-2">
        <div className="space-y-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted">Raw bytes</div>
          <textarea
            className={textareaClass}
            rows={4}
            value={hexInput}
            onChange={(event) => setHexInput(event.target.value)}
            placeholder="51 78 A3 00 01 00 00 FF"
            spellCheck={false}
            data-testid="dev-hex-input"
          />
          <div className="flex flex-wrap items-end gap-2">
            <label className="block min-w-[140px] flex-1 space-y-1">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Channel</span>
              <select
                className={selectClass}
                value={channel}
                onChange={(event) => setChannel(event.target.value === "data" ? "data" : "control")}
                data-testid="dev-hex-channel"
              >
                <option value="control">control</option>
                <option value="data">data</option>
              </select>
            </label>
            <Button
              size="sm"
              variant="accent"
              disabled={sendDisabled}
              onClick={() => void handleSend()}
              data-testid="dev-hex-send"
              title={
                !developerMode
                  ? "Enable developer mode to send raw bytes"
                  : !connected
                    ? "Connect a printer or emulator first"
                    : undefined
              }
            >
              <Send className="h-3.5 w-3.5" />
              Send
            </Button>
          </div>
          {!developerMode ? (
            <p className="text-[11px] leading-4 text-warning">
              Developer mode is off. Turn it on to enable raw packet transmission.
            </p>
          ) : null}
          {!connected ? (
            <p className="text-[11px] leading-4 text-muted">Connect a transport to enable raw writes.</p>
          ) : null}
          {hexError ? (
            <p className="text-[11px] leading-4 text-error" data-testid="dev-hex-error">
              {hexError}
            </p>
          ) : null}
        </div>

        <div className="space-y-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted">CRC-8 inspector</div>
          <textarea
            className={textareaClass}
            rows={4}
            value={crcInput}
            onChange={(event) => setCrcInput(event.target.value)}
            placeholder="Payload bytes, e.g. 01 00"
            spellCheck={false}
            data-testid="dev-crc-input"
          />
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-bg/60 px-2.5 py-2">
            <span className="text-[11px] uppercase tracking-wide text-muted">CRC-8</span>
            <span className="font-mono text-[13px] font-semibold text-fg" data-testid="dev-crc-result">
              {crcOutcome.text}
            </span>
          </div>
          {crcOutcome.error ? (
            <p className="text-[11px] leading-4 text-error">{crcOutcome.error}</p>
          ) : (
            <p className="text-[11px] leading-4 text-muted">
              Computed live over the decoded payload bytes. The frame encoders append this checksum before the 0xFF
              terminator.
            </p>
          )}
        </div>
      </div>
    </Panel>
  );
}

function ProfileEditorCard({
  profile,
  encodeControls,
  applyCustomProfile,
}: {
  profile: PrinterProfile;
  encodeControls: EncodeControls;
  applyCustomProfile: (profile: PrinterProfile | null) => void;
}) {
  const { toast } = useToast();
  const [chunkSize, setChunkSize] = React.useState(profile.chunkSize);
  const [writeDelayMs, setWriteDelayMs] = React.useState(profile.writeDelayMs);

  React.useEffect(() => {
    setChunkSize(profile.chunkSize);
    setWriteDelayMs(profile.writeDelayMs);
  }, [profile]);

  const apply = () => {
    const chunk = clamp(
      Number.isFinite(chunkSize) ? Math.round(chunkSize) : profile.chunkSize,
      1,
      255,
    );
    const delay = clamp(
      Number.isFinite(writeDelayMs) ? Math.round(writeDelayMs) : profile.writeDelayMs,
      0,
      100,
    );
    setChunkSize(chunk);
    setWriteDelayMs(delay);
    applyCustomProfile({
      ...cloneProfile(profile),
      chunkSize: chunk,
      writeDelayMs: delay,
      name: `${profile.name} (custom)`,
      id: `${profile.id}-custom`,
    });
  };

  const reset = () => {
    applyCustomProfile(null);
    toast("Custom profile cleared. Default profile restored.", "info");
  };

  return (
    <Panel data-testid="dev-profile-card">
      <PanelHeader
        title="Protocol & transmission settings"
        subtitle="Session-only custom profile overrides"
        icon={<Server className="h-4 w-4" />}
      />
      <div className="space-y-3 p-3">
        <p className="text-[11px] leading-5 text-muted">
          Edits clone the current profile into a session-only custom profile. It is not persisted and resets on reload.
          Chunk size must not exceed the negotiated ATT MTU minus 3 bytes; the safe default is 20 bytes when the MTU is
          unknown.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Chunk size (bytes)" hint="1–255. Must be ≤ ATT MTU − 3; use 20 when unknown.">
            <input
              className={inputClass}
              type="number"
              min={1}
              max={255}
              step={1}
              value={chunkSize}
              onChange={(event) => setChunkSize(Number(event.target.value))}
              data-testid="dev-chunk-size"
            />
          </Field>
          <Field label="Write delay (ms)" hint="0–100 ms between BLE writes.">
            <input
              className={inputClass}
              type="number"
              min={0}
              max={100}
              step={1}
              value={writeDelayMs}
              onChange={(event) => setWriteDelayMs(Number(event.target.value))}
              data-testid="dev-write-delay"
            />
          </Field>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="accent" onClick={apply} data-testid="dev-apply-profile">
            Apply custom profile
          </Button>
          <Button size="sm" onClick={reset} data-testid="dev-reset-profile">
            Reset custom profile
          </Button>
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted">Current encode controls</div>
          <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
            <Badge>density {encodeControls.density}</Badge>
            <Badge>energy {encodeControls.energy}</Badge>
            <Badge>speed {encodeControls.speed}</Badge>
            <Badge>feedRows {encodeControls.feedRows}</Badge>
            <Badge>rle {encodeControls.rle ? "on" : "off"}</Badge>
            <Badge>quality 0x{encodeControls.quality.toString(16).padStart(2, "0").toUpperCase()}</Badge>
          </div>
          <p className="text-[11px] leading-4 text-muted">
            Density, energy, speed, feed rows, RLE and quality are edited in the Print panel.
          </p>
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted">Active profile JSON (read-only)</div>
          <pre
            className="thin-scroll max-h-56 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[10px] leading-4 text-fg"
            data-testid="dev-profile-json"
          >
            {JSON.stringify(profile, null, 2)}
          </pre>
        </div>
      </div>
    </Panel>
  );
}

function PipelineInspectorCard({
  output,
  profile,
  encodeControls,
}: {
  output: ActiveOutput;
  profile: PrinterProfile;
  encodeControls: EncodeControls;
}) {
  const bitmap = output.bitmap;
  const stride = Math.ceil(bitmap.width / 8);
  const [rowIndex, setRowIndex] = React.useState(0);

  React.useEffect(() => {
    setRowIndex(0);
  }, [bitmap]);

  const counts = React.useMemo(() => countBit(bitmap), [bitmap]);
  const maxRow = Math.max(0, bitmap.height - 1);
  const safeRow = Math.max(0, Math.min(maxRow, Math.trunc(rowIndex)));
  const rowBytes =
    bitmap.height > 0
      ? bitmap.data.subarray(safeRow * stride, Math.min((safeRow + 1) * stride, bitmap.data.length))
      : new Uint8Array(0);

  const rowDump = React.useMemo(() => {
    const lines: string[] = [];
    const rows = Math.min(8, bitmap.height);
    for (let y = 0; y < rows; y++) {
      const bytes = bitmap.data.subarray(y * stride, (y + 1) * stride);
      lines.push(`${String(y).padStart(3, "0")}  ${hex(bytes, " ")}`);
    }
    return lines.join("\n");
  }, [bitmap, stride]);

  const estimate = React.useMemo<{ value: PaperEstimate | null; error: string | null }>(() => {
    if (bitmap.width !== profile.widthPx) {
      return {
        value: null,
        error: `Raster width ${bitmap.width}px does not match profile "${profile.name}" (${profile.widthPx}px).`,
      };
    }
    try {
      const options: EncodeOptions = {
        density: encodeControls.density,
        energy: encodeControls.energy,
        speed: encodeControls.speed,
        feedRows: encodeControls.feedRows,
        rle: encodeControls.rle,
        quality: encodeControls.quality,
      };
      return { value: estimatePaper(bitmap, profile, options), error: null };
    } catch (error) {
      return { value: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [bitmap, profile, encodeControls]);

  return (
    <Panel className="xl:col-span-2" data-testid="dev-pipeline-card">
      <PanelHeader
        title="Raw bitmap / pipeline inspector"
        subtitle="Last rendered output from the workspace"
        icon={<Activity className="h-4 w-4" />}
        actions={<Badge tone="neutral">{bitmap.width} × {bitmap.height} px</Badge>}
      />
      <div className="grid grid-cols-1 gap-4 p-3 lg:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
        <div>
          <PaperPreview
            bitmap={bitmap as PackedBitmap}
            zoom={1.5}
            maxHeightClass="max-h-[420px]"
          />
        </div>
        <div className="space-y-3">
          <div className="space-y-1">
            <MetaRow label="Label" value={output.label || "—"} />
            <MetaRow label="Source" value={output.source || "—"} />
            <MetaRow label="Content type" value={output.contentType || "—"} />
            <MetaRow label="Dimensions" value={`${bitmap.width} × ${bitmap.height} px`} />
            <MetaRow label="Stride" value={`${stride} bytes/row`} />
            <MetaRow
              label="Black pixels"
              value={`${counts.black} / ${counts.total} (${counts.percent.toFixed(2)}%)`}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-end justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wide text-muted">Row browser</span>
                <label className="flex items-center gap-1.5 text-[10.5px] text-muted">
                  row
                  <input
                    className={cn(inputClass, "h-7 w-20 font-mono text-[11px]")}
                    type="number"
                    min={0}
                    max={maxRow}
                    value={safeRow}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setRowIndex(
                        Number.isFinite(next) ? Math.max(0, Math.min(maxRow, Math.trunc(next))) : 0,
                      );
                    }}
                    data-testid="dev-row-index"
                  />
                </label>
              </div>
              <pre
                className="thin-scroll max-h-24 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[10px] leading-4 text-fg"
                data-testid="dev-row-bytes"
              >
                {bitmap.height > 0 ? hex(rowBytes, " ") : "(no rows)"}
              </pre>
            </div>
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wide text-muted">First 8 rows</div>
              <pre className="thin-scroll max-h-24 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[10px] leading-4 text-fg">
                {rowDump || "(no rows)"}
              </pre>
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-medium uppercase tracking-wide text-muted">Encode estimate</div>
            {estimate.value ? (
              <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
                <MetaRow label="Rows" value={estimate.value.rows} />
                <MetaRow
                  label="Bytes"
                  value={`${formatBytes(estimate.value.bytes)} (${estimate.value.bytes} B)`}
                />
                <MetaRow label="Paper length" value={`${estimate.value.paperLengthMm} mm`} />
              </div>
            ) : (
              <p className="text-[11px] leading-4 text-warning">
                {estimate.error ?? "Unable to estimate this raster with the current profile."}
              </p>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

function VirtualOutputDetails({ output }: { output: VirtualOutput }) {
  if (!output) {
    return (
      <p className="text-[11.5px] leading-5 text-muted">
        No virtual output captured yet. Print a job on the emulator to reconstruct dots here.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <MetaRow label="Mode" value={output.mode} />
        <MetaRow
          label="Rows received"
          value={`${output.rowsReceived} / ${output.expectedRows !== null ? output.expectedRows : "unknown"}`}
        />
        <MetaRow label="Density" value={output.density !== null ? String(output.density) : "Not reported"} />
        <MetaRow label="Feed rows" value={output.feedRows} />
        <MetaRow label="Dimensions" value={`${output.width} × ${output.height} px`} />
        <MetaRow label="Job complete" value={output.jobComplete ? "yes" : "no"} />
        <MetaRow label="Simulated" value="true" />
      </div>
      {output.bitmap ? (
        <PaperPreview
          bitmap={output.bitmap as PackedBitmap}
          zoom={2}
          maxHeightClass="max-h-[320px]"
        />
      ) : (
        <p className="text-[11.5px] text-muted">No 1-bit bitmap reconstruction is available for this output.</p>
      )}
    </div>
  );
}

function EmulatorDiagnosticsCard({
  virtualOutput,
  paperOutSim,
  setPaperOutSim,
}: {
  virtualOutput: VirtualOutput;
  paperOutSim: boolean;
  setPaperOutSim: (value: boolean) => void;
}) {
  return (
    <Panel data-testid="dev-emulator-card">
      <PanelHeader
        title="Emulator diagnostics"
        subtitle="Virtual printer state — nothing is sent to physical hardware"
        icon={<SlidersHorizontal className="h-4 w-4" />}
        actions={<Badge tone="simulated">Simulated</Badge>}
      />
      <div className="space-y-3 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#7c5cff]/40 bg-[#7c5cff]/10 px-2.5 py-2">
          <span className="text-[11.5px] text-fg">Out-of-paper simulation</span>
          <TestIdToggle
            testId="dev-paper-out"
            checked={paperOutSim}
            onChange={setPaperOutSim}
            label="Simulate paper out"
          />
        </div>
        <p className="text-[11px] leading-5 text-muted">
          Packet failure and disconnect simulations are available to tests and the CLI. This UI exposes the paper-out
          toggle, which makes the virtual printer reject jobs or pause until cleared.
        </p>
        <VirtualOutputDetails output={virtualOutput} />
      </div>
    </Panel>
  );
}

function StatusQueryCard({
  client,
  profile,
  status,
  developerMode,
  connected,
  toast,
}: {
  client: PrinterClient;
  profile: PrinterProfile;
  status: unknown;
  developerMode: boolean;
  connected: boolean;
  toast: (message: string, tone?: ToastTone) => void;
}) {
  const [pending, setPending] = React.useState<string | null>(null);

  const run = async (label: string, action: () => Promise<unknown>, successMessage: string) => {
    setPending(label);
    try {
      await action();
      toast(successMessage, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setPending(null);
    }
  };

  const isCat = profile.protocol === "cat-51-78";
  const commandDisabled = !developerMode || !connected || pending !== null;

  return (
    <Panel data-testid="dev-status-card">
      <PanelHeader
        title="Status query"
        subtitle="Send documented diagnostics and inspect reported status"
        icon={<Info className="h-4 w-4" />}
      />
      <div className="space-y-3 p-3">
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            disabled={!connected || pending !== null}
            onClick={() =>
              void run("Query status", () => client.requestStatus(2500), "Status query completed.")
            }
            data-testid="dev-query-status"
          >
            <Hash className="h-3.5 w-3.5" />
            Query status
          </Button>
          {isCat ? (
            <Button
              size="sm"
              disabled={commandDisabled}
              onClick={() =>
                void run(
                  "Send device info query",
                  () => client.sendCommand(0xa8, new Uint8Array([0])),
                  "Device info query sent (0xA8).",
                )
              }
              data-testid="dev-device-info"
            >
              <FileJson className="h-3.5 w-3.5" />
              Send device info query
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={commandDisabled}
            onClick={() =>
              void run(
                "Send status command",
                () =>
                  client.sendCommand(
                    profile.protocol === "mxw01" ? 0xa1 : 0xa3,
                    new Uint8Array([0]),
                  ),
                profile.protocol === "mxw01" ? "Status command sent (0xA1)." : "Status command sent (0xA3).",
              )
            }
            data-testid="dev-status-command"
          >
            <Send className="h-3.5 w-3.5" />
            Send status command
          </Button>
        </div>
        {!developerMode ? (
          <p className="text-[11px] leading-4 text-muted">
            Enable developer mode to send protocol commands. Querying status is read-only and available while connected.
          </p>
        ) : null}
        {!connected ? <p className="text-[11px] leading-4 text-muted">Connect a printer to send queries.</p> : null}
        <div className="space-y-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted">Reported state.status</div>
          <pre
            className="thin-scroll max-h-52 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[10.5px] leading-5 text-fg"
            data-testid="dev-status-json"
          >
            {JSON.stringify(status, null, 2)}
          </pre>
        </div>
      </div>
    </Panel>
  );
}

export function DeveloperPage() {
  const {
    client,
    state,
    profile,
    gatt,
    encodeControls,
    applyCustomProfile,
    virtualOutput,
    paperOutSim,
    setPaperOutSim,
  } = usePrinter();
  const { activeOutput } = useWorkspace();
  const { toast } = useToast();

  const [developerMode, setDeveloperModeState] = React.useState(false);
  const [gattServices, setGattServices] = React.useState<GattServiceInfo[]>(gatt);

  React.useEffect(() => {
    try {
      setDeveloperModeState(localStorage.getItem(DEV_MODE_KEY) === "true");
    } catch {
      /* storage unavailable */
    }
  }, []);

  const setDeveloperMode = React.useCallback((value: boolean) => {
    setDeveloperModeState(value);
    try {
      localStorage.setItem(DEV_MODE_KEY, value ? "true" : "false");
    } catch {
      /* storage unavailable */
    }
  }, []);

  React.useEffect(() => {
    setGattServices(gatt);
  }, [gatt]);

  const refreshGatt = () => {
    setGattServices(client.getState().gatt);
    toast("Refreshed GATT services from client state.", "info");
  };

  const connected = state.connection === "connected";

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl space-y-4 px-4 py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-fg">Developer tools</h1>
            <p className="text-[12px] text-muted">
              Inspect GATT services, decoded notifications, raw packets, and the raster pipeline. Logs stay in memory.
            </p>
          </div>
          <div className="flex items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5">
            <TestIdToggle
              testId="dev-mode-toggle"
              checked={developerMode}
              onChange={setDeveloperMode}
              label="Developer mode"
            />
            <Badge tone={developerMode ? "warning" : "neutral"}>{developerMode ? "enabled" : "disabled"}</Badge>
          </div>
        </div>

        <div
          className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-[12px] leading-5 text-fg"
          data-testid="dev-warning"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div>
            <div className="font-medium">Raw packet transmission requires developer mode</div>
            <p className="text-muted">
              Never send undocumented firmware writes or sweep thermal energy/speed. Raw writes are disabled by default;
              only transmit bytes you understand for the selected profile.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <GattExplorerCard services={gattServices} onRefresh={refreshGatt} />
          <NotificationMonitorCard logs={state.logs} profile={profile} />
          <PacketLogCard logs={state.logs} profile={profile} device={state.device} />
          <HexToolsCard client={client} developerMode={developerMode} connected={connected} toast={toast} />
          <ProfileEditorCard
            profile={profile}
            encodeControls={encodeControls}
            applyCustomProfile={applyCustomProfile}
          />
          <EmulatorDiagnosticsCard
            virtualOutput={virtualOutput}
            paperOutSim={paperOutSim}
            setPaperOutSim={setPaperOutSim}
          />
          <StatusQueryCard
            client={client}
            profile={profile}
            status={state.status}
            developerMode={developerMode}
            connected={connected}
            toast={toast}
          />
          {activeOutput ? (
            <PipelineInspectorCard output={activeOutput} profile={profile} encodeControls={encodeControls} />
          ) : (
            <Panel className="xl:col-span-2" data-testid="dev-pipeline-card">
              <PanelHeader
                title="Raw bitmap / pipeline inspector"
                subtitle="Last rendered output from the workspace"
                icon={<Activity className="h-4 w-4" />}
              />
              <div className="p-3">
                <EmptyState
                  icon={<Binary className="h-5 w-5" />}
                  title="No rendered raster to inspect"
                  description="Render content in Studio, Documents, Images or Playground to inspect its raster."
                />
              </div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
