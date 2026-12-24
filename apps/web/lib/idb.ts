import type { PackedBitmap } from "@openprint/protocol";
import type { EncodeOptions } from "@openprint/protocol";
import type { QueueJob, QueuePersistence } from "@openprint/bluetooth";
import type { Template } from "@openprint/templates";

const DB_NAME = "openprint";
const DB_VERSION = 2;

type StoreName = "kv" | "history" | "bitmaps" | "templates";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB is not available"));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of ["kv", "history", "bitmaps", "templates"] as StoreName[]) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
  });
  return dbPromise;
}

async function withStore<T>(store: StoreName, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = fn(tx.objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(`IndexedDB ${store} request failed`));
  });
}

export async function idbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  try {
    return await withStore<T | undefined>(store, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
  } catch {
    return undefined;
  }
}

export async function idbSet<T>(store: StoreName, key: string, value: T): Promise<void> {
  try {
    await withStore(store, "readwrite", (s) => s.put(value, key));
  } catch {
    /* storage may be unavailable (private mode) */
  }
}

export async function idbDelete(store: StoreName, key: string): Promise<void> {
  try {
    await withStore(store, "readwrite", (s) => s.delete(key));
  } catch {
    /* ignore */
  }
}

export async function idbGetAll<T>(store: StoreName): Promise<T[]> {
  try {
    return await withStore<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>);
  } catch {
    return [];
  }
}

export async function clearLocalData(): Promise<void> {
  try {
    const db = await openDb();
    await Promise.all(
      (["kv", "history", "bitmaps", "templates"] as StoreName[]).map(
        (store) =>
          new Promise<void>((resolve) => {
            const tx = db.transaction(store, "readwrite");
            tx.objectStore(store).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          }),
      ),
    );
  } catch {
    /* ignore */
  }
  try {
    localStorage.removeItem("openprint-settings");
    localStorage.removeItem("openprint-theme");
    localStorage.removeItem("openprint-custom-templates");
  } catch {
    /* ignore */
  }
}

export const QUEUE_KEY = "queue";

export const idbQueuePersistence: QueuePersistence = {
  async load() {
    const jobs = await idbGet<QueueJob[]>("history", QUEUE_KEY);
    return Array.isArray(jobs) ? jobs : [];
  },
  async save(jobs) {
    await idbSet("history", QUEUE_KEY, jobs);
  },
};

export interface StoredJobContent {
  bitmap: PackedBitmap;
  encodeOptions: EncodeOptions;
  label: string;
}

export async function saveJobContent(jobId: string, content: StoredJobContent): Promise<void> {
  await idbSet("bitmaps", jobId, content);
}

export async function loadJobContent(jobId: string): Promise<StoredJobContent | undefined> {
  return idbGet<StoredJobContent>("bitmaps", jobId);
}

export async function deleteJobContent(jobId: string): Promise<void> {
  await idbDelete("bitmaps", jobId);
}

export async function listCustomTemplates(): Promise<Template[]> {
  const all = await idbGetAll<Template>("templates");
  return all.filter((t) => t && typeof t.id === "string");
}

export async function saveCustomTemplate(template: Template): Promise<void> {
  await idbSet("templates", template.id, template);
}

export async function deleteCustomTemplate(id: string): Promise<void> {
  await idbDelete("templates", id);
}

export async function getKv<T>(key: string): Promise<T | undefined> {
  return idbGet<T>("kv", key);
}

export async function setKv<T>(key: string, value: T): Promise<void> {
  await idbSet("kv", key, value);
}

/** Small localStorage wrapper that tolerates quota / privacy-mode errors. */
export function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function lsSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota errors */
  }
}
