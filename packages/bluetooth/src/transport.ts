import type { PrinterProfile } from "@openprint/protocol";

export type TransportChannel = "control" | "data";

export interface TransportDevice {
  id: string;
  name: string;
  rssi?: number;
  serviceUuids?: string[];
  /** True only for the virtual printer; never for physical devices. */
  simulated?: boolean;
}

export interface TransportNotification {
  channel: TransportChannel;
  data: Uint8Array;
  timestamp: number;
  characteristicUuid?: string;
}

export interface TransportLogEntry {
  direction: "tx" | "rx" | "info" | "error";
  channel?: TransportChannel;
  data?: Uint8Array;
  message: string;
  timestamp: number;
}

export interface GattCharacteristicInfo {
  uuid: string;
  properties: string[];
}

export interface GattServiceInfo {
  uuid: string;
  characteristics: GattCharacteristicInfo[];
}

export type Unsubscribe = () => void;

/**
 * Transport abstraction shared by Web Bluetooth, the virtual printer emulator and test mocks.
 * The client only ever sees notifications, writes and coarse device info.
 */
export interface PrinterTransport {
  readonly kind: string;
  readonly connected: boolean;
  readonly device: TransportDevice | null;

  /** Connect to a specific device when provided, otherwise prompt/scan according to the transport. */
  connect(device?: TransportDevice | null, profile?: PrinterProfile): Promise<TransportDevice>;
  disconnect(): Promise<void>;
  write(channel: TransportChannel, data: Uint8Array): Promise<void>;

  onNotification(listener: (notification: TransportNotification) => void): Unsubscribe;
  onLog(listener: (entry: TransportLogEntry) => void): Unsubscribe;
  onDisconnect(listener: () => void): Unsubscribe;

  /** Optional discovery helpers (Web Bluetooth cannot scan without a chooser). */
  requestDevice?(profile?: PrinterProfile): Promise<TransportDevice>;
  getDevices?(): Promise<TransportDevice[]>;
  gattInfo?(): GattServiceInfo[];
  /** Raw developer-mode access. */
  rawWrite?(characteristicUuid: string, data: Uint8Array): Promise<void>;
  subscribeCharacteristic?(characteristicUuid: string): Promise<void>;
}

export class TransportError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "TransportError";
  }
}

export function toHex(data: ArrayLike<number>, separator = " "): string {
  return Array.from(data, (b) => (b & 0xff).toString(16).padStart(2, "0")).join(separator).toUpperCase();
}

export function decodeHex(text: string): Uint8Array {
  const clean = text.replace(/0x/gi, "").replace(/[^0-9a-fA-F]/g, "");
  if (clean.length % 2 !== 0) throw new Error("Hex input must contain an even number of digits");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
