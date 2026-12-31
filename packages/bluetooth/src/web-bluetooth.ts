import {
  UUID,
  getProfile,
  profileMatchesUuid,
  resolveProfile,
  type PrinterProfile,
} from "@openprint/protocol";
import {
  type GattCharacteristicInfo,
  type GattServiceInfo,
  type PrinterTransport,
  type TransportChannel,
  type TransportDevice,
  type TransportLogEntry,
  type TransportNotification,
  type Unsubscribe,
  TransportError,
} from "./transport";

/** Minimal structural typings for Web Bluetooth so the package compiles without DOM lib extensions. */
export interface BtCharacteristic extends EventTarget {
  uuid: string;
  properties?: { write?: boolean; writeWithoutResponse?: boolean; notify?: boolean; indicate?: boolean; read?: boolean };
  value?: DataView;
  writeValueWithoutResponse?(value: Uint8Array): Promise<void>;
  writeValueWithResponse?(value: Uint8Array): Promise<void>;
  writeValue?(value: Uint8Array): Promise<void>;
  startNotifications?(): Promise<BtCharacteristic>;
  stopNotifications?(): Promise<BtCharacteristic>;
}

interface BtService {
  uuid: string;
  getCharacteristics(): Promise<BtCharacteristic[]>;
}

interface BtDevice extends EventTarget {
  id: string;
  name?: string;
  gatt?: {
    connected: boolean;
    connect(): Promise<unknown>;
    disconnect(): void;
  };
}

interface BtNavigator {
  bluetooth?: {
    requestDevice(options: unknown): Promise<BtDevice>;
    getDevices?(): Promise<BtDevice[]>;
  };
}

function bluetoothApi(): BtNavigator["bluetooth"] | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as unknown as BtNavigator).bluetooth;
}

/**
 * Pick the write mode the characteristic actually supports. Chrome implements both
 * writeValueWithResponse and writeValueWithoutResponse on every BluetoothRemoteGATTCharacteristic,
 * but rejects the call the characteristic does not advertise, so properties must drive the choice.
 */
export async function writeToCharacteristic(char: BtCharacteristic, data: Uint8Array): Promise<void> {
  const canWithoutResponse = char.properties
    ? Boolean(char.properties.writeWithoutResponse)
    : Boolean(char.writeValueWithoutResponse);
  const canWithResponse = char.properties ? Boolean(char.properties.write) : Boolean(char.writeValueWithResponse);
  if (canWithoutResponse && char.writeValueWithoutResponse) {
    await char.writeValueWithoutResponse(data);
    return;
  }
  if (canWithResponse && char.writeValueWithResponse) {
    await char.writeValueWithResponse(data);
    return;
  }
  if (char.writeValue) {
    await char.writeValue(data);
    return;
  }
  throw new Error(`Characteristic ${char.uuid} is not writable`);
}

export interface WebBluetoothSupport {
  supported: boolean;
  secureContext: boolean;
  reason: string | null;
}

export function checkWebBluetoothSupport(): WebBluetoothSupport {
  const secure = typeof window === "undefined" ? true : window.isSecureContext !== false;
  if (typeof navigator === "undefined" || !bluetoothApi()) {
    return {
      supported: false,
      secureContext: secure,
      reason:
        "Web Bluetooth is not available in this browser. Use Chrome or Edge on desktop, or connect through the optional local OpenPrint daemon (http://127.0.0.1:8732).",
    };
  }
  if (!secure) {
    return {
      supported: false,
      secureContext: false,
      reason: "Web Bluetooth requires a secure context (https:// or http://localhost).",
    };
  }
  return { supported: true, secureContext: true, reason: null };
}

/**
 * Direct browser-to-printer transport using Web Bluetooth.
 * All writes use Write Without Response (falling back to with-response if a characteristic demands it).
 */
export class WebBluetoothTransport implements PrinterTransport {
  readonly kind = "web-bluetooth";
  private btDevice: BtDevice | null = null;
  private profile: PrinterProfile = getProfile("c9-mxw01");
  private writeChar: BtCharacteristic | null = null;
  private notifyChar: BtCharacteristic | null = null;
  private dataChar: BtCharacteristic | null = null;
  private services: GattServiceInfo[] = [];
  private notificationListeners = new Set<(n: TransportNotification) => void>();
  private logListeners = new Set<(e: TransportLogEntry) => void>();
  private disconnectListeners = new Set<() => void>();
  private activeListeners: Array<{ char: BtCharacteristic; handler: (event: Event) => void }> = [];
  private knownDescriptors = new Map<string, BtCharacteristic>();

  get connected(): boolean {
    return Boolean(this.btDevice?.gatt?.connected && this.writeChar);
  }

  get device(): TransportDevice | null {
    if (!this.btDevice) return null;
    return {
      id: this.btDevice.id,
      name: this.btDevice.name ?? "Unknown BLE device",
      serviceUuids: this.services.map((s) => s.uuid),
    };
  }

