"use client";

import * as React from "react";
import {
  DEFAULT_PROFILE_ID,
  PROFILES,
  estimatePaper,
  getProfile,
  resolveProfile,
  type EncodeOptions,
  type PackedBitmap,
  type PrinterProfile,
} from "@openprint/protocol";
import {
  EmulatorTransport,
  PrintQueue,
  PrinterClient,
  WebBluetoothTransport,
  checkWebBluetoothSupport,
  generateTestPattern,
  type GattServiceInfo,
  type PrinterClientState,
  type PrinterTransport,
  type QueueJob,
  type ReconstructedOutput,
  type TransportDevice,
  type WebBluetoothSupport,
} from "@openprint/bluetooth";
import { dither } from "@openprint/raster";
import { useSettings, type TransportMode } from "./SettingsContext";
import { useToast } from "./ToastContext";
import { bitmapThumbnail, renderBlocksToGray, type RenderBlock } from "@/lib/canvasRender";
import {
  deleteJobContent,
  idbQueuePersistence,
  loadJobContent,
  saveJobContent,
  type StoredJobContent,
} from "@/lib/idb";
import { DaemonBackend, type DaemonDevice } from "@/lib/daemonClient";

export interface EncodeControls {
  /** MXW01 print intensity byte (0-255, reference 93). */
  density: number;
  /** Common 51 78 thermal energy (0-0xffff, reference 12000). */
  energy: number;
  /** Common 51 78 motor speed (lower is faster). */
  speed: number;
  /** Common 51 78 feed rows after printing. */
  feedRows: number;
  /** Common 51 78 RLE rows (BF) when smaller than raw rows. */
  rle: boolean;
  /** Common 51 78 quality byte. */
  quality: number;
}

const DEFAULT_ENCODE_CONTROLS: EncodeControls = {
  density: 93,
  energy: 12000,
  speed: 30,
  feedRows: 96,
  rle: true,
  quality: 0x33,
};

function loadEncodeControls(): EncodeControls {
  try {
    const raw = localStorage.getItem("openprint-encode-controls");
    if (!raw) return DEFAULT_ENCODE_CONTROLS;
    const parsed = JSON.parse(raw) as Partial<EncodeControls>;
    return { ...DEFAULT_ENCODE_CONTROLS, ...parsed };
  } catch {
    return DEFAULT_ENCODE_CONTROLS;
  }
}

export interface PrintJobMeta {
  label: string;
  contentType: string;
  source: string;
  /** Extra encode overrides on top of the current controls. */
  encodeOptions?: Partial<EncodeOptions>;
  thumbnail?: string | null;
  textPreview?: string;
  rasterSettings?: Record<string, unknown>;
}

export type DaemonStatus = "unknown" | "checking" | "online" | "offline";

export interface PrinterContextValue {
  client: PrinterClient;
  state: PrinterClientState;
  mode: TransportMode;
  profile: PrinterProfile;
  profiles: PrinterProfile[];
  setProfileId: (id: string) => void;
  applyCustomProfile: (profile: PrinterProfile | null) => void;
  encodeControls: EncodeControls;
  setEncodeControls: (patch: Partial<EncodeControls>) => void;
  webBluetooth: WebBluetoothSupport;
  connect: () => Promise<void>;
  connectBluetooth: () => Promise<void>;
  connectEmulator: () => Promise<void>;
  disconnect: () => Promise<void>;
  reconnect: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  feed: (lines?: number) => Promise<void>;
  testPrint: () => Promise<void>;
  queue: PrintQueue;
  queueJobs: QueueJob[];
  queuePaused: boolean;
  setQueuePaused: (paused: boolean) => void;
  enqueuePrint: (bitmap: PackedBitmap, meta: PrintJobMeta) => Promise<QueueJob>;
  cancelJob: (id: string) => void;
  retryJob: (id: string) => Promise<void>;
  duplicateJob: (id: string) => Promise<void>;
  removeJob: (id: string) => Promise<void>;
  cancelAll: () => void;
  clearHistory: () => Promise<void>;
  activeJobId: string | null;
  virtualOutput: ReconstructedOutput | null;
  paperOutSim: boolean;
  setPaperOutSim: (value: boolean) => void;
  gatt: GattServiceInfo[];
  daemonStatus: DaemonStatus;
  daemonInfo: unknown;
  checkDaemon: () => Promise<void>;
  daemonDevices: DaemonDevice[];
  scanningDaemon: boolean;
  scanDaemonDevices: () => Promise<DaemonDevice[]>;
  connectDaemonDevice: (selector: string) => Promise<void>;
  transportKind: string;
}

const PrinterContext = React.createContext<PrinterContextValue | null>(null);

type AnyTransport = EmulatorTransport | WebBluetoothTransport;

interface TransportSlot {
  mode: TransportMode;
  transport?: AnyTransport;
  client: PrinterClient;
  backend?: DaemonBackend;
}

