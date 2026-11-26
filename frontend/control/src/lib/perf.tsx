// Performance mode: swaps WebGL for static gradients. Auto-on with reduced motion, no WebGL,
// or when the frame rate stays below 40 fps for 3 seconds.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

interface Perf {
  lite: boolean;
  reason: string | null;
  setLite: (value: boolean) => void;
}

const PerfContext = createContext<Perf>({ lite: true, reason: null, setLite: () => {} });
const KEY = "agentos.control.performance";

function webglAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function initial(): { lite: boolean; reason: string | null } {
  const stored = localStorage.getItem(KEY);
  if (stored !== null) return { lite: stored === "1", reason: null };
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches)
    return { lite: true, reason: "Your system asks for reduced motion" };
  if (!webglAvailable()) return { lite: true, reason: "WebGL is not available" };
  return { lite: false, reason: null };
}

export function PerfProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(initial);

  useEffect(() => {
    document.documentElement.classList.toggle("perf", state.lite);
  }, [state.lite]);

  // Frame-rate watchdog. Skipped once you chose a mode yourself; starts after a 5 s grace
  // period so first-load work (shader compiles, fonts) does not count.
  useEffect(() => {
    if (state.lite || localStorage.getItem(KEY) !== null) return;
    let frames = 0;
    let slowSince: number | null = null;
    const startedAt = performance.now();
    let last = startedAt;
    let raf = 0;
    const tick = (now: number) => {
      frames += 1;
      if (now - last >= 1000) {
        const fps = (frames * 1000) / (now - last);
        frames = 0;
        last = now;
        // A long gap means the tab was hidden or throttled, not that rendering is slow.
        const throttled = fps < 5;
        if (now - startedAt > 5000 && document.visibilityState === "visible" && document.hasFocus() && fps < 40 && !throttled) {
          slowSince ??= now;
          if (now - slowSince >= 3000) {
            setState({ lite: true, reason: `Frame rate fell to ${Math.round(fps)} fps` });
            return;
          }
        } else {
          slowSince = null;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state.lite]);

  const value = useMemo<Perf>(
    () => ({
      ...state,
      setLite: (lite: boolean) => {
        localStorage.setItem(KEY, lite ? "1" : "0");
        setState({ lite, reason: null });
      },
    }),
    [state],
  );
  return <PerfContext.Provider value={value}>{children}</PerfContext.Provider>;
}

export const usePerf = () => useContext(PerfContext);
