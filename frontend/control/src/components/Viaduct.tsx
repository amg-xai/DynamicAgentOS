// The Missions hero art, drawn like an old engraving in dark green ink on pale paper:
// a stone viaduct across the bottom of the stage and a coach with a team of galloping
// horses crossing it, over and over. Everything is SVG; motion is CSS and stops in
// still mode.
const INK = "#1f3427";
const PAPER = "#e9ede2";
export const BRIDGE_HEIGHT = 250;

export function Compass({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      <circle
        cx="20"
        cy="20"
        r="17"
        fill="none"
        stroke={INK}
        strokeWidth="1.4"
      />
      <circle
        cx="20"
        cy="20"
        r="13.5"
        fill="none"
        stroke={INK}
        strokeWidth="0.6"
      />
      {Array.from({ length: 16 }, (_, i) => {
        const a = (i / 16) * Math.PI * 2;
        const r1 = i % 4 === 0 ? 13.5 : 15;
        return (
          <line
            key={i}
            x1={20 + Math.cos(a) * r1}
            y1={20 + Math.sin(a) * r1}
            x2={20 + Math.cos(a) * 17}
            y2={20 + Math.sin(a) * 17}
            stroke={INK}
            strokeWidth="0.7"
          />
        );
      })}
      <path d="M20 4 23 17 36 20 23 23 20 36 17 23 4 20 17 17Z" fill={INK} />
      <path
        d="M20 4 23 17 20 20ZM36 20 23 23 20 20ZM20 36 17 23 20 20ZM4 20 17 17 20 20Z"
        fill={PAPER}
        opacity="0.55"
      />
      <circle cx="20" cy="20" r="1.6" fill={PAPER} />
    </svg>
  );
}

export function Bridge() {
  const h = BRIDGE_HEIGHT;
  return (
    <svg className="wf-bridge" height={h} aria-hidden>
      <defs>
        <pattern
          id="wf-brick"
          width="26"
          height="12"
          patternUnits="userSpaceOnUse"
        >
          <rect width="26" height="12" fill={PAPER} />
          <path
            d="M0 .5H26M0 6.5H26M.5 0V6M13.5 6V12"
            stroke={INK}
            strokeWidth="0.9"
            opacity="0.6"
          />
        </pattern>
        <pattern
          id="wf-hatch"
          width="3.2"
          height="10"
          patternUnits="userSpaceOnUse"
        >
          <rect width="3.2" height="10" fill={PAPER} />
          <path d="M1 0V10" stroke={INK} strokeWidth="1.5" />
        </pattern>
        <pattern
          id="wf-post"
          width="72"
          height="40"
          patternUnits="userSpaceOnUse"
        >
          <rect x="0" y="0" width="10" height="34" fill={INK} />
          <rect
            x="1.5"
            y="3"
            width="2"
            height="26"
            fill={PAPER}
            opacity="0.35"
          />
        </pattern>
        <pattern
          id="wf-bay"
          x="-20"
          width="156"
          height={h}
          patternUnits="userSpaceOnUse"
        >
          <rect width="156" height={h} fill="url(#wf-brick)" />
          {/* Shadowed pier faces give the arcade its depth. */}
          <rect
            x="0"
            y="54"
            width="14"
            height={h}
            fill="url(#wf-hatch)"
            opacity="0.5"
          />
          <path d={`M20 ${h}V126A58 58 0 0 1 136 126V${h}Z`} fill={PAPER} />
          <path
            d={`M20 ${h}V126A58 58 0 0 1 64 70C48 96 44 130 44 ${h}Z`}
            fill="url(#wf-hatch)"
            opacity="0.7"
          />
          <path
            d="M12 126A66 66 0 0 1 144 126"
            fill="none"
            stroke={INK}
            strokeWidth="13"
            strokeDasharray="3.4 2.6"
          />
          <path
            d="M8 126A70 70 0 0 1 148 126"
            fill="none"
            stroke={INK}
            strokeWidth="1.4"
          />
        </pattern>
      </defs>
      {/* Parapet: posts, rails and a cornice. */}
      <rect x="0" y="0" width="100%" height="34" fill="url(#wf-post)" />
      <rect x="0" y="4" width="100%" height="5" fill={INK} />
      <rect x="0" y="22" width="100%" height="3" fill={INK} />
      <rect x="0" y="32" width="100%" height="24" fill="url(#wf-brick)" />
      <rect x="0" y="32" width="100%" height="4" fill={INK} />
      <rect x="0" y="52" width="100%" height="4" fill={INK} />
      <rect x="0" y="56" width="100%" height={h - 56} fill="url(#wf-bay)" />
    </svg>
  );
}