function makeTransport(mode: "emulator" | "bluetooth"): AnyTransport {
  return mode === "bluetooth" ? new WebBluetoothTransport() : new EmulatorTransport();
}

function controlsToOptions(controls: EncodeControls): EncodeOptions {
  return {
    density: controls.density,
    energy: controls.energy,
    speed: controls.speed,
    feedRows: controls.feedRows,
    rle: controls.rle,
    quality: controls.quality,
  };
}

export function PrinterProvider({ children }: { children: React.ReactNode }) {
  const { settings, updateSettings } = useSettings();
  const { toast } = useToast();

  const initialSlotRef = React.useRef<TransportSlot | null>(null);
  if (!initialSlotRef.current) {
    const transport = makeTransport("emulator");
    initialSlotRef.current = {
      mode: "emulator",
      transport,
      client: new PrinterClient(transport, getProfile(settings.defaultProfileId)),
    };
  }
  const slotRef = React.useRef<TransportSlot>(initialSlotRef.current);
  const [client, setClient] = React.useState<PrinterClient>(initialSlotRef.current.client);
  const [clientState, setClientState] = React.useState<PrinterClientState>(() =>
    initialSlotRef.current!.client.getState(),
  );
  const mode: TransportMode = settings.transportMode;
  const [profile, setProfile] = React.useState<PrinterProfile>(() => getProfile(settings.defaultProfileId));
  const [customProfile, setCustomProfile] = React.useState<PrinterProfile | null>(null);
  const [encodeControls, setEncodeControlsState] = React.useState<EncodeControls>(DEFAULT_ENCODE_CONTROLS);
  const encodeControlsRef = React.useRef(encodeControls);
  encodeControlsRef.current = encodeControls;
  const profileRef = React.useRef(profile);
  profileRef.current = profile;
  const settingsRef = React.useRef(settings);
  settingsRef.current = settings;
  const profileTouchedRef = React.useRef(false);
  const mountConnectedRef = React.useRef(false);

  const queueRef = React.useRef<PrintQueue | null>(null);
  if (!queueRef.current) queueRef.current = new PrintQueue(idbQueuePersistence);
  const queue = queueRef.current;
  const [queueJobs, setQueueJobs] = React.useState<QueueJob[]>(() => queue.list());
  const [queuePaused, setQueuePausedState] = React.useState(false);
  const [activeJobId, setActiveJobId] = React.useState<string | null>(null);
  const activeJobRef = React.useRef<string | null>(null);
  activeJobRef.current = activeJobId;
  const processingRef = React.useRef(false);
  const contentRef = React.useRef<Map<string, StoredJobContent>>(new Map());
  const virtualRef = React.useRef<ReconstructedOutput | null>(null);
  const [virtualOutput, setVirtualOutput] = React.useState<ReconstructedOutput | null>(null);
  const [paperOutSim, setPaperOutSimState] = React.useState(false);
  const [gatt, setGatt] = React.useState<GattServiceInfo[]>([]);
  const [webBluetooth, setWebBluetooth] = React.useState<WebBluetoothSupport>({
    supported: false,
    secureContext: true,
    reason: "Checking browser Bluetooth support…",
  });
  const [daemonStatus, setDaemonStatus] = React.useState<DaemonStatus>("unknown");
  const [daemonInfo, setDaemonInfo] = React.useState<unknown>(null);
  const [daemonDevices, setDaemonDevices] = React.useState<DaemonDevice[]>([]);
  const [scanningDaemon, setScanningDaemon] = React.useState(false);
  const [pumpTick, setPumpTick] = React.useState(0);
  const purgeDoneRef = React.useRef(false);

  const profiles = React.useMemo(
    () => (customProfile ? [...PROFILES.filter((p) => p.id !== customProfile.id), customProfile] : PROFILES),
    [customProfile],
  );

  // Subscribe to the active client.
  React.useEffect(() => {
    setClientState(client.getState());
    setGatt(client.getState().gatt);
    const unsub = client.subscribe((next) => {
      setClientState(next);
      setGatt(next.gatt);
    });
    return unsub;
  }, [client]);

  // Load persisted controls, queue and browser capability once on mount.
  React.useEffect(() => {
    setEncodeControlsState(loadEncodeControls());
    setWebBluetooth(checkWebBluetoothSupport());
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => setWebBluetooth(checkWebBluetoothSupport());
    media.addEventListener("change", onScheme);
    let cancelled = false;
    void (async () => {
      await queue.load();
      if (cancelled) return;
      const jobs = queue.list();
      for (const job of jobs) {
        if (job.status === "transmitting" || job.status === "rendering") {
          queue.update(job.id, { status: "failed", error: "Interrupted by page reload", errorCode: "interrupted" });
        }
        if (!settingsRef.current.retainContent && job.thumbnail) queue.update(job.id, { thumbnail: null });
      }
      setQueueJobs(queue.list());
    })();
    return () => {
      cancelled = true;
      media.removeEventListener("change", onScheme);
    };
  }, [queue]);

  // Keep encode controls persisted.
  const setEncodeControls = React.useCallback((patch: Partial<EncodeControls>) => {
    setEncodeControlsState((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem("openprint-encode-controls", JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  // Queue subscription.
  React.useEffect(() => {
    setQueueJobs(queue.list());
    return queue.subscribe((jobs) => setQueueJobs(jobs));
  }, [queue]);

  // Auto-connect the emulator on first mount so the studio works immediately.
  React.useEffect(() => {
    if (mountConnectedRef.current) return;
    mountConnectedRef.current = true;
    const slot = slotRef.current;
    if (slot.mode === "emulator") {
      void slot.client.connect(profileRef.current, null).catch((error: unknown) => {
        toast(error instanceof Error ? error.message : String(error), "error");
      });
    }
  }, [toast]);

  const finishConnectEmulator = React.useCallback(async (targetClient: PrinterClient, targetProfile: PrinterProfile) => {
    try {
      await targetClient.connect(targetProfile, null);
      virtualRef.current = null;
      setVirtualOutput(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
      throw error;
    }
  }, [toast]);

  const connectEmulator = React.useCallback(async () => {
    const slot = slotRef.current;
    if (slot.mode !== "emulator") return;
    await finishConnectEmulator(slot.client, profileRef.current);
  }, [finishConnectEmulator]);

  // Auto-configure the local daemon transport from ?daemon=1&daemonToken=... (used to hand the
  // printer to the web UI from a script or the CLI). The token is saved to local settings and the
  // query string is stripped from the URL.
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.get("daemon") !== "1") return;
        const url = params.get("daemonUrl")?.trim() || settingsRef.current.daemonUrl || "http://127.0.0.1:8732";
        const token = params.get("daemonToken")?.trim() || settingsRef.current.daemonToken;
        updateSettings({ transportMode: "daemon", daemonUrl: url, daemonToken: token });
        window.history.replaceState(null, "", window.location.pathname + window.location.hash);
      } catch {
        /* ignore malformed query strings */
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [updateSettings]);

  const startDaemonConnection = React.useCallback(async (backend: DaemonBackend, selector?: string | null) => {
    try {
      // Adopt the daemon's configured profile unless the user explicitly chose one in the UI.
      const explicit = profileTouchedRef.current ? profileRef.current : undefined;
      await backend.connectDaemon(explicit, selector ?? null);
      setDaemonStatus("online");
      const connectedState = backend.getState();
      if (connectedState.profile.id !== profileRef.current.id) {
        profileRef.current = connectedState.profile;
        setProfile(connectedState.profile);
      }
      toast(`Connected to ${connectedState.device?.name ?? "printer"} via local daemon.`, "success");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast(message, "error");
    }
  }, [toast]);

  const connectDaemon = React.useCallback(async () => {
    const slot = slotRef.current;
    if (slot.mode !== "daemon" || !slot.backend) return;
    if (!settingsRef.current.daemonToken.trim()) {
      toast(
        "Local daemon token is missing. Paste the bearer token printed by `openprint serve` in the Local daemon card on Devices, then press Connect.",
        "error",
      );
      return;
    }
    await startDaemonConnection(slot.backend);
  }, [startDaemonConnection, toast]);

  const scanDaemonDevices = React.useCallback(async (): Promise<DaemonDevice[]> => {
    const slot = slotRef.current;
    if (slot.mode !== "daemon" || !slot.backend) return [];
    if (!settingsRef.current.daemonToken.trim()) {
      toast("Local daemon token is missing. Add it in the Local daemon card first.", "error");
      return [];
    }
    setScanningDaemon(true);
    try {
      const devices = await slot.backend.scanDevices();
      setDaemonDevices(devices);
      const real = devices.filter((device) => !device.simulated);
      if (real.length === 0) toast("No BLE printers found. Power the printer on and keep it nearby.", "info");
      return devices;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/timed out/i.test(message)) {
        toast(
          "Bluetooth scan did not start. Allow Bluetooth access (macOS: System Settings → Privacy & Security → Bluetooth; Windows: Settings → Bluetooth & devices), keep the printer awake, then press Scan nearby again.",
          "error",
        );
      } else {
        toast(message, "error");
      }
      return [];
    } finally {
      setScanningDaemon(false);
    }
  }, [toast]);

  const connectDaemonDevice = React.useCallback(
    async (selector: string) => {
      const slot = slotRef.current;
      if (slot.mode !== "daemon" || !slot.backend) return;
      if (!settingsRef.current.daemonToken.trim()) {
        toast("Local daemon token is missing. Add it in the Local daemon card first.", "error");
        return;
      }
      await startDaemonConnection(slot.backend, selector);
    },
    [startDaemonConnection, toast],
  );

  const connectBluetooth = React.useCallback(async () => {
    const support = checkWebBluetoothSupport();
    setWebBluetooth(support);
    if (!support.supported) {
      toast(support.reason ?? "Web Bluetooth is not supported in this browser.", "error");
      return;
    }
    const slot = slotRef.current;
    if (slot.mode !== "bluetooth") return;
    try {
      await slot.client.connect(profileRef.current, null);
      const device = slot.client.getState().device;
      if (device?.name && !profileTouchedRef.current) {
        const suggested = resolveProfile({ name: device.name });
        if (suggested.id !== profileRef.current.id) {
          slot.client.setProfile(suggested);
          profileRef.current = suggested;
          setProfile(suggested);
          toast(`Device "${device.name}" matched profile ${suggested.name}; applied automatically.`, "info");
        }
      }
      setGatt(slot.client.getState().gatt);
      toast(`Connected to ${device?.name ?? "printer"}`, "success");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cancelled/i.test(message)) toast("Device selection cancelled.", "info");
      else toast(message, "error");
    }
  }, [toast]);

  const connect = React.useCallback(async () => {
    const currentMode = slotRef.current.mode;
    if (currentMode === "emulator") await connectEmulator();
    else if (currentMode === "daemon") await connectDaemon();
    else await connectBluetooth();
  }, [connectBluetooth, connectDaemon, connectEmulator]);

  const switchTransport = React.useCallback(
    async (nextMode: TransportMode) => {
      const old = slotRef.current;
      if (old.mode === nextMode) return;
      old.client.dispose();
      if (old.mode === "daemon" && old.backend) {
        await old.backend.disconnectDaemon().catch(() => undefined);
      } else if (old.transport) {
        await old.transport.disconnect().catch(() => undefined);
      }
      setGatt([]);
      virtualRef.current = null;
      setVirtualOutput(null);
      setPaperOutSimState(false);

      if (nextMode === "daemon") {
        const backend = new DaemonBackend({
          getCredentials: () => ({ url: settingsRef.current.daemonUrl, token: settingsRef.current.daemonToken }),
          getProfile: () => profileRef.current,
          onProfile: (next) => {
            profileRef.current = next;
            setProfile(next);
          },
        });
        const facade = backend.facade();
        slotRef.current = { mode: "daemon", client: facade, backend };
        setClient(facade);
        if (settingsRef.current.daemonToken.trim()) {
          if (typeof window !== "undefined" && window.__OPENPRINT_DAEMON__) {
            // Desktop shell: reuse a live daemon session if there is one, but wait for the user to
            // press Connect (or use the pairing walkthrough) before scanning/claiming a printer.
            void backend.attachDaemon();
          } else {
            void startDaemonConnection(backend);
          }
        } else {
          toast("Local daemon mode selected. Paste the daemon bearer token in the Local daemon card on Devices, then press Connect.", "info");
        }
        return;
      }

      const transport = makeTransport(nextMode);
      const nextClient = new PrinterClient(transport, profileRef.current);
      slotRef.current = { mode: nextMode, transport, client: nextClient };
      setClient(nextClient);
      if (nextMode === "emulator") {
        await finishConnectEmulator(nextClient, profileRef.current).catch(() => undefined);
      }
    },
    [finishConnectEmulator, startDaemonConnection, toast],
  );

  // React to transport mode settings changes (including the initial load from storage).
  React.useEffect(() => {
    if (slotRef.current.mode !== settings.transportMode) {
      void switchTransport(settings.transportMode);
    }
  }, [settings.transportMode, switchTransport]);

  // Apply a different persisted default profile when it loads (unless the user chose one in-session).
  React.useEffect(() => {
    if (profileTouchedRef.current) return;
    if (settings.defaultProfileId === profileRef.current.id) return;
    let next: PrinterProfile;
    try {
      next = getProfile(settings.defaultProfileId);
    } catch {
      return;
    }
    setProfile(next);
    profileRef.current = next;
    const slot = slotRef.current;
    if (slot.mode === "daemon") {
      slot.backend?.setProfile(next);
      return;
    }
    if (slot.mode === "emulator") {
      const transport = slot.transport;
      if (!transport) return;
      void (async () => {
        slot.client.dispose();
        slot.client = new PrinterClient(transport, next);
        slotRef.current = { ...slot, client: slot.client };
        setClient(slot.client);
        try {
          await slot.client.connect(next, null);
        } catch {
          /* reported via state */
        }
      })();
    } else {
      slot.client.setProfile(next);
    }
  }, [settings.defaultProfileId]);

  const reconnectWithProfile = React.useCallback(async (next: PrinterProfile) => {
    const slot = slotRef.current;
    if (slot.mode === "daemon") {
      if (!slot.backend) return;
      slot.backend.setProfile(next);
      if (settingsRef.current.daemonToken.trim()) {
        await startDaemonConnection(slot.backend);
      }
      return;
    }
    if (slot.mode === "emulator") {
      slot.client.dispose();
      const transport = new EmulatorTransport();
      const nextClient = new PrinterClient(transport, next);
      slotRef.current = { mode: "emulator", transport, client: nextClient };
      setClient(nextClient);
      setGatt([]);
      virtualRef.current = null;
      setVirtualOutput(null);
      await finishConnectEmulator(nextClient, next).catch(() => undefined);
    } else {
      slot.client.setProfile(next);
    }
  }, [finishConnectEmulator, startDaemonConnection]);

  const setProfileId = React.useCallback(
    (id: string) => {
      let next: PrinterProfile;
      try {
        next = getProfile(id);
      } catch {
        return;
      }
      profileTouchedRef.current = true;
      setProfile(next);
      profileRef.current = next;
      updateSettings({ defaultProfileId: id });
      void reconnectWithProfile(next);
    },
    [reconnectWithProfile, updateSettings],
  );

  const applyCustomProfile = React.useCallback(
    (custom: PrinterProfile | null) => {
      if (slotRef.current.mode === "daemon") {
        toast("Custom profiles are browser-only. Local daemon mode uses the daemon's configured profile; change it with `openprint connect --profile <id>`.", "warning");
        return;
      }
      if (!custom) {
        setCustomProfile(null);
        setProfile(getProfile(DEFAULT_PROFILE_ID));
        void reconnectWithProfile(getProfile(DEFAULT_PROFILE_ID));
        return;
      }
      setCustomProfile(custom);
      profileTouchedRef.current = true;
      setProfile(custom);
      profileRef.current = custom;
      void reconnectWithProfile(custom);
      toast(`Custom profile "${custom.name}" applied for this session.`, "success");
    },
    [reconnectWithProfile, toast],
  );

  const disconnect = React.useCallback(async () => {
    const slot = slotRef.current;
    try {
      if (slot.mode === "daemon" && slot.backend) {
        await slot.backend.disconnectDaemon();
        setDaemonStatus("unknown");
      } else {
        await slot.client.disconnect();
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  }, [toast]);

  const reconnect = React.useCallback(async () => {
    const slot = slotRef.current;
    if (slot.mode === "emulator") {
      await reconnectWithProfile(profileRef.current);
      return;
    }
    if (slot.mode === "daemon" && slot.backend) {
      const explicit = profileTouchedRef.current ? profileRef.current : undefined;
      try {
        await slot.backend.connectDaemon(explicit, null, 2);
        setDaemonStatus("online");
        const reconnected = slot.backend.getState();
        if (reconnected.profile.id !== profileRef.current.id) {
          profileRef.current = reconnected.profile;
          setProfile(reconnected.profile);
        }
        toast("Reconnected via local daemon.", "success");
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), "error");
      }
      return;
    }
    try {
      await slotRef.current.client.reconnect(3);
      toast("Reconnected", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  }, [reconnectWithProfile, toast]);

  const refreshStatus = React.useCallback(async () => {
    const slot = slotRef.current;
    try {
      if (slot.mode === "daemon" && slot.backend) {
        const status = await slot.backend.requestStatus(2500);
        if (Object.keys(status).length === 0) toast("No status telemetry reported by this printer or daemon.", "info");
        return;
      }
      const status = await slot.client.requestStatus(2500);
      if (Object.keys(status).length === 0) toast("No status telemetry reported by this printer.", "info");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  }, [toast]);

  const feed = React.useCallback(
    async (lines = 5) => {
      const slot = slotRef.current;
      try {
        const result = slot.mode === "daemon" && slot.backend ? await slot.backend.feed(lines) : await slot.client.feed(lines);
        toast(`Fed ${result.rows} dot rows (${(result.rows / 8).toFixed(1)} mm).`, "success");
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), "error");
      }
    },
    [toast],
  );

  const enqueuePrint = React.useCallback(
    async (bitmap: PackedBitmap, meta: PrintJobMeta): Promise<QueueJob> => {
      const slot = slotRef.current;
      const activeProfile = profileRef.current;
      if (bitmap.width !== activeProfile.widthPx) {
        throw new Error(`Raster width ${bitmap.width}px does not match profile ${activeProfile.name} (${activeProfile.widthPx}px).`);
      }
      const opts: Partial<EncodeOptions> = { ...controlsToOptions(encodeControlsRef.current), ...(meta.encodeOptions ?? {}) };
      const estimate = estimatePaper(bitmap, activeProfile, opts);
      if (estimate.paperLengthMm > settingsRef.current.maxPaperMm) {
        throw new Error(
          `Estimated paper length ${(estimate.paperLengthMm / 10).toFixed(1)} cm exceeds your configured limit of ${(settingsRef.current.maxPaperMm / 10).toFixed(0)} cm. Raise the limit in Settings or reduce content.`,
        );
      }
      if (estimate.rows > 16000) throw new Error("Job is too tall (over 16,000 raster rows).");
      const retain = settingsRef.current.retainContent;
      const job = queue.add({
        contentType: meta.contentType,
        source: meta.source,
        printerId: slot.mode === "emulator" ? "OpenPrint Emulator" : slot.client.getState().device?.name ?? "BLE printer",
        profileId: activeProfile.id,
        widthPx: bitmap.width,
        heightPx: bitmap.height,
        paperLengthMm: estimate.paperLengthMm,
        estimatedSeconds: estimate.estimatedSeconds,
        blackPercent: estimate.blackPercent,
        totalBytes: estimate.bytes,
        status: "ready",
        thumbnail: retain ? meta.thumbnail ?? bitmapThumbnail(bitmap) : null,
        meta: {
          label: meta.label,
          textPreview: meta.textPreview ? meta.textPreview.slice(0, 4000) : undefined,
          encodeOptions: meta.encodeOptions ?? {},
          rasterSettings: meta.rasterSettings,
          receiptOnly: slot.mode === "emulator",
        },
      });
      const content: StoredJobContent = {
        bitmap,
        encodeOptions: meta.encodeOptions ?? {},
        label: meta.label,
      };
      contentRef.current.set(job.id, content);
      if (retain) void saveJobContent(job.id, content);
      return job;
    },
    [queue],
  );

  const runJob = React.useCallback(
    async (job: QueueJob) => {
      if (processingRef.current) return;
      const slot = slotRef.current;
      const activeClient = slot.client;
      const isDaemon = slot.mode === "daemon" && Boolean(slot.backend);
      if (!activeClient.connected || activeClient.getState().busy) return;
      processingRef.current = true;
      setActiveJobId(job.id);
      let content = contentRef.current.get(job.id);
      if (!content && settingsRef.current.retainContent) content = await loadJobContent(job.id);
      if (content) contentRef.current.set(job.id, content);
      if (!content) {
        queue.update(job.id, {
          status: "failed",
          error: "Content is no longer available locally. Content retention may be disabled; re-render and print again.",
          errorCode: "content-missing",
        });
        processingRef.current = false;
        setActiveJobId(null);
        setPumpTick((t) => t + 1);
        return;
      }
      const activeProfile = profileRef.current;
      const opts: EncodeOptions = { ...controlsToOptions(encodeControlsRef.current), ...(content.encodeOptions ?? {}) };
      try {
        const estimate = estimatePaper(content.bitmap, activeProfile, opts);
        if (estimate.paperLengthMm > settingsRef.current.maxPaperMm) {
          throw new Error(
            `Estimated paper length ${(estimate.paperLengthMm / 10).toFixed(1)} cm exceeds the configured limit of ${(settingsRef.current.maxPaperMm / 10).toFixed(0)} cm.`,
          );
        }
        queue.update(job.id, {
          status: "transmitting",
          progress: 0,
          bytesTransmitted: 0,
          error: null,
          errorCode: null,
          profileId: activeProfile.id,
          printerId:
            slot.mode === "emulator"
              ? "OpenPrint Emulator"
              : slot.mode === "daemon"
                ? `${activeClient.getState().device?.name ?? "printer"} (daemon)`
                : activeClient.getState().device?.name ?? "BLE printer",
          paperLengthMm: estimate.paperLengthMm,
          estimatedSeconds: estimate.estimatedSeconds,
          totalBytes: estimate.bytes,
          blackPercent: estimate.blackPercent,
        });
        let lastProgressUpdate = 0;
        const onProgress = (progress: number) => {
          const now = Date.now();
          if (now - lastProgressUpdate < 60 && progress < 1) return;
          lastProgressUpdate = now;
          queue.update(job.id, { progress, bytesTransmitted: activeClient.getState().bytesTransmitted });
        };
        const result =
          isDaemon && slot.backend
            ? await slot.backend.printBitmap(content.bitmap, opts, { onProgress })
            : await activeClient.print(content.bitmap, opts, { onProgress });
        queue.update(job.id, {
          status: result.physicalConfirmed ? "completed" : "transmitted",
          progress: 1,
          bytesTransmitted: result.bytes,
          totalBytes: result.bytes,
          physicalConfirmed: result.physicalConfirmed,
          meta: {
            ...(job.meta ?? {}),
            physicalConfirmation: result.physicalConfirmed,
            elapsedMs: result.elapsedMs,
            protocol: activeProfile.protocol,
          },
        });
        if (slot.transport instanceof EmulatorTransport) {
          const reconstructed = slot.transport.virtualPrinter?.reconstructed() ?? null;
          virtualRef.current = reconstructed;
          setVirtualOutput(reconstructed);
        }
        const deviceLabel =
          slot.mode === "emulator"
            ? "OpenPrint Emulator (simulated)"
            : slot.mode === "daemon"
              ? `${activeClient.getState().device?.name ?? "printer"} via local daemon`
              : activeClient.getState().device?.name ?? "printer";
        if (result.physicalConfirmed) {
          toast(`Print confirmed by ${deviceLabel} — ${(result.bytes / 1024).toFixed(1)} KB transmitted.`, "success");
        } else {
          toast(
            slot.mode === "emulator"
              ? `Sent ${(result.bytes / 1024).toFixed(1)} KB to the simulated printer.`
              : `Transmission to ${deviceLabel} complete (${(result.bytes / 1024).toFixed(1)} KB). This protocol has no completion acknowledgment.`,
            "success",
          );
        }
      } catch (error) {
        const code = (error as { code?: string })?.code ?? "print-failed";
        const message = error instanceof Error ? error.message : String(error);
        const cancelled = code === "cancelled";
        queue.update(job.id, {
          status: cancelled ? "cancelled" : "failed",
          error: cancelled ? null : message,
          errorCode: cancelled ? null : code,
        });
        if (!cancelled) toast(`Print failed: ${message}`, "error");
        if (slot.transport instanceof EmulatorTransport) {
          const reconstructed = slot.transport.virtualPrinter?.reconstructed() ?? null;
          setVirtualOutput(reconstructed);
        }
      } finally {
        processingRef.current = false;
        setActiveJobId(null);
        setPumpTick((t) => t + 1);
      }
    },
    [queue, toast],
  );

  // Queue pump: start the next ready job whenever the printer is connected and idle.
  React.useEffect(() => {
    if (processingRef.current) return;
    if (queue.isPaused) return;
    const slot = slotRef.current;
    if (!slot.client.connected || slot.client.getState().busy) return;
    const next = queue.nextPending();
    if (!next) return;
    void runJob(next);
  }, [clientState.connection, clientState.busy, queueJobs, queuePaused, pumpTick, queue, runJob]);

  const setQueuePaused = React.useCallback(
    (paused: boolean) => {
      queue.setPaused(paused);
      setQueuePausedState(paused);
    },
    [queue],
  );

  const cancelJob = React.useCallback(
    (id: string) => {
      if (activeJobRef.current === id) {
        slotRef.current.client.cancelCurrent();
      }
      queue.cancel(id);
    },
    [queue],
  );

  const cancelAll = React.useCallback(() => {
    if (activeJobRef.current) slotRef.current.client.cancelCurrent();
    queue.cancelAll();
  }, [queue]);

  const retryJob = React.useCallback(
    async (id: string) => {
      let content = contentRef.current.get(id);
      if (!content && settingsRef.current.retainContent) content = await loadJobContent(id);
      if (!content) {
        toast("Cannot retry: the raster content was not retained. Re-render the source and print again.", "error");
        queue.update(id, { status: "failed", error: "Content not retained locally", errorCode: "content-missing" });
        return;
      }
      contentRef.current.set(id, content);
      queue.retry(id);
      setPumpTick((t) => t + 1);
    },
    [queue, toast],
  );

  const duplicateJob = React.useCallback(
    async (id: string) => {
      let content = contentRef.current.get(id);
      if (!content && settingsRef.current.retainContent) content = await loadJobContent(id);
      if (!content) {
        toast("Cannot duplicate: the raster content was not retained. Re-render the source and print again.", "error");
        return;
      }
      const copy = queue.duplicate(id);
      if (!copy) return;
      contentRef.current.set(copy.id, content);
      if (settingsRef.current.retainContent) void saveJobContent(copy.id, content);
      setPumpTick((t) => t + 1);
    },
    [queue, toast],
  );

  const removeJob = React.useCallback(
    async (id: string) => {
      if (activeJobRef.current === id) {
        toast("Cancel the active job before removing it from history.", "info");
        return;
      }
      contentRef.current.delete(id);
      queue.remove(id);
      await deleteJobContent(id);
    },
    [queue, toast],
  );

  const clearHistory = React.useCallback(async () => {
    const jobs = queue.list();
    for (const job of jobs) {
      if (job.status === "pending" || job.status === "ready" || job.status === "rendering" || job.status === "transmitting") continue;
      contentRef.current.delete(job.id);
      await deleteJobContent(job.id);
    }
    queue.clearHistory();
  }, [queue]);

  // When content retention is switched off, drop stored rasters for finished jobs.
  React.useEffect(() => {
    if (settings.retainContent) {
      purgeDoneRef.current = false;
      return;
    }
    if (purgeDoneRef.current) return;
    purgeDoneRef.current = true;
    void (async () => {
      for (const job of queue.list()) {
        if (job.status === "pending" || job.status === "ready" || job.status === "transmitting") continue;
        contentRef.current.delete(job.id);
        await deleteJobContent(job.id);
        if (job.thumbnail) queue.update(job.id, { thumbnail: null });
      }
    })();
  }, [settings.retainContent, queue]);

  const testPrint = React.useCallback(async () => {
    try {
      const activeProfile = profileRef.current;
      const width = activeProfile.widthPx;
      const blocks: RenderBlock[] = [
        { type: "heading", text: "OPENPRINT TEST", level: 2, align: "center" },
        {
          type: "paragraph",
          align: "center",
          text: `Profile: ${activeProfile.name}\nProtocol: ${activeProfile.protocol}\nDPI: ${activeProfile.dpi} · Width: ${width}px\n${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC`,
        },
        { type: "divider" },
        { type: "image", bitmap: generateTestPattern(width, 120) },
        { type: "paragraph", align: "center", text: "Alignment bars · checkerboard · 1px lines\nIf these are crisp and straight, the link is healthy." },
      ];
      const { gray } = await renderBlocksToGray(blocks, { widthPx: width, typography: { fontSize: 13, margin: 10 } });
      const bitmap = dither(gray, { algorithm: "threshold", threshold: 150 });
      await enqueuePrint(bitmap, {
        label: "Test print",
        contentType: "application/x-openprint-test",
        source: "test-pattern",
        encodeOptions: { leadingBlankRows: 0, trailingBlankRows: 1 },
        textPreview: "OPENPRINT TEST alignment pattern",
      });
      toast("Test print queued.", "info");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  }, [enqueuePrint, toast]);

  const setPaperOutSim = React.useCallback((value: boolean) => {
    const slot = slotRef.current;
    if (slot.transport instanceof EmulatorTransport) slot.transport.setPaperOut(value);
    setPaperOutSimState(value);
  }, []);

  const checkDaemon = React.useCallback(async () => {
    const base = settingsRef.current.daemonUrl.trim().replace(/\/+$/, "");
    if (!base) {
      setDaemonStatus("offline");
      setDaemonInfo("No daemon URL configured");
      return;
    }
    setDaemonStatus("checking");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const health = await fetch(`${base}/health`, { signal: controller.signal });
      if (!health.ok) throw new Error(`Daemon health check returned HTTP ${health.status}`);
      const token = settingsRef.current.daemonToken.trim();
      const headers: Record<string, string> = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const statusResponse = await fetch(`${base}/v1/printer/status`, { headers, signal: controller.signal });
      if (statusResponse.status === 401) throw new Error("Daemon is running but the API token is missing or wrong. Paste the token shown by `openprint serve`.");
      if (!statusResponse.ok) throw new Error(`Daemon status request failed (HTTP ${statusResponse.status})`);
      const status = await statusResponse.json();
      setDaemonInfo(status);
      setDaemonStatus("online");
    } catch (error) {
      const message = error instanceof DOMException && error.name === "AbortError" ? "Daemon did not respond within 3s" : error instanceof Error ? error.message : String(error);
      setDaemonInfo({ error: message });
      setDaemonStatus("offline");
    } finally {
      clearTimeout(timer);
    }
  }, []);

  // Refresh GATT info when connection changes; Bluetooth transports only expose it while connected.
  React.useEffect(() => {
    if (clientState.connection === "connected") {
      setGatt(clientState.gatt);
    }
  }, [clientState.connection, clientState.gatt]);

  const value = React.useMemo<PrinterContextValue>(
    () => ({
      client,
      state: clientState,
      mode,
      profile,
      profiles,
      setProfileId,
      applyCustomProfile,
      encodeControls,
      setEncodeControls,
      webBluetooth,
      connect,
      connectBluetooth,
      connectEmulator,
      disconnect,
      reconnect,
      refreshStatus,
      feed,
      testPrint,
      queue,
      queueJobs,
      queuePaused,
      setQueuePaused,
      enqueuePrint,
      cancelJob,
      retryJob,
      duplicateJob,
      removeJob,
      cancelAll,
      clearHistory,
      activeJobId,
      virtualOutput,
      paperOutSim,
      setPaperOutSim,
      gatt,
      daemonStatus,
      daemonInfo,
      checkDaemon,
      daemonDevices,
      scanningDaemon,
      scanDaemonDevices,
      connectDaemonDevice,
      transportKind: client.transportKind,
    }),
    [
      client,
      clientState,
      mode,
      profile,
      profiles,
      setProfileId,
      applyCustomProfile,
      encodeControls,
      setEncodeControls,
      webBluetooth,
      connect,
      connectBluetooth,
      connectEmulator,
      disconnect,
      reconnect,
      refreshStatus,
      feed,
      testPrint,
      queue,
      queueJobs,
      queuePaused,
      setQueuePaused,
      enqueuePrint,
      cancelJob,
      retryJob,
      duplicateJob,
      removeJob,
      cancelAll,
      clearHistory,
      activeJobId,
      virtualOutput,
      paperOutSim,
      setPaperOutSim,
      gatt,
      daemonStatus,
      daemonInfo,
      checkDaemon,
      daemonDevices,
      scanningDaemon,
      scanDaemonDevices,
      connectDaemonDevice,
    ],
  );

  return <PrinterContext.Provider value={value}>{children}</PrinterContext.Provider>;
}

export function usePrinter(): PrinterContextValue {
  const ctx = React.useContext(PrinterContext);
  if (!ctx) throw new Error("usePrinter must be used within PrinterProvider");
  return ctx;
}
