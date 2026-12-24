import {
  CAT_CMD,
  CAT_PAUSE_FRAME,
  CAT_RESUME_FRAME,
  MXW_CMD,
  catFrame,
  getProfile,
  mxwReplyFrame,
  parseFrames,
  type ParsedFrame,
  type PrinterProfile,
} from "@openprint/protocol";
import {
  type PrinterTransport,
  type TransportChannel,
  type TransportDevice,
  type TransportLogEntry,
  type TransportNotification,
  type Unsubscribe,
  TransportError,
} from "./transport";

export interface EmulatorOptions {
  /** Simulated latency per write in ms. */
  writeLatencyMs?: number;
  /** Simulated delay before the completion notification (MXW01) or after last row (cat). */
  printDelayMs?: number;
  /** Simulated paper-out condition. */
  paperOut?: boolean;
  /** Disconnect after this many writes (0 = never). */
  disconnectAfterWrites?: number;
  /** Reply status payload overrides for MXW01 (battery, temperature). */
  battery?: number;
  temperature?: number;
}

export interface ReconstructedOutput {
  profileId: string;
  protocol: PrinterProfile["protocol"];
  width: number;
  height: number;
  /** 1-bit reconstruction, MSB-first, set = black. */
  bitmap: { width: number; height: number; data: Uint8Array } | null;
  /** 16-level gray reconstruction when the job used MXW01 gray mode (0 = white, 255 = black ink). */
  gray: { width: number; height: number; data: Uint8Array } | null;
  feedRows: number;
  density: number | null;
  mode: "1-bit" | "4-bit-gray";
  rowsReceived: number;
  expectedRows: number | null;
  jobComplete: boolean;
  simulated: true;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Virtual thermal printer that decodes real protocol frames and reconstructs the printed
 * dots. It is always labeled simulated and is never presented as a physical device.
 */
export class VirtualPrinter {
  private profile: PrinterProfile;
  private options: EmulatorOptions;
  private notify: (data: Uint8Array, channel?: TransportChannel) => void;

  // cat state
  private catBuffer: Uint8Array = new Uint8Array(0);
  private catRows: Uint8Array[] = [];
  private catStride = 48;
  private catFeedRows = 0;
  private catPaused = false;

  // mxw state
  private mxwBuffer: Uint8Array = new Uint8Array(0);
  private mxwData: Uint8Array = new Uint8Array(0);
  private mxwExpectedRows: number | null = null;
  private mxwMode: 0 | 2 = 0;
  private mxwDensity: number | null = null;
  private mxwComplete = false;
  private mxwStarted = false;

  private completeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(profile: PrinterProfile, options: EmulatorOptions, notify: (data: Uint8Array, channel?: TransportChannel) => void) {
    this.profile = profile;
    this.options = options;
    this.notify = notify;
  }

  reset(profile?: PrinterProfile) {
    if (profile) this.profile = profile;
    this.catBuffer = new Uint8Array(0);
    this.catRows = [];
    this.catStride = Math.ceil(this.profile.widthPx / 8);
    this.catFeedRows = 0;
    this.catPaused = false;
    this.mxwBuffer = new Uint8Array(0);
    this.mxwData = new Uint8Array(0);
    this.mxwExpectedRows = null;
    this.mxwMode = 0;
    this.mxwDensity = null;
    this.mxwComplete = false;
    this.mxwStarted = false;
    if (this.completeTimer) clearTimeout(this.completeTimer);
    this.completeTimer = null;
  }

  get paperOut(): boolean {
    return Boolean(this.options.paperOut);
  }

  setPaperOut(value: boolean) {
    this.options.paperOut = value;
  }

  /** Feed input bytes. Control channel carries command frames; data channel carries raster. */
  receive(channel: TransportChannel, data: Uint8Array) {
    if (channel === "data") {
      this.receiveData(data);
      return;
    }
    if (this.profile.protocol === "mxw01") {
      this.mxwBuffer = concat(this.mxwBuffer, data);
      const { frames, rest } = parseFrames(this.mxwBuffer, "mxw01", { validateCrc: false });
      this.mxwBuffer = rest;
      for (const f of frames) this.handleMxwFrame(f);
    } else {
      this.catBuffer = concat(this.catBuffer, data);
      const { frames, rest } = parseFrames(this.catBuffer, "cat-51-78");
      this.catBuffer = rest;
      for (const f of frames) this.handleCatFrame(f);
    }
  }

