// Honest time formatting for the timeline: ranges, not false precision; waits for you are
// never folded into an ETA. Pure, so it is tested.
import type { MissionProgress } from "@/api";

export function duration(seconds: number): string {
  if (seconds < 1) return "<1 s";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** "~10–25 s", "~1–2 min", "<1 s" — rounded outward so the range is never narrower than the data. */
export function range(low: number, high: number): string {
  if (high < 1) return "<1 s";
  if (high < 60) return `~${Math.max(1, Math.floor(low))}–${Math.ceil(high)} s`;
  if (low < 60) return `~${Math.max(1, Math.floor(low))} s–${Math.ceil(high / 60)} min`; // never round 30 s up to a minute
  const lo = Math.max(1, Math.floor(low / 60));
  const hi = Math.max(lo, Math.ceil(high / 60));
  return lo === hi ? `~${lo} min` : `~${lo}–${hi} min`;
}

export function countdown(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export interface EtaLine {
  headline: string; // e.g. "ETA 00:42", "Waiting for you", "Done"
  detail: string; // range, confidence and what is excluded
  tone: "run" | "wait" | "done" | "fail" | "plan";
}

/** One honest line for the mission's time. `now` is the client clock in ms. */
export function etaLine(p: MissionProgress, now: number): EtaLine {
  const conf = `${p.confidence} confidence`;
  const after = p.after_approval_seconds > 0 ? `, then ${range(p.after_approval_seconds * 0.5, p.after_approval_seconds * 2)} after you approve` : "";
  if (p.status === "COMPLETED") return { headline: "Done", detail: "All steps finished.", tone: "done" };
  if (p.status === "FAILED" || p.status === "CANCELLED" || p.status === "BLOCKED") {
    return { headline: "Stopped", detail: `Mission ${p.status.toLowerCase()}: no estimate.`, tone: "fail" };
  }
  if (p.waiting_for_you.length && !p.eta_seconds) {
    return { headline: "Waiting for you", detail: `Not counted in any estimate${after}.`, tone: "wait" };
  }
  const span = range(p.eta_low_seconds ?? 0, p.eta_high_seconds ?? 0);
  if (p.status === "RUNNING" && p.eta_at) {
    const left = (new Date(p.eta_at).getTime() - now) / 1000;
    return { headline: `ETA ${countdown(left)}`, detail: `${span} (${conf})${after}${p.waiting_for_you.length ? "; your approval is not counted" : ""}.`, tone: "run" };
  }
  return { headline: `${span} if started now`, detail: `${conf}${after}. ${p.basis}`, tone: "plan" };
}
