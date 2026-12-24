import {
  CAT_CMD,
  MXW_CMD,
  catFrame,
  encodeJob,
  getProfile,
  mergeStatus,
  mxwFrame,
  parseCatStatusFlags,
  parseFrames,
  parseMxw01StatusPayload,
  type EncodeOptions,
  type EncodedJob,
  type PackedBitmap,
  type ParsedFrame,
  type PrinterProfile,
  type PrinterStatus,
  type TransmissionStep,
} from "@openprint/protocol";
import {
  type GattServiceInfo,
  type PrinterTransport,
  type TransportDevice,
  type TransportLogEntry,
  type TransportNotification,
  type Unsubscribe,
  TransportError,
} from "./transport";

export type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting" | "error";

export interface PrinterClientState {
  connection: ConnectionState;
  device: TransportDevice | null;
  profile: PrinterProfile;
  status: PrinterStatus;
  busy: boolean;
  progress: number;
  activeJobLabel: string | null;
  bytesTransmitted: number;
  lastError: string | null;
  logs: TransportLogEntry[];
  gatt: GattServiceInfo[];
  lastTransmission: {
    physicalConfirmed: boolean;
    bytes: number;
    steps: number;
    finishedAt: number;
    encoded: EncodedJob;
  } | null;
}

export interface PrintRunResult {
  bytes: number;
  steps: number;
  physicalConfirmed: boolean;
  estimatedMs: number;
  encoded: EncodedJob;
  elapsedMs: number;
}

export interface PrintRunOptions {
  signal?: AbortSignal;
  onProgress?: (progress: number, label: string) => void;
}

export class PrinterError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "PrinterError";
  }
}

interface Waiter {
  command: number;
  resolve: (payload: Uint8Array) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  description: string;
}

const MAX_LOGS = 400;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    resolve();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
}

/**
 * Protocol-aware printer client. Owns the connection state, sends jobs with pacing and
 * flow control, tracks bytes/progress and keeps recent transport logs for diagnostics.
 */
export class PrinterClient {
  private state: PrinterClientState;
  private listeners = new Set<(state: PrinterClientState) => void>();
  private waiters: Waiter[] = [];
  private earlyFrames: ParsedFrame[] = [];
  private paused = false;
  private resumeWaiters: Array<() => void> = [];
  private unsubs: Unsubscribe[] = [];
  private cancelRequested = false;
  private lastDevice: TransportDevice | null = null;

