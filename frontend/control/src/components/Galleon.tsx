// The Deck hero art: a flat, cel-shaded galleon under full sail, a line-drawn sea that rolls
// past in bands, and a drifting cloud. All SVG drawn here; the motion lives in saltwake.css.
import type { CSSProperties } from "react";

const SAIL = "url(#gl-sail)";
const NAVY = "url(#gl-navy)";

/** A square sail hanging from its yard, bellied out at the foot. */
function Sail({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  const l = x - w / 2;
  const r = x + w / 2;
  return (
    <g className="gl-sail">
      <path
        d={`M${l} ${y}Q${x} ${y - 6} ${r} ${y}L${r + 7} ${y + h}Q${x} ${y + h + 20} ${l - 7} ${y + h}Z`}
        fill={SAIL}
      />
      <path
        d={`M${l + 8} ${y + h * 0.35}Q${x} ${y + h * 0.5} ${r - 8} ${y + h * 0.35}`}
        stroke="#b99c62"
        strokeOpacity="0.45"
        strokeWidth="2"
        fill="none"
      />
      <rect
        x={l - 10}
        y={y - 7}
        width={w + 20}
        height="7"
        rx="3.5"
        fill="#7a4524"
      />
    </g>
  );
}

function Flag({
  x,
  y,
  star = "#f1e4c4",
}: {
  x: number;
  y: number;
  star?: string;
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path d="M0 0v34" stroke="#3b2213" strokeWidth="3" />
      <g className="gl-flag">
        <path d="M1 1h34l-4 11 4 11H1Z" fill="#1a1a1e" />
        {/* A small compass star: AgentOS's colours, not anyone's crest. */}
        <path
          d="M17 5l2 5.8 5 1.2-5 1.2-2 5.8-2-5.8-5-1.2 5-1.2Z"
          fill={star}
        />
      </g>
    </g>
  );
}

/** `star` tints the main flag's star with the mission engine's state. */
export function Galleon({ star }: { star?: string }) {
  const ports = [150, 195, 240, 285, 330, 375, 420];
  return (
    <svg viewBox="0 0 620 470" className="gl-ship" aria-hidden>
      <defs>
        <linearGradient id="gl-sail" x1="0" x2="1">
          <stop offset="0" stopColor="#f3e6c4" />
          <stop offset="0.56" stopColor="#efdfb8" />
          <stop offset="0.56" stopColor="#dcc391" />
          <stop offset="1" stopColor="#d3b780" />
        </linearGradient>
        <linearGradient id="gl-navy" x1="0" x2="1">
          <stop offset="0" stopColor="#2c4675" />
          <stop offset="0.5" stopColor="#2c4675" />
          <stop offset="0.5" stopColor="#1b2d50" />
          <stop offset="1" stopColor="#1b2d50" />
        </linearGradient>
        <linearGradient id="gl-hull" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8a4b27" />
          <stop offset="0.55" stopColor="#6c381c" />
          <stop offset="0.55" stopColor="#552a14" />
          <stop offset="1" stopColor="#3e1d0d" />
        </linearGradient>
      </defs>

      {/* Rigging behind the sails. */}
      <g stroke="#5a3a22" strokeOpacity="0.55" strokeWidth="1.3" fill="none">
        <path d="M300 34L92 300M300 34L520 310M402 70L585 255M202 90L70 300M402 70L300 34M202 90L300 34" />
      </g>

      {/* Masts. */}
      <g stroke="#5e321a" strokeWidth="8" strokeLinecap="round">
        <path d="M202 92V330M300 30V330M402 66V330" />
      </g>

      {/* Spanker (navy, aft) and the jibs out to the bowsprit. */}
      <path d="M198 230L198 318L112 318Q140 270 198 230Z" fill={NAVY} />
      <path
        className="gl-sail"
        d="M408 104Q470 190 566 262L420 278Q430 190 408 104Z"
        fill={NAVY}
      />
      <path
        className="gl-sail"
        d="M410 168Q450 230 512 282L428 290Q432 230 410 168Z"
        fill={SAIL}
      />

      <Sail x={202} y={122} w={84} h={48} />
      <Sail x={202} y={182} w={118} h={56} />
      <Sail x={300} y={72} w={106} h={54} />
      <Sail x={300} y={138} w={148} h={66} />
      <Sail x={300} y={218} w={178} h={74} />
      <Sail x={402} y={104} w={92} h={48} />
      <Sail x={402} y={164} w={128} h={60} />
      <Sail x={402} y={238} w={150} h={58} />

      {/* Crow's nest and flags. */}
      <path d="M286 56h28l-4 12h-20Z" fill="#a0561f" />
      <path d="M284 54h32" stroke="#d98a2b" strokeWidth="3" />
      <Flag x={299} y={-4} star={star} />
      <Flag x={401} y={36} />

      {/* Bowsprit. */}
      <path
        d="M462 330L600 262"
        stroke="#7a4524"
        strokeWidth="8"
        strokeLinecap="round"
      />

      {/* Hull: stern castle on the left, the bow rising on the right. */}
      <path
        d="M58 300H150L158 330H452Q492 326 522 304L494 392Q440 440 300 444Q160 444 104 414Q72 384 58 300Z"
        fill="url(#gl-hull)"
      />
      <path d="M58 300H150V318H62Z" fill="#9b5a2e" />
      <g fill="#f1d58a">
        <rect x="74" y="322" width="12" height="14" rx="2" />
        <rect x="94" y="322" width="12" height="14" rx="2" />
        <rect x="114" y="322" width="12" height="14" rx="2" />
      </g>
      <path
        d="M70 356Q300 382 506 338"
        stroke="#e9cf96"
        strokeWidth="6"
        fill="none"
      />
      <path
        d="M98 404Q300 424 482 384"
        stroke="#2b140a"
        strokeOpacity="0.5"
        strokeWidth="3"
        fill="none"
      />
      {ports.map((x) => (
        <g key={x}>
          <circle cx={x} cy={381 - (x - 280) * 0.03} r="8" fill="#e9cf96" />
          <circle cx={x} cy={381 - (x - 280) * 0.03} r="5.2" fill="#24110a" />
        </g>
      ))}
      {/* Deck rail. */}
      <path d="M158 330H452" stroke="#e9cf96" strokeWidth="3" />
      <g stroke="#e9cf96" strokeWidth="2">
        {Array.from({ length: 15 }, (_, i) => 172 + i * 19).map((x) => (
          <path key={x} d={`M${x} 318V330`} />
        ))}
      </g>
      <path d="M158 318H452" stroke="#7a4524" strokeWidth="3" />

      {/* Anchor at the bow. */}
      <g
        transform="translate(498 360) rotate(-18)"
        stroke="#c9cdd2"
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
      >
        <circle cx="0" cy="-16" r="4" />
        <path d="M0 -12V14M-9 -4H9M-13 6Q-12 18 0 18Q12 18 13 6" />
      </g>
    </svg>
  );
}

/** One band of sea: an ink line over a parchment fill, two wavelengths wide so it loops. */
function band(y: number, amp: number, wl: number) {
  let d = `M-${wl} ${y}`;
  for (let x = -wl; x < 1200 + wl * 2; x += wl)
    d += `q${wl / 4} ${-amp} ${wl / 2} 0t${wl / 2} 0`;
  return d;
}

export function Sea({
  layers,
  className = "",
}: {
  layers: { y: number; amp: number; wl: number; fill: string; speed: number }[];
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 1200 200"
      preserveAspectRatio="none"
      className={className}
      aria-hidden
    >
      {layers.map((l, i) => {
        const top = band(l.y, l.amp, l.wl);
        return (
          <g
            key={i}
            className="gl-wave"
            style={
              {
                "--wl": `${-l.wl}px`,
                animationDuration: `${l.speed}s`,
              } as CSSProperties
            }
          >
            <path d={`${top}V220H-${l.wl}Z`} fill={l.fill} />
            <path
              d={top}
              fill="none"
              stroke="#241c12"
              strokeWidth="1.6"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        );
      })}
    </svg>
  );
}

export function Cloud() {
  return (
    <svg viewBox="0 0 160 60" className="gl-cloud" aria-hidden>
      <path
        d="M10 52Q4 38 22 36Q22 18 44 22Q54 4 78 14Q98 6 108 26Q132 22 134 40Q154 42 150 52Z"
        fill="#cdc4b0"
      />
      <path
        d="M22 52Q60 46 150 52"
        stroke="#b8ae98"
        strokeWidth="3"
        fill="none"
      />
    </svg>
  );
}
