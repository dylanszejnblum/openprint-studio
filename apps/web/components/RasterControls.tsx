"use client";

import * as React from "react";
import { DITHER_ALGORITHMS, defaultRasterSettings, type RasterSettings } from "@openprint/raster";
import { Button, Field, Slider, Toggle, selectClass } from "@openprint/ui";

export const DEFAULT_RASTER_SETTINGS: RasterSettings = {
  ...defaultRasterSettings(),
  autoContrast: false,
  invert: false,
  trim: false,
};

export function RasterControls({
  settings,
  onChange,
  showEnhancement = true,
}: {
  settings: RasterSettings;
  onChange: (patch: Partial<RasterSettings>) => void;
  showEnhancement?: boolean;
}) {
  const algorithm = settings.algorithm ?? "atkinson";
  const reset = () => onChange({ ...DEFAULT_RASTER_SETTINGS });
  const autoEnhance = () =>
    onChange({
      autoContrast: true,
      contrast: 1.15,
      brightness: 0,
      gamma: 1,
      exposure: 0,
      sharpness: 0.6,
    });

  return (
    <div className="space-y-3">
      <Field label="Dithering algorithm" htmlFor="raster-algorithm">
        <select
          id="raster-algorithm"
          className={selectClass}
          value={algorithm}
          onChange={(e) => onChange({ algorithm: e.target.value as RasterSettings["algorithm"] })}
        >
          {DITHER_ALGORITHMS.map((algo) => (
            <option key={algo.id} value={algo.id}>
              {algo.name}
            </option>
          ))}
        </select>
      </Field>

      {algorithm === "threshold" || algorithm === "adaptive" ? (
        <Field
          label={algorithm === "adaptive" ? "Threshold bias" : "Threshold"}
          htmlFor="raster-threshold"
          right={String(settings.threshold ?? 128)}
        >
          <Slider
            id="raster-threshold"
            min={0}
            max={255}
            value={settings.threshold ?? 128}
            onValueChange={(v) => onChange({ threshold: v })}
          />
        </Field>
      ) : (
        <Field label="Dither intensity" htmlFor="raster-intensity" right={`${Math.round((settings.intensity ?? 1) * 100)}%`}>
          <Slider
            id="raster-intensity"
            min={0}
            max={1}
            step={0.05}
            value={settings.intensity ?? 1}
            onValueChange={(v) => onChange({ intensity: v })}
          />
        </Field>
      )}

      {algorithm === "adaptive" ? (
        <Field label="Adaptive window" htmlFor="raster-window" right={`${settings.windowSize ?? 15} px`}>
          <Slider
            id="raster-window"
            min={3}
            max={51}
            step={2}
            value={settings.windowSize ?? 15}
            onValueChange={(v) => onChange({ windowSize: v })}
          />
        </Field>
      ) : null}

      {showEnhancement ? (
        <>
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Image enhancement</span>
            <div className="flex items-center gap-1">
              <Button size="xs" variant="ghost" onClick={autoEnhance}>
                Auto
              </Button>
              <Button size="xs" variant="ghost" onClick={reset}>
                Reset
              </Button>
            </div>
          </div>

          <Field label="Brightness" htmlFor="raster-brightness" right={(settings.brightness ?? 0).toFixed(2)}>
            <Slider
              id="raster-brightness"
              min={-0.5}
              max={0.5}
              step={0.02}
              value={settings.brightness ?? 0}
              onValueChange={(v) => onChange({ brightness: v })}
            />
          </Field>
          <Field label="Contrast" htmlFor="raster-contrast" right={(settings.contrast ?? 1).toFixed(2)}>
            <Slider
              id="raster-contrast"
              min={0.4}
              max={2.6}
              step={0.05}
              value={settings.contrast ?? 1}
              onValueChange={(v) => onChange({ contrast: v })}
            />
          </Field>
          <Field label="Gamma" htmlFor="raster-gamma" right={(settings.gamma ?? 1).toFixed(2)}>
            <Slider
              id="raster-gamma"
              min={0.4}
              max={2.6}
              step={0.05}
              value={settings.gamma ?? 1}
              onValueChange={(v) => onChange({ gamma: v })}
            />
          </Field>
          <Field label="Exposure" htmlFor="raster-exposure" right={`${(settings.exposure ?? 0).toFixed(1)} EV`}>
            <Slider
              id="raster-exposure"
              min={-2}
              max={2}
              step={0.1}
              value={settings.exposure ?? 0}
              onValueChange={(v) => onChange({ exposure: v })}
            />
          </Field>
          <Field label="Sharpness" htmlFor="raster-sharpness" right={(settings.sharpness ?? 0).toFixed(2)}>
            <Slider
              id="raster-sharpness"
              min={0}
              max={2}
              step={0.1}
              value={settings.sharpness ?? 0}
              onValueChange={(v) => onChange({ sharpness: v })}
            />
          </Field>
          <div className="flex flex-wrap gap-x-4 gap-y-2 pt-0.5">
            <Toggle
              checked={Boolean(settings.autoContrast)}
              onChange={(v) => onChange({ autoContrast: v })}
              label="Auto contrast"
            />
            <Toggle checked={Boolean(settings.invert)} onChange={(v) => onChange({ invert: v })} label="Invert" />
            <Toggle checked={Boolean(settings.trim)} onChange={(v) => onChange({ trim: v })} label="Trim margins" />
          </div>
        </>
      ) : null}
    </div>
  );
}
