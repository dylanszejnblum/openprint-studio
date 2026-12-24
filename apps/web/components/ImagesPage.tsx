"use client";

import * as React from "react";
import {
  ArrowRight,
  Camera,
  ClipboardPaste,
  FlipHorizontal2,
  FlipVertical2,
  Image as ImageIcon,
  Loader2,
  Printer,
  RotateCw,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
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
import {
  composeVertical,
  cropGray,
  edgeDetect,
  flipHorizontal,
  flipVertical,
  fromImageData,
  resizeGray,
  rotateGray,
  scaleToWidth,
  posterize,
  processGrayImage,
  trimWhitespace,
  type GrayImage,
  type RasterSettings,
} from "@openprint/raster";
import { detectContentType } from "@openprint/documents";
import { usePrinter } from "@/state/PrinterContext";
import { useToast } from "@/state/ToastContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import { decodeGif, isGifFile } from "@/lib/gif";
import { loadImageSource, grayToImageData, fileToDataUrl } from "@/lib/canvasRender";
import { sanitizeSvgText } from "@/lib/svg";
import { PaperPreview } from "./PaperPreview";
import { PrintPanel } from "./PrintPanel";
import { DEFAULT_RASTER_SETTINGS, RasterControls } from "./RasterControls";
import { SideSection, ThreePanel, type ThreePanelSide } from "./ThreePanel";

interface LoadedImage {
  id: string;
  name: string;
  width: number;
  height: number;
  imageData: ImageData;
  frames?: ImageData[];
  delays?: number[];
  frameIndex: number;
  thumb: string;
}

interface ImageCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ProcessedState {
  gray: GrayImage;
  bitmap: NonNullable<ReturnType<typeof processGrayImage>["bitmap"]>;
}

const DEFAULT_CROP: ImageCrop = { x: 0, y: 0, w: 1, h: 1 };

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function currentFrame(item: LoadedImage): ImageData {
  return item.frames && item.frames.length > 0 ? item.frames[Math.min(item.frameIndex, item.frames.length - 1)] : item.imageData;
}

function makeThumb(imageData: ImageData, max = 120): string {
  const scale = Math.min(1, max / Math.max(imageData.width, imageData.height));
  const w = Math.max(1, Math.round(imageData.width * scale));
  const h = Math.max(1, Math.round(imageData.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const full = document.createElement("canvas");
  full.width = imageData.width;
  full.height = imageData.height;
  const fctx = full.getContext("2d");
  if (!fctx) return "";
  fctx.putImageData(imageData, 0, 0);
  ctx.drawImage(full, 0, 0, w, h);
  return canvas.toDataURL("image/png");
}

function makeLoaded(name: string, imageData: ImageData, extra: Partial<LoadedImage> = {}): LoadedImage {
  return {
    id: newId(),
    name,
    width: imageData.width,
    height: imageData.height,
    imageData,
    frameIndex: 0,
    thumb: makeThumb(imageData),
    ...extra,
  };
}

async function loadImageFile(file: File): Promise<LoadedImage> {
  if (file.size > 25_000_000) throw new Error(`${file.name} is larger than the 25 MB browser image limit`);
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  if (ext === "heic" || ext === "heif" || /heic|heif/i.test(file.type)) {
    throw new Error("HEIC/HEIF images cannot be decoded by this browser build. Export as JPEG/PNG first.");
  }
  if (isGifFile(file)) {
    const buffer = await file.arrayBuffer();
    const decoded = decodeGif(buffer);
    if (!decoded.frames.length) throw new Error("GIF contains no decodable frames");
    const frames = decoded.frames.map((f) => f.imageData);
    const delays = decoded.frames.map((f) => f.delayMs);
    return makeLoaded(file.name || "animation.gif", frames[0], { frames, delays, frameIndex: 0 });
  }
  if (ext === "svg" || file.type === "image/svg+xml") {
    const text = await file.text();
    if (text.length > 3_000_000) throw new Error("SVG is too large to load in the editor");
    const clean = sanitizeSvgText(text);
    const blob = new Blob([clean], { type: "image/svg+xml" });
    const result = await loadImageSource(blob);
    return makeLoaded(file.name || "vector.svg", result.imageData);
  }
  const result = await loadImageSource(file);
  return makeLoaded(file.name || "image", result.imageData);
}

function whitenBackground(gray: GrayImage, threshold = 232): GrayImage {
  const out: GrayImage = { width: gray.width, height: gray.height, data: new Uint8ClampedArray(gray.data) };
  for (let i = 0; i < out.data.length; i++) if (out.data[i] >= threshold) out.data[i] = 255;
  return out;
}

/** Canvas that displays an ImageData / gray pixel buffer scaled to its container. */
function PixelCanvas({
  data,
  fit = "contain",
  testId,
  alt,
}: {
  data: ImageData | GrayImage | null;
  fit?: "contain" | "width";
  testId?: string;
  alt: string;
}) {
  const ref = React.useRef<HTMLCanvasElement | null>(null);
  React.useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !data) return;
    const imageData = typeof ImageData !== "undefined" && data instanceof ImageData ? data : grayToImageData(data as GrayImage);
    canvas.width = imageData.width;
    canvas.height = imageData.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(imageData, 0, 0);
  }, [data]);
  if (!data) {
    return <div className="flex h-40 items-center justify-center text-[11px] text-muted">No image</div>;
  }
  return (
    <canvas
      ref={ref}
      data-testid={testId}
      aria-label={alt}
      className={cn(
        fit === "width" ? "block h-auto w-full" : "block max-h-[380px] w-auto max-w-full object-contain",
        "rounded-sm",
      )}
    />
  );
}

