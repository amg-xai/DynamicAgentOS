// Deck preferences and adaptive quality (brief §1.4–§1.6).
// - 2D/3D choice persists in localStorage; 3D needs WebGL.
// - prefers-reduced-motion: static, calm poses, no camera moves (render on demand).
// - A hidden tab renders nothing.
// - Quality tiers trade DPR, particle count and bloom; the scene steps down when frames
//   take longer than ~20 ms and back up when there is headroom.
import { useEffect, useState } from "react";

export type DeckMode = "3d" | "2d";
export type Tier = 0 | 1 | 2; // low, medium, high

export const TIERS = [
  { name: "low", dpr: 0.75, particles: 500, bloom: false },
  { name: "medium", dpr: 1, particles: 1400, bloom: true },
  { name: "high", dpr: 1.5, particles: 2800, bloom: true },
] as const;

const MODE_KEY = "agentos.deck.mode";

export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export function useDeckMode(): [DeckMode, (mode: DeckMode) => void, boolean] {
  const [hasWebgl] = useState(webglAvailable);
  const [mode, setMode] = useState<DeckMode>(() => {
    const saved = localStorage.getItem(MODE_KEY);
    return saved === "2d" || saved === "3d" ? saved : "3d";
  });
  const choose = (next: DeckMode) => {
    localStorage.setItem(MODE_KEY, next);
    setMode(next);
  };
  return [hasWebgl ? mode : "2d", choose, hasWebgl];
}

export function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setReduced(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

/** Start in the middle; small or low-power screens start low. */
export function initialTier(): Tier {
  const cores = navigator.hardwareConcurrency ?? 4;
  if (cores <= 4 || window.innerWidth < 900) return 0;
  return 1;
}

export const debugEnabled = () => new URLSearchParams(window.location.search).get("debug") === "1";
