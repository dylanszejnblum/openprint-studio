"use client";

import * as React from "react";
import {
  ArrowRight,
  CircleStop,
  Copy,
  Dices,
  Download,
  Loader2,
  Play,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Timer,
} from "lucide-react";
import {
  GENERATORS,
  generate,
  surprise,
  type GenOutput,
  type GenParams,
  type GeneratorCategory,
  type GeneratorMeta,
} from "@openprint/generators";
import { processGrayImage, type GrayImage } from "@openprint/raster";
import { estimatePaper, type PackedBitmap, type PrinterProfile } from "@openprint/protocol";
import {
  Badge,
  Button,
  Field,
  Slider,
  cn,
  inputClass,
  selectClass,
  textareaClass,
} from "@openprint/ui";
import { usePrinter, type EncodeControls } from "@/state/PrinterContext";
import { useToast, type ToastTone } from "@/state/ToastContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import {
  composeGrayPages,
  renderBlocksToGray,
  renderPlainTextToGray,
  renderSvgToGray,
  type RenderBlock,
} from "@/lib/canvasRender";
import { downloadText } from "@/lib/format";
import { CUSTOM_GENERATOR_EXAMPLE, runCustomGenerator } from "@/lib/generatorWorker";
import { PaperPreview, ZoomControls } from "./PaperPreview";
import { PrintPanel } from "./PrintPanel";
import { SideSection, ThreePanel, type ThreePanelSide } from "./ThreePanel";

type PlaygroundStyle = "classic" | "bold" | "minimal";
type ContinuousMode = "current" | "surprise";

const CATEGORIES: GeneratorCategory[] = ["creative", "text", "art", "puzzle", "technical"];
const CONTINUOUS_DEFAULTS = {
  intervalSec: 60,
  maxJobs: 5,
  maxPaperMm: 500,
  durationMin: 15,
};

interface PlaygroundRendered {
  bitmap: PackedBitmap;
  kind: string;
  contentType: string;
  textPreview: string;
  outputType: GenOutput["type"];
  seed: number;
  meta?: GeneratorMeta;
  exportText: string;
  exportExt: "svg" | "txt";
}

interface SingleRendered {
  bitmap: PackedBitmap;
  contentType: string;
  /** Raw text / composed text preview; empty for SVG output. */
  preview: string;
  rawSvg?: string;
  rawText?: string;
}

interface ContinuousStats {
  jobsQueued: number;
  paperMm: number;
  maxJobs: number;
  maxPaperMm: number;
  remainingMs: number;
}

interface ContinuousSession {
  id: number;
  active: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  intervalMs: number;
  durationMs: number;
  maxJobs: number;
  maxPaperMm: number;
  baseSeed: number;
  runIndex: number;
  jobsQueued: number;
  paperMm: number;
  kind: string;
  mode: ContinuousMode;
  params: GenParams;
  widthPx: number;
  profile: PrinterProfile;
  encodeControls: EncodeControls;
}

function outputContentType(output: GenOutput): string {
  if (output.type === "svg") return "image/svg+xml";
  if (output.type === "blocks") return "application/x-openprint-composition";
  return "text/plain";
}

async function outputToGray(output: GenOutput, widthPx: number): Promise<{ gray: GrayImage; preview: string }> {
  if (output.type === "text") {
    const composed = await renderPlainTextToGray(output.content, {
      widthPx,
      typography: { font: "mono", fontSize: 14, margin: 12 },
    });
    return { gray: composed.gray, preview: composed.textPreview || output.content };
  }
  if (output.type === "svg") {
    const gray = await renderSvgToGray(output.content, widthPx);
    return { gray, preview: "" };
  }
  const composed = await renderBlocksToGray(output.blocks as unknown as RenderBlock[], { widthPx });
  return { gray: composed.gray, preview: composed.textPreview };
}

async function renderSingleOutput(output: GenOutput, widthPx: number): Promise<SingleRendered> {
  const { gray, preview } = await outputToGray(output, widthPx);
  const threshold = output.type === "svg" ? 145 : 150;
  const processed = processGrayImage(gray, { algorithm: "threshold", threshold });
  return {
    bitmap: processed.bitmap,
    contentType: outputContentType(output),
    preview,
    rawSvg: output.type === "svg" ? output.content : undefined,
    rawText: output.type === "text" ? output.content : undefined,
  };
}

