import { describe, expect, it } from "vitest";
import { getProfile, type PackedBitmap } from "@openprint/protocol";
import {
  EmulatorTransport,
  PrintQueue,
  PrinterClient,
  PrinterError,
  generateTestPattern,
  writeToCharacteristic,
  type BtCharacteristic,
  type QueueJob,
} from "../src";

const fast = (id: string) => ({ ...getProfile(id), writeDelayMs: 0 });

function bitmap384(height: number, pixels: Array<[number, number]> = []): PackedBitmap {
  const stride = 48;
  const data = new Uint8Array(stride * height);
  for (const [x, y] of pixels) data[y * stride + (x >> 3)] |= 1 << (7 - (x & 7));
  return { width: 384, height, data };
}

function pixelAt(bitmap: { width: number; height: number; data: Uint8Array }, x: number, y: number): number {
  const stride = Math.ceil(bitmap.width / 8);
  return (bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
}

describe("printer client with MXW01 emulator", () => {
  it("connects, queries status and completes a print with physical confirmation", async () => {
    const transport = new EmulatorTransport();
    const client = new PrinterClient(transport);
    const profile = fast("c9-mxw01");
    await client.connect(profile);
    expect(client.connected).toBe(true);
    expect(client.getState().status.batteryPercent).toBe(87);
    expect(client.getState().status.temperatureC).toBe(28);

    const bmp = bitmap384(2, [
      [0, 0],
      [383, 1],
    ]);
    const result = await client.print(bmp, { rle: false });
    expect(result.physicalConfirmed).toBe(true);
    expect(result.encoded.metadata.paddedRows).toBe(90);

    const reconstructed = transport.virtualPrinter!.reconstructed();
    expect(reconstructed.simulated).toBe(true);
    expect(reconstructed.protocol).toBe("mxw01");
    expect(reconstructed.jobComplete).toBe(true);
    expect(reconstructed.height).toBe(90);
    expect(pixelAt(reconstructed.bitmap!, 0, 0)).toBe(1);
    expect(pixelAt(reconstructed.bitmap!, 383, 1)).toBe(1);
    expect(pixelAt(reconstructed.bitmap!, 1, 0)).toBe(0);
    expect(reconstructed.density).toBe(0x5d);
    client.dispose();
  });

  it("rejects printing when the device reports out of paper", async () => {
    const transport = new EmulatorTransport({ paperOut: true });
    const client = new PrinterClient(transport);
    await client.connect(fast("c9-mxw01"));
    const failed = await client.print(bitmap384(1)).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(PrinterError);
    expect((failed as PrinterError).message).toMatch(/Out of paper/);
    expect(client.getState().busy).toBe(false);
    client.dispose();
  });

  it("reports feed as unsupported for MXW01", async () => {
    const transport = new EmulatorTransport();
    const client = new PrinterClient(transport);
    await client.connect(fast("c9-mxw01"));
    await expect(client.feed(3)).rejects.toMatchObject({ code: "unsupported" });
    client.dispose();
  });
});

describe("printer client with 51 78 emulator", () => {
  it("prints with RLE, feeds paper and reports no physical confirmation", async () => {
    const transport = new EmulatorTransport();
    const client = new PrinterClient(transport);
    const profile = fast("gt01");
    await client.connect(profile);
    const bmp = bitmap384(3, [
      [0, 0],
      [200, 1],
      [383, 2],
    ]);
    const result = await client.print(bmp, { rle: true });
    expect(result.physicalConfirmed).toBe(false);
    const reconstructed = transport.virtualPrinter!.reconstructed();
    // gt01 profile adds one leading and one trailing blank row.
    expect(reconstructed.height).toBe(5);
    expect(reconstructed.feedRows).toBe(96);
    expect(pixelAt(reconstructed.bitmap!, 0, 1)).toBe(1);
    expect(pixelAt(reconstructed.bitmap!, 200, 2)).toBe(1);
    expect(pixelAt(reconstructed.bitmap!, 383, 3)).toBe(1);
    expect(pixelAt(reconstructed.bitmap!, 100, 2)).toBe(0);
    expect(reconstructed.jobComplete).toBe(true);

    const feed = await client.feed(2);
    expect(feed.supported).toBe(true);
    expect(feed.rows).toBe(48);
    expect(transport.virtualPrinter!.reconstructed().feedRows).toBe(144);
    client.dispose();
  });

  it("decodes raw A2 rows through a generic profile with 20-byte chunking", async () => {
    const transport = new EmulatorTransport();
    const client = new PrinterClient(transport);
    await client.connect(fast("generic-cat"));
    const bmp = bitmap384(2, [[9, 0]]);
    await client.print(bmp, { rle: false });
    const reconstructed = transport.virtualPrinter!.reconstructed();
    expect(reconstructed.height).toBe(2);
    expect(pixelAt(reconstructed.bitmap!, 9, 0)).toBe(1);
    client.dispose();
  });

  it("pauses writes on AE pause notifications and resumes after AE resume", async () => {
    const { catFrame } = await import("@openprint/protocol");
    const { TransportError } = await import("../src");
    const listeners = new Set<(n: { channel: "control" | "data"; data: Uint8Array; timestamp: number }) => void>();
    let connected = false;
    let writes = 0;
    let paused = false;
    let wroteWhilePaused = false;
    const transport = {
      kind: "mock-flow-control",
      get connected() {
        return connected;
      },
      get device() {
        return connected ? { id: "mock", name: "Mock GB01" } : null;
      },
      async connect() {
        connected = true;
        return { id: "mock", name: "Mock GB01" };
      },
      async disconnect() {
        connected = false;
      },
      async write() {
        if (paused) {
          wroteWhilePaused = true;
          throw new TransportError("write while paused", "test");
        }
        writes++;
        if (writes === 3) {
          paused = true;
          const pause = catFrame(0xae, [0x10], 1);
          for (const l of listeners) l({ channel: "control", data: pause, timestamp: Date.now() });
          setTimeout(() => {
            paused = false;
            const resume = catFrame(0xae, [0x00], 1);
            for (const l of listeners) l({ channel: "control", data: resume, timestamp: Date.now() });
          }, 30);
        }
      },
      onNotification(l: (n: { channel: "control" | "data"; data: Uint8Array; timestamp: number }) => void) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      onLog() {
        return () => undefined;
      },
      onDisconnect() {
        return () => undefined;
      },
    };
    const client = new PrinterClient(transport);
    await client.connect(fast("gb01"));
    const result = await client.print(bitmap384(1), { rle: false });
    expect(result.physicalConfirmed).toBe(false);
    expect(wroteWhilePaused).toBe(false);
    // One extra write is the A3 state query issued during connect().
    expect(writes).toBe(result.steps + 1);
    expect(client.getState().status.paused).toBe(false);
    client.dispose();
  });
});

describe("test pattern", () => {
  it("builds a 384x160 alignment bitmap", () => {
    const bmp = generateTestPattern();
    expect(bmp.width).toBe(384);
    expect(bmp.height).toBe(160);
    expect(bmp.data.length).toBe(48 * 160);
    expect(pixelAt(bmp, 0, 0)).toBe(1);
    expect(pixelAt(bmp, 20, 20)).toBe(1);
    expect(pixelAt(bmp, 2, 2)).toBe(0);
  });
});

describe("print queue", () => {
  const base = {
    contentType: "text/plain",
    source: "hello.txt",
    profileId: "c9-mxw01",
    widthPx: 384,
    heightPx: 100,
  };

  it("tracks lifecycle, reorders, duplicates, retries and cancels", () => {
    const queue = new PrintQueue();
    const a = queue.add({ ...base, source: "a.txt" });
    const b = queue.add({ ...base, source: "b.txt" });
    const c = queue.add({ ...base, source: "c.txt" });
    expect(queue.nextPending()?.id).toBe(a.id);

    queue.update(a.id, { status: "transmitting", progress: 0.5 });
    queue.update(a.id, { status: "transmitted", progress: 1, physicalConfirmed: false });
    expect(queue.nextPending()?.id).toBe(b.id);

    queue.reorder(c.id, 0);
    expect(queue.list().map((j) => j.source)).toEqual(["c.txt", "a.txt", "b.txt"]);

    const copy = queue.duplicate(b.id)!;
    expect(copy.id).not.toBe(b.id);
    expect(copy.status).toBe("pending");

    queue.update(b.id, { status: "failed", error: "paper out", errorCode: "paper-out" });
    queue.cancel(c.id);
    expect(queue.get(c.id)?.status).toBe("cancelled");
    const retried = queue.retry(b.id)!;
    expect(retried.status).toBe("pending");
    expect(retried.error).toBeNull();

    queue.setPaused(true);
    expect(queue.nextPending()).toBeUndefined();
    queue.setPaused(false);
    expect(queue.nextPending()).toBeDefined();

    queue.clearHistory();
    expect(queue.list().every((j) => j.id === copy.id || j.status === "pending")).toBe(true);
    expect(queue.search("hello").length).toBe(0); // a.txt was transmitted and cleared from history
    expect(queue.search("b.txt").length).toBeGreaterThan(0); // pending retry + duplicate remain
  });

  it("cancels all queued jobs and exports metadata without thumbnails", () => {
    const queue = new PrintQueue();
    queue.add({ ...base, thumbnail: "data:image/png;base64,AAA" });
    queue.add({ ...base });
    expect(queue.cancelAll()).toBe(2);
    const exported = JSON.parse(queue.exportMetadata()) as { jobs: QueueJob[] };
    expect(exported.jobs).toHaveLength(2);
    expect(exported.jobs[0]).not.toHaveProperty("thumbnail");
  });

  it("persists through an injected adapter", async () => {
    let stored: QueueJob[] = [];
    const queue = new PrintQueue({
      load: async () => stored,
      save: async (jobs) => {
        stored = jobs;
      },
    });
    queue.add(base);
    await new Promise((r) => setTimeout(r, 80));
    expect(stored).toHaveLength(1);

    const second = new PrintQueue({
      load: async () => stored,
      save: async (jobs) => {
        stored = jobs;
      },
    });
    await second.load();
    expect(second.list()).toHaveLength(1);
  });
});

describe("web bluetooth write mode selection", () => {
  function fakeCharacteristic(properties: BtCharacteristic["properties"], calls: string[]): BtCharacteristic {
    return Object.assign(new EventTarget(), {
      uuid: "0000ae01-0000-1000-8000-00805f9b34fb",
      properties,
      writeValueWithoutResponse: async () => {
        calls.push("without");
      },
      writeValueWithResponse: async () => {
        calls.push("with");
      },
      writeValue: async () => {
        calls.push("generic");
      },
    }) as BtCharacteristic;
  }

  it("uses write-with-response when only write is supported", async () => {
    const calls: string[] = [];
    const char = fakeCharacteristic({ write: true }, calls);
    await writeToCharacteristic(char, new Uint8Array([1, 2, 3]));
    expect(calls).toEqual(["with"]);
  });

  it("prefers write-without-response when supported", async () => {
    const calls: string[] = [];
    const char = fakeCharacteristic({ write: true, writeWithoutResponse: true }, calls);
    await writeToCharacteristic(char, new Uint8Array([1]));
    expect(calls).toEqual(["without"]);
  });

  it("rejects characteristics with no write support", async () => {
    const calls: string[] = [];
    const char = fakeCharacteristic({ read: true }, calls);
    await expect(writeToCharacteristic(char, new Uint8Array([1]))).resolves.toBeUndefined();
    expect(calls).toEqual(["generic"]);
  });
});
