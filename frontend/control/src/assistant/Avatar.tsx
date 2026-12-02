// The avatar: the Babylon.js trickster when WebGL is available and Performance mode is off,
// otherwise a 2D SVG trickster with the same states. The 3D scene is lazy-loaded, and any failure falls back to 2D.
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePerf } from "@/lib/perf";
import type { AvatarModelInfo } from "./client";
import type { AvatarState } from "./store";
import { levels } from "./voice";

const AvatarTrickster = lazy(() => import("./AvatarTrickster"));
const AvatarModel = lazy(() => import("./AvatarModel"));

export const STATE_LABEL: Record<AvatarState, string> = {
  idle: "Ready",
  greeting: "Hello",
  listening: "Listening…",
  thinking: "Thinking…",
  speaking: "Answering",
  success: "Done",
  error: "Something went wrong",
};

const COLOR: Record<AvatarState, string> = {
  idle: "#34f5a0",
  greeting: "#34f5a0",
  listening: "#7cf9d0",
  thinking: "#b7ff5c",
  speaking: "#34f5a0",
  success: "#ffd166",
  error: "#ff4d6d",
};

/** 2D trickster: the same look and states (CSS animation); the mouth follows speech too. */
export function Avatar2D({ state, size = 96 }: { state: AvatarState; size?: number }) {
  const mouth = useRef<SVGEllipseElement>(null);
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const level = state === "speaking" ? levels.mouth : state === "listening" ? levels.mic * 0.4 : 0;
      mouth.current?.setAttribute("ry", String(0.8 + level * 5));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [state]);
  const color = COLOR[state];
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className={`avatar2d avatar2d-${state}`} role="img" aria-label={`Assistant: ${STATE_LABEL[state]}`}>
      <circle className="a2-halo" cx="50" cy="52" r="46" fill="none" stroke={color} strokeOpacity="0.45" strokeWidth="1.2" strokeDasharray="3 7" />
      {/* back-swept horns */}
      <path d="M33 30 C 24 18, 16 14, 8 16 C 18 18, 24 26, 29 36 Z" fill="#c9952f" />
      <path d="M67 30 C 76 18, 84 14, 92 16 C 82 18, 76 26, 71 36 Z" fill="#c9952f" />
      {/* hair and face */}
      <path d="M28 46 C 26 26, 74 26, 72 46 L 76 80 L 66 74 L 66 58 L 34 58 L 34 74 L 24 80 Z" fill="#111317" />
      <path d="M34 40 C 34 30, 66 30, 66 40 L 65 56 C 61 70, 39 70, 35 56 Z" fill="#d8c0a8" />
      <path d="M37 52 Q 40 50 44 51 M63 52 Q 60 50 56 51" stroke="#b89a80" strokeWidth="0.9" fill="none" />
      <path d="M31 36 Q 50 27 69 36" fill="none" stroke="#c9952f" strokeWidth="2.4" />
      <circle cx="50" cy="31" r="1.8" fill={color} />
      {/* eyes and brows (one raised) */}
      <g className="a2-eyes">
        <ellipse cx="42" cy="46" rx="3.6" ry="1.7" fill={state === "error" ? color : "#5fd6e0"} transform="rotate(-10 42 46)" />
        <ellipse cx="58" cy="46" rx="3.6" ry="1.7" fill={state === "error" ? color : "#5fd6e0"} transform="rotate(10 58 46)" />
      </g>
      <path d="M37 41 Q 42 38.5 46 40.5" stroke="#0c0d10" strokeWidth="1.4" fill="none" />
      <path d="M54 39.5 Q 58 36 63 38.5" stroke="#0c0d10" strokeWidth="1.4" fill="none" />
      {/* the smirk, and the mouth that opens to speak */}
      <ellipse ref={mouth} cx="50" cy="59" rx="4.5" ry="0.8" fill="#1a0b0b" />
      <path d="M44.5 59 Q 50 60.2 54.5 58.6 Q 56.5 57.8 57.5 56.6" stroke="#6e3b33" strokeWidth="1.1" fill="none" />
      {/* collar */}
      <path d="M30 72 L 40 64 L 50 70 L 60 64 L 70 72 L 74 92 L 26 92 Z" fill="#1b2230" />
      <path d="M40 64 L 50 70 L 60 64 M50 70 L 50 92" stroke="#c9952f" strokeWidth="1.4" fill="none" />
    </svg>
  );
}

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function webgl(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

/** Credits for a custom model, as its licence (e.g. CC BY) asks. */
export function AvatarCredit({ model, className = "bottom-1" }: { model: AvatarModelInfo; className?: string }) {
  const by = model.author ? ` by ${model.author.replace(/\s*\(.*\)$/, "")}` : "";
  const licence = model.license.replace(/\s*\(.*\)$/, "");
  return (
    <p className={`pointer-events-auto absolute left-2 right-2 truncate text-[10px] text-white/45 ${className}`} title={`${model.title}${by}. ${model.license}`}>
      {model.source ? (
        <a href={model.source} target="_blank" rel="noreferrer" className="underline decoration-white/20 hover:text-white/80">
          {model.title}
        </a>
      ) : (
        model.title
      )}
      {by}
      {licence ? ` · ${licence}` : ""}
    </p>
  );
}

/** The right avatar for this device, with a status label for screen readers. Your own model
 * (when the server has one) comes first, then the built-in trickster, then 2D. */
export function Avatar({ state, className, size = 96, particles = true, model = null, creditClass }: { state: AvatarState; className?: string; size?: number; particles?: boolean; model?: AvatarModelInfo | null; creditClass?: string }) {
  const { lite } = usePerf();
  const [modelFailed, setModelFailed] = useState(false);
  const onFail = useCallback(() => setModelFailed(true), []);
  const [loaded, setLoaded] = useState(0);
  const fallback = (
    <div className="grid h-full w-full place-items-center">
      <Avatar2D state={state} size={size} />
    </div>
  );
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const has3d = !lite && webgl();
  const custom = model && !modelFailed;
  return (
    <div className={className}>
      <span className="sr-only" aria-live="polite">
        Assistant: {STATE_LABEL[state]}
      </span>
      {!has3d ? (
        fallback
      ) : (
        <Boundary fallback={fallback}>
          <Suspense fallback={fallback}>
            {custom ? (
              <AvatarModel state={state} still={Boolean(reduced)} onFail={onFail} onProgress={setLoaded} label={`The assistant (${model.title}): ${STATE_LABEL[state]}`} />
            ) : (
              <AvatarTrickster state={state} still={Boolean(reduced)} particles={particles} label={`The trickster assistant: ${STATE_LABEL[state]}`} />
            )}
          </Suspense>
        </Boundary>
      )}
      {custom && has3d && loaded < 1 && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="text-center font-mono text-[11px] uppercase tracking-widest text-[#34f5a0]" role="status">
            Loading {model.title.split("|")[0].trim()}… {Math.round(loaded * 100)}%
            <div className="mx-auto mt-2 h-1 w-40 overflow-hidden rounded-full bg-white/10">
              <div className="h-full bg-[#34f5a0] transition-[width]" style={{ width: `${Math.round(loaded * 100)}%` }} />
            </div>
          </div>
        </div>
      )}
      {custom && has3d && <AvatarCredit model={model} className={creditClass} />}
    </div>
  );
}
