// The orchestrator module, floating under a bunch of balloons. Click it and the balloons
// float off, the module drops out of the sky and the page follows it down to the prompt
// bar, where it lands (LANDED_EVENT) and the goal box takes focus. Scroll back up and a
// fresh module rises into place. Still mode (Performance mode, reduced motion) skips
// the fall and simply takes you to the prompt.
import { useEffect, useRef, useState } from "react";
import { useAnimate } from "motion/react";

export const LANDED_EVENT = "agentos:module-landed";

const BALLOONS = [
  { cx: 66, cy: 74, r: 31, sway: 0 },
  { cx: 110, cy: 50, r: 34, sway: 1.3 },
  { cx: 154, cy: 76, r: 31, sway: 2.1 },
  { cx: 86, cy: 116, r: 29, sway: 0.7 },
  { cx: 134, cy: 114, r: 30, sway: 1.8 },
];
const ANCHOR = { x: 110, y: 262 };

function Balloons() {
  return (
    <svg viewBox="0 0 220 264" className="bd-balloons-svg" aria-hidden>
      <defs>
        <radialGradient id="bd-balloon" cx="0.36" cy="0.3" r="0.75">
          <stop offset="0" stopColor="#fff3a6" />
          <stop offset="0.35" stopColor="#ffd83d" />
          <stop offset="0.85" stopColor="#f3b400" />
          <stop offset="1" stopColor="#d99a00" />
        </radialGradient>
      </defs>
      {BALLOONS.map((b) => (
        <path
          key={`s${b.cx}`}
          d={`M${b.cx} ${b.cy + b.r + 4}Q${(b.cx + ANCHOR.x) / 2 + (b.cx < ANCHOR.x ? 6 : -6)} ${(b.cy + ANCHOR.y) / 2 + 20} ${ANCHOR.x} ${ANCHOR.y}`}
          className="bd-string"
        />
      ))}
      {BALLOONS.map((b) => (
        <g
          key={b.cx}
          className="bd-balloon"
          style={{
            animationDelay: `${-b.sway}s`,
            transformOrigin: `${b.cx}px ${b.cy + b.r + 4}px`,
          }}
        >
          <ellipse
            cx={b.cx}
            cy={b.cy}
            rx={b.r * 0.92}
            ry={b.r}
            fill="url(#bd-balloon)"
          />
          <ellipse
            cx={b.cx - b.r * 0.35}
            cy={b.cy - b.r * 0.42}
            rx={b.r * 0.18}
            ry={b.r * 0.28}
            fill="#fff"
            opacity="0.55"
            transform={`rotate(-25 ${b.cx - b.r * 0.35} ${b.cy - b.r * 0.42})`}
          />
          <path d={`M${b.cx - 4} ${b.cy + b.r + 5}l4-6 4 6z`} fill="#e0a300" />
        </g>
      ))}
    </svg>
  );
}

function Module() {
  return (
    <svg viewBox="0 0 160 206" className="bd-module-svg" aria-hidden>
      <defs>
        <linearGradient id="bd-shell" x1="0" x2="1">
          <stop offset="0" stopColor="#fffaf0" />
          <stop offset="0.7" stopColor="#f1e9d8" />
          <stop offset="1" stopColor="#d9cfbb" />
        </linearGradient>
      </defs>
      <rect
        x="62"
        y="2"
        width="36"
        height="22"
        rx="9"
        fill="none"
        stroke="#e6dcc7"
        strokeWidth="6"
      />
      <rect
        x="10"
        y="18"
        width="140"
        height="170"
        rx="24"
        fill="url(#bd-shell)"
      />
      <rect
        x="132"
        y="30"
        width="10"
        height="146"
        rx="5"
        fill="#000"
        opacity="0.06"
      />
      <rect x="28" y="40" width="104" height="62" rx="12" fill="#191b3d" />
      <text
        x="42"
        y="79"
        fill="#3df5ff"
        fontFamily="JetBrains Mono Variable, monospace"
        fontSize="20"
        fontWeight="600"
      >
        ›_
      </text>
      <circle cx="110" cy="56" r="4" fill="#34d399" className="bd-led" />
      {["#3df5ff", "#8b5cf6", "#ffb020", "#f43f5e"].map((c, i) => (
        <circle key={c} cx={46 + i * 22} cy="124" r="6" fill={c} />
      ))}
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x="38"
          y={142 + i * 9}
          width="84"
          height="3.5"
          rx="1.75"
          fill="#000"
          opacity="0.1"
        />
      ))}
      <rect x="30" y="184" width="26" height="10" rx="4" fill="#d6ccb6" />
      <rect x="104" y="184" width="26" height="10" rx="4" fill="#d6ccb6" />
    </svg>
  );
}