  private receiveData(data: Uint8Array) {
    if (this.profile.protocol !== "mxw01") {
      // Some cat firmware variants accept raster on AE03; treat as raw rows only when A2 is expected.
      return;
    }
    this.mxwData = concat(this.mxwData, data);
  }

  private handleCatFrame(frame: ParsedFrame) {
    switch (frame.command) {
      case CAT_CMD.STATE:
        // Status query: respond with ready/resume frame (and keeplattice state simple).
        this.send(CAT_RESUME_FRAME);
        break;
      case CAT_CMD.DEVICE_INFO: {
        // Reply with a short ASCII marker; interpretation is model-dependent.
        this.send(catFrame(CAT_CMD.DEVICE_INFO, new TextEncoder().encode("OPENPRINT-EMU"), 1));
        break;
      }
      case CAT_CMD.RAW_ROW: {
        if (this.paperOut) {
          this.send(CAT_PAUSE_FRAME);
          return;
        }
        // A2 payload is LSB-first; internal reconstructed bitmap is MSB-first.
        const row = new Uint8Array(frame.payload.length);
        for (let i = 0; i < row.length; i++) {
          let v = 0;
          let b = frame.payload[i];
          for (let bit = 0; bit < 8; bit++) {
            v = (v << 1) | (b & 1);
            b >>= 1;
          }
          row[i] = v;
        }
        this.catRows.push(row);
        this.catStride = row.length;
        break;
      }
      case CAT_CMD.RLE_ROW: {
        if (this.paperOut) {
          this.send(CAT_PAUSE_FRAME);
          return;
        }
        const widthPx = this.profile.widthPx;
        const stride = Math.ceil(widthPx / 8);
        const row = new Uint8Array(stride);
        let x = 0;
        for (const byte of frame.payload) {
          const color = (byte & 0x80) !== 0 ? 1 : 0;
          const run = byte & 0x7f;
          for (let i = 0; i < run && x < widthPx; i++, x++) {
            if (color) row[x >> 3] |= 1 << (7 - (x & 7));
          }
        }
        this.catRows.push(row);
        this.catStride = stride;
        break;
      }
      case CAT_CMD.FEED: {
        const rows = frame.payload.length >= 2 ? (frame.payload[0] | (frame.payload[1] << 8)) : 0;
        this.catFeedRows += rows;
        break;
      }
      case CAT_CMD.RETRACT: {
        const rows = frame.payload.length >= 2 ? (frame.payload[0] | (frame.payload[1] << 8)) : 0;
        this.catFeedRows = Math.max(0, this.catFeedRows - rows);
        break;
      }
      default:
        break;
    }
  }

  private handleMxwFrame(frame: ParsedFrame) {
    switch (frame.command) {
      case MXW_CMD.INTENSITY:
        this.mxwDensity = frame.payload[0] ?? null;
        break;
      case MXW_CMD.STATUS:
        this.send(mxwReplyFrame(MXW_CMD.STATUS, this.mxwStatusPayload()));
        break;
      case MXW_CMD.START: {
        const rows = frame.payload.length >= 2 ? frame.payload[0] | (frame.payload[1] << 8) : 0;
        this.mxwMode = frame.payload[3] === 2 ? 2 : 0;
        if (this.paperOut) {
          this.send(mxwReplyFrame(MXW_CMD.START, [0x01, 0x01]));
          return;
        }
        this.mxwExpectedRows = rows;
        this.mxwStarted = true;
        this.mxwComplete = false;
        this.send(mxwReplyFrame(MXW_CMD.START, [0x00, 0x00, 0x00, 0x00]));
        break;
      }
      case MXW_CMD.FLUSH: {
        const complete = () => {
          this.mxwComplete = true;
          this.send(mxwReplyFrame(MXW_CMD.COMPLETE, [0x00]));
        };
        const delay = this.options.printDelayMs ?? 0;
        if (delay > 0) {
          if (this.completeTimer) clearTimeout(this.completeTimer);
          this.completeTimer = setTimeout(complete, delay);
        } else {
          complete();
        }
        break;
      }
      case MXW_CMD.CANCEL:
        this.mxwStarted = false;
        this.mxwExpectedRows = null;
        break;
      case MXW_CMD.BATTERY:
        this.send(mxwReplyFrame(MXW_CMD.BATTERY, [this.options.battery ?? 87]));
        break;
      case MXW_CMD.VERSION:
        this.send(mxwReplyFrame(MXW_CMD.VERSION, new TextEncoder().encode("OPENPRINT-EMU 1.0")));
        break;
      case MXW_CMD.TYPE:
        this.send(mxwReplyFrame(MXW_CMD.TYPE, [0x01]));
        break;
      default:
        break;
    }
  }

