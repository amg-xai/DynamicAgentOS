// Optional, subtle sound for the Deck: off by default, synthesised (no audio files), and only
// ever started from the user's own click on the toggle. Remembered in localStorage.
import { useCallback, useEffect, useRef, useState } from "react";

const KEY = "agentos.deck.sound";
type Cue = "tool" | "done" | "wait" | "fail";
const TONES: Record<Cue, [number, number]> = { tool: [660, 0.05], done: [880, 0.09], wait: [440, 0.14], fail: [220, 0.14] };

export function useDeckSound() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(KEY) === "on";
    } catch {
      return false;
    }
  });
  const ctx = useRef<AudioContext | null>(null);
  const last = useRef(0);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      /* private mode: not remembered */
    }
    if (!on) void ctx.current?.suspend();
  }, [on]);

  const toggle = useCallback(() => {
    setOn((v) => {
      if (!v && typeof AudioContext !== "undefined") {
        ctx.current ??= new AudioContext();
        void ctx.current.resume();
      }
      return !v;
    });
  }, []);

  const play = useCallback(
    (cue: Cue) => {
      const ac = ctx.current;
      const now = performance.now();
      if (!on || !ac || ac.state !== "running" || now - last.current < 120) return; // never a barrage
      last.current = now;
      const [freq, len] = TONES[cue];
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.05, ac.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + len);
      osc.connect(gain).connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + len + 0.02);
    },
    [on],
  );

  return { on, toggle, play };
}

/** Which cue (if any) an event deserves. */
export function cueOf(action: string, details: Record<string, unknown>): Cue | null {
  if (action === "tool_started") return "tool";
  if (action === "approval_requested") return "wait";
  if (action === "task_state_changed") {
    if (details.to === "COMPLETED") return "done";
    if (details.to === "FAILED") return "fail";
  }
  return null;
}
