// The Live screen's graphic-novel art: a brushed night sky, a billowing cloud with an ember rim
// that rises as you scroll, a cloaked figure walking with a lantern, speed lines and the
// radiating focus lines of a close-up. All drawn here as SVG; motion lives in comic.css.

/** Dark sky laid in with dry-brush streaks. */
export function InkSky() {
  const rows = Array.from({ length: 46 }, (_, i) => i);
  return (
    <svg
      viewBox="0 0 1200 600"
      preserveAspectRatio="none"
      className="cm-sky"
      aria-hidden
    >
      <rect width="1200" height="600" fill="#0e0c0b" />
      <g className="cm-brush" fill="none" strokeLinecap="round">
        {rows.map((i) => {
          const y = 8 + i * 13 + ((i * 37) % 9);
          const x0 = -80 + ((i * 53) % 260);
          const len = 420 + ((i * 97) % 760);
          const tone = 40 + ((i * 13) % 30);
          const bend = 6 + ((i * 7) % 14);
          return (
            <path
              key={i}
              d={`M${x0} ${y}q${len / 4} ${i % 2 ? -bend : bend} ${len / 2} 0t${len / 2} 0`}
              stroke={`rgb(${tone} ${tone - 4} ${tone - 8})`}
              strokeWidth={1.5 + ((i * 5) % 11)}
              strokeOpacity={0.14 + ((i * 3) % 7) * 0.05}
            />
          );
        })}
      </g>
    </svg>
  );
}

/** A heaped cloud of smoke, lit from below by an ember-orange rim. */
export function Plume() {
  const top =
    "M0 260C40 250 60 228 96 236C120 196 168 200 186 226C214 178 270 176 300 214C322 170 380 150 420 188C446 120 520 108 560 150C590 96 660 92 700 140C730 110 790 112 812 150C850 120 910 132 928 176C964 150 1020 160 1036 200C1070 186 1110 200 1130 228C1160 222 1186 236 1200 250";
  return (
    <svg viewBox="0 0 1200 420" preserveAspectRatio="none" aria-hidden>
      <defs>
        <filter id="cm-glow" x="-10%" y="-40%" width="120%" height="180%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
      </defs>
      <path
        d={top}
        fill="none"
        stroke="#ff6a1f"
        strokeWidth="16"
        filter="url(#cm-glow)"
        opacity="0.9"
      />
      <path d={`${top}V420H0Z`} fill="#fbfaf7" />
      <path d={top} fill="none" stroke="#e2581c" strokeWidth="3" />
      {/* Inked billow lines inside the cloud. */}
      <g stroke="#c9c4bb" strokeWidth="2" fill="none" strokeLinecap="round">
        <path d="M150 262Q190 240 230 262M380 236Q430 204 480 232M640 196Q690 170 740 200M880 222Q920 200 960 226M1040 246Q1080 232 1110 250" />
        <path d="M260 300Q300 284 336 302M560 270Q600 252 640 272M790 290Q840 270 880 292" />
      </g>
    </svg>
  );
}

