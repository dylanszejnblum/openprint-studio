"use client";

import * as React from "react";
import type { PackedBitmap } from "@openprint/protocol";
import { bitmapToRGBA } from "@openprint/raster";
import { cn } from "@openprint/ui";

export interface PaperPreviewProps {
  bitmap: PackedBitmap | null;
  /** CSS pixels per raster pixel; 1 = 1:1, 2 = 2x. */
  zoom?: number;
  className?: string;
  emptyMessage?: string;
  /** Paper width in millimetres for the size caption. */
  widthMm?: number;
  showCaption?: boolean;
  maxHeightClass?: string;
}

/**
 * Physical thermal paper preview. Draws the exact 1-bit printer raster (ink on warm paper),
 * never a separate approximation.
 */
export function PaperPreview({
  bitmap,
  zoom = 2,
  className,
  emptyMessage = "Nothing to preview yet",
  widthMm,
  showCaption = true,
  maxHeightClass = "max-h-[calc(100vh-230px)]",
}: PaperPreviewProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bitmap) return;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const rgba = bitmapToRGBA(bitmap, 1, [26, 26, 28], [251, 250, 245]);
    const imageData = new ImageData(new Uint8ClampedArray(rgba), bitmap.width, bitmap.height);
    ctx.putImageData(imageData, 0, 0);
  }, [bitmap]);

  const heightMm = bitmap ? Math.round(((bitmap.height * 25.4) / 203) * 10) / 10 : 0;
  const paperWidthMm = widthMm ?? (bitmap ? Math.round(((bitmap.width * 25.4) / 203) * 10) / 10 : 48);

  return (
    <div className={cn("flex min-h-0 w-full min-w-0 flex-col items-center", className)}>
      {showCaption && bitmap ? (
        <div className="mb-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 font-mono text-[10px] uppercase tracking-wide text-muted">
          <span>{bitmap.width} px</span>
          <span className="text-border">/</span>
          <span>{paperWidthMm.toFixed(1)} mm wide</span>
          <span className="text-border">/</span>
          <span>{heightMm.toFixed(1)} mm long</span>
          <span className="text-border">/</span>
          <span>
            {bitmap.height} rows · 203 dpi
          </span>
        </div>
      ) : null}
      <div className={cn("paper-edge paper-surface relative max-w-full overflow-auto rounded-sm p-2", maxHeightClass, "thin-scroll")}>
        {bitmap ? (
          <canvas
            ref={canvasRef}
            data-testid="paper-preview-canvas"
            aria-label={`Thermal paper preview, ${bitmap.width} by ${bitmap.height} dots`}
            style={{
              width: `${Math.max(1, Math.round(bitmap.width * zoom))}px`,
              maxWidth: "100%",
              height: "auto",
              imageRendering: "pixelated",
              display: "block",
            }}
          />
        ) : (
          <div className="flex h-40 w-[200px] items-center justify-center px-4 text-center text-[11px] text-[#8a877d]">{emptyMessage}</div>
        )}
      </div>
    </div>
  );
}

/** Zoom controls shared by preview panels. */
export function ZoomControls({ zoom, onChange }: { zoom: number; onChange: (zoom: number) => void }) {
  const steps = [1, 1.5, 2, 3];
  return (
    <div className="flex items-center gap-0.5 rounded-md border border-border bg-surface p-0.5" role="group" aria-label="Zoom">
      {steps.map((step) => (
        <button
          key={step}
          type="button"
          onClick={() => onChange(step)}
          className={cn(
            "h-6 rounded px-1.5 font-mono text-[10px] transition-colors",
            Math.abs(zoom - step) < 0.01 ? "bg-fg text-bg" : "text-muted hover:text-fg",
          )}
          aria-pressed={Math.abs(zoom - step) < 0.01}
        >
          {step * 100}%
        </button>
      ))}
    </div>
  );
}
