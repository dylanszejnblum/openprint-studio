"use client";

import * as React from "react";
import {
  ArrowRight,
  FileText,
  FileUp,
  KeyRound,
  Loader2,
  Printer,
  RotateCw,
  ScanText,
  Trash2,
  Upload,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  Badge,
  Button,
  Divider,
  EmptyState,
  Field,
  Slider,
  Toggle,
  cn,
  inputClass,
  selectClass,
} from "@openprint/ui";
import { processGrayImage, type RasterSettings } from "@openprint/raster";
import { formatPageRange, htmlToText, markdownToBlocks, parsePageRange, type DocumentBlock } from "@openprint/documents";
import { usePrinter } from "@/state/PrinterContext";
import { useToast } from "@/state/ToastContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import {
  DEFAULT_TYPOGRAPHY,
  composeGrayPages,
  renderBlocksToGray,
  type RenderBlock,
} from "@/lib/canvasRender";
import { textToBlocks } from "@/lib/ingest";
import {
  PdfPasswordRequiredError,
  closePdfDocument,
  extractPdfPageText,
  getPdfPageInfos,
  loadPdfDocument,
  pageNeedsLegibilityWarning,
  renderPdfPageToGray,
  renderPdfThumbnail,
  splitPosterTiles,
  type PdfCrop,
  type PdfMode,
  type PdfPageInfo,
} from "@/lib/pdf";
import { formatBytes } from "@/lib/format";
import { PaperPreview, ZoomControls } from "./PaperPreview";
import { PrintPanel } from "./PrintPanel";
import { DEFAULT_RASTER_SETTINGS, RasterControls } from "./RasterControls";
import { SideSection, ThreePanel, type ThreePanelSide } from "./ThreePanel";

const DOC_RASTER_DEFAULTS: RasterSettings = {
  ...DEFAULT_RASTER_SETTINGS,
  algorithm: "threshold",
  threshold: 155,
};

const MAX_PAGES = 50;
const MAX_THUMBNAILS = 30;

const MODE_INFO: Record<PdfMode, { label: string; description: string }> = {
  original: {
    label: "Original layout",
    description: "Preserve each page's layout and scale it to the printable width.",
  },
  reflow: {
    label: "Reflow",
    description: "Extract the text layer and rebuild it for narrow thermal paper. Scanned pages without a text layer need OCR, which is not bundled.",
  },
  section: {
    label: "Section",
    description: "Pick a region of each page with the crop controls and print it large enough to read.",
  },
  poster: {
    label: "Poster",
    description: "Split each page into multiple printable tiles that can be taped together.",
  },
};

interface RenderedDoc {
  bitmap: NonNullable<ReturnType<typeof processGrayImage>["bitmap"]>;
  warnings: string[];
  textPreview: string;
}

interface TextDoc {
  name: string;
  blocks: RenderBlock[];
  raw: string;
}

