// Deck state derived from real data only. Phase 1: the shared mission/health snapshot
// (polled every 10 s by DeckProvider). Phase 3 feeds per-agent state from the event stream.
import { useEffect, useRef, useState } from "react";
import type { Deck } from "@/lib/deck";
import type { CoreState } from "./palette";

export interface DeckSummary {
  core: CoreState;
  reason: string;
  running: number;
  waiting: number;
  modes: { offline: number; free: number; live: number };
}

const RECENT_FAILURE_MS = 2 * 60_000;
const DONE_FLASH_MS = 2600;

export function modeCounts(deck: Deck): DeckSummary["modes"] {
  const modes = { offline: 0, free: 0, live: 0 };
  for (const provider of deck.health) {
    if (provider.mode === "live" || provider.mode === "free" || provider.mode === "offline") modes[provider.mode] += 1;
  }
  return modes;
}

export function useDeckSummary(deck: Deck): DeckSummary {
  const previous = useRef<Map<string, string> | null>(null);
  const [flashUntil, setFlashUntil] = useState(0);
  const [, tick] = useState(0);

  // A mission that just reached a resting state (completed, or waiting for you) flashes the core.
  useEffect(() => {
    const now = new Map(deck.missions.map((m) => [m.id, m.status]));
    if (previous.current) {
      for (const [id, status] of now) {
        const before = previous.current.get(id);
        if (before && before !== status && (status === "COMPLETED" || status === "WAITING_APPROVAL")) {
          setFlashUntil(Date.now() + DONE_FLASH_MS);
          const timer = window.setTimeout(() => tick((n) => n + 1), DONE_FLASH_MS + 50);
          previous.current = now;
          return () => window.clearTimeout(timer);
        }
      }
    }
    previous.current = now;
  }, [deck.missions]);

  const running = Math.max(
    deck.missions.filter((m) => m.status === "RUNNING").length,
    deck.status?.active_runs ?? 0,
  );
  const waiting = deck.missions.filter((m) => m.status === "WAITING_APPROVAL").length + deck.pendingActions;
  const failed = deck.missions.find(
    (m) => m.status === "FAILED" && Date.now() - new Date(m.updated_at).getTime() < RECENT_FAILURE_MS,
  );

  let core: CoreState = "idle";
  let reason = "No missions running";
  if (failed) {
    core = "error";
    reason = `A mission failed: ${failed.goal.slice(0, 80)}`;
  } else if (running > 0) {
    core = "thinking";
    reason = `${running} mission${running === 1 ? "" : "s"} running`;
  } else if (Date.now() < flashUntil) {
    core = "done";
    reason = "A mission just finished its run";
  }
  return { core, reason, running, waiting, modes: modeCounts(deck) };
}