  constructor(private readonly transport: PrinterTransport, profile: PrinterProfile = getProfile("c9-mxw01")) {
    this.state = {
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
    this.attach();
  }

  getState(): PrinterClientState {
    return this.state;
  }

  subscribe(listener: (state: PrinterClientState) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get profile(): PrinterProfile {
    return this.state.profile;
  }

  get transportKind(): string {
    return this.transport.kind;
  }

  setProfile(profile: PrinterProfile) {
    this.patch({ profile });
  }

  private patch(partial: Partial<PrinterClientState>) {
    this.state = { ...this.state, ...partial };
    for (const l of this.listeners) l(this.state);
  }

  private attach() {
    this.unsubs.push(
      this.transport.onLog((entry) => {
        const logs = [...this.state.logs, entry].slice(-MAX_LOGS);
        if (entry.direction === "error") this.patch({ logs, lastError: entry.message });
        else this.patch({ logs });
      }),
    );
    this.unsubs.push(this.transport.onNotification((n) => this.handleNotification(n)));
    this.unsubs.push(
      this.transport.onDisconnect(() => {
        this.rejectAllWaiters(new PrinterError("Printer disconnected", "disconnected"));
        this.patch({
          connection: "disconnected",
          device: null,
          busy: false,
          gatt: [],
          lastError: "Printer disconnected",
        });
      }),
    );
  }

  dispose() {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    for (const w of this.waiters) clearTimeout(w.timer);
    this.waiters = [];
  }

  async connect(profile: PrinterProfile = this.state.profile, device?: TransportDevice | null): Promise<void> {
    if (this.state.busy) throw new PrinterError("Cannot reconnect while a job is transmitting", "busy");
    this.patch({ connection: "connecting", profile, lastError: null, status: {} });
    try {
      const connected = await this.transport.connect(device ?? null, profile);
      this.lastDevice = connected;
      this.patch({
        connection: "connected",
        device: connected,
        profile,
        gatt: this.transport.gattInfo?.() ?? this.state.gatt,
        lastError: null,
      });
      if (profile.protocol === "mxw01") {
        try {
          await this.requestStatus(2000);
        } catch {
          // Status is optional at connect time; the printer may not answer until the first job.
        }
      } else {
        await this.requestStatus(500).catch(() => undefined);
      }
    } catch (error) {
      this.patch({
        connection: "error",
        device: null,
        lastError: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  async reconnect(attempts = 3): Promise<void> {
    if (!this.lastDevice && !this.state.device) throw new PrinterError("No previous device to reconnect to", "no-device");
    const target = this.state.device ?? this.lastDevice;
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      this.patch({ connection: "reconnecting", lastError: null });
      try {
        await this.connect(this.state.profile, target);
        return;
      } catch (error) {
        lastError = error;
        if (i < attempts - 1) await defaultSleep(500 * (i + 1));
      }
    }
    this.patch({
      connection: "error",
      lastError: lastError instanceof Error ? lastError.message : String(lastError),
    });
    throw lastError;
  }

  async disconnect(): Promise<void> {
    this.rejectAllWaiters(new PrinterError("Printer disconnected", "disconnected"));
    try {
      await this.transport.disconnect();
    } finally {
      this.patch({ connection: "disconnected", device: null, gatt: [], busy: false, activeJobLabel: null });
    }
  }

  /**
   * Query device status. MXW01 replies with an A1 payload (state, battery, temperature, errors).
   * The common 51 78 family has no documented status query reply; AE notifications are parsed
   * opportunistically and fields the device does not expose stay undefined.
   */
  async requestStatus(timeoutMs = 2000): Promise<PrinterStatus> {
    if (!this.connected) return this.state.status;
    if (this.state.profile.protocol === "mxw01") {
      const waiter = this.registerWaiter(MXW_CMD.STATUS, timeoutMs, "MXW01 status reply");
      try {
        await this.transport.write("control", mxwFrame(MXW_CMD.STATUS, [0x00]));
        const payload = await waiter.promise;
        const status = parseMxw01StatusPayload(payload);
        this.patch({ status: mergeStatus(this.state.status, status) });
        return status;
      } catch (error) {
        if (error instanceof PrinterError && error.code === "timeout") return this.state.status;
        throw error;
      } finally {
        waiter.cancel();
      }
    }
    // Common family: send A3 state query, wait briefly for any AE status notification.
    if (this.state.profile.protocol === "cat-51-78") {
      try {
        await this.transport.write("control", catFrame(CAT_CMD.STATE, [0x00]));
      } catch {
        // Status query failing must not disconnect the session.
      }
      await defaultSleep(Math.min(150, timeoutMs));
    }
    return this.state.status;
  }

  get connected(): boolean {
    return this.state.connection === "connected" && this.transport.connected;
  }

  /** Encode and transmit a bitmap print job. */
  async print(bitmap: PackedBitmap, options: EncodeOptions = {}, runOptions: PrintRunOptions = {}): Promise<PrintRunResult> {
    const encoded = encodeJob(bitmap, this.state.profile, options);
    const result = await this.transmit(encoded, runOptions);
    return result;
  }

  /** Transmit an already-encoded job (also used by tests and the developer byte inspector). */
  async transmit(job: EncodedJob, runOptions: PrintRunOptions = {}): Promise<PrintRunResult> {
    if (!this.connected) throw new PrinterError("Printer is not connected", "not-connected");
    if (this.state.busy) throw new PrinterError("Another print job is already transmitting", "busy");
    const signal = runOptions.signal;
    if (signal?.aborted) throw new PrinterError("Print cancelled", "cancelled");

    this.cancelRequested = false;
    this.paused = false;
    this.earlyFrames = [];
    const started = Date.now();
    this.patch({
      busy: true,
      progress: 0,
      bytesTransmitted: 0,
      activeJobLabel: job.profileId,
      lastError: null,
    });

    const startedBytes = this.state.bytesTransmitted;
    let sent = 0;
    let completedSteps = 0;
    let physicalConfirmed = this.state.profile.protocol === "cat-51-78" ? false : false;

    const abortListener = () => {
      this.cancelRequested = true;
    };
    signal?.addEventListener("abort", abortListener, { once: true });

    try {
      for (const step of job.steps) {
        if (this.cancelRequested || signal?.aborted) {
          throw new PrinterError("Print cancelled", "cancelled");
        }
        await this.waitIfPaused(signal);

        // Register waiters before writing so an immediate reply cannot be missed.
        const waiterInfo = step.waitFor
          ? this.registerWaiter(step.waitFor.command, step.waitFor.timeoutMs, step.waitFor.description ?? step.label)
          : null;
        try {
          if (step.data.length > 0) {
            sent += await this.writeChunked(step, signal, startedBytes);
          }
          if (waiterInfo) {
            const payload = await waiterInfo.promise;
            if (step.label === "Query status") {
              const status = parseMxw01StatusPayload(payload);
              this.patch({ status: mergeStatus(this.state.status, status) });
              if (status.errorCode && status.errorCode !== 0x08) {
                throw new PrinterError(`Printer not ready: ${status.error ?? "reported error"}`, "printer-rejected");
              }
            } else if (step.waitFor?.validate && !step.waitFor.validate(payload)) {
              throw new PrinterError(
                `Printer rejected ${step.label.toLowerCase()} (reply ${Array.from(payload, (b) => b.toString(16).padStart(2, "0")).join(" ")} )`,
                "printer-rejected",
              );
            }
            if (step.waitFor?.command === MXW_CMD.COMPLETE) physicalConfirmed = true;
          }
        } finally {
          waiterInfo?.cancel();
        }

        const delay = step.delayAfterMs > 0 ? step.delayAfterMs : this.state.profile.writeDelayMs;
        await defaultSleep(delay, signal);

        completedSteps++;
        const progress = step.progress ?? Math.min(1, completedSteps / Math.max(1, job.steps.length));
        this.patch({ progress });
        runOptions.onProgress?.(progress, step.label);
      }

      // Cat protocol has no completion acknowledgment; only MXW01 AA confirms completion.
      if (this.state.profile.protocol === "mxw01" && !physicalConfirmed) {
        throw new PrinterError("Printer did not confirm print completion", "completion-timeout");
      }
      const finishedAt = Date.now();
      this.patch({
        progress: 1,
        lastTransmission: { physicalConfirmed, bytes: sent, steps: completedSteps, finishedAt, encoded: job },
      });
      return {
        bytes: sent,
        steps: completedSteps,
        physicalConfirmed,
        estimatedMs: job.estimatedMs,
        encoded: job,
        elapsedMs: finishedAt - started,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.patch({ lastError: message });
      throw error;
    } finally {
      signal?.removeEventListener("abort", abortListener);
      this.patch({ busy: false, activeJobLabel: null });
    }
  }

  /** Request cancellation of the job currently transmitting. */
  cancelCurrent() {
    this.cancelRequested = true;
    for (const wake of this.resumeWaiters.splice(0)) wake();
    if (this.state.profile.protocol === "mxw01") {
      // AC cancel is tentative; best effort only.
      void this.transport.write("control", mxwFrame(MXW_CMD.CANCEL, [0x00])).catch(() => undefined);
    }
  }

  /** Feed paper. Only supported on the common 51 78 family (A1 command). */
  async feed(lines = 5): Promise<{ rows: number; supported: boolean }> {
    if (!this.connected) throw new PrinterError("Printer is not connected", "not-connected");
    if (this.state.profile.protocol !== "cat-51-78") {
      throw new PrinterError(
        "Paper feed is not documented for the MXW01/C9 protocol. Use blank rows at the end of a print job instead.",
        "unsupported",
      );
    }
    if (this.state.busy) throw new PrinterError("Wait for the current job to finish before feeding", "busy");
    const rows = Math.max(1, Math.min(0xffff, Math.round(lines * 24)));
    const profile = this.state.profile;
    if (profile.feedSpeed !== undefined) {
      await this.transport.write("control", catFrame(CAT_CMD.SPEED, [profile.feedSpeed]));
      await defaultSleep(profile.writeDelayMs);
    }
    await this.transport.write("control", catFrame(CAT_CMD.FEED, [rows & 0xff, (rows >> 8) & 0xff]));
    await defaultSleep(profile.writeDelayMs);
    return { rows, supported: true };
  }

  /** Send a raw protocol command (developer mode). */
  async sendCommand(command: number, payload: Uint8Array = new Uint8Array(0)): Promise<void> {
    if (!this.connected) throw new PrinterError("Printer is not connected", "not-connected");
    const frame =
      this.state.profile.protocol === "mxw01" ? mxwFrame(command, payload) : catFrame(command, payload);
    await this.transport.write("control", frame);
  }

  /** Send arbitrary bytes on a channel without framing (developer mode). */
  async sendRaw(channel: "control" | "data", data: Uint8Array): Promise<void> {
    if (!this.connected) throw new PrinterError("Printer is not connected", "not-connected");
    await this.transport.write(channel, data);
  }

  private async writeChunked(step: TransmissionStep, signal: AbortSignal | undefined, startedBytes: number): Promise<number> {
    const chunkSize = Math.max(1, this.state.profile.chunkSize);
    let written = 0;
    for (let offset = 0; offset < step.data.length; offset += chunkSize) {
      if (this.cancelRequested || signal?.aborted) throw new PrinterError("Print cancelled", "cancelled");
      await this.waitIfPaused(signal);
      const chunk = step.data.slice(offset, Math.min(offset + chunkSize, step.data.length));
      try {
        await this.transport.write(step.channel, chunk);
      } catch (error) {
        if (error instanceof TransportError) throw new PrinterError(error.message, error.code);
        throw error;
      }
      written += chunk.length;
      this.patch({ bytesTransmitted: startedBytes + written });
      // Pace chunks inside a single protocol step (cat frames may need splitting at small chunk sizes).
      if (offset + chunkSize < step.data.length) await defaultSleep(this.state.profile.writeDelayMs, signal);
    }
    return written;
  }

  private async waitIfPaused(signal?: AbortSignal): Promise<void> {
    while (this.paused && !this.cancelRequested && !signal?.aborted) {
      if (this.cancelRequested) throw new PrinterError("Print cancelled", "cancelled");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.resumeWaiters = this.resumeWaiters.filter((w) => w !== wake);
          resolve();
        }, 20_000);
        const wake = () => {
          clearTimeout(timer);
          resolve();
        };
        this.resumeWaiters.push(wake);
      });
      if (this.paused && !this.resumeWaiters.length && this.cancelRequested) {
        throw new PrinterError("Print cancelled", "cancelled");
      }
      if (this.paused && this.state.status.paperOut) {
        throw new PrinterError("Printer paused: out of paper", "paper-out");
      }
    }
  }

  private registerWaiter(command: number, timeoutMs: number, description: string): {
    promise: Promise<Uint8Array>;
    cancel: () => void;
  } {
    // Reply may already have arrived while no waiter was registered.
    const earlyIndex = this.earlyFrames.findIndex((f) => f.command === command);
    if (earlyIndex >= 0) {
      const [frame] = this.earlyFrames.splice(earlyIndex, 1);
      return { promise: Promise.resolve(frame.payload), cancel: () => undefined };
    }
    const { promise, resolve, reject } = Promise.withResolvers<Uint8Array>();
    const waiter: Waiter = {
      command,
      resolve,
      reject,
      description,
      timer: setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new PrinterError(`Timed out after ${timeoutMs} ms waiting for ${description}`, "timeout"));
      }, timeoutMs),
    };
    this.waiters.push(waiter);
    return {
      promise,
      cancel: () => {
        clearTimeout(waiter.timer);
        this.waiters = this.waiters.filter((w) => w !== waiter);
      },
    };
  }

  private rejectAllWaiters(error: Error) {
    const waiters = this.waiters.splice(0);
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.reject(error);
    }
  }

  private handleNotification(notification: TransportNotification) {
    const protocol = this.state.profile.protocol;
    const { frames } = parseFrames(notification.data, protocol, { validateCrc: protocol === "cat-51-78" });
    for (const frame of frames) {
      if (frame.protocol === "cat-51-78" && frame.command === CAT_CMD.STATUS && frame.payload.length >= 1) {
        const flags = frame.payload[0];
        const status = parseCatStatusFlags(flags);
        if (flags === 0x10) this.paused = true;
        if (flags === 0x00 || !(flags & 0x10)) {
          this.paused = flags === 0x10;
          if (!this.paused) for (const wake of this.resumeWaiters.splice(0)) wake();
        }
        this.patch({ status: mergeStatus(this.state.status, status) });
      }
      if (frame.protocol === "mxw01" && frame.command === MXW_CMD.STATUS && frame.payload.length > 0) {
        const status = parseMxw01StatusPayload(frame.payload);
        this.patch({ status: mergeStatus(this.state.status, status) });
      }
      const waiterIndex = this.waiters.findIndex((w) => w.command === frame.command);
      if (waiterIndex >= 0) {
        const [waiter] = this.waiters.splice(waiterIndex, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(frame.payload);
      } else {
        this.earlyFrames.push(frame);
        if (this.earlyFrames.length > 64) this.earlyFrames.shift();
      }
    }
  }
}
