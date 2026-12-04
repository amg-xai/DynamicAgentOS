// Shared UI primitives. Plain Tailwind; the React Bits effects are layered on top in screens.
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import ShinyText from "@/components/rb/ShinyText";
import { cn } from "@/lib/utils";
import { usePerf } from "@/lib/perf";
import KineticText from "@/components/KineticText";

export const STATUS_COLOR: Record<string, string> = {
  PENDING: "#64748b",
  READY: "#3df5ff",
  RUNNING: "#8b5cf6",
  WAITING_APPROVAL: "#ffb020",
  BLOCKED: "#f97316",
  FAILED: "#f43f5e",
  COMPLETED: "#34d399",
  CANCELLED: "#475569",
  APPROVED: "#34d399",
  DENIED: "#f43f5e",
  EXECUTING: "#8b5cf6",
  EXECUTED: "#34d399",
  ready: "#34d399",
  offline: "#64748b",
  missing_credentials: "#ffb020",
  degraded: "#f43f5e",
};

export function StatusPill({ status, className }: { status: string; className?: string }) {
  const color = STATUS_COLOR[status] ?? "#94a3b8";
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] tracking-wide", className)}
      style={{ color, background: `${color}1f`, boxShadow: `inset 0 0 0 1px ${color}55` }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
      {status.replaceAll("_", " ").toLowerCase()}
    </span>
  );
}

export function Panel({ children, className, title, actions }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={cn("glass rounded-2xl p-5", className)}>
      {(title || actions) && (
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title && <h3 className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-300">{title}</h3>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function ScreenTitle({ kicker, title, children }: { kicker: string; title: string; children?: ReactNode }) {
  const { lite } = usePerf();
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div data-ghost={kicker.split(/\s+/)[0]?.toUpperCase()}>
        <div className="type-kicker mb-3 font-mono text-xs uppercase text-cyan/80">
          {lite ? kicker : <ShinyText text={kicker} color="#3df5ffaa" shineColor="#ffffff" speed={3} />}
        </div>
        <h1 className="type-hero text-[clamp(2.4rem,5vw,4.6rem)]">
          <KineticText text={title} />
        </h1>
      </div>
      {children}
    </div>
  );
}

type Variant = "primary" | "ghost" | "danger" | "amber";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-cyan text-void hover:bg-white shadow-[0_0_30px_-8px_#3df5ff]",
  ghost: "bg-white/5 text-slate-100 hover:bg-white/10 ring-1 ring-white/10",
  danger: "bg-bad/90 text-white hover:bg-bad shadow-[0_0_30px_-8px_#f43f5e]",
  amber: "bg-amber text-void hover:bg-white shadow-[0_0_30px_-8px_#ffb020]",
};

export function Button({ variant = "ghost", className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40",
        VARIANTS[variant],
        className,
      )}
    />
  );
}

/** Press-and-hold confirmation (default 1.5 s). Keyboard: hold Space or Enter. */
export function HoldButton({
  onConfirm,
  children,
  ms = 1500,
  variant = "amber",
  disabled,
  className,
}: {
  onConfirm: () => void;
  children: ReactNode;
  ms?: number;
  variant?: Variant;
  disabled?: boolean;
  className?: string;
}) {
  const [progress, setProgress] = useState(0);
  const start = useRef<number | null>(null);
  const raf = useRef(0);
  const timer = useRef(0);
  const fired = useRef(false);
  // Let go too early and the button says so, instead of silently resetting.
  const [tooShort, setTooShort] = useState(false);
  const hint = useRef(0);

  const stop = () => {
    const pressed = start.current !== null;
    cancelAnimationFrame(raf.current);
    window.clearTimeout(timer.current);
    start.current = null;
    if (!fired.current) {
      setProgress(0);
      if (pressed) {
        setTooShort(true);
        window.clearTimeout(hint.current);
        hint.current = window.setTimeout(() => setTooShort(false), 2500);
      }
    }
  };
  const begin = () => {
    if (disabled || start.current !== null) return;
    fired.current = false;
    setTooShort(false);
    start.current = performance.now();
    // A timer decides (it keeps working when animation frames are throttled); frames only draw.
    timer.current = window.setTimeout(() => {
      cancelAnimationFrame(raf.current);
      fired.current = true;
      start.current = null;
      setProgress(1);
      onConfirm();
      window.setTimeout(() => setProgress(0), 400);
    }, ms);
    const step = (now: number) => {
      if (start.current === null) return;
      setProgress(Math.min(1, (now - start.current) / ms));
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      window.clearTimeout(timer.current);
      window.clearTimeout(hint.current);
    },
    [],
  );

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={begin}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          begin();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") stop();
      }}
      aria-label={`Press and hold for ${ms / 1000} seconds to confirm`}
      className={cn(
        "relative select-none overflow-hidden rounded-xl px-5 py-2.5 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-40",
        VARIANTS[variant],
        className,
      )}
    >
      <span className="absolute inset-y-0 left-0 bg-white/60" style={{ width: `${progress * 100}%` }} aria-hidden />
      <span className="relative">
        {progress > 0 && progress < 1 ? "Keep holding…" : tooShort ? `Hold ${ms / 1000} s, until it fills` : children}
      </span>
    </button>
  );
}

export function ErrorBox({ error, className }: { error: string | null | undefined; className?: string }) {
  if (!error) return null;
  return (
    <div role="alert" className={cn("rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-rose-200", className)}>
      {error}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-sm text-slate-400">{children}</div>;
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("font-mono text-xs text-slate-400", className)}>{children}</span>;
}

export function JsonView({ value, className }: { value: unknown; className?: string }) {
  return (
    <pre className={cn("max-h-96 overflow-auto rounded-xl bg-black/40 p-4 font-mono text-xs leading-relaxed text-cyan-100/90", className)}>
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan/60 focus:outline-none";

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return `${Math.max(seconds, 0)}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}