/** Thin horizontal strokes streaming past: the figure is on the move. */
export function SpeedLines({ count = 26 }: { count?: number }) {
  return (
    <svg
      viewBox="0 0 1200 600"
      preserveAspectRatio="none"
      className="cm-speed"
      aria-hidden
    >
      <g className="cm-speed-run" stroke="#1a1714" strokeLinecap="round">
        {Array.from({ length: count }, (_, i) => {
          const y = 30 + ((i * 211) % 540);
          const x = (i * 337) % 1200;
          const len = 40 + ((i * 53) % 120);
          return (
            <g key={i}>
              <path
                d={`M${x} ${y}h${len}`}
                strokeWidth={0.8 + (i % 3) * 0.6}
                strokeOpacity={0.35 + (i % 4) * 0.12}
              />
              <path
                d={`M${x + 1200} ${y}h${len}`}
                strokeWidth={0.8 + (i % 3) * 0.6}
                strokeOpacity={0.35 + (i % 4) * 0.12}
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
}

/** Radiating ink strokes around a close-up. */
export function FocusLines({ count = 34 }: { count?: number }) {
  return (
    <svg
      viewBox="-100 -100 200 200"
      preserveAspectRatio="none"
      className="cm-focus"
      aria-hidden
    >
      <g stroke="#1a1714" strokeLinecap="round">
        {Array.from({ length: count }, (_, i) => {
          const a = (i / count) * Math.PI * 2 + ((i * 7) % 5) * 0.02;
          const r0 = 62 + ((i * 13) % 9);
          const r1 = r0 + 10 + ((i * 29) % 18);
          return (
            <path
              key={i}
              d={`M${Math.cos(a) * r0} ${Math.sin(a) * r0}L${Math.cos(a) * r1} ${Math.sin(a) * r1}`}
              strokeWidth={0.5 + (i % 3) * 0.35}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </g>
    </svg>
  );
}

/** A cloaked walker in an ember robe, lantern held out ahead. */
export function Walker() {
  const ink = "#15110e";
  return (
    <svg viewBox="0 0 220 380" className="cm-walker" aria-hidden>
      <defs>
        <radialGradient id="cm-lamp" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffd27a" stopOpacity="0.95" />
          <stop offset="0.4" stopColor="#ff8a2a" stopOpacity="0.45" />
          <stop offset="1" stopColor="#ff8a2a" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="cm-robe" x1="0" x2="1">
          <stop offset="0" stopColor="#8a2f0e" />
          <stop offset="0.45" stopColor="#c9521a" />
          <stop offset="1" stopColor="#e2702a" />
        </linearGradient>
      </defs>
      <ellipse cx="104" cy="368" rx="84" ry="7" fill="#1a1714" opacity="0.16" />
      <g className="cm-step">
        {/* Robe, trailing behind on the ground. */}
        <path
          className="cm-hem"
          d="M84 104Q62 160 58 236Q52 312 14 366L170 366Q160 300 150 226Q142 150 124 104Z"
          fill="url(#cm-robe)"
          stroke={ink}
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
        {/* Folds and hatching. */}
        <g stroke={ink} strokeWidth="1.6" fill="none" strokeLinecap="round">
          <path d="M92 130Q84 230 60 340M110 140Q112 240 98 350M132 170Q140 260 150 350" />
          <path
            d="M66 250l14 -6M64 266l16 -7M62 282l18 -8M58 298l20 -9M54 314l22 -10"
            strokeWidth="1"
            opacity="0.7"
          />
        </g>
        {/* Head under the hood, facing right. */}
        <path
          d="M84 48Q100 22 126 34Q142 46 140 72Q138 96 124 108L86 108Q72 80 84 48Z"
          fill="#a6401a"
          stroke={ink}
          strokeWidth="2.5"
        />
        <path
          d="M118 52Q132 54 134 66L140 74L134 78Q134 90 124 94L114 92Q108 72 118 52Z"
          fill="#e7c6a2"
          stroke={ink}
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M124 64h5"
          stroke={ink}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        {/* Arm reaching forward, and the lantern swinging from the hand. */}
        <path
          d="M118 128Q144 150 160 184L148 194Q132 166 106 148Z"
          fill="#b2461a"
          stroke={ink}
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        <circle
          cx="157"
          cy="192"
          r="7"
          fill="#e7c6a2"
          stroke={ink}
          strokeWidth="2"
        />
        <g className="cm-lantern">
          <circle
            cx="158"
            cy="238"
            r="44"
            fill="url(#cm-lamp)"
            className="cm-flame"
          />
          <path d="M158 198V214" stroke={ink} strokeWidth="2" />
          <path d="M147 214h22l-3 6h-16z" fill={ink} />
          <rect
            x="148"
            y="220"
            width="20"
            height="30"
            rx="2"
            fill="#ffb347"
            stroke={ink}
            strokeWidth="2.2"
          />
          <path d="M158 222v26M150 235h16" stroke={ink} strokeWidth="1.4" />
          <path d="M146 250h24l-3 6h-18z" fill={ink} />
        </g>
      </g>
    </svg>
  );
}

/** A round ink stamp for the masthead. */
export function Stamp() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden>
      <circle
        cx="20"
        cy="20"
        r="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <circle
        cx="20"
        cy="20"
        r="13.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.8"
      />
      <path
        d="M20 9v6M20 25v6M9 20h6M25 20h6"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <circle cx="20" cy="20" r="3.2" fill="#ff6a1f" />
    </svg>
  );
}