function defaultCrop(): PdfCrop {
  return { x: 0, y: 0, w: 1, h: 1 };
}

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export function DocumentsPage() {
  const { profile } = usePrinter();
  const { toast } = useToast();
  const { setActiveOutput } = useWorkspace();
  const widthPx = profile.widthPx;

  const [pdfDoc, setPdfDoc] = React.useState<PDFDocumentProxy | null>(null);
  const [pdfName, setPdfName] = React.useState("");
  const [pdfSize, setPdfSize] = React.useState(0);
  const [pageInfos, setPageInfos] = React.useState<PdfPageInfo[]>([]);
  const [selectedPages, setSelectedPages] = React.useState<number[]>([]);
  const [rangeInput, setRangeInput] = React.useState("1");
  const [thumbnails, setThumbnails] = React.useState<Record<number, string>>({});
  const [thumbsLoading, setThumbsLoading] = React.useState(false);
  const [passwordRequired, setPasswordRequired] = React.useState(false);
  const [passwordInput, setPasswordInput] = React.useState("");
  const [passwordError, setPasswordError] = React.useState<string | null>(null);
  const [rawBuffer, setRawBuffer] = React.useState<ArrayBuffer | null>(null);
  const [textDoc, setTextDoc] = React.useState<TextDoc | null>(null);

  const [mode, setMode] = React.useState<PdfMode>("original");
  const [rotate, setRotate] = React.useState<0 | 90 | 180 | 270>(0);
  const [crop, setCrop] = React.useState<PdfCrop>(defaultCrop());
  const [posterCols, setPosterCols] = React.useState(2);
  const [trim, setTrim] = React.useState(false);
  const [pageNumbers, setPageNumbers] = React.useState(false);
  const [separators, setSeparators] = React.useState(true);
  const [rasterSettings, setRasterSettings] = React.useState<RasterSettings>(DOC_RASTER_DEFAULTS);

  const [rendered, setRendered] = React.useState<RenderedDoc | null>(null);
  const [rendering, setRendering] = React.useState(false);
  const [renderError, setRenderError] = React.useState<string | null>(null);
  const [zoom, setZoom] = React.useState(1.5);
  const [mobileSide, setMobileSide] = React.useState<ThreePanelSide>("center");
  const [dragActive, setDragActive] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const docRef = React.useRef<PDFDocumentProxy | null>(null);
  docRef.current = pdfDoc;
  const loadSeqRef = React.useRef(0);
  const renderSeqRef = React.useRef(0);

  React.useEffect(() => {
    return () => {
      // Release PDF.js resources when leaving the page.
      const doc = docRef.current;
      docRef.current = null;
      void closePdfDocument(doc);
    };
  }, []);

  const resetDocument = React.useCallback(() => {
    const previous = docRef.current;
    docRef.current = null;
    setPdfDoc(null);
    setPdfName("");
    setPdfSize(0);
    setPageInfos([]);
    setSelectedPages([]);
    setThumbnails({});
    setPasswordRequired(false);
    setPasswordInput("");
    setPasswordError(null);
    setRawBuffer(null);
    setTextDoc(null);
    setRendered(null);
    setRenderError(null);
    setActiveOutput(null);
    void closePdfDocument(previous);
  }, [setActiveOutput]);

  const finishPdfLoad = React.useCallback(async (doc: PDFDocumentProxy, seq: number) => {
    const infos = await getPdfPageInfos(doc);
    if (seq !== loadSeqRef.current) {
      void closePdfDocument(doc);
      return;
    }
    docRef.current = doc;
    setPdfDoc(doc);
    setPageInfos(infos);
    const initial = infos.length > 8 ? [1] : infos.map((p) => p.pageNumber);
    setSelectedPages(initial);
    setRangeInput(formatPageRange(initial));
    setThumbnails({});
    setThumbsLoading(true);
    setMobileSide("center");
    toast(`Opened ${infos.length}-page PDF locally.`, "success");
    void (async () => {
      for (const info of infos.slice(0, MAX_THUMBNAILS)) {
        if (seq !== loadSeqRef.current) return;
        try {
          const url = await renderPdfThumbnail(doc, info.pageNumber, 104);
          if (seq !== loadSeqRef.current) return;
          setThumbnails((prev) => ({ ...prev, [info.pageNumber]: url }));
        } catch {
          /* a single thumbnail failing must not break the document */
        }
      }
      if (seq === loadSeqRef.current) setThumbsLoading(false);
    })();
  }, [toast]);

  const openPdfBuffer = React.useCallback(
    async (buffer: ArrayBuffer, name: string, size: number, password?: string) => {
      const seq = ++loadSeqRef.current;
      setRenderError(null);
      try {
        const doc = await loadPdfDocument(buffer, password);
        if (seq !== loadSeqRef.current) {
          void closePdfDocument(doc);
          return;
        }
        const previous = docRef.current;
        docRef.current = doc;
        if (previous) void closePdfDocument(previous);
        setPdfName(name);
        setPdfSize(size);
        setRawBuffer(buffer);
        setPasswordError(null);
        setPasswordRequired(false);
        await finishPdfLoad(doc, seq);
      } catch (error) {
        if (seq !== loadSeqRef.current) return;
        if (error instanceof PdfPasswordRequiredError) {
          setPasswordRequired(true);
          setRawBuffer(buffer);
          setPdfName(name);
          setPdfSize(size);
          if (password) setPasswordError("That password did not unlock the PDF. Check it and try again.");
          else setPasswordError(null);
          return;
        }
        toast(error instanceof Error ? error.message : String(error), "error");
      }
    },
    [finishPdfLoad, toast],
  );

  const openFile = React.useCallback(
    async (file: File) => {
      resetDocument();
      if (file.size > 40_000_000) {
        toast("PDF is larger than the 40 MB browser limit. Use the native CLI/daemon for very large files.", "error");
        return;
      }
      const ext = file.name.toLowerCase().split(".").pop() ?? "";
      if (isPdfFile(file)) {
        setPdfName(file.name);
        setPdfSize(file.size);
        const buffer = await file.arrayBuffer();
        await openPdfBuffer(buffer, file.name, file.size);
        return;
      }
      if (["txt", "md", "markdown", "html", "htm"].includes(ext)) {
        if (file.size > 2_000_000) {
          toast("Text documents are limited to 2 MB in the browser.", "error");
          return;
        }
        const text = await file.text();
        let blocks: RenderBlock[];
        if (ext === "md" || ext === "markdown") blocks = markdownToBlocks(text) as unknown as RenderBlock[];
        else if (ext === "html" || ext === "htm") blocks = htmlToText(text).split(/\n{2,}/).map((t) => ({ type: "paragraph", text: t }) as RenderBlock);
        else blocks = textToBlocks(text);
        setTextDoc({ name: file.name, blocks, raw: text });
        setPdfName(file.name);
        setPdfSize(file.size);
        setMobileSide("center");
        toast(`Opened ${file.name} for thermal layout.`, "success");
        return;
      }
      if (["docx", "xlsx", "rtf"].includes(ext)) {
        toast(`${ext.toUpperCase()} files are decoded by the native CLI/daemon: openprint print "${file.name}". The browser build supports PDF, TXT, Markdown and HTML documents.`, "info");
        return;
      }
      toast("Unsupported document type. Open images in Images, text/markdown in Studio, or PDFs here.", "error");
    },
    [openPdfBuffer, resetDocument, toast],
  );

  const unlock = async () => {
    if (!rawBuffer) return;
    await openPdfBuffer(rawBuffer, pdfName || "document.pdf", pdfSize, passwordInput);
  };

  const applyRange = () => {
    if (!pageInfos.length) return;
    try {
      const pages = parsePageRange(rangeInput, pageInfos.length);
      if (pages.length > MAX_PAGES) {
        toast(`Selected ${pages.length} pages; the browser limit is ${MAX_PAGES} pages per job. Only the first ${MAX_PAGES} will be kept.`, "warning");
      }
      const next = pages.slice(0, MAX_PAGES);
      setSelectedPages(next);
      setRangeInput(formatPageRange(next));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const togglePage = (pageNumber: number) => {
    setSelectedPages((prev) => {
      const next = prev.includes(pageNumber)
        ? prev.filter((p) => p !== pageNumber)
        : [...prev, pageNumber].sort((a, b) => a - b);
      setRangeInput(formatPageRange(next));
      return next;
    });
  };

  // Render selected pages whenever the document or options change.
  React.useEffect(() => {
    if (!pdfDoc && !textDoc) {
      setRendered(null);
      return;
    }
    if (pdfDoc && selectedPages.length === 0) {
      setRendered(null);
      setRenderError(null);
      return;
    }
    const seq = ++renderSeqRef.current;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setRendering(true);
      setRenderError(null);
      try {
        const warnings: string[] = [];
        let pages = [];
        let preview = "";
        const activeProfile = profile;

        if (textDoc) {
          const composed = await renderBlocksToGray(textDoc.blocks, {
            widthPx,
            typography: { ...DEFAULT_TYPOGRAPHY, font: "sans", fontSize: 15 },
          });
          pages = [composed.gray];
          warnings.push(...composed.warnings);
          preview = textDoc.raw.slice(0, 2500);
        } else if (pdfDoc) {
          const doc = pdfDoc;
          const infos = pageInfos;
          const selected = selectedPages.slice(0, MAX_PAGES);
          for (const pageNumber of selected) {
            const info = infos.find((i) => i.pageNumber === pageNumber);
            if (info && pageNeedsLegibilityWarning(info, mode)) {
              warnings.push(
                `Page ${pageNumber} is ${info.widthMm} mm wide; scaled to ${(widthPx / 8).toFixed(0)} mm, small text may be illegible. Try Reflow or Section mode.`,
              );
            }
          }
          if (selected.length > MAX_PAGES) warnings.push(`Only the first ${MAX_PAGES} selected pages were rendered.`);

          if (mode === "reflow") {
            const pageTexts: string[] = [];
            for (const pageNumber of selected) {
              if (seq !== renderSeqRef.current) return;
              const text = await extractPdfPageText(doc, pageNumber);
              pageTexts.push(text);
            }
            const combined = pageTexts.join("\n\n").trim();
            preview = combined.slice(0, 2500);
            if (!combined) {
              warnings.push(
                "No text layer was found in the selected page(s). This looks like a scanned PDF — reflow needs OCR, which is not bundled. Use Original, Section or Poster mode, or run local OCR with the native CLI.",
              );
              pages = [];
            } else {
              for (let i = 0; i < selected.length; i++) {
                if (seq !== renderSeqRef.current) return;
                const text = pageTexts[i];
                if (!text.trim()) continue;
                const blocks = markdownToBlocks(text) as unknown as RenderBlock[];
                const composed = await renderBlocksToGray(blocks.length ? blocks : [{ type: "paragraph", text }], {
                  widthPx,
                  typography: { ...DEFAULT_TYPOGRAPHY, font: "sans", fontSize: 15 },
                });
                pages.push(composed.gray);
                warnings.push(...composed.warnings);
              }
            }
          } else if (mode === "poster") {
            for (const pageNumber of selected) {
              if (seq !== renderSeqRef.current) return;
              const highRes = await renderPdfPageToGray(doc, pageNumber, {
                widthPx: widthPx * posterCols,
                rotate,
                crop: defaultCrop(),
                supersample: 1,
              });
              const tiles = splitPosterTiles(highRes, { columns: posterCols, tileWidthPx: widthPx });
              pages.push(...tiles);
            }
            warnings.push(
              `Poster mode split ${selected.length} page${selected.length === 1 ? "" : "s"} into ${pages.length} printable tile${pages.length === 1 ? "" : "s"} (about ${(widthPx / 8).toFixed(0)} × ${(widthPx / 8).toFixed(0)} mm each). Trim and assemble manually.`,
            );
          } else {
            // original and section both scale each page (or the crop region) to the printable width.
            const activeCrop = mode === "section" ? crop : defaultCrop();
            for (const pageNumber of selected) {
              if (seq !== renderSeqRef.current) return;
              const page = await renderPdfPageToGray(doc, pageNumber, {
                widthPx,
                rotate,
                crop: activeCrop,
                supersample: 2,
              });
              pages.push(page);
              if (mode === "section") {
                // Section prints just the chosen page regions, so page numbering refers to selection order.
              }
            }
          }
        }

        if (cancelled || seq !== renderSeqRef.current) return;
        if (!pages.length) {
          setRendered(null);
          setRenderError(mode === "reflow" ? "No selectable text was found in the selected pages." : null);
          setRendering(false);
          return;
        }
        const combinedGray = composeGrayPages(pages, {
          widthPx,
          pageNumbers: pageNumbers || (mode === "poster" && pages.length > 1),
          separators,
          trim,
          gap: 12,
        });
        if (combinedGray.height > 16000) {
          throw new Error(`Rendered document is too tall (${combinedGray.height} rows). Select fewer pages, use Reflow mode, or split the print.`);
        }
        const processed = processGrayImage(combinedGray, { ...rasterSettings, width: undefined });
        if (cancelled || seq !== renderSeqRef.current) return;
        const next: RenderedDoc = { bitmap: processed.bitmap, warnings, textPreview: preview };
        setRendered(next);
        setActiveOutput({
          bitmap: processed.bitmap,
          label: pdfName || textDoc?.name || "Document",
          source: "documents",
          contentType: textDoc ? "text/plain" : "application/pdf",
          textPreview: preview,
          meta: {
            mode: pdfDoc ? mode : "reflow",
            pages: selectedPages,
            profileId: activeProfile.id,
            warnings,
          },
        });
      } catch (error) {
        if (cancelled || seq !== renderSeqRef.current) return;
        const message = error instanceof Error ? error.message : String(error);
        setRenderError(message);
        setRendered(null);
      } finally {
        if (!cancelled && seq === renderSeqRef.current) setRendering(false);
      }
    }, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    pdfDoc,
    pageInfos,
    selectedPages,
    textDoc,
    mode,
    rotate,
    crop,
    posterCols,
    trim,
    pageNumbers,
    separators,
    rasterSettings,
    widthPx,
    profile,
    pdfName,
    setActiveOutput,
  ]);

  const hasDoc = Boolean(pdfDoc || textDoc);
  const totalPages = pdfDoc ? pageInfos.length : textDoc ? 1 : 0;
  const label = pdfName || textDoc?.name || "Document";
  const estimatedTiles = mode === "poster" && pdfDoc ? selectedPages.length * Math.max(posterCols, 1) : 0;

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf,.txt,.md,.markdown,.html,.htm,.docx,.xlsx,.rtf"
        className="hidden"
        data-testid="documents-file-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void openFile(file);
        }}
      />
      <ThreePanel
        leftLabel="Document"
        centerLabel="Preview"
        rightLabel="Print"
        mobileSide={mobileSide}
        onMobileSideChange={setMobileSide}
        left={
          <>
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
              <div>
                <div className="text-[13px] font-semibold">Documents</div>
                <div className="text-[11px] text-muted">PDF rendering in your browser</div>
              </div>
              <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()} data-testid="documents-open">
                <Upload className="h-3.5 w-3.5" /> Open
              </Button>
            </div>

            {!hasDoc ? (
              <>
                <div
                  className={cn("m-3 rounded-lg border border-dashed border-border p-4 text-center transition-colors", dragActive && "drop-active")}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) void openFile(file);
                  }}
                >
                  <FileUp className="mx-auto mb-2 h-5 w-5 text-muted" />
                  <div className="text-[12px] font-medium text-fg">Drop a PDF here</div>
                  <div className="mt-1 text-[11px] leading-4 text-muted">or click Open to choose a file. Nothing leaves this device.</div>
                </div>
                <SideSection title="Supported here">
                  <ul className="space-y-1.5 text-[11px] leading-4 text-muted">
                    <li>• PDF (single or multi-page, password-protected, page ranges)</li>
                    <li>• TXT, Markdown and HTML documents</li>
                    <li>• DOCX, XLSX and RTF require the native CLI/daemon</li>
                    <li>• Limits: 40 MB, 50 pages per job, 16,000 raster rows</li>
                    <li>• Scanned PDFs: Original/Section/Poster work; local OCR is not bundled</li>
                  </ul>
                </SideSection>
                <SideSection title="Printing modes">
                  <div className="space-y-2">
                    {(Object.keys(MODE_INFO) as PdfMode[]).map((m) => (
                      <div key={m}>
                        <div className="text-[11px] font-semibold text-fg">{MODE_INFO[m].label}</div>
                        <div className="text-[11px] leading-4 text-muted">{MODE_INFO[m].description}</div>
                      </div>
                    ))}
                  </div>
                </SideSection>
              </>
            ) : null}

            {hasDoc ? (
              <>
                <div className="border-b border-border px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-medium text-fg" title={label}>
                        {label}
                      </div>
                      <div className="font-mono text-[10px] text-muted">
                        {formatBytes(pdfSize || (textDoc ? textDoc.raw.length : 0))}
                        {pdfDoc ? ` · ${totalPages} page${totalPages === 1 ? "" : "s"}` : " · text document"}
                      </div>
                    </div>
                    <Button size="icon-sm" variant="ghost" onClick={resetDocument} aria-label="Close document" title="Close document">
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <div className="mt-2 flex gap-1.5">
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => fileInputRef.current?.click()}>
                      <Upload className="h-3.5 w-3.5" /> Open another
                    </Button>
                  </div>
                </div>

                {passwordRequired ? (
                  <div className="border-b border-border bg-warning/10 px-3 py-3">
                    <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-fg">
                      <KeyRound className="h-3.5 w-3.5 text-warning" /> Password required
                    </div>
                    <p className="mb-2 text-[11px] leading-4 text-muted">
                      This PDF is encrypted. The password is used locally by PDF.js and never sent anywhere.
                    </p>
                    <Field label="PDF password" htmlFor="pdf-password">
                      <input
                        id="pdf-password"
                        type="password"
                        className={inputClass}
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void unlock();
                        }}
                        autoComplete="off"
                      />
                    </Field>
                    {passwordError ? <p className="mt-1.5 text-[11px] leading-4 text-error">{passwordError}</p> : null}
                    <Button size="sm" variant="accent" className="mt-2 w-full" onClick={() => void unlock()} data-testid="pdf-unlock">
                      Unlock PDF
                    </Button>
                  </div>
                ) : null}

                {pdfDoc && !passwordRequired ? (
                  <>
                    <SideSection title={`Pages · ${selectedPages.length} selected`}>
                      <Field label="Page range" htmlFor="pdf-range" hint="Examples: 1-3,5 · all · 2,4-6">
                        <div className="flex gap-1.5">
                          <input
                            id="pdf-range"
                            className={inputClass}
                            value={rangeInput}
                            onChange={(e) => setRangeInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") applyRange();
                            }}
                            data-testid="pdf-range-input"
                          />
                          <Button size="sm" variant="outline" onClick={applyRange}>
                            Apply
                          </Button>
                        </div>
                      </Field>
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            const all = pageInfos.slice(0, MAX_PAGES).map((p) => p.pageNumber);
                            setSelectedPages(all);
                            setRangeInput(formatPageRange(all));
                          }}
                        >
                          Select all
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setSelectedPages([]);
                            setRangeInput("");
                          }}
                        >
                          Clear
                        </Button>
                        {pageInfos.length > MAX_PAGES ? (
                          <span className="ml-auto font-mono text-[10px] text-warning">max {MAX_PAGES} / job</span>
                        ) : null}
                      </div>
                      <div className="grid max-h-[42vh] grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
                        {pageInfos.map((info) => {
                          const selected = selectedPages.includes(info.pageNumber);
                          const thumb = thumbnails[info.pageNumber];
                          return (
                            <button
                              key={info.pageNumber}
                              type="button"
                              onClick={() => togglePage(info.pageNumber)}
                              aria-pressed={selected}
                              data-testid={`pdf-page-${info.pageNumber}`}
                              className={cn(
                                "group overflow-hidden rounded-md border bg-bg text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
                                selected ? "border-accent ring-1 ring-accent/40" : "border-border hover:border-fg/30",
                              )}
                            >
                              <div className="checker flex h-[104px] items-center justify-center overflow-hidden">
                                {thumb ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={thumb} alt={`Page ${info.pageNumber} thumbnail`} className="max-h-full max-w-full object-contain" />
                                ) : (
                                  <span className="font-mono text-[10px] text-muted">p.{info.pageNumber}</span>
                                )}
                              </div>
                              <div className="flex items-center justify-between px-1.5 py-1 font-mono text-[10px]">
                                <span className={selected ? "text-fg" : "text-muted"}>{info.pageNumber}</span>
                                <span className="text-muted">
                                  {info.widthMm}×{info.heightMm}mm
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      {thumbsLoading ? (
                        <div className="flex items-center gap-1.5 text-[10px] text-muted">
                          <Loader2 className="h-3 w-3 animate-spin" /> Rendering thumbnails…
                        </div>
                      ) : null}
                    </SideSection>
                    <SideSection title="Legibility check" defaultOpen={false}>
                      <p className="text-[11px] leading-4 text-muted">
                        A full A4 page is 210 mm wide. Scaled to 48 mm, 8–10 pt text becomes too small for a 203 dpi thermal head.
                        Use <strong className="text-fg">Reflow</strong> for text documents and <strong className="text-fg">Section</strong> for
                        diagrams or dense pages.
                      </p>
                    </SideSection>
                  </>
                ) : null}

                {textDoc ? (
                  <SideSection title="Text document">
                    <p className="text-[11px] leading-4 text-muted">
                      Rendered through the document layout pipeline at the printable width. Typography defaults to sans 15 px.
                    </p>
                  </SideSection>
                ) : null}
              </>
            ) : null}
          </>
        }
        center={
          <div
            className={cn("relative flex min-h-0 flex-1 flex-col", dragActive && hasDoc && "drop-active")}
            onDragOver={(e) => {
              if (hasDoc) {
                e.preventDefault();
                setDragActive(true);
              }
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              if (!hasDoc) return;
              e.preventDefault();
              setDragActive(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void openFile(file);
            }}
          >
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-medium text-fg">{hasDoc ? label : "PDF printing"}</div>
                <div className="font-mono text-[10px] text-muted">
                  {hasDoc
                    ? textDoc
                      ? "layout reflow · 384 px"
                      : `${MODE_INFO[mode].label} · ${selectedPages.length} page${selectedPages.length === 1 ? "" : "s"} selected`
                    : "Select a PDF to begin"}
                </div>
              </div>
              <div className="hidden sm:block">
                <ZoomControls zoom={zoom} onChange={setZoom} />
              </div>
            </div>

            <div className="flex flex-1 flex-col items-center gap-3 overflow-y-auto px-4 py-6">
              {!hasDoc ? (
                <div className="mt-8 w-full max-w-md">
                  <EmptyState
                    icon={<FileText className="h-6 w-6" />}
                    title="No document open"
                    description="Drop a PDF anywhere on this panel or click Open. PDFs are rendered locally with PDF.js — nothing is uploaded."
                    action={
                      <Button size="sm" variant="accent" onClick={() => fileInputRef.current?.click()}>
                        <Upload className="h-3.5 w-3.5" /> Open PDF
                      </Button>
                    }
                  />
                </div>
              ) : null}

              {rendering && !rendered ? (
                <div className="flex h-56 w-[240px] flex-col items-center justify-center gap-2 rounded-sm border border-dashed border-border text-[11px] text-muted">
                  <Loader2 className="h-4 w-4 animate-spin" /> Rendering pages…
                </div>
              ) : null}

              {renderError ? (
                <div className="w-full max-w-md rounded-md border border-error/40 bg-error/10 p-3 text-[12px] leading-5 text-fg">
                  {renderError}
                </div>
              ) : null}

              {rendered ? (
                <PaperPreview
                  bitmap={rendered.bitmap}
                  zoom={zoom}
                  maxHeightClass="max-h-[calc(100vh-330px)] min-h-[200px]"
                  className={rendering ? "opacity-60 transition-opacity" : "transition-opacity"}
                />
              ) : null}

              {rendered && rendered.warnings.length > 0 ? (
                <div className="w-full max-w-xl rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] leading-4 text-fg" data-testid="documents-warnings">
                  {rendered.warnings.slice(0, 6).map((warning, i) => (
                    <div key={i}>• {warning}</div>
                  ))}
                </div>
              ) : null}

              {rendered?.textPreview ? (
                <details className="w-full max-w-xl rounded-md border border-border bg-surface">
                  <summary className="cursor-pointer px-3 py-2 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
                    Extracted text preview
                  </summary>
                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap px-3 pb-3 font-mono text-[11px] leading-5 text-fg">{rendered.textPreview}</pre>
                </details>
              ) : null}
            </div>

            {rendered ? (
              <div className="sticky bottom-0 z-10 border-t border-border bg-surface/95 px-3 py-2.5 backdrop-blur xl:hidden">
                <Button
                  variant="accent"
                  size="md"
                  className="w-full justify-between"
                  onClick={() => setMobileSide("right")}
                  data-testid="documents-continue-print"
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
          <>
            {!hasDoc ? (
              <div className="border-b border-border px-3 py-3">
                <p className="text-[11px] leading-4 text-muted">
                  Open a PDF to configure page range, printing mode, crop region and see the paper estimate before printing.
                </p>
              </div>
            ) : null}
            <PrintPanel
              bitmap={rendered?.bitmap ?? null}
              label={label}
              source="documents"
              contentType={textDoc ? "text/plain" : "application/pdf"}
              textPreview={rendered?.textPreview}
              rasterSettings={rasterSettings}
              extraControlsTitle={hasDoc ? "Document settings" : ""}
              extraControls={
                hasDoc ? (
                  <div className="space-y-3">
                    {pdfDoc ? (
                      <>
                        <Field label="Printing mode" htmlFor="pdf-mode">
                          <select id="pdf-mode" className={selectClass} value={mode} onChange={(e) => setMode(e.target.value as PdfMode)} data-testid="pdf-mode-select">
                            {(Object.keys(MODE_INFO) as PdfMode[]).map((m) => (
                              <option key={m} value={m}>
                                {MODE_INFO[m].label}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <p className="text-[11px] leading-4 text-muted">{MODE_INFO[mode].description}</p>

                        <div className="grid grid-cols-2 gap-2">
                          <Field label="Rotate page">
                            <button
                              type="button"
                              className="flex h-8 w-full items-center justify-between rounded-md border border-border bg-bg px-2.5 text-[12px] text-fg hover:bg-surface-2"
                              onClick={() => setRotate(((rotate + 90) % 360) as 0 | 90 | 180 | 270)}
                              title="Rotate clockwise"
                            >
                              <span>{rotate}°</span>
                              <RotateCw className="h-3.5 w-3.5 text-muted" />
                            </button>
                          </Field>
                          <Field label="Selected pages">
                            <div className="flex h-8 items-center rounded-md border border-border bg-bg px-2.5 font-mono text-[12px] text-fg">
                              {selectedPages.length} / {totalPages}
                            </div>
                          </Field>
                        </div>

                        {mode === "section" ? (
                          <div className="space-y-2 rounded-md border border-border bg-bg p-2.5">
                            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Crop region (% of page)</div>
                            <Field label="Left" right={`${Math.round(crop.x * 100)}%`}>
                              <Slider
                                min={0}
                                max={90}
                                step={1}
                                value={Math.round(crop.x * 100)}
                                onValueChange={(v) => setCrop((c) => ({ ...c, x: Math.min(v / 100, 0.95), w: Math.min(c.w, 1 - v / 100) }))}
                              />
                            </Field>
                            <Field label="Top" right={`${Math.round(crop.y * 100)}%`}>
                              <Slider
                                min={0}
                                max={90}
                                step={1}
                                value={Math.round(crop.y * 100)}
                                onValueChange={(v) => setCrop((c) => ({ ...c, y: Math.min(v / 100, 0.95), h: Math.min(c.h, 1 - v / 100) }))}
                              />
                            </Field>
                            <Field label="Width" right={`${Math.round(crop.w * 100)}%`}>
                              <Slider
                                min={10}
                                max={100}
                                step={1}
                                value={Math.round(crop.w * 100)}
                                onValueChange={(v) => setCrop((c) => ({ ...c, w: Math.min(v / 100, 1 - c.x) }))}
                              />
                            </Field>
                            <Field label="Height" right={`${Math.round(crop.h * 100)}%`}>
                              <Slider
                                min={10}
                                max={100}
                                step={1}
                                value={Math.round(crop.h * 100)}
                                onValueChange={(v) => setCrop((c) => ({ ...c, h: Math.min(v / 100, 1 - c.y) }))}
                              />
                            </Field>
                            <Button size="xs" variant="ghost" onClick={() => setCrop(defaultCrop())}>
                              Reset crop
                            </Button>
                          </div>
                        ) : null}

                        {mode === "poster" ? (
                          <div className="space-y-2 rounded-md border border-border bg-bg p-2.5">
                            <Field label="Tiles per row" right={`${posterCols} columns`}>
                              <Slider min={2} max={4} step={1} value={posterCols} onValueChange={setPosterCols} />
                            </Field>
                            <p className="text-[11px] leading-4 text-muted">
                              Each page is split into {posterCols}-wide square-ish tiles (~{(widthPx / 8).toFixed(0)} × {(widthPx / 8).toFixed(0)} mm).{" "}
                              {estimatedTiles > 0 ? `Estimated tiles for this selection: ${estimatedTiles}+.` : ""}
                            </p>
                          </div>
                        ) : null}

                        {mode === "reflow" ? (
                          <div className="flex gap-1.5 rounded-md border border-border bg-bg p-2.5 text-[11px] leading-4 text-muted">
                            <ScanText className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>Text is extracted with PDF.js and laid out at the printable width. Tables and headings are preserved where the text layer allows.</span>
                          </div>
                        ) : null}
                      </>
                    ) : null}

                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      <Toggle checked={trim} onChange={setTrim} label="Trim margins" />
                      <Toggle checked={separators} onChange={setSeparators} label="Cut separators" />
                      <Toggle checked={pageNumbers} onChange={setPageNumbers} label="Page numbers" />
                    </div>
                    <Divider />
                    <div className="space-y-3">
                      <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Rasterization</div>
                      <RasterControls settings={rasterSettings} onChange={(patch) => setRasterSettings((prev) => ({ ...prev, ...patch }))} showEnhancement={false} />
                      {pdfDoc ? (
                        <div className="flex items-center gap-1.5 text-[10px] text-muted">
                          <Badge tone="neutral">{mode}</Badge>
                          <span>
                            {selectedPages.length} page{selectedPages.length === 1 ? "" : "s"} · {profile.widthPx} px · {profile.dpi} dpi
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : undefined
              }
            />
          </>
        }
      />
    </>
  );
}
