"use client";

import * as React from "react";
import type { EncodeOptions, PackedBitmap } from "@openprint/protocol";
import { DEFAULT_TYPOGRAPHY, type RenderBlock, type TypographySettings } from "@/lib/canvasRender";

export type PageId =
  | "studio"
  | "documents"
  | "images"
  | "playground"
  | "templates"
  | "history"
  | "devices"
  | "developer"
  | "settings";

export const PAGE_IDS: PageId[] = [
  "studio",
  "documents",
  "images",
  "playground",
  "templates",
  "history",
  "devices",
  "developer",
  "settings",
];

export interface ActiveOutput {
  bitmap: PackedBitmap;
  label: string;
  contentType: string;
  source: string;
  textPreview?: string;
  encodeOptions?: Partial<EncodeOptions>;
  rasterSettings?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export const WELCOME_BLOCKS: RenderBlock[] = [
  { type: "heading", text: "OpenPrint Studio", level: 1 },
  {
    type: "paragraph",
    text: "Universal Bluetooth thermal printing. Works with C9/MXW01 (Fun Print) and 51 78 (GB01, GB02, GB03, GT01, MX10) families — or try the built-in virtual printer.",
  },
  { type: "divider" },
  { type: "heading", text: "Quick start", level: 2 },
  {
    type: "checklist",
    items: [
      { text: "Drop a file, template or block into the composition", checked: false },
      { text: "Adjust typography and rasterization on the right", checked: false },
      { text: "Connect a printer in Devices (or use the emulator)", checked: false },
      { text: "Press Print — the preview is the exact transmitted bitmap", checked: false },
    ],
  },
  { type: "paragraph", text: "CLI: openprint print document.pdf\nAPI: http://127.0.0.1:8732\nMCP: openprint mcp", align: "center" },
  { type: "qr", content: "https://github.com/openprint/openprint", size: 170, label: "Scan for docs" },
];

interface WorkspaceContextValue {
  page: PageId;
  navigate: (page: PageId) => void;
  blocks: RenderBlock[];
  setBlocks: (next: RenderBlock[] | ((prev: RenderBlock[]) => RenderBlock[])) => void;
  typography: TypographySettings;
  setTypography: (patch: Partial<TypographySettings>) => void;
  studioName: string;
  setStudioName: (name: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  resetStudio: (blocks: RenderBlock[], name?: string) => void;
  activeOutput: ActiveOutput | null;
  setActiveOutput: (output: ActiveOutput | null) => void;
}

const WorkspaceContext = React.createContext<WorkspaceContextValue | null>(null);

const MAX_HISTORY = 50;

function cloneBlocks(blocks: RenderBlock[]): RenderBlock[] {
  try {
    return structuredClone(blocks);
  } catch {
    return JSON.parse(JSON.stringify(blocks)) as RenderBlock[];
  }
}

function pageFromHash(): PageId {
  if (typeof window === "undefined") return "studio";
  const raw = window.location.hash.replace(/^#\/?/, "").toLowerCase();
  return (PAGE_IDS as string[]).includes(raw) ? (raw as PageId) : "studio";
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [page, setPage] = React.useState<PageId>("studio");
  const [blocks, setBlocksState] = React.useState<RenderBlock[]>(() => cloneBlocks(WELCOME_BLOCKS));
  const blocksRef = React.useRef(blocks);
  blocksRef.current = blocks;
  const pastRef = React.useRef<RenderBlock[][]>([]);
  const futureRef = React.useRef<RenderBlock[][]>([]);
  const [historyVersion, setHistoryVersion] = React.useState(0);
  const [typography, setTypographyState] = React.useState<TypographySettings>(DEFAULT_TYPOGRAPHY);
  const [studioName, setStudioName] = React.useState("Untitled composition");
  const [activeOutput, setActiveOutput] = React.useState<ActiveOutput | null>(null);

  React.useEffect(() => {
    const initial = pageFromHash();
    if (initial !== "studio") setPage(initial);
    const onHashChange = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = React.useCallback((next: PageId) => {
    setPage(next);
    if (typeof window !== "undefined") {
      const target = `#${next}`;
      if (window.location.hash !== target) {
        // Keep history entries so browser back/forward switches panels.
        window.history.pushState(null, "", target);
      }
    }
  }, []);

  React.useEffect(() => {
    const onPop = () => setPage(pageFromHash());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const setBlocks = React.useCallback((next: RenderBlock[] | ((prev: RenderBlock[]) => RenderBlock[])) => {
    setBlocksState((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      if (resolved === prev) return prev;
      pastRef.current.push(prev);
      if (pastRef.current.length > MAX_HISTORY) pastRef.current.shift();
      futureRef.current = [];
      setHistoryVersion((v) => v + 1);
      return resolved;
    });
  }, []);

  const undo = React.useCallback(() => {
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push(blocksRef.current);
    setBlocksState(prev);
    setHistoryVersion((v) => v + 1);
  }, []);

  const redo = React.useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(blocksRef.current);
    setBlocksState(next);
    setHistoryVersion((v) => v + 1);
  }, []);

  const resetStudio = React.useCallback((nextBlocks: RenderBlock[], name?: string) => {
    pastRef.current = [];
    futureRef.current = [];
    setBlocksState(cloneBlocks(nextBlocks));
    if (name !== undefined) setStudioName(name);
    setHistoryVersion((v) => v + 1);
  }, []);

  const setTypography = React.useCallback((patch: Partial<TypographySettings>) => {
    setTypographyState((prev) => ({ ...prev, ...patch }));
  }, []);

  const value = React.useMemo<WorkspaceContextValue>(
    () => ({
      page,
      navigate,
      blocks,
      setBlocks,
      typography,
      setTypography,
      studioName,
      setStudioName,
      undo,
      redo,
      canUndo: historyVersion >= 0 && pastRef.current.length > 0,
      canRedo: historyVersion >= 0 && futureRef.current.length > 0,
      resetStudio,
      activeOutput,
      setActiveOutput,
    }),
    [page, navigate, blocks, setBlocks, typography, setTypography, studioName, undo, redo, historyVersion, resetStudio, activeOutput],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = React.useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used within WorkspaceProvider");
  return ctx;
}