  private mxwStatusPayload(): Uint8Array {
    const battery = this.options.battery ?? 87;
    const temperature = this.options.temperature ?? 28;
    if (this.paperOut) return new Uint8Array([0, 0, 0, battery, temperature, 0, 1, 0x01]);
    return new Uint8Array([0, 0, 0, battery, temperature, 0, 0, 0]);
  }

  private send(frame: Uint8Array) {
    const emit = () => this.notify(frame, "control");
    if ((this.options.writeLatencyMs ?? 0) > 0) setTimeout(emit, this.options.writeLatencyMs);
    else queueMicrotask(emit);
  }

  reconstructed(): ReconstructedOutput {
    if (this.profile.protocol === "mxw01") return this.reconstructedMxw();
    return this.reconstructedCat();
  }

  private reconstructedCat(): ReconstructedOutput {
    const rows = this.catRows;
    const stride = this.catStride || Math.ceil(this.profile.widthPx / 8);
    const data = new Uint8Array(stride * rows.length);
    rows.forEach((row, y) => data.set(row.subarray(0, stride), y * stride));
    return {
      profileId: this.profile.id,
      protocol: "cat-51-78",
      width: stride * 8,
      height: rows.length,
      bitmap: rows.length ? { width: stride * 8, height: rows.length, data } : null,
      gray: null,
      feedRows: this.catFeedRows,
      density: null,
      mode: "1-bit",
      rowsReceived: rows.length,
      expectedRows: null,
      jobComplete: rows.length > 0 && this.catFeedRows > 0,
      simulated: true,
    };
  }