  async requestDevice(profile?: PrinterProfile): Promise<TransportDevice> {
    const bt = bluetoothApi();
    if (!bt) throw new TransportError("Web Bluetooth is not supported in this browser", "unsupported");
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      throw new TransportError("Web Bluetooth requires https:// or http://localhost", "insecure-context");
    }
    if (profile) this.profile = profile;
    const optionalServices = Array.from(
      new Set([
        UUID.AE30,
        UUID.AF30,
        UUID.AE3A,
        ...this.profile.serviceUuids,
        ...(profile?.serviceUuids ?? []),
      ]),
    );
    try {
      // Accept all devices so unknown enclosures still appear in the browser chooser.
      const device = await bt.requestDevice({ acceptAllDevices: true, optionalServices });
      const resolved = resolveProfile({ name: device.name, serviceUuids: [] });
      this.log({
        direction: "info",
        message: `Browser chooser returned "${device.name ?? "unnamed"}" (suggested profile: ${resolved.id})`,
        timestamp: Date.now(),
      });
      return { id: device.id, name: device.name ?? "Unknown BLE device" };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cancel/i.test(message) || (error as { name?: string })?.name === "NotFoundError") {
        throw new TransportError("Device selection was cancelled", "cancelled");
      }
      throw new TransportError(`Bluetooth device request failed: ${message}`, "request-failed");
    }
  }

  async getDevices(): Promise<TransportDevice[]> {
    const bt = bluetoothApi();
    if (!bt?.getDevices) return [];
    try {
      const devices = await bt.getDevices();
      return devices.map((d) => ({ id: d.id, name: d.name ?? "Unknown BLE device" }));
    } catch {
      return [];
    }
  }

  async connect(device?: TransportDevice | null, profile?: PrinterProfile): Promise<TransportDevice> {
    if (profile) this.profile = profile;
    const bt = bluetoothApi();
    if (!bt) throw new TransportError("Web Bluetooth is not supported in this browser", "unsupported");

    let target: BtDevice | null = null;
    if (this.btDevice && (!device || this.btDevice.id === device.id)) {
      target = this.btDevice;
    } else if (device && bt.getDevices) {
      const devices = await bt.getDevices();
      target = devices.find((d) => d.id === device.id) ?? null;
    }
    if (!target) {
      const chosen = await this.requestDevice(this.profile);
      const devices = (await bt.getDevices?.()) ?? [];
      target = devices.find((d) => d.id === chosen.id) ?? null;
    }
    if (!target) {
      throw new TransportError("No Bluetooth device selected. Click Connect to choose your printer.", "no-device");
    }
    this.btDevice = target;
    target.addEventListener("gattserverdisconnected", this.handleDisconnected);

    try {
      if (!target.gatt?.connected) await target.gatt?.connect();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new TransportError(`Could not connect to ${target.name ?? "printer"}: ${message}`, "connect-failed");
    }

    const server = target.gatt as unknown as { getPrimaryServices(): Promise<BtService[]> };
    let services: BtService[] = [];
    try {
      services = await server.getPrimaryServices();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new TransportError(`GATT service discovery failed: ${message}`, "gatt-discovery-failed");
    }

    this.services = [];
    this.knownDescriptors.clear();
    let writeChar: BtCharacteristic | null = null;
    let notifyChar: BtCharacteristic | null = null;
    let dataChar: BtCharacteristic | null = null;

    for (const service of services) {
      const chars = await service.getCharacteristics();
      const infos: GattCharacteristicInfo[] = [];
      for (const ch of chars) {
        infos.push({ uuid: ch.uuid.toLowerCase(), properties: propertiesOf(ch) });
        this.knownDescriptors.set(ch.uuid.toLowerCase(), ch);
        const uuid = ch.uuid.toLowerCase();
        if (uuid === UUID.AE01 || uuid === this.profile.writeUuid) writeChar = writeChar ?? ch;
        if (uuid === UUID.AE02 || uuid === this.profile.notifyUuid) notifyChar = notifyChar ?? ch;
        if (uuid === UUID.AE03 || uuid === this.profile.dataUuid) dataChar = dataChar ?? ch;
      }
      this.services.push({ uuid: service.uuid.toLowerCase(), characteristics: infos });
    }

    if (!writeChar) {
      await this.disconnect();
      throw new TransportError(
        "No writable print characteristic (AE01) found. This device may not be a supported thermal printer.",
        "no-write-characteristic",
      );
    }
    this.writeChar = writeChar;
    this.notifyChar = notifyChar;
    this.dataChar = dataChar;

    if (notifyChar) {
      try {
        await this.subscribe(notifyChar, "control");
      } catch (error) {
        this.log({
          direction: "error",
          message: `Could not subscribe to notifications: ${error instanceof Error ? error.message : String(error)}`,
          timestamp: Date.now(),
        });
      }
    }
    // Some firmware sends flow/status on AE04; subscribe if present.
    const extraNotify = this.knownDescriptors.get(UUID.AE04);
    if (extraNotify) {
      try {
        await this.subscribe(extraNotify, "control");
      } catch {
        // Optional characteristic.
      }
    }

    this.log({
      direction: "info",
      message: `Connected to ${target.name ?? "BLE device"}: ${this.services.length} service(s), write=${writeChar.uuid}, notify=${notifyChar?.uuid ?? "none"}, data=${dataChar?.uuid ?? "none"}`,
      timestamp: Date.now(),
    });

    // Refine profile using advertised device name + discovered services when the caller left it on default.
    const discovered = resolveProfile({ name: target.name });
    if (discovered.id !== "generic-cat" && this.profile.id !== discovered.id) {
      this.log({
        direction: "info",
        message: `Device name suggests profile ${discovered.id}; current profile is ${this.profile.id}. Switch in Devices if needed.`,
        timestamp: Date.now(),
      });
    }

    return this.device!;
  }

  private async subscribe(char: BtCharacteristic, channel: TransportChannel) {
    const handler = (event: Event) => {
      const target = event.target as BtCharacteristic;
      const value = target.value;
      if (!value) return;
      const data = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      this.log({ direction: "rx", channel, data, message: `notification ${char.uuid}`, timestamp: Date.now() });
      const n: TransportNotification = { channel, data, timestamp: Date.now(), characteristicUuid: char.uuid };
      for (const l of this.notificationListeners) l(n);
    };
    if (char.startNotifications && char.properties?.notify) await char.startNotifications();
    else if (char.startNotifications && char.properties?.indicate) {
      try {
        await char.startNotifications();
      } catch {
        // ignore
      }
    }
    char.addEventListener("characteristicvaluechanged", handler);
    this.activeListeners.push({ char, handler });
  }

  async disconnect(): Promise<void> {
    for (const { char, handler } of this.activeListeners) {
      char.removeEventListener("characteristicvaluechanged", handler);
      try {
        await char.stopNotifications?.();
      } catch {
        // ignore
      }
    }
    this.activeListeners = [];
    this.btDevice?.removeEventListener("gattserverdisconnected", this.handleDisconnected);
    try {
      this.btDevice?.gatt?.disconnect();
    } catch {
      // already disconnected
    }
    this.btDevice = null;
    this.writeChar = null;
    this.notifyChar = null;
    this.dataChar = null;
    this.services = [];
    this.log({ direction: "info", message: "Disconnected", timestamp: Date.now() });
  }

  async write(channel: TransportChannel, data: Uint8Array): Promise<void> {
    if (!this.connected || !this.writeChar) {
      throw new TransportError("Printer is not connected", "not-connected");
    }
    const char = channel === "data" && this.dataChar ? this.dataChar : this.writeChar;
    this.log({ direction: "tx", channel, data: data.slice(), message: `${channel} write`, timestamp: Date.now() });
    try {
      await writeToCharacteristic(char, data);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log({ direction: "error", channel, message: `write failed: ${message}`, timestamp: Date.now() });
      throw new TransportError(`Bluetooth write failed: ${message}`, "write-failed");
    }
  }

  async rawWrite(characteristicUuid: string, data: Uint8Array): Promise<void> {
    if (!this.connected) throw new TransportError("Printer is not connected", "not-connected");
    const char = this.knownDescriptors.get(characteristicUuid.toLowerCase());
    if (!char) throw new TransportError(`Characteristic ${characteristicUuid} not found`, "unknown-characteristic");
    const props = char.properties;
    if (props && !props.write && !props.writeWithoutResponse) {
      throw new TransportError(`Characteristic ${characteristicUuid} is not writable`, "not-writable");
    }
    await writeToCharacteristic(char, data);
    this.log({ direction: "tx", data: data.slice(), message: `raw write ${char.uuid}`, timestamp: Date.now() });
  }

  async subscribeCharacteristic(characteristicUuid: string): Promise<void> {
    if (!this.connected) throw new TransportError("Printer is not connected", "not-connected");
    const char = this.knownDescriptors.get(characteristicUuid.toLowerCase());
    if (!char) throw new TransportError(`Characteristic ${characteristicUuid} not found`, "unknown-characteristic");
    await this.subscribe(char, "control");
  }

  gattInfo(): GattServiceInfo[] {
    return this.services;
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

  private handleDisconnected = () => {
    this.log({ direction: "error", message: "GATT server disconnected", timestamp: Date.now() });
    this.writeChar = null;
    for (const l of this.disconnectListeners) l();
  };

  private log(entry: TransportLogEntry) {
    for (const l of this.logListeners) l(entry);
  }
}

function propertiesOf(char: BtCharacteristic): string[] {
  const p = char.properties;
  const out: string[] = [];
  if (!p) return out;
  if (p.read) out.push("read");
  if (p.write) out.push("write");
  if (p.writeWithoutResponse) out.push("writeWithoutResponse");
  if (p.notify) out.push("notify");
  if (p.indicate) out.push("indicate");
  return out;
}

/** Returns the UUIDs a Web Bluetooth request must include in optionalServices. */
export function requiredOptionalServices(profile?: PrinterProfile): string[] {
  const p = profile ?? getProfile("c9-mxw01");
  return Array.from(new Set([UUID.AE30, UUID.AF30, UUID.AE3A, ...p.serviceUuids]));
}

export function isKnownPrinterUuid(uuid: string, profile?: PrinterProfile): boolean {
  return profileMatchesUuid(profile ?? getProfile("c9-mxw01"), uuid);
}
