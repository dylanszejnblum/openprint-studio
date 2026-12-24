"use client";

import * as React from "react";

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

type ButtonVariant = "default" | "outline" | "ghost" | "subtle" | "danger" | "accent";
type ButtonSize = "xs" | "sm" | "md" | "icon" | "icon-sm";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  default: "bg-fg text-bg hover:opacity-90 border border-transparent",
  accent: "bg-accent text-accent-fg hover:opacity-90 border border-transparent",
  outline: "border border-border bg-surface text-fg hover:bg-surface-2",
  ghost: "border border-transparent text-fg hover:bg-surface-2",
  subtle: "border border-border bg-surface-2 text-fg hover:border-fg/30",
  danger: "border border-error/40 bg-error/10 text-error hover:bg-error/20",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: "h-8 px-2.5 text-[11px] gap-1 rounded-md sm:h-6 sm:px-2",
  sm: "h-9 px-3 text-xs gap-1.5 rounded-md sm:h-7 sm:px-2.5",
  md: "h-10 px-3.5 text-[13px] gap-1.5 rounded-md sm:h-8 sm:px-3",
  icon: "h-10 w-10 rounded-md sm:h-8 sm:w-8",
  "icon-sm": "h-9 w-9 rounded-md sm:h-7 sm:w-7",
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = "outline", size = "md", type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        "inline-flex touch-manipulation select-none items-center justify-center whitespace-nowrap font-medium transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-45",
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
      {...props}
    />
  );
});

export interface PanelProps extends React.HTMLAttributes<HTMLDivElement> {
  padded?: boolean;
}

export function Panel({ className, padded = false, ...props }: PanelProps) {
  return (
    <div
      className={cn("rounded-lg border border-border bg-surface", padded && "p-3", className)}
      {...props}
    />
  );
}

export function PanelHeader({
  title,
  subtitle,
  actions,
  icon,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-2 border-b border-border px-3 py-2", className)}>
      <div className="flex min-w-0 items-center gap-2">
        {icon ? <span className="shrink-0 text-muted">{icon}</span> : null}
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold leading-5 text-fg">{title}</div>
          {subtitle ? <div className="truncate text-[11px] leading-4 text-muted">{subtitle}</div> : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}

type BadgeTone = "neutral" | "accent" | "success" | "warning" | "error" | "simulated";

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: "border-border bg-surface-2 text-muted",
  accent: "border-accent/30 bg-accent/10 text-accent",
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/30 bg-warning/10 text-warning",
  error: "border-error/30 bg-error/10 text-error",
  simulated: "border-[#7c5cff]/40 bg-[#7c5cff]/10 text-[#a48fff] dark:text-[#b9a8ff]",
};

export function Badge({
  tone = "neutral",
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-px font-mono text-[10px] font-medium uppercase tracking-wide",
        BADGE_TONES[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-surface-2 px-1 font-mono text-[10px] text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
  right,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  htmlFor?: string;
  children: React.ReactNode;
  className?: string;
  right?: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={htmlFor} className="text-[11px] font-medium uppercase tracking-wide text-muted">
          {label}
        </label>
        {right ? <span className="font-mono text-[11px] text-fg">{right}</span> : null}
      </div>
      {children}
      {hint ? <p className="text-[11px] leading-4 text-muted">{hint}</p> : null}
    </div>
  );
}

export interface SliderProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "onChange"> {
  value: number;
  min: number;
  max: number;
  step?: number;
  onValueChange: (value: number) => void;
}

export function Slider({ value, min, max, step = 1, onValueChange, className, ...props }: SliderProps) {
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onValueChange(Number(e.target.value))}
      className={cn("app-slider h-1.5 w-full cursor-pointer appearance-none rounded-full bg-border accent-accent", className)}
      {...props}
    />
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
  id,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "inline-flex min-h-[36px] touch-manipulation items-center gap-2 text-[12px] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-50 sm:min-h-0",
      )}
    >
      <span
        className={cn(
          "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors",
          checked ? "border-accent bg-accent" : "border-border bg-surface-2",
        )}
      >
        <span
          className={cn(
            "block h-2.5 w-2.5 rounded-full bg-white shadow-sm transition-transform",
            checked ? "translate-x-3.5" : "translate-x-0.5",
          )}
        />
      </span>
      {label ? <span>{label}</span> : null}
    </button>
  );
}

export const inputClass =
  "h-10 w-full rounded-md border border-border bg-bg px-3 text-base text-fg placeholder:text-muted/70 focus:border-accent/70 focus:outline-none focus:ring-1 focus:ring-accent/40 sm:h-8 sm:px-2.5 sm:text-[13px]";

export const textareaClass =
  "w-full resize-y rounded-md border border-border bg-bg px-3 py-2 font-mono text-base leading-6 text-fg placeholder:text-muted/70 focus:border-accent/70 focus:outline-none focus:ring-1 focus:ring-accent/40 sm:px-2.5 sm:text-[12px] sm:leading-5";

export const selectClass =
  "h-10 w-full appearance-none rounded-md border border-border bg-bg px-3 text-base text-fg focus:border-accent/70 focus:outline-none focus:ring-1 focus:ring-accent/40 sm:h-8 sm:px-2.5 sm:text-[13px]";

export function Divider({ className }: { className?: string }) {
  return <div className={cn("h-px w-full bg-border", className)} />;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center">
      {icon ? <div className="text-muted">{icon}</div> : null}
      <div className="text-[13px] font-medium text-fg">{title}</div>
      {description ? <div className="max-w-sm text-[12px] leading-5 text-muted">{description}</div> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

export function Tabs({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: Array<{ id: string; label: React.ReactNode }>;
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("inline-flex items-center gap-0.5 rounded-md border border-border bg-surface-2 p-0.5", className)} role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          onClick={() => onChange(tab.id)}
          className={cn(
            "h-6 rounded px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
            value === tab.id ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