type Phase = "float" | "drop" | "gone";

export default function BalloonDrop({ still }: { still: boolean }) {
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const [phase, setPhase] = useState<Phase>("float");
  const away = useRef(false);

  const land = () => {
    window.dispatchEvent(new Event(LANDED_EVENT));
    document.getElementById("prompt-bar")?.focus({ preventScroll: true });
  };

  const drop = async () => {
    if (phase !== "float") return;
    const bar = document.getElementById("prompt-bar");
    if (still) {
      bar?.scrollIntoView({ block: "center" });
      land();
      return;
    }
    setPhase("drop");
    away.current = false;
    void animate(
      ".bd-balloons",
      { y: -760, rotate: -10, opacity: 0 },
      { duration: 1.7, ease: [0.45, 0, 0.9, 0.6] },
    );
    await animate(
      ".bd-module",
      { y: -16, rotate: -6 },
      { duration: 0.2, ease: "easeOut" },
    );
    window.setTimeout(
      () => bar?.scrollIntoView({ behavior: "smooth", block: "center" }),
      220,
    );
    await animate(
      ".bd-module",
      { y: 1100, rotate: 32 },
      { duration: 1, ease: [0.55, 0, 1, 0.45] },
    );
    setPhase("gone");
    land();
  };

  // A new module rises in once the hero is back in full view: after it was scrolled
  // away, or a few seconds after landing if the hero never really left the screen.
  useEffect(() => {
    const el = scope.current?.closest("section");
    if (!el || phase !== "gone") return;
    let ratio = 1;
    let done = false;
    const rise = () => {
      if (done) return;
      done = true;
      seen.disconnect();
      window.clearTimeout(timer);
      setPhase("float");
      void animate(
        ".bd-balloons",
        { y: [520, 0], rotate: [4, 0], opacity: [1, 1] },
        { duration: 1.6, ease: [0.2, 0.8, 0.2, 1] },
      );
      void animate(
        ".bd-module",
        { y: [560, 0], rotate: [8, 0] },
        { duration: 1.6, ease: [0.2, 0.8, 0.2, 1] },
      );
    };
    const seen = new IntersectionObserver(
      ([entry]) => {
        ratio = entry.intersectionRatio;
        if (ratio < 0.7) away.current = true;
        if (away.current && ratio >= 0.9) rise();
      },
      { threshold: [0, 0.3, 0.5, 0.7, 0.9, 1] },
    );
    seen.observe(el);
    const timer = window.setTimeout(() => {
      if (ratio >= 0.5) rise();
    }, 5000);
    return () => {
      seen.disconnect();
      window.clearTimeout(timer);
    };
  }, [phase, animate, scope]);

  return (
    <div
      ref={scope}
      className={`bd-rig ${still ? "bd-still" : ""}`}
      data-phase={phase}
    >
      <div className="bd-bob">
        <div className="bd-balloons">
          <Balloons />
        </div>
        <button
          type="button"
          className="bd-module"
          onClick={() => void drop()}
          aria-label="Drop the orchestrator into the prompt bar and describe a goal"
        >
          <Module />
          <span className="bd-hint" aria-hidden>
            Drop a goal ↓
          </span>
        </button>
      </div>
    </div>
  );
}