export function ImagesPage() {
  const { profile } = usePrinter();
  const { toast } = useToast();
  const { setActiveOutput } = useWorkspace();
  const widthPx = profile.widthPx;

  const [loaded, setLoaded] = React.useState<LoadedImage[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [mobileSide, setMobileSide] = React.useState<ThreePanelSide>("center");
  const [stackMode, setStackMode] = React.useState(false);
  const [urlInput, setUrlInput] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [loadingLabel, setLoadingLabel] = React.useState("");
  const [dragActive, setDragActive] = React.useState(false);
  const [cameraOpen, setCameraOpen] = React.useState(false);
  const [cameraError, setCameraError] = React.useState<string | null>(null);

  const [rotate, setRotate] = React.useState<0 | 90 | 180 | 270>(0);
  const [flipH, setFlipH] = React.useState(false);
  const [flipV, setFlipV] = React.useState(false);
  const [crop, setCrop] = React.useState<ImageCrop>(DEFAULT_CROP);
  const [pixelArt, setPixelArt] = React.useState(false);
  const [backgroundRemoval, setBackgroundRemoval] = React.useState(false);
  const [edgeMode, setEdgeMode] = React.useState(false);
  const [settings, setSettings] = React.useState<RasterSettings>({
    ...DEFAULT_RASTER_SETTINGS,
    algorithm: "atkinson",
    threshold: 128,
  });
  const [processed, setProcessed] = React.useState<ProcessedState | null>(null);
  const [processing, setProcessing] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);

  const active = loaded.find((item) => item.id === activeId) ?? loaded[0] ?? null;
  const stacking = stackMode && loaded.length > 1;

  const stopCamera = React.useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOpen(false);
  }, []);

  React.useEffect(() => stopCamera, [stopCamera]);

  const addLoaded = React.useCallback((items: LoadedImage[]) => {
    if (!items.length) return;
    setLoaded((prev) => [...prev, ...items]);
    // Show the newly added picture immediately and jump to the previews on small screens.
    setActiveId(items[0].id);
    setMobileSide("center");
  }, []);

  const loadFiles = React.useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setLoading(true);
      setLoadingLabel(files.length === 1 ? files[0].name : `${files.length} images`);
      const items: LoadedImage[] = [];
      try {
        for (const file of files) {
          try {
            items.push(await loadImageFile(file));
          } catch (error) {
            toast(error instanceof Error ? error.message : String(error), "error");
          }
        }
        if (items.length) {
          addLoaded(items);
          toast(`Loaded ${items.length} image${items.length === 1 ? "" : "s"} locally.`, "success");
        }
      } finally {
        setLoading(false);
        setLoadingLabel("");
      }
    },
    [addLoaded, toast],
  );

  // Paste images directly into the editor when this page is visible.
  React.useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;
      const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/") || isGifFile(f));
      if (files.length) {
        event.preventDefault();
        void loadFiles(files);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [loadFiles]);

  const pasteFromClipboard = async () => {
    try {
      if (!navigator.clipboard || !("read" in navigator.clipboard)) {
        toast("This browser does not expose the async clipboard API. Press ⌘V / Ctrl+V to paste an image.", "info");
        return;
      }
      const items = await navigator.clipboard.read();
      const files: File[] = [];
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (!type) continue;
        const blob = await item.getType(type);
        files.push(new File([blob], `clipboard.${type.split("/")[1] || "png"}`, { type }));
      }
      if (!files.length) {
        toast("Clipboard does not contain an image.", "info");
        return;
      }
      await loadFiles(files);
    } catch (error) {
      toast(`Clipboard read failed (${error instanceof Error ? error.message : "permission denied"}). Press ⌘V / Ctrl+V instead.`, "error");
    }
  };

  const loadFromUrl = async () => {
    const raw = urlInput.trim();
    if (!raw) return;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      toast("Enter a valid http(s) image URL.", "error");
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      toast("Only http:// and https:// URLs can be loaded.", "error");
      return;
    }
    setLoading(true);
    setLoadingLabel("URL image");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(url.toString(), { signal: controller.signal, mode: "cors" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (blob.size > 20_000_000) throw new Error("Image is larger than 20 MB");
      const type = blob.type || detectContentType({ filename: url.pathname }).mime;
      if (!type.startsWith("image/")) throw new Error(`URL is not an image (${type || "unknown content type"})`);
      let finalBlob = blob;
      if (type === "image/svg+xml") {
        const text = await blob.text();
        finalBlob = new Blob([sanitizeSvgText(text)], { type });
      }
      const result = await loadImageSource(finalBlob);
      addLoaded([makeLoaded(url.pathname.split("/").pop() || "url-image", result.imageData)]);
      setUrlInput("");
      toast("Image loaded from URL (fetched directly by your browser).", "success");
    } catch (error) {
      const message =
        error instanceof DOMException && error.name === "AbortError"
          ? "Request timed out"
          : error instanceof Error
            ? error.message
            : String(error);
      toast(`Could not load image URL: ${message}. Many sites block cross-origin fetches (CORS) — download the image and drop it here instead.`, "error");
    } finally {
      clearTimeout(timer);
      setLoading(false);
      setLoadingLabel("");
    }
  };

  const startCamera = async () => {
    setCameraError(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera API is not available in this browser");
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      streamRef.current = stream;
      setCameraOpen(true);
      // Wait for the video element to mount.
      setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => undefined);
        }
      }, 0);
    } catch (error) {
      setCameraError(error instanceof Error ? error.message : "Camera permission denied");
      toast("Camera unavailable or permission denied.", "error");
    }
  };

  const captureCamera = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      toast("Camera frame is not ready yet.", "info");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    addLoaded([makeLoaded(`camera-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`, imageData)]);
    stopCamera();
    toast("Captured image from camera.", "success");
  };

  // Build the source image (active frame or stacked composite).
  const source = React.useMemo<{ gray: GrayImage; imageData: ImageData; label: string } | null>(() => {
    if (!loaded.length) return null;
    if (stacking) {
      const grays = loaded.map((item) => {
        const frame = currentFrame(item);
        return fromImageData({ width: frame.width, height: frame.height, data: frame.data });
      });
      const width = Math.min(1024, Math.max(...grays.map((g) => g.width)));
      const scaled = grays.map((g) => (g.width === width ? g : scaleToWidth(g, width, "bilinear")));
      const composed = composeVertical(scaled, width, 12);
      return { gray: composed, imageData: grayToImageData(composed), label: `Stacked composite (${loaded.length} images)` };
    }
    if (!active) return null;
    const frame = currentFrame(active);
    const gray = fromImageData({ width: frame.width, height: frame.height, data: frame.data });
    return { gray, imageData: frame, label: active.name };
  }, [loaded, active, stacking]);

  // Reset crop when switching source.
  React.useEffect(() => {
    setCrop(DEFAULT_CROP);
  }, [activeId, stacking]);

  // Process the source through geometry, effects, enhancement and dithering.
  React.useEffect(() => {
    if (!source) {
      setProcessed(null);
      setActiveOutput(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setProcessing(true);
      try {
        let work: GrayImage = source.gray;
        if (rotate !== 0) work = rotateGray(work, rotate);
        if (flipH) work = flipHorizontal(work);
        if (flipV) work = flipVertical(work);
        const cx = Math.max(0, Math.min(0.95, crop.x));
        const cy = Math.max(0, Math.min(0.95, crop.y));
        const cw = Math.max(0.05, Math.min(1 - cx, crop.w));
        const ch = Math.max(0.05, Math.min(1 - cy, crop.h));
        if (cx > 0 || cy > 0 || cw < 1 || ch < 1) {
          work = cropGray(work, Math.round(cx * work.width), Math.round(cy * work.height), Math.round(cw * work.width), Math.round(ch * work.height));
        }
        if (pixelArt) {
          const sw = Math.max(8, Math.round(widthPx / 8));
          const sh = Math.max(1, Math.round((work.height * sw) / work.width));
          work = resizeGray(work, sw, sh, "box");
          work = posterize(work, 4);
        }
        if (backgroundRemoval) work = whitenBackground(work, 230);
        if (edgeMode) work = edgeDetect(work);
        let result;
        if (pixelArt) {
          const up = resizeGray(work, widthPx, Math.max(1, Math.round((work.height * widthPx) / work.width)), "nearest");
          result = processGrayImage(up, { ...settings, width: undefined, algorithm: "threshold", threshold: settings.threshold ?? 128 });
        } else {
          result = processGrayImage(work, { ...settings, width: widthPx });
        }
        if (cancelled) return;
        setProcessed({ gray: result.gray, bitmap: result.bitmap });
        setActiveOutput({
          bitmap: result.bitmap,
          label: source.label,
          source: "images",
          contentType: "image/*",
          rasterSettings: settings as Record<string, unknown>,
          meta: { widthPx: result.bitmap.width, heightPx: result.bitmap.height, sourceWidth: source.gray.width, sourceHeight: source.gray.height },
        });
      } catch (error) {
        toast(`Image processing failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      } finally {
        if (!cancelled) setProcessing(false);
      }
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, rotate, flipH, flipV, crop, pixelArt, backgroundRemoval, edgeMode, settings, widthPx, setActiveOutput, toast]);

  const resetEdits = () => {
    setRotate(0);
    setFlipH(false);
    setFlipV(false);
    setCrop(DEFAULT_CROP);
    setPixelArt(false);
    setBackgroundRemoval(false);
    setEdgeMode(false);
    setSettings({ ...DEFAULT_RASTER_SETTINGS, algorithm: "atkinson", threshold: 128 });
  };

  const autoEnhance = () => {
    setSettings((prev) => ({
      ...prev,
      autoContrast: true,
      contrast: 1.15,
      brightness: 0,
      gamma: 1,
      exposure: 0,
      sharpness: 0.6,
      algorithm: prev.algorithm === "threshold" ? "atkinson" : prev.algorithm,
    }));
    toast("Applied automatic enhancement.", "info");
  };

  const removeLoaded = (id: string) => {
    setLoaded((prev) => {
      const next = prev.filter((item) => item.id !== id);
      if (next.length < 2) setStackMode(false);
      if (activeId === id) setActiveId(next[0]?.id ?? null);
      return next;
    });
  };

  const setActiveFrame = (index: number) => {
    if (!active) return;
    setLoaded((prev) => prev.map((item) => (item.id === active.id ? { ...item, frameIndex: index } : item)));
  };

  const gifFrameCount = active?.frames?.length ?? 0;

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.gif,.svg"
        multiple
        className="hidden"
        data-testid="images-file-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void loadFiles(files);
        }}
      />
      <ThreePanel
        leftLabel="Source"
        centerLabel="Previews"
        rightLabel="Adjust & print"
        mobileSide={mobileSide}
        onMobileSideChange={setMobileSide}
        left={
          <>
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
              <div>
                <div className="text-[13px] font-semibold">Image editor</div>
                <div className="text-[11px] text-muted">Local processing · three-stage preview</div>
              </div>
              <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()} data-testid="images-upload">
                <Upload className="h-3.5 w-3.5" /> Add picture
              </Button>
            </div>

            <div
              className={cn("m-3 rounded-lg border border-dashed border-border p-3", dragActive && "drop-active")}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                void loadFiles(Array.from(e.dataTransfer.files ?? []));
              }}
            >
              <div className="text-[11px] font-medium text-fg">Drop images here</div>
              <div className="mt-1 text-[10px] leading-4 text-muted">PNG, JPEG, WebP, BMP, TIFF, GIF, SVG · max 25 MB each</div>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <Button size="sm" variant="subtle" onClick={() => void pasteFromClipboard()} data-testid="images-paste">
                  <ClipboardPaste className="h-3.5 w-3.5" /> Paste
                </Button>
                <Button size="sm" variant="subtle" onClick={() => (cameraOpen ? stopCamera() : void startCamera())} data-testid="images-camera">
                  <Camera className="h-3.5 w-3.5" /> {cameraOpen ? "Close camera" : "Camera"}
                </Button>
              </div>
            </div>

            {cameraOpen ? (
              <div className="mx-3 mb-3 space-y-2 rounded-md border border-border bg-bg p-2">
                <video ref={videoRef} playsInline muted autoPlay className="w-full rounded-sm bg-black" />
                {cameraError ? <div className="text-[11px] text-error">{cameraError}</div> : null}
                <div className="flex gap-1.5">
                  <Button size="sm" variant="accent" className="flex-1" onClick={captureCamera} data-testid="images-camera-capture">
                    Capture frame
                  </Button>
                  <Button size="sm" variant="ghost" onClick={stopCamera}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="px-3 pb-3">
              <Field label="Import from URL" htmlFor="images-url">
                <div className="flex gap-1.5">
                  <input
                    id="images-url"
                    className={inputClass}
                    placeholder="https://…/image.jpg"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void loadFromUrl();
                    }}
                    data-testid="images-url-input"
                  />
                  <Button size="sm" variant="outline" onClick={() => void loadFromUrl()} disabled={loading} data-testid="images-url-load">
                    Load
                  </Button>
                </div>
              </Field>
              <p className="mt-1.5 text-[10px] leading-4 text-muted">
                Fetched directly by your browser. Sites without CORS headers will refuse — download and drop the file instead. HEIC needs
                conversion first.
              </p>
            </div>

            {loaded.length > 0 ? (
              <SideSection title={`Loaded images · ${loaded.length}`}>
                <div className="space-y-1">
                  {loaded.map((item) => (
                    <div
                      key={item.id}
                      className={cn(
                        "flex items-center gap-2 rounded-md border p-1.5",
                        active?.id === item.id && !stacking ? "border-accent/60 bg-accent/5" : "border-border bg-bg",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveId(item.id);
                          setStackMode(false);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        aria-pressed={active?.id === item.id && !stacking}
                      >
                        {item.thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={item.thumb} alt="" className="h-9 w-9 shrink-0 rounded border border-border bg-white object-cover" />
                        ) : null}
                        <span className="min-w-0">
                          <span className="block truncate text-[11px] font-medium text-fg">{item.name}</span>
                          <span className="block font-mono text-[10px] text-muted">
                            {item.width}×{item.height}
                            {item.frames && item.frames.length > 1 ? ` · ${item.frames.length} frames` : ""}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${item.name}`}
                        className="rounded p-1 text-muted hover:bg-surface-2 hover:text-error"
                        onClick={() => removeLoaded(item.id)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
                {loaded.length > 1 ? (
                  <Toggle
                    checked={stackMode}
                    onChange={setStackMode}
                    label={`Stack ${loaded.length} images vertically`}
                  />
                ) : null}
              </SideSection>
            ) : null}

            {active && gifFrameCount > 1 ? (
              <SideSection title={`GIF frames · ${gifFrameCount}`}>
                <Field label="Frame" htmlFor="images-gif-frame" right={`${active.frameIndex + 1} / ${gifFrameCount}${active.delays ? ` · ${active.delays[active.frameIndex] ?? 0} ms` : ""}`}>
                  <Slider
                    id="images-gif-frame"
                    min={0}
                    max={gifFrameCount - 1}
                    step={1}
                    value={active.frameIndex}
                    onValueChange={setActiveFrame}
                    data-testid="images-gif-frame"
                  />
                </Field>
                <p className="text-[10px] leading-4 text-muted">Pick the frame to print. Frame timing is not animated; one frame is rasterized.</p>
              </SideSection>
            ) : null}

            {active || stacking ? (
              <>
                <SideSection title="Geometry">
                  <div className="grid grid-cols-3 gap-1.5">
                    <Button size="sm" variant="subtle" onClick={() => setRotate(((rotate + 90) % 360) as 0 | 90 | 180 | 270)} data-testid="images-rotate">
                      <RotateCw className="h-3.5 w-3.5" /> {rotate}°
                    </Button>
                    <Button size="sm" variant={flipH ? "accent" : "subtle"} onClick={() => setFlipH((v) => !v)} data-testid="images-flip-h" aria-pressed={flipH}>
                      <FlipHorizontal2 className="h-3.5 w-3.5" /> Flip H
                    </Button>
                    <Button size="sm" variant={flipV ? "accent" : "subtle"} onClick={() => setFlipV((v) => !v)} data-testid="images-flip-v" aria-pressed={flipV}>
                      <FlipVertical2 className="h-3.5 w-3.5" /> Flip V
                    </Button>
                  </div>
                  <div className="space-y-2 rounded-md border border-border bg-bg p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Crop (% of image)</span>
                      <Button size="xs" variant="ghost" onClick={() => setCrop(DEFAULT_CROP)}>
                        Reset
                      </Button>
                    </div>
                    <Field label="Left" htmlFor="images-crop-x" right={`${Math.round(crop.x * 100)}%`}>
                      <Slider
                        id="images-crop-x"
                        min={0}
                        max={90}
                        value={Math.round(crop.x * 100)}
                        onValueChange={(v) => setCrop((c) => ({ ...c, x: Math.min(v / 100, 0.95), w: Math.min(c.w, 1 - v / 100) }))}
                      />
                    </Field>
                    <Field label="Top" htmlFor="images-crop-y" right={`${Math.round(crop.y * 100)}%`}>
                      <Slider
                        id="images-crop-y"
                        min={0}
                        max={90}
                        value={Math.round(crop.y * 100)}
                        onValueChange={(v) => setCrop((c) => ({ ...c, y: Math.min(v / 100, 0.95), h: Math.min(c.h, 1 - v / 100) }))}
                      />
                    </Field>
                    <Field label="Width" htmlFor="images-crop-w" right={`${Math.round(crop.w * 100)}%`}>
                      <Slider
                        id="images-crop-w"
                        min={10}
                        max={100}
                        value={Math.round(crop.w * 100)}
                        onValueChange={(v) => setCrop((c) => ({ ...c, w: Math.min(v / 100, 1 - c.x) }))}
                      />
                    </Field>
                    <Field label="Height" htmlFor="images-crop-h" right={`${Math.round(crop.h * 100)}%`}>
                      <Slider
                        id="images-crop-h"
                        min={10}
                        max={100}
                        value={Math.round(crop.h * 100)}
                        onValueChange={(v) => setCrop((c) => ({ ...c, h: Math.min(v / 100, 1 - c.y) }))}
                      />
                    </Field>
                  </div>
                </SideSection>

                <SideSection title="Effects">
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button size="sm" variant="subtle" onClick={autoEnhance} data-testid="images-autoenhance">
                      <Wand2 className="h-3.5 w-3.5" /> Auto enhance
                    </Button>
                    <Button size="sm" variant="ghost" onClick={resetEdits}>
                      Reset all
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    <Toggle checked={backgroundRemoval} onChange={setBackgroundRemoval} label="Remove white background" />
                    <Toggle checked={edgeMode} onChange={setEdgeMode} label="Edge detection" />
                    <Toggle checked={pixelArt} onChange={setPixelArt} label="Pixel art" />
                  </div>
                  <p className="text-[10px] leading-4 text-muted">
                    Background removal whitens pixels above 90% brightness. Pixel art downsamples to 1/8 resolution, posterizes and keeps
                    hard edges.
                  </p>
                </SideSection>
              </>
            ) : null}
          </>
        }
        center={
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-medium text-fg">{source ? source.label : "Image workspace"}</div>
                <div className="font-mono text-[10px] text-muted">
                  {source ? `${source.gray.width}×${source.gray.height} source · ${widthPx} px raster · 203 dpi` : "Upload, paste, capture or load a URL"}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {loading ? (
                  <span className="flex items-center gap-1 font-mono text-[10px] text-muted">
                    <Loader2 className="h-3 w-3 animate-spin" /> {loadingLabel}
                  </span>
                ) : null}
                <Button size="sm" variant="outline" className="xl:hidden" onClick={() => fileInputRef.current?.click()} data-testid="images-add-mobile">
                  <Upload className="h-3.5 w-3.5" /> Add
                </Button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {!source ? (
                <div className="mx-auto mt-12 max-w-md">
                  <EmptyState
                    icon={<ImageIcon className="h-6 w-6" />}
                    title="Add a picture to print"
                    description="Choose from your photo library, take a photo, paste or drop a file. Everything is processed locally and the final preview is the exact 1-bit raster sent to your printer."
                    action={
                      <Button size="md" variant="accent" onClick={() => fileInputRef.current?.click()}>
                        <Upload className="h-4 w-4" /> Choose picture
                      </Button>
                    }
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
                  <div className="min-w-0 rounded-lg border border-border bg-surface">
                    <div className="flex items-center justify-between border-b border-border px-2.5 py-2">
                      <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">1 · Original</span>
                      <Badge>colour</Badge>
                    </div>
                    <div className="checker flex min-h-[200px] items-center justify-center overflow-auto p-2" data-testid="images-original-preview">
                      <PixelCanvas data={source.imageData} alt="Original image preview" />
                    </div>
                  </div>

                  <div className="min-w-0 rounded-lg border border-border bg-surface">
                    <div className="flex items-center justify-between border-b border-border px-2.5 py-2">
                      <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">2 · Grayscale + enhance</span>
                      <Badge>{settings.algorithm ?? "atkinson"}</Badge>
                    </div>
                    <div className="checker flex min-h-[200px] items-center justify-center overflow-auto p-2" data-testid="images-gray-preview">
                      <PixelCanvas data={processed?.gray ?? null} fit="width" alt="Processed grayscale preview" />
                    </div>
                  </div>

                  <div className="min-w-0 rounded-lg border border-border bg-surface">
                    <div className="flex items-center justify-between border-b border-border px-2.5 py-2">
                      <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">3 · Printer raster</span>
                      <Badge tone="accent">1-bit · transmitted</Badge>
                    </div>
                    <div className="flex min-h-[200px] items-start justify-center overflow-auto bg-surface-2 p-3" data-testid="images-final-preview">
                      {processed ? (
                        <PaperPreview
                          bitmap={processed.bitmap}
                          zoom={1}
                          showCaption={false}
                          maxHeightClass="max-h-[520px]"
                          emptyMessage="Rendering…"
                        />
                      ) : (
                        <div className="flex h-40 items-center gap-2 text-[11px] text-muted">
                          {processing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Processing…
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {source && processed ? (
              <div className="sticky bottom-0 z-10 border-t border-border bg-surface/95 px-3 py-2.5 backdrop-blur xl:hidden">
                <Button
                  variant="accent"
                  size="md"
                  className="w-full justify-between"
                  onClick={() => setMobileSide("right")}
                  data-testid="images-continue-print"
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
            bitmap={processed?.bitmap ?? null}
            label={source ? source.label : "Image"}
            source="images"
            contentType="image/*"
            rasterSettings={settings}
            extraControlsTitle="Rasterization & enhancement"
            extraControls={
              <RasterControls
                settings={settings}
                onChange={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              />
            }
          />
        }
      />
    </>
  );
}
