// Live wiring: real missions -> the deck reducer.
// - Each watched mission's log is loaded once; older history is applied quietly (states
//   only), while a run that finished in the last FRESH_MS replays paced, so a mission you
//   just started visibly unfolds (offline runs finish in milliseconds).
// - Running missions are followed over GET /missions/{id}/stream (Last-Event-ID resume).
// - after(): fetch what a decision produced (approved actions execute after the stream ended).
import { useCallback, useEffect, useRef } from "react";
import { api, type Mission, type MissionEvent } from "@/api";
import { pace } from "./demo";
import { toDeckEvent, type DeckEvent } from "./reducer";

const FRESH_MS = 30_000;

export type Feed = (event: DeckEvent, at: number, quiet: boolean) => void;

function deckEvent(mission: Mission, e: MissionEvent): DeckEvent | null {
  return toDeckEvent({ action: e.action, task: e.task_id, details: e.details }, mission.tasks);
}

export function useMissionFeed(watch: Mission[], feed: Feed, enabled: boolean) {
  const lastSeq = useRef(new Map<string, number>());
  const streams = useRef(new Map<string, EventSource>());
  const timers = useRef<number[]>([]);
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const byId = useRef(new Map<string, Mission>());

  const apply = useCallback((mission: Mission, events: MissionEvent[], replay: boolean) => {
    let t = 0;
    for (const e of events) {
      lastSeq.current.set(mission.id, Math.max(lastSeq.current.get(mission.id) ?? 0, e.sequence));
      const event = deckEvent(mission, e);
      if (!event) continue;
      if (replay) {
        timers.current.push(window.setTimeout(() => feedRef.current(event, Date.now(), false), t));
        t += pace(e.action, e.details);
      } else {
        feedRef.current(event, new Date(e.timestamp).getTime(), true);
      }
    }
  }, []);

  const follow = useCallback((mission: Mission) => {
    if (streams.current.has(mission.id)) return;
    const source = new EventSource(`/missions/${mission.id}/stream?after=${lastSeq.current.get(mission.id) ?? 0}`);
    streams.current.set(mission.id, source);
    source.addEventListener("mission_event", (message) => {
      const e = JSON.parse((message as MessageEvent<string>).data) as MissionEvent;
      if (e.sequence <= (lastSeq.current.get(mission.id) ?? 0)) return;
      lastSeq.current.set(mission.id, e.sequence);
      const event = deckEvent(byId.current.get(mission.id) ?? mission, e);
      if (event) feedRef.current(event, Date.now(), false);
    });
    const close = () => {
      source.close();
      streams.current.delete(mission.id);
    };
    source.addEventListener("end", close);
    source.addEventListener("timeout", close);
    source.onerror = () => close();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    for (const mission of watch) {
      byId.current.set(mission.id, mission);
      if (!lastSeq.current.has(mission.id)) {
        lastSeq.current.set(mission.id, 0);
        void api.events(mission.id).then((events) => {
          const last = events[events.length - 1];
          const fresh = last && Date.now() - new Date(last.timestamp).getTime() < FRESH_MS;
          // Replay only the latest run of a fresh mission; everything before it is history.
          const runStart = fresh ? events.map((e) => e.action).lastIndexOf("run_claimed") : -1;
          apply(mission, runStart >= 0 ? events.slice(0, runStart) : events, false);
          if (runStart >= 0) apply(mission, events.slice(runStart), true);
          if (mission.status === "RUNNING") follow(mission);
        });
      } else if (mission.status === "RUNNING") {
        follow(mission);
      }
    }
  }, [watch, enabled, apply, follow]);

  useEffect(
    () => () => {
      timers.current.forEach((id) => window.clearTimeout(id));
      streams.current.forEach((s) => s.close());
    },
    [],
  );

  /** Pull what a decision produced (e.g. an approved action's tool events) and play it. */
  const after = useCallback(
    async (mission: Mission) => {
      const since = lastSeq.current.get(mission.id) ?? 0;
      const events = (await api.events(mission.id)).filter((e) => e.sequence > since);
      apply(mission, events, true);
      return events;
    },
    [apply],
  );

  /** Replay a mission's last run, paced (history before it applied quietly). */
  const replay = useCallback(
    async (mission: Mission) => {
      const events = await api.events(mission.id);
      const runStart = events.map((e) => e.action).lastIndexOf("run_claimed");
      if (runStart < 0) return false;
      apply(mission, events.slice(0, runStart), false);
      apply(mission, events.slice(runStart), true);
      return true;
    },
    [apply],
  );

  /** Forget a mission so its log is reloaded (and replayed if fresh) on the next pass. */
  const reset = useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
    lastSeq.current.clear();
  }, []);

  return { after, replay, reset };
}
