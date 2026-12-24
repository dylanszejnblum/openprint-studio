"use client";

import * as React from "react";
import {
  CircleStop,
  Copy,
  Download,
  History,
  Info,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { QueueJob } from "@openprint/bluetooth";
import {
  Badge,
  Button,
  EmptyState,
  Panel,
  cn,
  inputClass,
  selectClass,
} from "@openprint/ui";
import { usePrinter } from "@/state/PrinterContext";
import { useToast } from "@/state/ToastContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import { downloadText, formatDateTime, formatMm } from "@/lib/format";
import { STATUS_LABELS, statusTone } from "./PrintPanel";

const STATUS_FILTERS = [
  "pending",
  "ready",
  "transmitting",
  "completed",
  "transmitted",
  "failed",
  "cancelled",
] as const;

type StatusFilter = "all" | (typeof STATUS_FILTERS)[number];

function jobLabel(job: QueueJob): string {
  const raw = job.meta?.label;
  if (typeof raw === "string" && raw.trim()) return raw;
  return job.source;
}

function confirmationLabel(status: string): string {
  if (status === "completed") return "Printer confirmed";
  if (status === "transmitted") return "Sent · no ack";
  return "—";
}

function SummaryCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2.5">
      <div className="font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-muted">
        {label}
      </div>
      <div className="mt-1 text-[18px] font-semibold leading-6 text-fg">{value}</div>
      {hint ? <div className="text-[10px] leading-4 text-muted">{hint}</div> : null}
    </div>
  );
}

