"use client";

import * as React from "react";
import {
  ArrowRight,
  Copy,
  Download,
  FileJson,
  Loader2,
  Pencil,
  Printer,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { processGrayImage } from "@openprint/raster";
import type { PackedBitmap } from "@openprint/protocol";
import {
  TEMPLATE_CATEGORIES,
  exportTemplate,
  importTemplate,
  listTemplates,
  type Template,
  type TemplateCategory,
} from "@openprint/templates";
import {
  Badge,
  Button,
  EmptyState,
  Tabs,
  cn,
  inputClass,
} from "@openprint/ui";
import { usePrinter } from "@/state/PrinterContext";
import { useToast } from "@/state/ToastContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import { renderBlocksToGray, type RenderBlock } from "@/lib/canvasRender";
import { downloadText, safeFilename } from "@/lib/format";
import {
  deleteCustomTemplate,
  listCustomTemplates,
  saveCustomTemplate,
} from "@/lib/idb";
import { PaperPreview, ZoomControls } from "./PaperPreview";
import { PrintPanel } from "./PrintPanel";
import { ThreePanel, type ThreePanelSide } from "./ThreePanel";

interface TemplatePreview {
  templateId: string;
  bitmap: PackedBitmap;
  textPreview: string;
}

function combineTemplates(builtIn: Template[], custom: Template[]): Template[] {
  const byId = new Map<string, Template>();
  for (const template of builtIn) byId.set(template.id, template);
  for (const template of custom) byId.set(template.id, template);
  return Array.from(byId.values());
}

function makeCustomId(): string {
  return `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function TemplatesPage() {
  const { profile } = usePrinter();
  const { toast } = useToast();
  const { navigate, resetStudio, setActiveOutput } = useWorkspace();

  const builtInTemplates = React.useMemo(() => listTemplates(), []);
  const [customTemplates, setCustomTemplates] = React.useState<Template[]>([]);
  const [selectedId, setSelectedId] = React.useState<string>(() => builtInTemplates[0]?.id ?? "");
  const [categoryFilter, setCategoryFilter] = React.useState<"all" | TemplateCategory>("all");
  const [search, setSearch] = React.useState("");
  const [zoom, setZoom] = React.useState(2);
  const [mobileSide, setMobileSide] = React.useState<ThreePanelSide>("center");
  const [preview, setPreview] = React.useState<TemplatePreview | null>(null);
  const [rendering, setRendering] = React.useState(false);
  const [renderError, setRenderError] = React.useState<string | null>(null);
  const renderSeq = React.useRef(0);
  const importInputRef = React.useRef<HTMLInputElement | null>(null);

  const templates = React.useMemo(
    () => combineTemplates(builtInTemplates, customTemplates),
    [builtInTemplates, customTemplates],
  );
  const customIds = React.useMemo(
    () => new Set(customTemplates.map((template) => template.id)),
    [customTemplates],
  );

  const refreshCustom = React.useCallback(async () => {
    const next = await listCustomTemplates();
    setCustomTemplates(next);
    return next;
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    void listCustomTemplates()
      .then((list) => {
        if (!cancelled) setCustomTemplates(list);
      })
      .catch(() => {
        /* custom templates are optional */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    if (templates.length === 0) return;
    if (!templates.some((template) => template.id === selectedId)) {
      setSelectedId(templates[0].id);
    }
  }, [templates, selectedId]);

  const selected = React.useMemo(
    () => templates.find((template) => template.id === selectedId) ?? templates[0] ?? null,
    [templates, selectedId],
  );
  const selectedIsCustom = selected ? customIds.has(selected.id) : false;

  const filteredTemplates = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((template) => {
      if (categoryFilter !== "all" && template.category !== categoryFilter) return false;
      if (!q) return true;
      const haystack = `${template.name} ${template.description} ${template.category}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [templates, categoryFilter, search]);

  // Render the selected template to the exact 1-bit printer raster.
  React.useEffect(() => {
    const seq = ++renderSeq.current;
    let cancelled = false;
    if (!selected) {
      setPreview(null);
      setRendering(false);
      return;
    }
    setRendering(true);
    setRenderError(null);
    setPreview(null);
    const timer = setTimeout(async () => {
      try {
        const composed = await renderBlocksToGray(selected.blocks as unknown as RenderBlock[], {
          widthPx: profile.widthPx,
        });
        if (cancelled || seq !== renderSeq.current) return;
        const processed = processGrayImage(composed.gray, { algorithm: "threshold", threshold: 150 });
        if (cancelled || seq !== renderSeq.current) return;
        setPreview({
          templateId: selected.id,
          bitmap: processed.bitmap,
          textPreview: composed.textPreview,
        });
        setActiveOutput({
          bitmap: processed.bitmap,
          label: selected.name,
          source: "templates",
          contentType: "application/x-openprint-composition",
          textPreview: composed.textPreview,
          meta: { templateId: selected.id, category: selected.category },
        });
      } catch (error) {
        if (!cancelled && seq === renderSeq.current) {
          const message = error instanceof Error ? error.message : String(error);
          setRenderError(message);
          setPreview(null);
        }
      } finally {
        if (!cancelled && seq === renderSeq.current) setRendering(false);
      }
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selected, profile.widthPx, setActiveOutput]);

  const editInStudio = () => {
    if (!selected) return;
    resetStudio(selected.blocks as unknown as RenderBlock[], selected.name);
    navigate("studio");
  };

  const duplicateSelected = async () => {
    if (!selected) return;
    try {
      const cloned = JSON.parse(JSON.stringify(selected)) as Template;
      const usedIds = new Set(templates.map((template) => template.id));
      let newId = makeCustomId();
      while (usedIds.has(newId)) newId = makeCustomId();
      const candidate: Template = {
        ...cloned,
        id: newId,
        name: `${selected.name} (copy)`,
      };
      // exportTemplate runs strict validation before anything is stored.
      exportTemplate(candidate);
      await saveCustomTemplate(candidate);
      await refreshCustom();
      setSelectedId(candidate.id);
      toast(`Duplicated “${selected.name}”.`, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const exportSelected = () => {
    if (!selected) return;
    try {
      const json = exportTemplate(selected);
      downloadText(`${safeFilename(selected.name)}.template.json`, json);
      toast(`Exported “${selected.name}”.`, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const importFromFile = async (file: File) => {
    try {
      const text = await file.text();
      const imported = importTemplate(text);
      const usedIds = new Set(templates.map((template) => template.id));
      let candidate = imported;
      if (usedIds.has(candidate.id)) {
        let newId = makeCustomId();
        while (usedIds.has(newId)) newId = makeCustomId();
        candidate = { ...imported, id: newId };
      }
      exportTemplate(candidate);
      await saveCustomTemplate(candidate);
      await refreshCustom();
      setSelectedId(candidate.id);
      toast(`Imported “${candidate.name}”.`, "success");
    } catch (error) {
      toast(`Import failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  };

  const deleteSelected = async () => {
    if (!selected || !selectedIsCustom) return;
    try {
      await deleteCustomTemplate(selected.id);
      const nextCustom = await refreshCustom();
      const combined = combineTemplates(builtInTemplates, nextCustom);
      setSelectedId(combined[0]?.id ?? "");
      toast(`Deleted “${selected.name}”.`, "success");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const categoryTabs = React.useMemo(
    () => [
      { id: "all", label: "All" },
      ...TEMPLATE_CATEGORIES.map((category) => ({
        id: category,
        label: <span className="capitalize">{category}</span>,
      })),
    ],
    [],
  );

  return (
    <ThreePanel
      leftLabel="Templates"
      centerLabel="Preview"
      rightLabel="Print"
      mobileSide={mobileSide}
      onMobileSideChange={setMobileSide}
      left={
        <>
          <div className="flex items-start justify-between gap-2 border-b border-border px-3 py-2.5">
            <div>
              <div className="text-[13px] font-semibold">Templates</div>
              <div className="text-[11px] text-muted">
                {builtInTemplates.length} built-in · {customTemplates.length} custom
              </div>
            </div>
          </div>

          <div className="space-y-2 border-b border-border px-3 py-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                className={cn(inputClass, "pl-7")}
                placeholder="Search templates…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="Search templates"
                data-testid="templates-search"
              />
            </div>
            <div className="overflow-x-auto">
              <Tabs
                tabs={categoryTabs}
                value={categoryFilter}
                onChange={(id) => setCategoryFilter(id as "all" | TemplateCategory)}
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="templates-list">
            {filteredTemplates.length === 0 ? (
              <p className="px-2 py-6 text-center text-[11px] text-muted">
                No templates match your filters.
              </p>
            ) : (
              <ul className="space-y-1">
                {filteredTemplates.map((template) => {
                  const active = selected?.id === template.id;
                  const isCustom = customIds.has(template.id);
                  return (
                    <li key={template.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(template.id);
                          setMobileSide("center");
                        }}
                        aria-pressed={active}
                        data-testid={`template-item-${template.id}`}
                        className={cn(
                          "flex w-full flex-col gap-1 rounded-md border px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
                          active
                            ? "border-accent/60 bg-accent/5"
                            : "border-border bg-bg hover:border-fg/25 hover:bg-surface-2",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg">
                            {template.name}
                          </span>
                          {isCustom ? (
                            <Badge tone="accent" className="px-1 py-0 text-[8px]">
                              custom
                            </Badge>
                          ) : null}
                        </span>
                        <span className="flex items-center gap-1.5">
                          <Badge className="px-1 py-0 text-[8px] capitalize">
                            {template.category}
                          </Badge>
                          <span className="font-mono text-[10px] text-muted">
                            {template.blocks.length} block{template.blocks.length === 1 ? "" : "s"}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      }
      center={
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-border bg-surface px-3 py-2">
            {selected ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-[13px] font-semibold text-fg">{selected.name}</span>
                  <Badge className="capitalize">{selected.category}</Badge>
                  {selectedIsCustom ? <Badge tone="accent">custom</Badge> : null}
                  <Badge>
                    {selected.blocks.length} block{selected.blocks.length === 1 ? "" : "s"}
                  </Badge>
                  <div className="ml-auto flex items-center gap-1">
                    {rendering ? (
                      <span className="inline-flex items-center gap-1 text-[10px] text-muted">
                        <Loader2 className="h-3 w-3 animate-spin" /> rendering
                      </span>
                    ) : null}
                    <div className="hidden sm:block">
                      <ZoomControls zoom={zoom} onChange={setZoom} />
                    </div>
                  </div>
                </div>
                <p className="mt-1 text-[11px] leading-4 text-muted">{selected.description}</p>
              </>
            ) : (
              <div className="text-[12px] text-muted">No template selected</div>
            )}
          </div>

          <div className="flex flex-1 flex-col items-center gap-3 overflow-y-auto px-4 py-6">
            {renderError ? (
              <div className="w-full max-w-md whitespace-pre-wrap break-words rounded-md border border-error/40 bg-error/10 p-3 text-[12px] text-fg">
                Render error: {renderError}
              </div>
            ) : null}
            {!selected ? (
              <div className="w-full max-w-md">
                <EmptyState
                  title="No template selected"
                  description="Choose a template from the left panel or import one."
                />
              </div>
            ) : (
              <div
                data-testid="template-preview"
                className={cn(
                  "flex flex-col items-center",
                  rendering ? "opacity-70 transition-opacity" : "transition-opacity",
                )}
              >
                <PaperPreview
                  bitmap={preview?.templateId === selected.id ? preview.bitmap : null}
                  zoom={zoom}
                  maxHeightClass="max-h-[calc(100vh-300px)]"
                  emptyMessage={rendering ? "Rendering template…" : "Nothing to preview yet"}
                />
              </div>
            )}
          </div>

          {preview?.templateId === selected?.id && preview.bitmap ? (
            <div className="sticky bottom-0 z-10 border-t border-border bg-surface/95 px-3 py-2.5 backdrop-blur xl:hidden">
              <Button
                variant="accent"
                size="md"
                className="w-full justify-between"
                onClick={() => setMobileSide("right")}
                data-testid="templates-continue-print"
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
          bitmap={preview?.templateId === selected?.id ? preview.bitmap : null}
          label={selected?.name ?? "Template"}
          source="templates"
          contentType="application/x-openprint-composition"
          textPreview={preview?.templateId === selected?.id ? preview.textPreview : undefined}
          extraControlsTitle="Template actions"
          extraControls={
            <div className="space-y-2">
              <Button
                variant="accent"
                size="sm"
                className="w-full"
                onClick={editInStudio}
                disabled={!selected}
                data-testid="template-edit-studio"
              >
                <Pencil className="h-3.5 w-3.5" /> Edit in Studio
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => void duplicateSelected()}
                disabled={!selected}
                data-testid="template-duplicate"
              >
                <Copy className="h-3.5 w-3.5" /> Duplicate
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={exportSelected}
                disabled={!selected}
                data-testid="template-export"
              >
                <Download className="h-3.5 w-3.5" /> Export JSON
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => importInputRef.current?.click()}
                data-testid="template-import-button"
              >
                <Upload className="h-3.5 w-3.5" /> Import template
              </Button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json"
                className="hidden"
                data-testid="template-import"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importFromFile(file);
                }}
              />
              {selectedIsCustom ? (
                <Button
                  variant="danger"
                  size="sm"
                  className="w-full"
                  onClick={() => void deleteSelected()}
                  data-testid="template-delete"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete custom template
                </Button>
              ) : null}
              <div className="rounded-md border border-border bg-bg px-2 py-2 text-[11px] leading-4 text-muted">
                <div className="mb-1 flex items-center gap-1 font-medium text-fg">
                  <FileJson className="h-3.5 w-3.5" /> Built-in templates are copies
                </div>
                Saving or exporting a built-in template creates an editable copy; the built-in stays
                untouched. Imported JSON must pass strict validation: 256 KB cap and known block fields
                only.
              </div>
            </div>
          }
        />
      }
    />
  );
}
