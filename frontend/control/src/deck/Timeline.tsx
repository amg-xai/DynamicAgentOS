// Mission timeline (Gantt) with an honest ETA. Real bars for what ran, ghost bars for
// predictions, an amber marker for waits on you (never counted in the ETA), and work that
// can only start after your approval listed beyond a divider without clock positions.
import type { MissionProgress, TaskProgress } from "@/api";
import { accentOf } from "./palette";
import { duration, etaLine, range } from "./time";

const TONE: Record<string, string> = { run: "#8b5cf6", wait: "#ffb020", done: "#34d399", fail: "#f43f5e", plan: "#3df5ff" };

export function RingTimer({ fraction, color, label }: { fraction: number; color: string; label: string }) {
  const r = 8;
  const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, fraction));
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" role="img" aria-label={label} className="shrink-0">
      <circle cx="11" cy="11" r={r} fill="none" stroke="rgb(255 255 255 / 0.12)" strokeWidth="3" />
      <circle cx="11" cy="11" r={r} fill="none" stroke={color} strokeWidth="3" strokeDasharray={`${f * c} ${c}`} strokeLinecap="round" transform="rotate(-90 11 11)" />
    </svg>
  );
}

/** Progress of one step as a fraction, and a plain sentence for it. */
export function stepText(t: TaskProgress): { fraction: number; text: string; color: string } {
  if (t.status === "COMPLETED") return { fraction: 1, text: `done in ${duration(seconds(t.started_at, t.finished_at))}`, color: "#34d399" };
  if (t.waiting_for_you) return { fraction: 1, text: "waiting for you (not counted in the ETA)", color: "#ffb020" };
  if (t.status === "FAILED") return { fraction: 1, text: "failed", color: "#f43f5e" };
  if (t.status === "RUNNING") {
    const spent = t.elapsed_seconds ?? 0;
    return {
      fraction: spent / Math.max(t.estimated_seconds, 0.001),
      text: t.overdue ? `running ${duration(spent)}, longer than usual (~${duration(t.estimated_seconds)})` : `running ${duration(spent)} of ~${duration(t.estimated_seconds)}`,
      color: "#8b5cf6",
    };
  }
  if (t.after_approval) return { fraction: 0, text: `after your approval, ${range(t.low_seconds, t.high_seconds)}`, color: "#64748b" };
  return { fraction: 0, text: `starts in ~${duration(t.predicted_start_seconds ?? 0)}, ${range(t.low_seconds, t.high_seconds)}`, color: "#64748b" };
}

const seconds = (a: string | null, b: string | null) => (a && b ? (new Date(b).getTime() - new Date(a).getTime()) / 1000 : 0);

export default function Timeline({ progress, now, role }: { progress: MissionProgress; now: number; role: string }) {
  const line = etaLine(progress, now);
  const machine = progress.tasks.filter((t) => !t.after_approval);
  const later = progress.tasks.filter((t) => t.after_approval);
  const started = machine.map((t) => t.started_at).filter(Boolean).map((s) => new Date(s!).getTime());
  const t0 = started.length ? Math.min(...started) : now;
  // While running the axis reaches "now"; otherwise it ends where the run's last step ended,
  // so a run from hours ago is not squeezed to slivers.
  const finished = machine.map((t) => t.finished_at).filter(Boolean).map((s) => new Date(s!).getTime());
  const live = progress.status === "RUNNING";
  const frameEnd = live ? now : finished.length ? Math.max(...finished) : t0;
  const nowAt = Math.max(0, (frameEnd - t0) / 1000);
  const ends = machine.map((t) => (t.finished_at ? seconds(new Date(t0).toISOString(), t.finished_at) : nowAt + (t.predicted_end_seconds ?? 0)));
  const span = Math.max(nowAt + (progress.eta_high_seconds ?? 0), ...ends, 0.001);
  const pct = (s: number) => `${Math.max(0, Math.min(100, (s / span) * 100))}%`;
  const accent = accentOf(role);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-3">
          <span className="font-mono text-2xl font-bold" style={{ color: TONE[line.tone] }} aria-live="polite">
            {line.headline}
          </span>
          <span className="text-sm text-slate-400">{line.detail}</span>
        </div>
        <span className="font-mono text-xs text-slate-500">{progress.percent}% of estimated work</span>
      </div>
      <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Mission progress">
        <div className="h-full rounded-full transition-all" style={{ width: `${progress.percent}%`, background: accent }} />
      </div>
      <ol className="space-y-1.5">
        {machine.map((t) => {
          const step = stepText(t);
          const start = t.started_at ? seconds(new Date(t0).toISOString(), t.started_at) : nowAt + (t.predicted_start_seconds ?? 0);
          const end = t.finished_at ? seconds(new Date(t0).toISOString(), t.finished_at) : t.status === "RUNNING" ? nowAt : start + t.estimated_seconds;
          const ghostEnd = t.status === "RUNNING" ? nowAt + (t.predicted_end_seconds ?? 0) : null;
          const planned = !t.started_at && t.status !== "COMPLETED";
          return (
            <li key={t.id} className="grid grid-cols-[22px_11rem_1fr] items-center gap-3 text-xs md:grid-cols-[22px_12rem_1fr_15rem]">
              <RingTimer fraction={step.fraction} color={step.color} label={`${t.title}: ${step.text}`} />
              <span className="truncate text-slate-200" title={t.title}>
                {t.title}
              </span>
              <div className="relative h-5" aria-label={`${t.title}: ${step.text}`}>
                <div className="absolute inset-y-2 left-0 right-0 rounded bg-white/[0.04]" />
                {ghostEnd !== null && <div className="absolute inset-y-1 rounded border border-dashed border-violet/60" style={{ left: pct(start), width: `calc(${pct(ghostEnd - start)} + 2px)` }} />}
                <div
                  className={`absolute inset-y-1 rounded ${planned ? "border border-dashed border-cyan/50 bg-cyan/5" : ""}`}
                  style={planned ? { left: pct(start), width: `calc(${pct(end - start)} + 2px)` } : { left: pct(start), width: `calc(${pct(end - start)} + 3px)`, background: step.color }}
                />
              </div>
              <span className="col-span-2 col-start-2 truncate font-mono text-[10px] text-slate-500 md:col-span-1 md:col-start-auto" title={step.text}>
                {step.text}
              </span>
            </li>
          );
        })}
      </ol>
      {nowAt > 0 && (
        <div className="mt-1 text-right font-mono text-[10px] text-slate-600">
          {live ? `now · ${duration(nowAt)} since the run started` : `machine work took ${duration(nowAt)}`}
        </div>
      )}
      {later.length > 0 && (
        <div className="mt-4 border-t border-dashed border-amber/40 pt-3">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.25em] text-amber">After your approval</div>
          <ol className="space-y-1">
            {later.map((t) => (
              <li key={t.id} className="flex items-center gap-3 text-xs text-slate-400">
                <RingTimer fraction={0} color="#64748b" label={`${t.title}: after your approval`} />
                <span className="w-44 truncate text-slate-300">{t.title}</span>
                <span>{range(t.low_seconds, t.high_seconds)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <p className="mt-3 text-[11px] text-slate-500">{progress.basis} Estimates are medians of earlier runs of the same step; time waiting for you is never estimated.</p>
    </div>
  );
}