function Horse({
  x,
  y,
  far = false,
  phase = 0,
}: {
  x: number;
  y: number;
  far?: boolean;
  phase?: number;
}) {
  const legs = [
    { hip: [40, 48], d: "M40 48 37 63 42 77", delay: 0 },
    { hip: [44, 48], d: "M44 48 47 63 43 77", delay: 0.18 },
    { hip: [74, 46], d: "M74 46 77 61 72 76", delay: 0.09 },
    { hip: [70, 46], d: "M70 46 66 61 70 76", delay: 0.27 },
  ];
  return (
    <g transform={`translate(${x} ${y})`} opacity={far ? 0.82 : 1}>
      <g className="wf-gallop" style={{ animationDelay: `${-phase}s` }}>
        {legs.map((l, i) => (
          <path
            key={i}
            d={l.d}
            className="wf-leg"
            style={{
              transformOrigin: `${l.hip[0]}px ${l.hip[1]}px`,
              animationDelay: `${-(phase + l.delay)}s`,
            }}
            fill="none"
            stroke={INK}
            strokeWidth="4.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
        <path d="M31 36C22 31 13 36 6 48 15 42 22 43 30 43Z" fill={INK} />
        <path
          d="M30 34C34 26 60 23 74 28 81 31 83 39 80 46 76 53 60 55 44 53 33 52 27 45 30 34Z"
          fill={INK}
        />
        <path
          d="M72 31C76 22 80 14 86 10 90 7 94 8 97 11L106 20C108 23 106 26 103 25L96 23C92 26 88 32 82 41Z"
          fill={INK}
        />
        <path d="M88 9 90 2 93 9Z" fill={INK} />
        <path
          d="M73 27C77 19 81 12 87 8M70 30C73 24 76 20 80 16"
          stroke={INK}
          strokeWidth="2.4"
          fill="none"
          strokeLinecap="round"
        />
        <path
          d="M38 33C50 29 62 29 72 32M36 40C48 37 62 37 74 40M86 14C90 12 94 13 96 15"
          stroke={PAPER}
          strokeWidth="0.9"
          opacity="0.45"
          fill="none"
        />
        <circle cx="96" cy="15" r="1.2" fill={PAPER} />
      </g>
    </g>
  );
}

function Wheel({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <g className="wf-wheel" style={{ transformOrigin: `${cx}px ${cy}px` }}>
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="none"
        stroke={INK}
        strokeWidth="3.2"
      />
      {Array.from({ length: 10 }, (_, i) => {
        const a = (i / 10) * Math.PI * 2;
        return (
          <line
            key={i}
            x1={cx}
            y1={cy}
            x2={cx + Math.cos(a) * r}
            y2={cy + Math.sin(a) * r}
            stroke={INK}
            strokeWidth="1.3"
          />
        );
      })}
      <circle cx={cx} cy={cy} r={r * 0.22} fill={INK} />
    </g>
  );
}

/** A coach and four, facing right, ready to ride across the bridge. */
export function Coach() {
  return (
    <svg viewBox="0 0 400 112" className="wf-coach-svg" aria-hidden>
      {/* Reins and shaft. */}
      <path
        d="M120 36C170 30 230 34 290 26M120 38C180 36 250 40 380 30"
        stroke={INK}
        strokeWidth="0.9"
        fill="none"
      />
      <path d="M116 70H250" stroke={INK} strokeWidth="2.4" />
      {/* Far pair, then near pair, of horses. */}
      <Horse x={262} y={26} far phase={0.12} />
      <Horse x={146} y={26} far phase={0.3} />
      <Horse x={272} y={32} phase={0.05} />
      <Horse x={156} y={32} phase={0.22} />
      {/* The coach. */}
      <g>
        <path d="M14 26Q16 18 26 18H92Q104 18 106 28L112 70H8Z" fill={INK} />
        <rect x="22" y="8" width="62" height="11" rx="2" fill={INK} />
        <path
          d="M30 8V19M52 8V19M72 8V19"
          stroke={PAPER}
          strokeWidth="0.8"
          opacity="0.5"
        />
        <rect
          x="24"
          y="28"
          width="22"
          height="18"
          rx="2"
          fill={PAPER}
          opacity="0.9"
        />
        <rect
          x="58"
          y="28"
          width="22"
          height="18"
          rx="2"
          fill={PAPER}
          opacity="0.9"
        />
        <path d="M24 37H46M58 37H80" stroke={INK} strokeWidth="1" />
        <path
          d="M14 54H108M18 60H106"
          stroke={PAPER}
          strokeWidth="0.8"
          opacity="0.45"
        />
        <path d="M104 38H128V46H110Z" fill={INK} />
        <circle cx="122" cy="18" r="5" fill={INK} />
        <rect x="117" y="5" width="10" height="9" fill={INK} />
        <rect x="114" y="13" width="16" height="2" fill={INK} />
        <path d="M118 22 114 40H128L126 22Z" fill={INK} />
        <circle cx="110" cy="30" r="3" fill={INK} />
        <path d="M110 27V24" stroke={INK} strokeWidth="1.4" />
      </g>
      <Wheel cx={32} cy={84} r={20} />
      <Wheel cx={96} cy={88} r={16} />
    </svg>
  );
}
