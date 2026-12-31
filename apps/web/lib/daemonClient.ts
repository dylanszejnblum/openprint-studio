"use client";

import type { EncodeOptions, PackedBitmap, PrinterProfile, PrinterStatus } from "@openprint/protocol";
import { PROFILES } from "@openprint/protocol";
import type {
  PrinterClient,
  PrinterClientState,
  TransportLogEntry,
  Unsubscribe,
} from "@openprint/bluetooth";
import { bitmapToRGBA } from "@openprint/raster";
import { formatBytes } from "./format";

/**
 * Local daemon bridge for the web UI.
 *
 * Instead of writing raw frames from the browser (which the REST API does not expose), the
 * already-rasterized 1-bit bitmap is uploaded to `POST /v1/print/image` as a pure black/white PNG
 * and printed by the daemon's native BLE transport. This mirrors the Web Bluetooth path's
 * "final preview == transmitted raster" guarantee while letting any browser use the local daemon.
 */

interface DaemonStatusPayload {
  connected?: boolean;
  simulated?: boolean;
  device_name?: string | null;
  profile_id?: string;
  protocol?: string;
  status?: Record<string, unknown>;
  queue_length?: number;
  active_job?: string | null;
  bytes_transmitted?: number;
  transport?: string;
}

interface DaemonInfoPayload {
  device_name?: string | null;
  profile?: Record<string, unknown>;
  protocol?: string;
  firmware?: string | null;
  simulated?: boolean;
  connected?: boolean;
  notes?: string;
}

interface DaemonJob {
  id: string;
  status: string;
  progress?: number;
  bytes_transmitted?: number;
  total_bytes?: number;
  error?: string | null;
  result?: { physical_confirmation?: boolean; protocol?: string; [key: string]: unknown } | null;
}

interface DaemonJobEnvelope {
  job: DaemonJob;
}

export class DaemonError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "DaemonError";
  }
}

export interface DaemonRunOptions {
  onProgress?: (progress: number, label: string) => void;
  signal?: AbortSignal;
}

export interface DaemonPrintResult {
  bytes: number;
  steps: number;
  physicalConfirmed: boolean;
  estimatedMs: number;
  elapsedMs: number;
}

export interface DaemonBackendOptions {
  getCredentials: () => { url: string; token: string };
  getProfile: () => PrinterProfile;
  onProfile?: (profile: PrinterProfile) => void;
}

export interface DaemonDevice {
  id: string;
  name?: string | null;
  rssi?: number | null;
  service_uuids?: string[];
  simulated?: boolean;
}

const TERMINAL_JOB_STATUSES = new Set(["completed", "transmitted", "failed", "cancelled"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapDaemonStatus(raw: unknown): PrinterStatus {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: PrinterStatus = {};
  if (typeof r.battery_percent === "number") out.batteryPercent = r.battery_percent;
  if (typeof r.temperature_c === "number") out.temperatureC = r.temperature_c;
  if (typeof r.paper_out === "boolean") out.paperOut = r.paper_out;
  if (typeof r.cover_open === "boolean") out.coverOpen = r.cover_open;
  if (typeof r.overheat === "boolean") out.overheat = r.overheat;
  if (typeof r.low_power === "boolean") out.lowPower = r.low_power;
  if (typeof r.paused === "boolean") out.paused = r.paused;
  if (typeof r.busy === "boolean") out.busy = r.busy;
  if (typeof r.state === "string") out.state = r.state;
  if (typeof r.error_code === "number") out.errorCode = r.error_code;
  if (typeof r.error === "string") out.error = r.error;
  if (typeof r.raw === "string") out.raw = r.raw;
  return out;
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function mapDaemonProfile(raw: unknown, fallback: PrinterProfile): PrinterProfile {
  if (!raw || typeof raw !== "object") return fallback;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id : fallback.id;
  const known = PROFILES.find((p) => p.id === id);
  if (known) return known;
  return {
    ...fallback,
    id,
    name: typeof r.name === "string" ? r.name : id,
    protocol: r.protocol === "mxw01" ? "mxw01" : "cat-51-78",
    widthPx: num(r.width_px, fallback.widthPx),
    dpi: num(r.dpi, fallback.dpi),
    chunkSize: num(r.chunk_size, fallback.chunkSize),
    writeDelayMs: num(r.write_delay_ms, fallback.writeDelayMs),
    flowControl: typeof r.flow_control === "boolean" ? r.flow_control : fallback.flowControl,
    evidence: r.evidence === "hardware-verified" || r.evidence === "community-tested" ? r.evidence : "documented",
    notes: typeof r.notes === "string" ? r.notes : fallback.notes,
    namePatterns: Array.isArray(r.name_patterns) ? r.name_patterns.map(String) : [],
    serviceUuids: Array.isArray(r.service_uuids) ? r.service_uuids.map(String) : fallback.serviceUuids,
  };
}

function binaryPngBase64(bitmap: PackedBitmap): string {
  const rgba = bitmapToRGBA(bitmap, 1, [0, 0, 0], [255, 255, 255]);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available");
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), bitmap.width, bitmap.height), 0, 0);
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}

