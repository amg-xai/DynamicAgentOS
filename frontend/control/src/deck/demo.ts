// "Play demo mission": replays recorded real offline runs (demo-runs.json, written by
// scripts/record_demo.py) through the same reducer the live stream uses. Offline runs
// finish in milliseconds, so events are paced for viewing; the deck labels it DEMO.
import { useCallback, useEffect, useRef, useState } from "react";
import recorded from "./demo-runs.json";
import { toDeckEvent, type DeckEvent, type RecordedTask } from "./reducer";

interface Run {
  role: string;
  goal: string;
  tasks: (RecordedTask & { outputs?: Record<string, unknown> })[];
  events: { seq: number; ms: number; action: string; task: string | null; details: Record<string, unknown> }[];
}

const RUNS = recorded.runs as unknown as Run[];
const STAGGER_MS = 1600;

/** Viewing pace per event (ms); shared with the live replay of fresh runs. */
export const pace = (action: string, details: Record<string, unknown>) =>
  action === "tool_started" ? 900 : action === "agent_activity" ? (details.activity as { verb?: string })?.verb === "schedule" ? 1300 : 700 : action === "task_state_changed" ? 420 : 160;

export interface DemoSchedule {
  at: number;
  event: DeckEvent;
}

/** All recorded events with their replay times (ms from start), in time order. */
export function demoSchedule(): DemoSchedule[] {
  const out: DemoSchedule[] = [];
  RUNS.forEach((run, i) => {
    let t = i * STAGGER_MS;
    for (const raw of run.events) {
      const event = toDeckEvent(raw, run.tasks);
      if (!event) continue;
      out.push({ at: t, event });
      t += pace(raw.action, raw.details);
    }
  });
  return out.sort((a, b) => a.at - b.at);
}

export const DEMO_RECORDED_AT = (recorded as { recorded_at: string }).recorded_at;
/** The recorded runs, with each task's real outputs, for the role showcases. */
export const DEMO_RUNS: readonly Run[] = RUNS;
export const DEMO_GOALS = RUNS.map((r) => ({ role: r.role, goal: r.goal }));

export function useDemoPlayer(dispatch: (event: DeckEvent) => void, onReset: () => void) {
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const timers = useRef<number[]>([]);

  const stop = useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
    setPlaying(false);
  }, []);

  const play = useCallback(() => {
    stop();
    onReset();
    const schedule = demoSchedule();
    const end = schedule[schedule.length - 1]?.at ?? 0;
    setPlaying(true);
    setProgress(0);
    schedule.forEach(({ at, event }, i) => {
      timers.current.push(
        window.setTimeout(() => {
          dispatch(event);
          setProgress(Math.round(((i + 1) / schedule.length) * 100));
        }, at),
      );
    });
    timers.current.push(window.setTimeout(() => setPlaying(false), end + 1500));
  }, [dispatch, onReset, stop]);

  useEffect(() => stop, [stop]);
  return { playing, progress, play, stop };
}
