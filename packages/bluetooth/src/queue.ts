export type JobStatus =
  | "pending"
  | "rendering"
  | "ready"
  | "transmitting"
  | "transmitted"
  | "completed"
  | "failed"
  | "cancelled";

export interface QueueJob {
  id: string;
  createdAt: number;
  updatedAt: number;
  contentType: string;
  source: string;
  printerId: string;
  profileId: string;
  status: JobStatus;
  progress: number;
  bytesTransmitted: number;
  totalBytes: number;
  error: string | null;
  errorCode: string | null;
  widthPx: number;
  heightPx: number;
  paperLengthMm: number;
  estimatedSeconds: number;
  blackPercent: number;
  copies: number;
  /** Only true when the printer acknowledged completion (MXW01 AA); cat jobs end as "transmitted". */
  physicalConfirmed: boolean | null;
  /** Optional retained content preview (data URL). Omitted when retention is disabled. */
  thumbnail?: string | null;
  meta?: Record<string, unknown>;
}

export interface QueuePersistence {
  load(): Promise<QueueJob[]>;
  save(jobs: QueueJob[]): Promise<void>;
}

export interface NewJobInput {
  contentType: string;
  source: string;
  printerId?: string;
  profileId: string;
  widthPx: number;
  heightPx: number;
  paperLengthMm?: number;
  estimatedSeconds?: number;
  blackPercent?: number;
  totalBytes?: number;
  copies?: number;
  status?: JobStatus;
  thumbnail?: string | null;
  meta?: Record<string, unknown>;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Reliable local job queue with optional persistence and history operations. */
export class PrintQueue {
  private jobs: QueueJob[] = [];
  private paused = false;
  private listeners = new Set<(jobs: QueueJob[]) => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly persistence?: QueuePersistence) {}

  async load(): Promise<void> {
    if (!this.persistence) return;
    try {
      const stored = await this.persistence.load();
      this.jobs = stored.map((j) => ({ ...j }));
      this.emit();
    } catch {
      this.jobs = [];
    }
  }

  subscribe(listener: (jobs: QueueJob[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(): QueueJob[] {
    return this.jobs.map((j) => ({ ...j }));
  }

  get(id: string): QueueJob | undefined {
    const job = this.jobs.find((j) => j.id === id);
    return job ? { ...job } : undefined;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  add(input: NewJobInput): QueueJob {
    const now = Date.now();
    const job: QueueJob = {
      id: newId(),
      createdAt: now,
      updatedAt: now,
      contentType: input.contentType,
      source: input.source,
      printerId: input.printerId ?? "default",
      profileId: input.profileId,
      status: input.status ?? "pending",
      progress: 0,
      bytesTransmitted: 0,
      totalBytes: input.totalBytes ?? 0,
      error: null,
      errorCode: null,
      widthPx: input.widthPx,
      heightPx: input.heightPx,
      paperLengthMm: input.paperLengthMm ?? 0,
      estimatedSeconds: input.estimatedSeconds ?? 0,
      blackPercent: input.blackPercent ?? 0,
      copies: Math.max(1, Math.floor(input.copies ?? 1)),
      physicalConfirmed: null,
      thumbnail: input.thumbnail ?? null,
      meta: input.meta,
    };
    this.jobs.push(job);
    this.emitAndSave();
    return { ...job };
  }

  update(id: string, patch: Partial<Omit<QueueJob, "id" | "createdAt">>): QueueJob | undefined {
    const idx = this.jobs.findIndex((j) => j.id === id);
    if (idx < 0) return undefined;
    const updated: QueueJob = { ...this.jobs[idx], ...patch, id, createdAt: this.jobs[idx].createdAt, updatedAt: Date.now() };
    this.jobs[idx] = updated;
    this.emitAndSave();
    return { ...updated };
  }

  remove(id: string): boolean {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => j.id !== id);
    if (this.jobs.length !== before) this.emitAndSave();
    return this.jobs.length !== before;
  }

  clearHistory(): void {
    // Keep active jobs; remove finished history only.
    this.jobs = this.jobs.filter((j) => j.status === "pending" || j.status === "rendering" || j.status === "ready" || j.status === "transmitting");
    this.emitAndSave();
  }

  cancel(id: string): QueueJob | undefined {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return undefined;
    if (job.status === "transmitted" || job.status === "completed") return { ...job };
    return this.update(id, { status: "cancelled", progress: job.progress });
  }

  retry(id: string): QueueJob | undefined {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return undefined;
    return this.update(id, { status: "pending", progress: 0, bytesTransmitted: 0, error: null, errorCode: null, physicalConfirmed: null });
  }

  duplicate(id: string): QueueJob | undefined {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return undefined;
    const now = Date.now();
    const copy: QueueJob = {
      ...job,
      id: newId(),
      createdAt: now,
      updatedAt: now,
      status: "pending",
      progress: 0,
      bytesTransmitted: 0,
      error: null,
      errorCode: null,
      physicalConfirmed: null,
    };
    this.jobs.push(copy);
    this.emitAndSave();
    return { ...copy };
  }

  cancelAll(): number {
    let count = 0;
    for (let i = 0; i < this.jobs.length; i++) {
      const j = this.jobs[i];
      if (j.status === "pending" || j.status === "ready" || j.status === "rendering") {
        this.jobs[i] = { ...j, status: "cancelled", updatedAt: Date.now() };
        count++;
      }
    }
    if (count) this.emitAndSave();
    return count;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  /** Move job id to the target index among pending/ready jobs. */
  reorder(id: string, toIndex: number): boolean {
    const from = this.jobs.findIndex((j) => j.id === id);
    if (from < 0) return false;
    const [job] = this.jobs.splice(from, 1);
    const clamped = Math.max(0, Math.min(this.jobs.length, toIndex));
    this.jobs.splice(clamped, 0, job);
    this.emitAndSave();
    return true;
  }

  nextPending(): QueueJob | undefined {
    if (this.paused) return undefined;
    const job = this.jobs.find((j) => j.status === "pending" || j.status === "ready");
    return job ? { ...job } : undefined;
  }

  search(query: string): QueueJob[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.list();
    return this.jobs
      .filter(
        (j) =>
          j.id.toLowerCase().includes(q) ||
          j.source.toLowerCase().includes(q) ||
          j.contentType.toLowerCase().includes(q) ||
          j.status.includes(q) ||
          (j.error ?? "").toLowerCase().includes(q),
      )
      .map((j) => ({ ...j }));
  }

  exportMetadata(): string {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        jobs: this.jobs.map(({ thumbnail: _thumbnail, ...rest }) => rest),
      },
      null,
      2,
    );
  }

  private emit() {
    const snapshot = this.list();
    for (const l of this.listeners) l(snapshot);
  }

  private emitAndSave() {
    this.emit();
    if (!this.persistence) return;
    clearTimeout(this.saveTimer ?? undefined);
    this.saveTimer = setTimeout(() => {
      void this.persistence?.save(this.jobs).catch(() => undefined);
    }, 50);
  }
}