  private reconstructedMxw(): ReconstructedOutput {
    const width = this.profile.widthPx;
    const rowBytes = this.mxwMode === 2 ? width / 2 : width / 8;
    const receivedBytes = this.mxwData.length;
    const rowsReceived = Math.min(
      this.mxwExpectedRows ?? Math.floor(receivedBytes / rowBytes),
      Math.floor(receivedBytes / rowBytes),
    );
    if (this.mxwMode === 2) {
      const grayData = new Uint8Array(width * rowsReceived);
      const bitmapData = new Uint8Array((width / 8) * rowsReceived);
      for (let y = 0; y < rowsReceived; y++) {
        for (let x = 0; x < width; x += 2) {
          const byte = this.mxwData[y * rowBytes + x / 2];
          const left = (byte >> 4) & 0x0f;
          const right = byte & 0x0f;
          // 0 = white paper, 15 = black ink. Preview stores 255 = black ink for consistency with TS gray.
          grayData[y * width + x] = left * 17;
          grayData[y * width + x + 1] = right * 17;
          if (left >= 8) bitmapData[y * (width / 8) + (x >> 3)] |= 1 << (7 - (x & 7));
          if (right >= 8) bitmapData[y * (width / 8) + ((x + 1) >> 3)] |= 1 << (7 - ((x + 1) & 7));
        }
      }
      return {
        profileId: this.profile.id,
        protocol: "mxw01",
        width,
        height: rowsReceived,
        bitmap: rowsReceived ? { width, height: rowsReceived, data: bitmapData } : null,
        gray: rowsReceived ? { width, height: rowsReceived, data: grayData } : null,
        feedRows: 0,
        density: this.mxwDensity,
        mode: "4-bit-gray",
        rowsReceived,
        expectedRows: this.mxwExpectedRows,
        jobComplete: this.mxwComplete,
        simulated: true,
      };
    }
    const bitmapData = new Uint8Array(rowBytes * rowsReceived);
    for (let y = 0; y < rowsReceived; y++) {
      for (let x = 0; x < width; x++) {
        const byte = this.mxwData[y * rowBytes + (x >> 3)];
        if ((byte >> (x & 7)) & 1) bitmapData[y * rowBytes + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
    return {
      profileId: this.profile.id,
      protocol: "mxw01",
      width,
      height: rowsReceived,
      bitmap: rowsReceived ? { width, height: rowsReceived, data: bitmapData } : null,
      gray: null,
      feedRows: 0,
      density: this.mxwDensity,
      mode: "1-bit",
      rowsReceived,
      expectedRows: this.mxwExpectedRows,
      jobComplete: this.mxwComplete,
      simulated: true,
    };
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * PrinterTransport implementation backed by VirtualPrinter. Used for demos, offline use and tests.
 */
export class EmulatorTransport implements PrinterTransport {
  readonly kind = "emulator";
  private printer: VirtualPrinter | null = null;
  private currentDevice: TransportDevice | null = null;
  private currentProfile: PrinterProfile | null = null;
  private notificationListeners = new Set<(n: TransportNotification) => void>();
  private logListeners = new Set<(e: TransportLogEntry) => void>();
  private disconnectListeners = new Set<() => void>();
  private writes = 0;
  private options: EmulatorOptions;

  constructor(options: EmulatorOptions = {}) {
    this.options = { writeLatencyMs: 0, printDelayMs: 0, ...options };
  }

  get connected(): boolean {
    return this.currentDevice !== null;
  }

  get device(): TransportDevice | null {
    return this.currentDevice;
  }

  get virtualPrinter(): VirtualPrinter | null {
    return this.printer;
  }

  async connect(device?: TransportDevice | null, profile?: PrinterProfile): Promise<TransportDevice> {
    const p = profile ?? getProfile("c9-mxw01");
    this.currentProfile = p;
    this.writes = 0;
    this.currentDevice = device ?? { id: "openprint-emulator", name: "OpenPrint Emulator", simulated: true };
    this.printer = new VirtualPrinter(p, this.options, (data, channel) => this.emitNotification(data, channel ?? "control"));
    this.log({ direction: "info", message: `Emulator connected (profile ${p.id}, ${p.protocol})`, timestamp: Date.now() });
    return this.currentDevice;
  }

  async disconnect(): Promise<void> {
    if (!this.currentDevice) return;
    this.currentDevice = null;
    this.log({ direction: "info", message: "Emulator disconnected", timestamp: Date.now() });
    for (const l of this.disconnectListeners) l();
  }

  async write(channel: TransportChannel, data: Uint8Array): Promise<void> {
    if (!this.printer) throw new TransportError("Emulator is not connected", "not-connected");
    const latency = this.options.writeLatencyMs ?? 0;
    if (latency > 0) await sleep(latency);
    this.writes++;
    this.log({ direction: "tx", channel, data: data.slice(), message: `${channel} write`, timestamp: Date.now() });
    this.printer.receive(channel, data.slice());
    if (this.options.disconnectAfterWrites && this.writes >= this.options.disconnectAfterWrites) {
      await this.disconnect();
    }
  }

  onNotification(listener: (n: TransportNotification) => void): Unsubscribe {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  onLog(listener: (e: TransportLogEntry) => void): Unsubscribe {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  onDisconnect(listener: () => void): Unsubscribe {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  async requestDevice(): Promise<TransportDevice> {
    return { id: "openprint-emulator", name: "OpenPrint Emulator", simulated: true };
  }

  async getDevices(): Promise<TransportDevice[]> {
    return [{ id: "openprint-emulator", name: "OpenPrint Emulator", simulated: true }];
  }

  gattInfo() {
    return [
      {
        uuid: "0000ae30-0000-1000-8000-00805f9b34fb",
        characteristics: [
          { uuid: "0000ae01-0000-1000-8000-00805f9b34fb", properties: ["writeWithoutResponse"] },
          { uuid: "0000ae02-0000-1000-8000-00805f9b34fb", properties: ["notify"] },
          ...(this.currentProfile?.protocol === "mxw01"
            ? [{ uuid: "0000ae03-0000-1000-8000-00805f9b34fb", properties: ["writeWithoutResponse"] }]
            : []),
        ],
      },
    ];
  }

  setPaperOut(value: boolean) {
    this.options.paperOut = value;
    this.printer?.setPaperOut(value);
  }

  private emitNotification(data: Uint8Array, channel: TransportChannel) {
    const n: TransportNotification = { channel, data, timestamp: Date.now() };
    this.log({ direction: "rx", channel, data: data.slice(), message: "notification", timestamp: n.timestamp });
    for (const l of this.notificationListeners) l(n);
  }

  private log(entry: TransportLogEntry) {
    for (const l of this.logListeners) l(entry);
  }
}