function initialState(profile: PrinterProfile): PrinterClientState {
  return {
    connection: "disconnected",
    device: null,
    profile,
    status: {},
    busy: false,
    progress: 0,
    activeJobLabel: null,
    bytesTransmitted: 0,
    lastError: null,
    logs: [],
    gatt: [],
    lastTransmission: null,
  };
}

export class DaemonBackend {
  private state: PrinterClientState;
  private listeners = new Set<(state: PrinterClientState) => void>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private activeDaemonJobId: string | null = null;
  private cancelRequested = false;
  private lastSelector: string | null = null;
  /** Profile chosen explicitly by the user (UI select); `null` lets the daemon auto-resolve. */
  private explicitProfile: PrinterProfile | null = null;

  constructor(private readonly options: DaemonBackendOptions) {
    this.state = initialState(options.getProfile());
  }

  /** PrinterClient-compatible facade used by UI components. */
  facade(): PrinterClient {
    return this as unknown as PrinterClient;
  }

  getState(): PrinterClientState {
    return this.state;
  }

  subscribe(listener: (state: PrinterClientState) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get connected(): boolean {
    return this.state.connection === "connected";
  }

  get transportKind(): string {
    return "daemon";
  }

  private patch(partial: Partial<PrinterClientState>) {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) listener(this.state);
  }

  private log(entry: Omit<TransportLogEntry, "timestamp"> & { timestamp?: number }) {
    const full: TransportLogEntry = { ...entry, timestamp: entry.timestamp ?? Date.now() };
    const logs = [...this.state.logs, full].slice(-200);
    if (full.direction === "error") this.patch({ logs, lastError: full.message });
    else this.patch({ logs });
  }

