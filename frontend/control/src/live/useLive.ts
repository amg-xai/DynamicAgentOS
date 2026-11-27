// Live state for the agent wall: each watched mission's event log (loaded once, then followed
// over SSE while it runs) and the text its local model is writing right now ("live_text"
// events, never persisted and never a result).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Mission, type MissionEvent } from "@/api";

export type TextState = "streaming" | "done" | "rejected";
export interface LiveText {
  agentId: string;
  text: string;
  state: TextState;
  gap: boolean; // joined late: the beginning was not received
}
export interface MissionLive {
  events: MissionEvent[];
  text: Record<string, LiveText>; // task id -> what its model wrote
}

const MAX_TEXT = 24_000;

/** Applies one live_text delta. Exported for tests. */
export function applyDelta(current: LiveText | undefined, delta: { agent_id: string; offset: number; delta: string; state: TextState }): LiveText {
  const text = current?.text ?? "";
  const gap = (current?.gap ?? false) || delta.offset > text.length;
  const base = delta.offset <= text.length ? text.slice(0, delta.offset) : text;
  const next = base + delta.delta;
  return { agentId: delta.agent_id, text: next.length > MAX_TEXT ? next.slice(-MAX_TEXT) : next, state: delta.state, gap: gap || next.length > MAX_TEXT };
}

export function useLive(watch: Mission[]) {
  const [live, setLive] = useState<Record<string, MissionLive>>({});
  const loaded = useRef(new Set<string>());
  const streams = useRef(new Map<string, EventSource>());
  const lastSeq = useRef(new Map<string, number>());

  const add = useCallback((id: string, update: (m: MissionLive) => MissionLive) => {
    setLive((all) => ({ ...all, [id]: update(all[id] ?? { events: [], text: {} }) }));
  }, []);

  const follow = useCallback(
    (id: string) => {
      if (streams.current.has(id)) return;
      const source = new EventSource(`/missions/${id}/stream?after=${lastSeq.current.get(id) ?? 0}`);
      streams.current.set(id, source);
      source.addEventListener("mission_event", (message) => {
        const event = JSON.parse((message as MessageEvent).data) as MissionEvent;
        if (event.sequence <= (lastSeq.current.get(id) ?? 0)) return;
        lastSeq.current.set(id, event.sequence);
        add(id, (m) => ({ ...m, events: [...m.events, event] }));
      });
      source.addEventListener("live_text", (message) => {
        const delta = JSON.parse((message as MessageEvent).data);
        add(id, (m) => ({ ...m, text: { ...m.text, [delta.task_id]: applyDelta(m.text[delta.task_id], delta) } }));
      });
      const close = () => {
        source.close();
        streams.current.delete(id);
      };
      source.addEventListener("end", close);
      source.addEventListener("timeout", close);
    },
    [add],
  );

  useEffect(() => {
    for (const mission of watch) {
      if (!loaded.current.has(mission.id)) {
        loaded.current.add(mission.id);
        void api.events(mission.id).then((events) => {
          const last = events.at(-1)?.sequence ?? 0;
          lastSeq.current.set(mission.id, Math.max(last, lastSeq.current.get(mission.id) ?? 0));
          add(mission.id, (m) => {
            const known = new Set(m.events.map((e) => e.sequence));
            return { ...m, events: [...events.filter((e) => !known.has(e.sequence)), ...m.events].sort((a, b) => a.sequence - b.sequence) };
          });
          if (mission.status === "RUNNING") follow(mission.id);
        });
      } else if (mission.status === "RUNNING") {
        follow(mission.id);
      }
    }
  }, [watch, add, follow]);

  useEffect(() => () => streams.current.forEach((s) => s.close()), []);

  return { live, follow };
}