export function HistoryPage() {
  const printer = usePrinter();
  const {
    queue,
    queueJobs,
    queuePaused,
    setQueuePaused,
    cancelAll,
    cancelJob,
    retryJob,
    duplicateJob,
    removeJob,
    clearHistory,
  } = printer;
  const { toast } = useToast();
  const { navigate } = useWorkspace();

  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const [clearConfirm, setClearConfirm] = React.useState(false);
  const confirmTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (confirmTimerRef.current) {
        clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
    };
  }, []);

  const summary = React.useMemo(() => {
    let completed = 0;
    let transmitted = 0;
    let failed = 0;
    let paperMm = 0;
    for (const job of queueJobs) {
      if (job.status === "completed") completed += 1;
      else if (job.status === "transmitted") transmitted += 1;
      else if (job.status === "failed") failed += 1;
      if (Number.isFinite(job.paperLengthMm)) paperMm += job.paperLengthMm;
    }
    return { total: queueJobs.length, completed, transmitted, failed, paperMm };
  }, [queueJobs]);

  const visibleJobs = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return queueJobs
      .filter((job) => {
        if (statusFilter !== "all" && job.status !== statusFilter) return false;
        if (!q) return true;
        const label = typeof job.meta?.label === "string" ? job.meta.label : "";
        return [job.id, job.source, job.contentType, job.status, label].some((value) =>
          value.toLowerCase().includes(q),
        );
      })
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [queueJobs, search, statusFilter]);

  const queuedCount = React.useMemo(
    () =>
      queueJobs.filter(
        (job) =>
          job.status === "pending" ||
          job.status === "ready" ||
          job.status === "rendering" ||
          job.status === "transmitting",
      ).length,
    [queueJobs],
  );

  const exportMetadata = () => {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      downloadText(`openprint-history-${stamp}.json`, queue.exportMetadata());
      toast("Exported job metadata JSON.", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const togglePause = () => {
    const next = !queuePaused;
    setQueuePaused(next);
    toast(next ? "Queue paused." : "Queue resumed.", "info");
  };

  const handleCancelAll = () => {
    cancelAll();
    toast("Cancelled all queued jobs.", "warning");
  };

  const handleClearHistory = async () => {
    if (!clearConfirm) {
      setClearConfirm(true);
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = setTimeout(() => {
        setClearConfirm(false);
        confirmTimerRef.current = null;
      }, 5000);
      return;
    }
    if (confirmTimerRef.current) {
      clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setClearConfirm(false);
    try {
      await clearHistory();
      toast("History cleared. Active jobs were kept.", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
  };

  return (
    <div className="h-full overflow-y-auto" data-testid="history-page">
      <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-muted" />
              <h1 className="text-[18px] font-semibold leading-6 text-fg">Print history</h1>
            </div>
            <p className="mt-0.5 text-[12px] leading-5 text-muted">
              Local queue and job records. Completed means the printer acknowledged the job; transmitted
              means all bytes were sent without an acknowledgement.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              className={cn(inputClass, "pl-7")}
              placeholder="Search jobs, labels, sources…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="Search print history"
              data-testid="history-search"
            />
          </div>
          <select
            className={cn(selectClass, "w-auto min-w-[138px]")}
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
            aria-label="Filter by status"
            data-testid="history-status"
          >
            <option value="all">All statuses</option>
            {STATUS_FILTERS.map((status) => (
              <option key={status} value={status}>
                {STATUS_LABELS[status] ?? status}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={exportMetadata}
              title="Download job metadata as JSON"
              data-testid="history-export"
            >
              <Download className="h-3.5 w-3.5" /> Export metadata
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={togglePause}
              title={queuePaused ? "Resume the print queue" : "Pause the print queue"}
              data-testid="history-pause"
            >
              {queuePaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              {queuePaused ? "Resume queue" : "Pause queue"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={handleCancelAll}
              disabled={queuedCount === 0}
              title="Cancel pending, ready and transmitting jobs"
              data-testid="history-cancel-all"
            >
              <CircleStop className="h-3.5 w-3.5" /> Cancel all queued
            </Button>
            <Button
              size="sm"
              variant={clearConfirm ? "danger" : "outline"}
              onClick={() => void handleClearHistory()}
              disabled={queueJobs.length === 0}
              title="Remove finished jobs from history (active jobs are kept)"
              data-testid="history-clear"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {clearConfirm ? "Click again to confirm" : "Clear history"}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <SummaryCard label="Total jobs" value={summary.total} />
          <SummaryCard
            label="Acknowledged"
            value={summary.completed}
            hint="Printer confirmed (MXW01 AA)"
          />
          <SummaryCard
            label="Transmitted"
            value={summary.transmitted}
            hint="Sent · no completion ack"
          />
          <SummaryCard label="Failed" value={summary.failed} />
          <SummaryCard
            label="Total paper"
            value={summary.paperMm > 0 ? formatMm(summary.paperMm) : "—"}
            hint={`${Math.round(summary.paperMm * 10) / 10} mm queued`}
          />
        </div>

        {queueJobs.length === 0 ? (
          <Panel padded>
            <EmptyState
              icon={<History className="h-6 w-6" />}
              title="No print jobs yet"
              description="Jobs printed from Studio, Playground or Templates appear here with status, paper usage and confirmation details. Retry and duplicate require retained raster content."
              action={
                <Button variant="accent" size="sm" onClick={() => navigate("studio")} data-testid="history-empty-studio">
                  Open Studio
                </Button>
              }
            />
          </Panel>
        ) : visibleJobs.length === 0 ? (
          <Panel padded>
            <EmptyState
              icon={<Search className="h-6 w-6" />}
              title="No jobs match these filters"
              description="Try a different search term or status filter."
              action={
                <Button variant="outline" size="sm" onClick={clearFilters} data-testid="history-clear-filters">
                  Clear filters
                </Button>
              }
            />
          </Panel>
        ) : (
          <Panel className="overflow-hidden">
            <div className="overflow-x-auto">
              <table
                className="w-full min-w-[980px] border-collapse text-left text-[12px]"
                data-testid="history-table"
              >
                <thead>
                  <tr className="border-b border-border bg-surface-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
                    <th className="px-3 py-2 font-semibold">Job</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                    <th className="px-3 py-2 font-semibold">Printer / Profile</th>
                    <th className="px-3 py-2 font-semibold">Paper</th>
                    <th className="px-3 py-2 font-semibold">Coverage</th>
                    <th className="px-3 py-2 font-semibold">Created</th>
                    <th className="px-3 py-2 font-semibold">Confirmation</th>
                    <th className="px-3 py-2 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleJobs.map((job) => {
                    const label = jobLabel(job);
                    const progressPct = Math.round(
                      Math.min(1, Math.max(0, Number.isFinite(job.progress) ? job.progress : 0)) * 100,
                    );
                    const canRetry = job.status === "failed" || job.status === "cancelled";
                    const canCancel =
                      job.status === "pending" || job.status === "ready" || job.status === "transmitting";
                    const canRemove =
                      job.status === "completed" ||
                      job.status === "transmitted" ||
                      job.status === "failed" ||
                      job.status === "cancelled";
                    const confirmation = confirmationLabel(job.status);
                    return (
                      <tr
                        key={job.id}
                        className="border-b border-border last:border-b-0 hover:bg-surface-2/50"
                        data-testid={`history-row-${job.id}`}
                      >
                        <td className="px-3 py-2.5 align-top">
                          <div className="max-w-[240px] break-words font-medium text-fg">{label}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted">
                            <span title={job.id}>{job.id.slice(0, 8)}</span>
                            <span className="text-border">/</span>
                            <span className="max-w-[170px] truncate" title={job.contentType}>
                              {job.contentType}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <Badge tone={statusTone(job.status)}>
                            {STATUS_LABELS[job.status] ?? job.status}
                          </Badge>
                          {job.status === "transmitting" ? (
                            <div className="mt-1.5 w-28">
                              <div className="h-1 overflow-hidden rounded-full bg-surface-2">
                                <div
                                  className="h-full bg-accent transition-[width]"
                                  style={{ width: `${progressPct}%` }}
                                />
                              </div>
                              <div className="mt-0.5 font-mono text-[10px] text-muted">{progressPct}%</div>
                            </div>
                          ) : null}
                          {job.status === "failed" ? (
                            <div className="mt-1 max-w-[220px] whitespace-pre-wrap break-words text-[11px] leading-4 text-error">
                              {job.error ?? "Print failed"}
                              {job.errorCode ? (
                                <span className="ml-1 font-mono text-[10px] text-muted">
                                  ({job.errorCode})
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="max-w-[160px] truncate text-fg" title={job.printerId}>
                            {job.printerId}
                          </div>
                          <div className="font-mono text-[10px] text-muted">{job.profileId}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 align-top font-mono text-[11px] text-fg">
                          {job.paperLengthMm ? formatMm(job.paperLengthMm) : "—"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 align-top font-mono text-[11px] text-fg">
                          {Number.isFinite(job.blackPercent) ? `${job.blackPercent.toFixed(1)}%` : "—"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 align-top text-[11px] text-muted">
                          {formatDateTime(job.createdAt)}
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <span
                            className={cn(
                              "text-[11px]",
                              job.status === "completed"
                                ? "text-success"
                                : job.status === "transmitted"
                                  ? "text-fg"
                                  : "text-muted",
                            )}
                            title={
                              job.status === "completed"
                                ? "Printer acknowledged completion (MXW01 AA)"
                                : job.status === "transmitted"
                                  ? "All bytes sent; 51 78 has no completion acknowledgement"
                                  : undefined
                            }
                          >
                            {confirmation}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <div className="flex items-center justify-end gap-0.5">
                            {canRetry ? (
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                title="Retry job"
                                aria-label={`Retry job ${job.id.slice(0, 8)}`}
                                data-testid={`history-retry-${job.id}`}
                                onClick={() => void retryJob(job.id)}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </Button>
                            ) : null}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              title="Duplicate job"
                              aria-label={`Duplicate job ${job.id.slice(0, 8)}`}
                              data-testid={`history-duplicate-${job.id}`}
                              onClick={() => void duplicateJob(job.id)}
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </Button>
                            {canCancel ? (
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                title="Cancel job"
                                aria-label={`Cancel job ${job.id.slice(0, 8)}`}
                                data-testid={`history-cancel-${job.id}`}
                                onClick={() => cancelJob(job.id)}
                              >
                                <X className="h-3.5 w-3.5" />
                              </Button>
                            ) : null}
                            {canRemove ? (
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                title="Remove from history"
                                aria-label={`Remove job ${job.id.slice(0, 8)}`}
                                data-testid={`history-remove-${job.id}`}
                                onClick={() => void removeJob(job.id)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        )}

        <div className="rounded-lg border border-border bg-surface px-3 py-2.5 text-[11px] leading-4 text-muted">
          <div className="mb-1 flex items-center gap-1.5 font-medium text-fg">
            <Info className="h-3.5 w-3.5" /> Confirmation &amp; retention notes
          </div>
          <ul className="list-disc space-y-0.5 pl-4">
            <li>
              <span className="text-fg">Completed</span> means the printer acknowledged the job (MXW01
              AA). <span className="text-fg">Transmitted</span> means every byte was sent; the 51 78
              family has no completion acknowledgement, so those jobs end as transmitted.
            </li>
            <li>
              Retry and Duplicate need the retained raster content. When content retention is disabled in
              Settings, finished jobs keep only metadata and cannot be retried or duplicated.
            </li>
            <li>Clearing history removes finished jobs only; active jobs stay in the queue.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