  private async request<T>(path: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
    const { url, token } = this.options.getCredentials();
    const base = url.trim().replace(/\/+$/, "");
    if (!base) throw new DaemonError("Local daemon URL is not configured. Set it in Settings → Local daemon.", "no-daemon-url");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token.trim()) headers.Authorization = `Bearer ${token.trim()}`;
      const response = await fetch(`${base}${path}`, {
        ...init,
        headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
        signal: controller.signal,
      });
      const text = await response.text();
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (!response.ok) {
        const record = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
        const serverMessage = typeof record?.message === "string" ? record.message : typeof data === "string" ? data : `HTTP ${response.status}`;
        const serverCode = typeof record?.error === "string" ? record.error : `http-${response.status}`;
        if (response.status === 401) {
          throw new DaemonError(
            "The local daemon rejected the request (401 Unauthorized). Paste the bearer token printed by `openprint serve` in the Local daemon card.",
            "unauthorized",
            401,
          );
        }
        throw new DaemonError(serverMessage, serverCode, response.status);
      }
      return data as T;
    } catch (error) {
      if (error instanceof DaemonError) throw error;
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new DaemonError(`Local daemon request timed out after ${Math.round(timeoutMs / 1000)}s.`, "timeout");
      }
      if (error instanceof TypeError) {
        throw new DaemonError(
          `Cannot reach the local daemon at ${base}. Start it with \`openprint serve\` (or \`openprint-daemon\`).`,
          "unreachable",
        );
      }
      throw new DaemonError(error instanceof Error ? error.message : String(error), "request-failed");
    } finally {
      clearTimeout(timer);
    }
  }

  setProfile(profile: PrinterProfile) {
    this.patch({ profile });
  }

  dispose() {
    this.stopPolling();
    this.listeners.clear();
  }

  private startPolling() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      // While a job is in flight, the print loop polls the job directly; skipping the status poll
      // keeps request volume well below the daemon's default 120 requests/minute rate limit.
      if (this.polling || this.activeDaemonJobId) return;
      this.polling = true;
      void this.refreshStatus()
        .catch(() => undefined)
        .finally(() => {
          this.polling = false;
        });
    }, 3000);
  }

  private stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /** Scan nearby BLE peripherals through the daemon (`GET /v1/devices?timeout_ms=...`). */
  async scanDevices(timeoutMs = 8000): Promise<DaemonDevice[]> {
    const scanMs = Math.min(Math.max(Math.round(timeoutMs), 500), 15_000);
    const result = await this.request<{ devices?: DaemonDevice[] }>(
      `/v1/devices?timeout_ms=${scanMs}`,
      undefined,
      scanMs + 12_000,
    );
    const devices = Array.isArray(result?.devices) ? result.devices : [];
    this.log({
      direction: "info",
      message: `Daemon scan (${Math.round(scanMs / 1000)}s) found ${devices.length} device(s)`,
    });
    return devices;
  }

  /**
   * Connect the daemon to its configured BLE device (or an explicit selector) and printer profile.
   * When `profile` is omitted, the daemon's own configured profile is adopted (for SC03h that is
   * `generic-cat`); pass a profile only when the user explicitly chose one in the UI.
   */
  async connectDaemon(profile?: PrinterProfile, selector?: string | null, attempts = 3): Promise<void> {
    const chosenSelector = selector?.trim() ? selector.trim() : null;
    if (chosenSelector) this.lastSelector = chosenSelector;
    if (profile) this.explicitProfile = profile;
    // Keep polling even if the initial connection attempt fails, so the UI reflects a printer
    // that is powered on or connected later (e.g. by an external retry or the CLI).
    this.startPolling();
    this.patch({ connection: "connecting", lastError: null });
    this.log({ direction: "info", message: "Connecting via local daemon…" });

    try {
      const status = await this.request<DaemonStatusPayload>("/v1/printer/status", undefined, 5000);
      const fromDaemon = status.profile_id ? PROFILES.find((p) => p.id === status.profile_id) : undefined;
      if (fromDaemon) {
        this.patch({ profile: fromDaemon });
        this.options.onProfile?.(fromDaemon);
      }
      // Already connected (for example after a page reload): reuse the live BLE session
      // instead of running another scan/connect against a device that is already held.
      if (status.connected) {
        await this.refreshStatus();
        const name = this.state.device?.name ?? "printer";
        this.log({ direction: "info", message: `Attached to existing daemon connection: ${name}` });
        return;
      }
    } catch {
      /* daemon unreachable; the connect attempt below reports the actionable error */
    }
    // Only send a profile when the user explicitly chose one; otherwise the daemon resolves the
    // profile from the connected device's advertised name/services (and we adopt it afterwards).
    const requestedProfile = this.explicitProfile ?? profile ?? null;
    const effectiveProfile = requestedProfile ?? this.options.getProfile();

    let lastError: DaemonError | null = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const body: Record<string, unknown> = {};
        if (chosenSelector ?? this.lastSelector) body.device = chosenSelector ?? this.lastSelector;
        if (requestedProfile) body.profile = requestedProfile.id;
        await this.request<{ connected: boolean; device?: unknown }>(
          "/v1/printer/connect",
          { method: "POST", body: JSON.stringify(body) },
          60_000,
        );
        try {
          const info = await this.request<DaemonInfoPayload>("/v1/printer/info");
          const mapped = mapDaemonProfile(info.profile, effectiveProfile);
          this.patch({ profile: mapped });
          this.options.onProfile?.(mapped);
        } catch {
          /* info is best-effort; status still reports the device */
        }
        await this.refreshStatus();
        const name = this.state.device?.name ?? "printer";
        this.log({ direction: "info", message: `Connected to ${name} via local daemon (${this.state.profile.protocol})` });
        return;
      } catch (error) {
        lastError = error instanceof DaemonError ? error : new DaemonError(error instanceof Error ? error.message : String(error), "connect-failed");
        const retryable = lastError.status === undefined || lastError.status >= 500 || lastError.code === "transport_error";
        if (!retryable || attempt === attempts - 1) break;
        await sleep(900);
      }
    }
    const message = lastError?.message ?? "Could not connect through the local daemon";
    this.patch({ connection: "error", lastError: message, device: null });
    this.log({ direction: "error", message });
    throw lastError ?? new DaemonError(message, "connect-failed");
  }

  /**
   * Attach to an already-running daemon without opening a new BLE connection: read the current
   * status and keep polling. Used by the desktop app so launching it does not trigger a scan until
   * the user connects from the pairing walkthrough (or an external daemon is already connected).
   */
  async attachDaemon(): Promise<void> {
    this.startPolling();
    try {
      const status = await this.refreshStatus();
      if (status.connected) {
        this.log({ direction: "info", message: `Attached to existing daemon connection: ${this.state.device?.name ?? "printer"}` });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.patch({ connection: "error", lastError: message });
      this.log({ direction: "error", message });
    }
  }

  async disconnectDaemon(): Promise<void> {
    this.stopPolling();
    this.activeDaemonJobId = null;
    try {
      await this.request("/v1/printer/disconnect", { method: "POST", body: "{}" }, 8000);
    } catch {
      /* the UI still becomes disconnected locally */
    }
    this.patch({ connection: "disconnected", device: null, busy: false, progress: 0, activeJobLabel: null });
    this.log({ direction: "info", message: "Disconnected from local daemon printer" });
  }

  async refreshStatus(): Promise<DaemonStatusPayload> {
    const data = await this.request<DaemonStatusPayload>("/v1/printer/status", undefined, 8000);
    const connected = Boolean(data.connected);
    const mapped = mapDaemonStatus(data.status);
    const previous = this.state;
    const deviceName = data.device_name ?? (connected ? (data.simulated ? "Daemon emulator" : "Daemon printer") : null);
    if (data.profile_id) {
      const local = PROFILES.find((p) => p.id === data.profile_id);
      if (local && local.id !== previous.profile.id) {
        this.patch({ profile: local });
        this.options.onProfile?.(local);
      }
    }
    const currentBusy = Boolean(data.active_job) || (this.state.busy && connected);
    this.patch({
      connection: connected ? "connected" : "disconnected",
      device: connected
        ? { id: "daemon", name: deviceName ?? "Daemon printer", simulated: Boolean(data.simulated) }
        : null,
      status: mapped,
      busy: currentBusy,
      bytesTransmitted: typeof data.bytes_transmitted === "number" ? data.bytes_transmitted : previous.bytesTransmitted,
      lastError: connected ? null : previous.lastError,
    });
    return data;
  }

  async requestStatus(_timeoutMs?: number): Promise<PrinterStatus> {
    try {
      await this.refreshStatus();
    } catch (error) {
      this.log({ direction: "error", message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    return this.state.status;
  }

  async reconnect(attempts = 2): Promise<void> {
    await this.connectDaemon(this.explicitProfile ?? undefined, this.lastSelector, attempts);
  }

  async feed(lines = 5): Promise<{ rows: number; supported: boolean }> {
    const result = await this.request<{ rows?: number; lines?: number }>(
      "/v1/printer/feed",
      { method: "POST", body: JSON.stringify({ lines }) },
      10_000,
    );
    const rows = typeof result?.rows === "number" ? result.rows : Math.round(lines * 24);
    this.log({ direction: "info", message: `Daemon fed paper (${lines} lines)` });
    return { rows, supported: true };
  }

  cancelCurrent() {
    this.cancelRequested = true;
    const id = this.activeDaemonJobId;
    if (id) {
      this.log({ direction: "info", message: `Cancelling daemon job ${id}` });
      void this.request(`/v1/jobs/${id}`, { method: "DELETE" }, 8000).catch(() => undefined);
    }
  }

  async sendCommand(_command: number, _payload?: Uint8Array): Promise<void> {
    throw new DaemonError(
      "Raw protocol commands are not exposed through the local daemon API. Switch to Web Bluetooth (or Developer tools with the emulator) for frame-level access.",
      "unsupported",
    );
  }

  async sendRaw(_channel: "control" | "data", _data: Uint8Array): Promise<void> {
    throw new DaemonError(
      "Raw packet writes are not exposed through the local daemon API. Switch to Web Bluetooth for raw frame access.",
      "unsupported",
    );
  }

  /**
   * Print a rendered 1-bit bitmap through the daemon's REST API. The bitmap is uploaded as a
   * pure black/white PNG and rendered with a fixed threshold so the daemon transmits exactly
   * this raster. Progress is polled from the daemon job.
   */
  async printBitmap(bitmap: PackedBitmap, _options: EncodeOptions = {}, runOptions: DaemonRunOptions = {}): Promise<DaemonPrintResult> {
    if (!this.connected) throw new DaemonError("The local daemon is not connected to a printer.", "not-connected");
    this.cancelRequested = false;
    const pngBase64 = binaryPngBase64(bitmap);
    const response = await this.request<DaemonJobEnvelope>(
      "/v1/print/image",
      {
        method: "POST",
        body: JSON.stringify({
          filename: "openprint-raster.png",
          data_base64: pngBase64,
          options: {
            width_px: bitmap.width,
            dither: { algorithm: "threshold", threshold: 128, intensity: 1.0, serpentine: true },
            invert: false,
            contrast: 1.0,
            brightness: 0.0,
            gamma: 1.0,
            exposure: 0.0,
            sharpness: 0.0,
            auto_contrast: false,
            trim: false,
          },
        }),
      },
      30_000,
    );
    let current = response.job;
    if (!current?.id) throw new DaemonError("Daemon accepted the job but returned no job id.", "invalid-response");
    this.activeDaemonJobId = current.id;
    this.log({ direction: "tx", message: `Submitted raster ${bitmap.width}×${bitmap.height} to daemon job ${current.id}` });
    this.patch({ busy: true, progress: 0, bytesTransmitted: 0, activeJobLabel: `Daemon job ${current.id.slice(0, 8)}`, lastError: null });
    const started = Date.now();

    try {
      while (!TERMINAL_JOB_STATUSES.has(current.status)) {
        if (this.cancelRequested || runOptions.signal?.aborted) {
          await this.request(`/v1/jobs/${current.id}`, { method: "DELETE" }, 8000).catch(() => undefined);
          this.cancelRequested = false;
          throw new DaemonError("Print cancelled", "cancelled");
        }
        if (Date.now() - started > 240_000) {
          throw new DaemonError("Timed out waiting for the daemon print job to finish.", "timeout");
        }
        await sleep(800);
        const envelope = await this.request<DaemonJobEnvelope>(`/v1/jobs/${current.id}`, undefined, 10_000);
        current = envelope.job;
        const progress = Math.max(0, Math.min(1, typeof current.progress === "number" ? current.progress : 0));
        const bytes = typeof current.bytes_transmitted === "number" ? current.bytes_transmitted : 0;
        this.patch({ busy: true, progress, bytesTransmitted: bytes });
        runOptions.onProgress?.(progress, "Transmitting via local daemon");
      }

      if (current.status === "failed") {
        throw new DaemonError(current.error || "The daemon failed to transmit the job.", "print-failed");
      }
      if (current.status === "cancelled") {
        throw new DaemonError("Print cancelled", "cancelled");
      }
      const physicalConfirmed = current.result?.physical_confirmation === true || current.status === "completed";
      const bytes = typeof current.bytes_transmitted === "number" ? current.bytes_transmitted : typeof current.total_bytes === "number" ? current.total_bytes : 0;
      const finished = Date.now();
      this.patch({
        busy: false,
        progress: 1,
        bytesTransmitted: bytes,
        activeJobLabel: null,
        lastError: null,
      });
      this.log({
        direction: "info",
        message: `Daemon job ${current.id} ${current.status}: ${formatBytes(bytes)}${physicalConfirmed ? " (printer confirmed)" : " (no completion ack)"}`,
      });
      return { bytes, steps: 1, physicalConfirmed, estimatedMs: 0, elapsedMs: finished - started };
    } catch (error) {
      const daemonError = error instanceof DaemonError ? error : new DaemonError(error instanceof Error ? error.message : String(error), "print-failed");
      this.patch({ busy: false, activeJobLabel: null, lastError: daemonError.code === "cancelled" ? null : daemonError.message });
      if (daemonError.code !== "cancelled") {
        this.log({ direction: "error", message: `Daemon print failed: ${daemonError.message}` });
      }
      throw daemonError;
    } finally {
      this.activeDaemonJobId = null;
    }
  }
}