function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_000);
}

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function PlaygroundPage() {
  const printer = usePrinter();
  const { profile } = printer;
  const widthPx = profile.widthPx;
  const { toast } = useToast();
  const { setActiveOutput } = useWorkspace();

  const printerRef = React.useRef(printer);
  printerRef.current = printer;

  // Generator parameters.
  const [seed, setSeed] = React.useState(48271);
  const [complexity, setComplexity] = React.useState(5);
  const [density, setDensity] = React.useState(5);
  const [style, setStyle] = React.useState<PlaygroundStyle>("classic");
  const [height, setHeight] = React.useState(400);
  const [variations, setVariations] = React.useState(1);

  const [selectedKind, setSelectedKind] = React.useState(GENERATORS[0]?.id ?? "quote");
  const [surpriseMode, setSurpriseMode] = React.useState(false);

  const [search, setSearch] = React.useState("");
  const [categoryFilter, setCategoryFilter] = React.useState<"all" | GeneratorCategory>("all");

  const [zoom, setZoom] = React.useState(2);
  const [mobileSide, setMobileSide] = React.useState<ThreePanelSide>("center");
  const [rendered, setRendered] = React.useState<PlaygroundRendered | null>(null);
  const [rendering, setRendering] = React.useState(true);
  const [renderError, setRenderError] = React.useState<string | null>(null);
  const renderSeq = React.useRef(0);

  // Custom generator sandbox.
  const [customCode, setCustomCode] = React.useState(CUSTOM_GENERATOR_EXAMPLE);
  const [customRunning, setCustomRunning] = React.useState(false);
  const [customElapsed, setCustomElapsed] = React.useState<number | null>(null);
  const [customError, setCustomError] = React.useState<string | null>(null);

  // Continuous printing.
  const [intervalSec, setIntervalSec] = React.useState(CONTINUOUS_DEFAULTS.intervalSec);
  const [maxJobs, setMaxJobs] = React.useState(CONTINUOUS_DEFAULTS.maxJobs);
  const [maxPaperMm, setMaxPaperMm] = React.useState(CONTINUOUS_DEFAULTS.maxPaperMm);
  const [durationMin, setDurationMin] = React.useState(CONTINUOUS_DEFAULTS.durationMin);
  const [continuousMode, setContinuousMode] = React.useState<ContinuousMode>("current");
  const [armed, setArmed] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [continuousStats, setContinuousStats] = React.useState<ContinuousStats>({
    jobsQueued: 0,
    paperMm: 0,
    maxJobs: CONTINUOUS_DEFAULTS.maxJobs,
    maxPaperMm: CONTINUOUS_DEFAULTS.maxPaperMm,
    remainingMs: CONTINUOUS_DEFAULTS.durationMin * 60_000,
  });
  const sessionRef = React.useRef<ContinuousSession | null>(null);
  const sessionIdRef = React.useRef(0);
  const uiTickRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  const stopContinuous = React.useCallback(
    (reason?: string, tone: ToastTone = "info", cancelQueue = false) => {
      const session = sessionRef.current;
      if (session) {
        session.active = false;
        if (session.timer) {
          clearTimeout(session.timer);
          session.timer = null;
        }
      }
      if (uiTickRef.current) {
        clearInterval(uiTickRef.current);
        uiTickRef.current = null;
      }
      setRunning(false);
      if (cancelQueue) printerRef.current.cancelAll();
      if (reason) toast(reason, tone);
    },
    [toast],
  );

  React.useEffect(() => {
    return () => {
      const session = sessionRef.current;
      if (session) {
        session.active = false;
        if (session.timer) {
          clearTimeout(session.timer);
          session.timer = null;
        }
      }
      if (uiTickRef.current) {
        clearInterval(uiTickRef.current);
        uiTickRef.current = null;
      }
    };
  }, []);

  const filteredGenerators = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return GENERATORS.filter((generator) => {
      if (categoryFilter !== "all" && generator.category !== categoryFilter) return false;
      if (!q) return true;
      const haystack = `${generator.id} ${generator.name} ${generator.description} ${generator.category}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [search, categoryFilter]);

  // Main render pipeline: generator / surprise (+ variations).
  React.useEffect(() => {
    const seq = ++renderSeq.current;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setRendering(true);
      setRenderError(null);
      try {
        const baseParams: GenParams = {
          seed,
          width: widthPx,
          height,
          complexity,
          density,
          style,
          count: variations,
        };
        const outputs: Array<{ kind: string; output: GenOutput }> = [];
        const count = Math.max(1, Math.min(6, Math.floor(variations) || 1));
        for (let i = 0; i < count; i++) {
          const runSeed = seed + i;
          if (surpriseMode) {
            const result = surprise(runSeed, { ...baseParams, seed: runSeed });
            outputs.push({ kind: result.kind, output: result.output });
          } else {
            outputs.push({ kind: selectedKind, output: generate(selectedKind, { ...baseParams, seed: runSeed }) });
          }
        }
        if (cancelled || seq !== renderSeq.current) return;

        const first = outputs[0];
        if (!first) throw new Error("No output generated");
        const firstKind = first.kind;
        const firstOutput = first.output;
        const meta = GENERATORS.find((generator) => generator.id === firstKind);
        const contentType = outputContentType(firstOutput);

        let bitmap: PackedBitmap;
        let textPreview: string;
        let exportText: string;
        let exportExt: "svg" | "txt";

        if (outputs.length > 1) {
          const pages: GrayImage[] = [];
          const previews: string[] = [];
          for (const entry of outputs) {
            const { gray, preview } = await outputToGray(entry.output, widthPx);
            if (cancelled || seq !== renderSeq.current) return;
            pages.push(gray);
            if (preview) previews.push(preview);
          }
          const composed = composeGrayPages(pages, { widthPx, separators: true, pageNumbers: false });
          bitmap = processGrayImage(composed, { algorithm: "threshold", threshold: 150 }).bitmap;
          const joined = previews.join("\n\n────────\n\n");
          textPreview =
            firstOutput.type === "svg" && joined.length === 0
              ? `SVG · ${meta?.name ?? firstKind} · seed ${seed}`
              : joined.slice(0, 1200);
          exportText =
            firstOutput.type === "text"
              ? outputs
                  .map((entry) => (entry.output.type === "text" ? entry.output.content : ""))
                  .filter(Boolean)
                  .join("\n\n---\n\n")
              : joined || textPreview;
          exportExt = "txt";
        } else {
          const single = await renderSingleOutput(firstOutput, widthPx);
          if (cancelled || seq !== renderSeq.current) return;
          bitmap = single.bitmap;
          textPreview =
            firstOutput.type === "svg"
              ? `SVG · ${meta?.name ?? firstKind} · seed ${seed}`
              : single.preview.slice(0, 1200);
          exportText = single.rawText ?? single.rawSvg ?? single.preview ?? textPreview;
          exportExt = single.rawSvg !== undefined ? "svg" : "txt";
        }

        const next: PlaygroundRendered = {
          bitmap,
          kind: firstKind,
          contentType,
          textPreview,
          outputType: firstOutput.type,
          seed,
          meta,
          exportText,
          exportExt,
        };
        setRendered(next);
        setActiveOutput({
          bitmap,
          label: `Playground · ${firstKind}`,
          source: "playground",
          contentType,
          textPreview,
        });
      } catch (error) {
        if (!cancelled && seq === renderSeq.current) {
          const message = error instanceof Error ? error.message : String(error);
          setRenderError(message);
          toast(message, "error");
        }
      } finally {
        if (!cancelled && seq === renderSeq.current) setRendering(false);
      }
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    surpriseMode,
    selectedKind,
    seed,
    widthPx,
    height,
    complexity,
    density,
    style,
    variations,
    setActiveOutput,
    toast,
  ]);

  const selectGenerator = (id: string) => {
    setSelectedKind(id);
    setSurpriseMode(false);
    setMobileSide("center");
  };

  const handleSurprise = () => {
    let nextSeed = randomSeed();
    if (nextSeed === seed) nextSeed += 1;
    const preview = surprise(nextSeed, {
      seed: nextSeed,
      width: widthPx,
      height,
      complexity,
      density,
      style,
      count: variations,
    });
    setSelectedKind(preview.kind);
    setSurpriseMode(true);
    setSeed(nextSeed);
    setMobileSide("center");
  };

  const handleRegenerate = () => {
    setSeed((prev) => {
      const base = Number.isFinite(prev) ? Math.floor(prev) : 0;
      return base + 1;
    });
  };

  const handleCopy = async () => {
    if (!rendered) return;
    try {
      if (!navigator.clipboard?.writeText) {
        toast("Clipboard is not available in this browser.", "error");
        return;
      }
      await navigator.clipboard.writeText(rendered.exportText || rendered.textPreview);
      toast("Output copied to clipboard.", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const handleDownload = () => {
    if (!rendered) return;
    try {
      const filename = `playground-${rendered.kind}-${rendered.seed}.${rendered.exportExt}`;
      downloadText(
        filename,
        rendered.exportText || rendered.textPreview,
        rendered.exportExt === "svg" ? "image/svg+xml" : "text/plain",
      );
      toast("Output downloaded.", "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const runCustom = async () => {
    if (customRunning) return;
    setCustomRunning(true);
    setCustomError(null);
    try {
      const params: GenParams = {
        seed,
        width: widthPx,
        height,
        complexity,
        density,
        style,
        count: variations,
      };
      const result = await runCustomGenerator(customCode, params);
      const single = await renderSingleOutput(result.output, widthPx);
      const contentType = outputContentType(result.output);
      const textPreview =
        result.output.type === "svg"
          ? `SVG · custom · seed ${seed}`
          : single.preview.slice(0, 1200);
      renderSeq.current += 1;
      const next: PlaygroundRendered = {
        bitmap: single.bitmap,
        kind: "custom",
        contentType,
        textPreview,
        outputType: result.output.type,
        seed,
        exportText: single.rawText ?? single.rawSvg ?? single.preview ?? textPreview,
        exportExt: single.rawSvg !== undefined ? "svg" : "txt",
      };
      setRendered(next);
      setCustomElapsed(result.elapsedMs);
      setRendering(false);
      setRenderError(null);
      setMobileSide("center");
      setActiveOutput({
        bitmap: single.bitmap,
        label: "Playground · custom",
        source: "playground",
        contentType,
        textPreview,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setCustomError(message);
      toast(message, "error");
    } finally {
      setCustomRunning(false);
    }
  };

  const resetCustom = () => {
    setCustomCode(CUSTOM_GENERATOR_EXAMPLE);
    setCustomError(null);
    setCustomElapsed(null);
  };

  const startContinuous = () => {
    if (running) return;
    if (!armed) {
      toast("Arm unattended repeated printing before starting.", "warning");
      return;
    }
    const iv = Number(intervalSec);
    const mj = Number(maxJobs);
    const mp = Number(maxPaperMm);
    const dur = Number(durationMin);
    if (
      !Number.isFinite(iv) ||
      !Number.isFinite(mj) ||
      !Number.isFinite(mp) ||
      !Number.isFinite(dur) ||
      iv <= 0 ||
      mj <= 0 ||
      mp <= 0 ||
      dur <= 0
    ) {
      toast("Continuous printing needs positive interval, max jobs, max paper and duration limits.", "error");
      return;
    }
    const intervalMs = Math.min(3600, Math.max(15, Math.floor(iv))) * 1000;
    const maxJobsSafe = Math.min(100, Math.max(1, Math.floor(mj)));
    const maxPaperSafe = Math.min(5000, Math.max(50, Math.floor(mp)));
    const durationMs = Math.min(120, Math.max(1, Math.floor(dur))) * 60_000;
    const p = printerRef.current;
    const safeSeed = Number.isFinite(seed) ? Math.floor(seed) : 0;
    const params: GenParams = {
      seed: safeSeed,
      width: p.profile.widthPx,
      height,
      complexity,
      density,
      style,
      count: 1,
    };

    const session: ContinuousSession = {
      id: ++sessionIdRef.current,
      active: true,
      timer: null,
      startedAt: Date.now(),
      intervalMs,
      durationMs,
      maxJobs: maxJobsSafe,
      maxPaperMm: maxPaperSafe,
      baseSeed: safeSeed,
      runIndex: 0,
      jobsQueued: 0,
      paperMm: 0,
      kind: selectedKind,
      mode: continuousMode,
      params,
      widthPx: p.profile.widthPx,
      profile: p.profile,
      encodeControls: p.encodeControls,
    };
    sessionRef.current = session;
    setContinuousStats({
      jobsQueued: 0,
      paperMm: 0,
      maxJobs: maxJobsSafe,
      maxPaperMm: maxPaperSafe,
      remainingMs: durationMs,
    });
    setRunning(true);

    if (uiTickRef.current) clearInterval(uiTickRef.current);
    uiTickRef.current = setInterval(() => {
      const current = sessionRef.current;
      if (!current || !current.active) return;
      const remainingMs = Math.max(0, current.startedAt + current.durationMs - Date.now());
      setContinuousStats((prev) => ({ ...prev, remainingMs }));
    }, 500);

    function schedule() {
      if (!session.active || sessionRef.current?.id !== session.id) return;
      session.timer = setTimeout(() => {
        void tick();
      }, session.intervalMs);
    }

    async function tick() {
      if (!session.active || sessionRef.current?.id !== session.id) return;
      if (Date.now() - session.startedAt >= session.durationMs) {
        stopContinuous("Continuous printing stopped: session duration reached.", "info");
        return;
      }
      if (session.runIndex >= session.maxJobs) {
        stopContinuous(`Continuous printing stopped: ${session.maxJobs} job limit reached.`, "info");
        return;
      }
      const runSeed = session.baseSeed + session.runIndex;
      try {
        let output: GenOutput;
        let kind: string;
        if (session.mode === "surprise") {
          const result = surprise(runSeed, { ...session.params, seed: runSeed });
          output = result.output;
          kind = result.kind;
        } else {
          output = generate(session.kind, { ...session.params, seed: runSeed });
          kind = session.kind;
        }
        const single = await renderSingleOutput(output, session.widthPx);
        if (!session.active || sessionRef.current?.id !== session.id) return;
        const opts = {
          density: session.encodeControls.density,
          energy: session.encodeControls.energy,
          speed: session.encodeControls.speed,
          feedRows: session.encodeControls.feedRows,
          rle: session.encodeControls.rle,
        };
        const estimate = estimatePaper(single.bitmap, session.profile, opts);
        if (session.paperMm + estimate.paperLengthMm > session.maxPaperMm) {
          stopContinuous(
            `Continuous printing stopped: next job needs ${estimate.paperLengthMm.toFixed(1)} mm, exceeding the ${session.maxPaperMm} mm paper limit.`,
            "warning",
          );
          return;
        }
        const textPreview =
          output.type === "svg"
            ? `SVG · ${kind} · seed ${runSeed}`
            : single.preview.slice(0, 1200);
        await printerRef.current.enqueuePrint(single.bitmap, {
          label: `Continuous · ${kind} #${session.runIndex + 1}`,
          source: "playground-continuous",
          contentType: "text/plain",
          textPreview,
        });
        if (!session.active || sessionRef.current?.id !== session.id) return;
        session.runIndex += 1;
        session.jobsQueued += 1;
        session.paperMm = Math.round((session.paperMm + estimate.paperLengthMm) * 10) / 10;
        setContinuousStats({
          jobsQueued: session.jobsQueued,
          paperMm: session.paperMm,
          maxJobs: session.maxJobs,
          maxPaperMm: session.maxPaperMm,
          remainingMs: Math.max(0, session.startedAt + session.durationMs - Date.now()),
        });
        if (session.runIndex >= session.maxJobs) {
          stopContinuous(
            `Continuous printing stopped: queued ${session.maxJobs} job${session.maxJobs === 1 ? "" : "s"} (max jobs reached).`,
            "info",
          );
          return;
        }
        if (Date.now() - session.startedAt >= session.durationMs) {
          stopContinuous("Continuous printing stopped: session duration reached.", "info");
          return;
        }
        schedule();
      } catch (error) {
        stopContinuous(error instanceof Error ? error.message : String(error), "error");
      }
    }

    void tick();
  };

  const handleEmergencyStop = () => {
    stopContinuous(undefined, "info", true);
    setArmed(false);
    toast("Emergency stop — continuous printing halted and queued jobs cancelled.", "warning");
  };

  const displayKind = rendered?.kind ?? selectedKind;
  const displayMeta = rendered?.meta ?? GENERATORS.find((generator) => generator.id === displayKind);
  const displayName =
    displayKind === "custom" ? "Custom generator" : displayMeta?.name ?? displayKind;
  const currentMeta = GENERATORS.find((generator) => generator.id === selectedKind);
  const safeMaxJobs = Number.isFinite(maxJobs) ? Math.min(100, Math.max(1, Math.floor(maxJobs) || 1)) : 1;
  const safeMaxPaper = Number.isFinite(maxPaperMm) ? Math.max(0, Math.floor(maxPaperMm)) : 0;
  const safeDurationMs = Number.isFinite(durationMin) ? Math.max(0, durationMin) * 60_000 : 0;

  return (
    <ThreePanel
      leftLabel="Generators"
      centerLabel="Output"
      rightLabel="Print"
      mobileSide={mobileSide}
      onMobileSideChange={setMobileSide}
      left={
        <>
          <div className="flex items-start justify-between gap-2 border-b border-border px-3 py-2.5">
            <div>
              <div className="text-[13px] font-semibold">Playground</div>
              <div className="text-[11px] text-muted">
                {GENERATORS.length} generators · seeded &amp; deterministic
              </div>
            </div>
          </div>

          <SideSection title="Generator library">
            <div className="space-y-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  className={cn(inputClass, "pl-7")}
                  placeholder="Search generators…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  aria-label="Search generators"
                  data-testid="playground-generator-search"
                />
              </div>
              <Field label="Category" htmlFor="playground-category">
                <select
                  id="playground-category"
                  className={selectClass}
                  value={categoryFilter}
                  onChange={(event) => setCategoryFilter(event.target.value as "all" | GeneratorCategory)}
                  data-testid="playground-category"
                >
                  <option value="all">All categories ({GENERATORS.length})</option>
                  {CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category} ({GENERATORS.filter((generator) => generator.category === category).length})
                    </option>
                  ))}
                </select>
              </Field>
              <div className="max-h-[340px] space-y-2 overflow-y-auto pr-1" data-testid="playground-generator-list">
                {CATEGORIES.map((category) => {
                  const items = filteredGenerators.filter((generator) => generator.category === category);
                  if (items.length === 0) return null;
                  return (
                    <div key={category} className="space-y-1">
                      <div className="px-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-muted">
                        {category}
                      </div>
                      {items.map((generator) => {
                        const active = !surpriseMode && selectedKind === generator.id;
                        return (
                          <button
                            key={generator.id}
                            type="button"
                            onClick={() => selectGenerator(generator.id)}
                            aria-pressed={active}
                            data-testid={`playground-generator-${generator.id}`}
                            className={cn(
                              "flex w-full flex-col gap-0.5 rounded-md border px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
                              active
                                ? "border-accent/60 bg-accent/5"
                                : "border-border bg-bg hover:border-fg/25 hover:bg-surface-2",
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg">
                                {generator.name}
                              </span>
                              {generator.fictional ? (
                                <Badge tone="simulated" className="px-1 py-0 text-[8px]">
                                  fictional
                                </Badge>
                              ) : null}
                              <span className="shrink-0 font-mono text-[9px] uppercase tracking-wide text-muted">
                                {generator.outputs}
                              </span>
                            </span>
                            <span className="line-clamp-2 text-[10px] leading-4 text-muted">
                              {generator.description}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
                {filteredGenerators.length === 0 ? (
                  <p className="py-4 text-center text-[11px] text-muted">
                    No generators match “{search}”.
                  </p>
                ) : null}
              </div>
            </div>
          </SideSection>

          <SideSection title="Custom generator" defaultOpen={false}>
            <div className="space-y-2">
              <textarea
                className={cn(textareaClass, "min-h-[150px] text-[11px]")}
                rows={9}
                spellCheck={false}
                value={customCode}
                onChange={(event) => setCustomCode(event.target.value)}
                aria-label="Custom generator code"
                data-testid="playground-custom-code"
              />
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="accent"
                  onClick={() => void runCustom()}
                  disabled={customRunning}
                  data-testid="playground-custom-run"
                >
                  {customRunning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Run
                </Button>
                <Button size="sm" variant="outline" onClick={resetCustom} disabled={customRunning}>
                  <RotateCcw className="h-3.5 w-3.5" /> Reset example
                </Button>
                {customElapsed !== null ? (
                  <span className="ml-auto font-mono text-[10px] text-muted">{customElapsed} ms</span>
                ) : null}
              </div>
              {customError ? (
                <div className="whitespace-pre-wrap break-words rounded-md border border-error/40 bg-error/10 px-2 py-1.5 text-[11px] leading-4 text-error">
                  {customError}
                </div>
              ) : null}
              <p className="text-[11px] leading-4 text-muted">
                Runs in an isolated Web Worker: 1500 ms timeout, worker terminated after each run, no DOM
                or network access, 256 KB text / 512 KB blocks output cap. Memory limits are not
                enforceable in browsers.
              </p>
            </div>
          </SideSection>

          <SideSection title="Continuous printing" defaultOpen={false}>
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Interval" htmlFor="continuous-interval" right="sec">
                  <input
                    id="continuous-interval"
                    type="number"
                    min={15}
                    max={3600}
                    className={inputClass}
                    value={intervalSec}
                    disabled={running}
                    onChange={(event) => setIntervalSec(Number(event.target.value))}
                    data-testid="continuous-interval"
                  />
                </Field>
                <Field label="Max jobs" htmlFor="continuous-max-jobs" right="jobs">
                  <input
                    id="continuous-max-jobs"
                    type="number"
                    min={1}
                    max={100}
                    className={inputClass}
                    value={maxJobs}
                    disabled={running}
                    onChange={(event) => setMaxJobs(Number(event.target.value))}
                    data-testid="continuous-max-jobs"
                  />
                </Field>
                <Field label="Max paper" htmlFor="continuous-max-paper" right="mm">
                  <input
                    id="continuous-max-paper"
                    type="number"
                    min={50}
                    max={5000}
                    className={inputClass}
                    value={maxPaperMm}
                    disabled={running}
                    onChange={(event) => setMaxPaperMm(Number(event.target.value))}
                    data-testid="continuous-max-paper"
                  />
                </Field>
                <Field label="Duration" htmlFor="continuous-duration" right="min">
                  <input
                    id="continuous-duration"
                    type="number"
                    min={1}
                    max={120}
                    className={inputClass}
                    value={durationMin}
                    disabled={running}
                    onChange={(event) => setDurationMin(Number(event.target.value))}
                    data-testid="continuous-duration"
                  />
                </Field>
              </div>
              <Field label="Generator" htmlFor="continuous-generator">
                <select
                  id="continuous-generator"
                  className={selectClass}
                  value={continuousMode}
                  disabled={running}
                  onChange={(event) => setContinuousMode(event.target.value as ContinuousMode)}
                  data-testid="continuous-generator"
                >
                  <option value="current">Current · {currentMeta?.name ?? selectedKind}</option>
                  <option value="surprise">Surprise (new kind each run)</option>
                </select>
              </Field>
              <label className="flex items-start gap-2 text-[11px] leading-4 text-fg">
                <input
                  type="checkbox"
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  checked={armed}
                  disabled={running}
                  onChange={(event) => setArmed(event.target.checked)}
                  data-testid="continuous-arm"
                />
                <span>
                  Arm unattended repeated printing. The printer will run repeatedly at this interval until
                  a limit is hit or you press Emergency Stop. Check the paper roll before arming.
                </span>
              </label>
              {running ? (
                <Button
                  variant="danger"
                  size="md"
                  className="h-11 w-full text-[13px] font-semibold"
                  onClick={handleEmergencyStop}
                  data-testid="emergency-stop"
                >
                  <CircleStop className="h-4 w-4" /> Emergency Stop
                </Button>
              ) : (
                <Button
                  variant="accent"
                  size="sm"
                  className="w-full"
                  onClick={startContinuous}
                  disabled={!armed}
                  data-testid="continuous-start"
                >
                  <Timer className="h-3.5 w-3.5" /> Start continuous printing
                </Button>
              )}
              <div
                className="rounded-md border border-border bg-bg px-2.5 py-2 font-mono text-[10px] leading-4 text-muted"
                data-testid="continuous-status"
              >
                <div>
                  Jobs queued:{" "}
                  <span className="text-fg">
                    {continuousStats.jobsQueued} / {running ? continuousStats.maxJobs : safeMaxJobs}
                  </span>
                </div>
                <div>
                  Paper queued:{" "}
                  <span className="text-fg">
                    {Math.round(continuousStats.paperMm)} /{" "}
                    {running ? continuousStats.maxPaperMm : safeMaxPaper} mm
                  </span>
                </div>
                <div>
                  Remaining:{" "}
                  <span className="text-fg">
                    {formatRemaining(running ? continuousStats.remainingMs : safeDurationMs)}
                  </span>
                </div>
              </div>
              <p className="text-[11px] leading-4 text-muted">
                Hard caps: 100 jobs, 5000 mm paper, 120 minutes. Every job is generated, rendered and
                estimated before it is queued; the loop stops before exceeding any limit.
              </p>
            </div>
          </SideSection>
        </>
      }
      center={
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[13px] font-semibold text-fg">{displayName}</span>
                {surpriseMode && displayKind !== "custom" ? <Badge tone="accent">Surprise</Badge> : null}
                {displayMeta ? <Badge>{displayMeta.category}</Badge> : null}
                {displayMeta?.fictional ? <Badge tone="simulated">Fictional · simulated</Badge> : null}
                <Badge>seed {rendered?.seed ?? seed}</Badge>
                {rendered ? <Badge>{rendered.outputType}</Badge> : null}
                {rendering ? (
                  <span className="inline-flex items-center gap-1 text-[10px] text-muted">
                    <Loader2 className="h-3 w-3 animate-spin" /> generating
                  </span>
                ) : null}
              </div>
              <div className="truncate text-[11px] text-muted">
                {displayMeta?.description ??
                  (displayKind === "custom"
                    ? "Output from your sandboxed custom generator"
                    : "Seeded output rendered to the exact printer raster")}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="sm"
                variant="accent"
                onClick={handleSurprise}
                data-testid="playground-surprise"
                title="Pick a random seed and generator"
              >
                <Dices className="h-3.5 w-3.5" /> Surprise Me
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleRegenerate}
                data-testid="playground-regenerate"
                title="Bump seed by 1"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Regenerate
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => void handleCopy()}
                disabled={!rendered}
                title="Copy output"
                aria-label="Copy output"
                data-testid="playground-copy"
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={handleDownload}
                disabled={!rendered}
                title="Download output"
                aria-label="Download output"
                data-testid="playground-download"
              >
                <Download className="h-3.5 w-3.5" />
              </Button>
              <div className="hidden sm:block">
                <ZoomControls zoom={zoom} onChange={setZoom} />
              </div>
            </div>
          </div>

          <div className="flex flex-1 flex-col items-center gap-3 overflow-y-auto px-4 py-6">
            {renderError ? (
              <div className="w-full max-w-md whitespace-pre-wrap break-words rounded-md border border-error/40 bg-error/10 p-3 text-[12px] text-fg">
                Render error: {renderError}
              </div>
            ) : null}
            <div
              data-testid="playground-preview"
              className={cn("flex flex-col items-center", rendering ? "opacity-75 transition-opacity" : "transition-opacity")}
            >
              <PaperPreview
                bitmap={rendered?.bitmap ?? null}
                zoom={zoom}
                maxHeightClass="max-h-[calc(100vh-300px)]"
                emptyMessage={rendering ? "Generating…" : "No output yet"}
              />
            </div>
            {rendered && rendered.outputType !== "svg" && rendered.textPreview ? (
              <div className="w-full max-w-2xl">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                    Text preview · {Math.min(1200, rendered.textPreview.length)} chars
                  </span>
                </div>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-surface p-2 font-mono text-[11px] leading-4 text-fg">
                  {rendered.textPreview.slice(0, 1200)}
                </pre>
              </div>
            ) : null}
          </div>

          {rendered ? (
            <div className="sticky bottom-0 z-10 border-t border-border bg-surface/95 px-3 py-2.5 backdrop-blur xl:hidden">
              <Button
                variant="accent"
                size="md"
                className="w-full justify-between"
                onClick={() => setMobileSide("right")}
                data-testid="playground-continue-print"
              >
                <span className="flex items-center gap-2">
                  <Printer className="h-4 w-4" /> Continue to print
                </span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          ) : null}
        </div>
      }
      right={
        <PrintPanel
          bitmap={rendered?.bitmap ?? null}
          label={rendered ? `Playground · ${rendered.kind}` : "Playground"}
          source="playground"
          contentType={rendered?.contentType ?? "text/plain"}
          textPreview={rendered?.textPreview}
          extraControlsTitle="Generator"
          extraControls={
            <div className="space-y-3">
              <Field label="Seed" htmlFor="playground-seed">
                <div className="flex items-center gap-1.5">
                  <input
                    id="playground-seed"
                    type="number"
                    min={0}
                    step={1}
                    className={inputClass}
                    value={seed}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      setSeed(Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
                    }}
                    data-testid="playground-seed"
                  />
                  <Button
                    size="icon"
                    variant="outline"
                    onClick={() => setSeed(randomSeed())}
                    title="Random seed"
                    aria-label="Random seed"
                    data-testid="playground-dice"
                  >
                    <Dices className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </Field>
              <Field label="Complexity" htmlFor="playground-complexity" right={`${complexity}`}>
                <Slider
                  id="playground-complexity"
                  min={1}
                  max={10}
                  value={complexity}
                  onValueChange={(value) => setComplexity(Math.round(value))}
                />
              </Field>
              <Field label="Density" htmlFor="playground-density" right={`${density}`}>
                <Slider
                  id="playground-density"
                  min={1}
                  max={10}
                  value={density}
                  onValueChange={(value) => setDensity(Math.round(value))}
                />
              </Field>
              <Field label="Style" htmlFor="playground-style">
                <select
                  id="playground-style"
                  className={selectClass}
                  value={style}
                  onChange={(event) => setStyle(event.target.value as PlaygroundStyle)}
                  data-testid="playground-style"
                >
                  <option value="classic">Classic</option>
                  <option value="bold">Bold</option>
                  <option value="minimal">Minimal</option>
                </select>
              </Field>
              <Field label="Height" htmlFor="playground-height" right={`${height} px`}>
                <Slider
                  id="playground-height"
                  min={256}
                  max={800}
                  step={16}
                  value={height}
                  onValueChange={(value) => setHeight(Math.round(value))}
                />
              </Field>
              <Field label="Variations" htmlFor="playground-variations" right={`${variations}`}>
                <Slider
                  id="playground-variations"
                  min={1}
                  max={6}
                  value={variations}
                  onValueChange={(value) => setVariations(Math.round(value))}
                />
              </Field>
              <Button variant="outline" size="sm" className="w-full" onClick={handleRegenerate}>
                <RefreshCw className="h-3.5 w-3.5" /> Regenerate
              </Button>
              {variations > 1 ? (
                <p className="text-[11px] leading-4 text-muted">
                  Variations generate seeds {seed}–{seed + variations - 1} and stack them on one
                  continuous strip with dashed cut separators.
                </p>
              ) : null}
            </div>
          }
        />
      }
    />
  );
}
