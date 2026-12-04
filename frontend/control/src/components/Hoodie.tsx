// The Integrations hero figure and stickers. A soft, rubbery black figure in a hoodie,
// both hands clamped to its head (the feeling of wiring up one more API), with a red
// rim light from the stage; and a handful of die-cut stickers that can be dragged
// around. All drawn here as SVG.

export function Hoodie() {
  const hand = (
    <g>
      <ellipse cx="0" cy="0" rx="40" ry="47" fill="url(#hd-hand)" />
      {[-27, -9, 9, 27].map((x, i) => (
        <rect
          key={x}
          x={x - 8.5}
          y={-100 + Math.abs(x) * 0.55}
          width="17"
          height={78 - i * 3}
          rx="8.5"
          fill="url(#hd-hand)"
        />
      ))}
      <rect
        x="-60"
        y="-34"
        width="17"
        height="56"
        rx="8.5"
        fill="url(#hd-hand)"
        transform="rotate(-38 -52 -6)"
      />
      {[-27, -9, 9, 27].map((x) => (
        <path
          key={`k${x}`}
          d={`M${x - 5} ${-44 + Math.abs(x) * 0.5}h10`}
          stroke="#000"
          strokeOpacity="0.35"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      ))}
    </g>
  );
  return (
    <svg viewBox="0 0 400 560" className="px-fig-svg" aria-hidden>
      <defs>
        <radialGradient id="hd-cloth" cx="0.36" cy="0.28" r="0.85">
          <stop offset="0" stopColor="#56565e" />
          <stop offset="0.38" stopColor="#24242a" />
          <stop offset="1" stopColor="#060607" />
        </radialGradient>
        <radialGradient id="hd-body" cx="0.32" cy="0.12" r="1">
          <stop offset="0" stopColor="#3c3c43" />
          <stop offset="0.45" stopColor="#17171b" />
          <stop offset="1" stopColor="#050506" />
        </radialGradient>
        <radialGradient id="hd-hand" cx="0.3" cy="0.25" r="0.9">
          <stop offset="0" stopColor="#5d5d66" />
          <stop offset="0.5" stopColor="#25252b" />
          <stop offset="1" stopColor="#09090b" />
        </radialGradient>
        <linearGradient id="hd-arm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#36363d" />
          <stop offset="1" stopColor="#0b0b0d" />
        </linearGradient>
        <filter id="hd-soft" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
      <g className="px-breathe">
        {/* Neck and shoulders first, so no stage colour shows between hood and body. */}
        <path d="M138 250H262L276 400H124Z" fill="#0b0b0d" />
        <path
          d="M34 560C38 462 64 398 126 372Q200 350 274 372C336 398 362 462 366 560Z"
          fill="url(#hd-body)"
        />
        <path
          d="M120 528Q200 508 280 528"
          stroke="#fff"
          strokeOpacity="0.06"
          strokeWidth="3"
          fill="none"
        />
        <path
          d="M182 336V420M218 336V420"
          stroke="#c9c9cf"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <rect x="178" y="418" width="8" height="16" rx="3" fill="#d9d9de" />
        <rect x="214" y="418" width="8" height="16" rx="3" fill="#d9d9de" />
        {/* Elbows out, forearms rising to the hands on the hood. */}
        <path
          d="M120 408Q66 366 62 300Q66 244 146 214"
          stroke="url(#hd-arm)"
          strokeWidth="54"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M280 408Q334 366 338 300Q334 244 254 214"
          stroke="url(#hd-arm)"
          strokeWidth="54"
          strokeLinecap="round"
          fill="none"
        />
        <g className="px-head">
          <path
            d="M124 288Q200 330 276 288L282 330Q200 366 118 330Z"
            fill="#070708"
          />
          <ellipse cx="200" cy="192" rx="92" ry="108" fill="url(#hd-cloth)" />
          <path
            d="M200 86Q207 192 200 298"
            stroke="#fff"
            strokeOpacity="0.05"
            strokeWidth="2"
            fill="none"
          />
          <ellipse
            cx="142"
            cy="168"
            rx="30"
            ry="46"
            fill="#000"
            opacity="0.45"
            filter="url(#hd-soft)"
          />
          <ellipse
            cx="258"
            cy="168"
            rx="30"
            ry="46"
            fill="#000"
            opacity="0.45"
            filter="url(#hd-soft)"
          />
          <g transform="translate(146 156) rotate(32) scale(0.82)">{hand}</g>
          <g transform="translate(254 156) rotate(-32) scale(-0.82 0.82)">
            {hand}
          </g>
        </g>
        {/* Red light from the stage along the right-hand edges. */}
        <g filter="url(#hd-soft)" opacity="0.55">
          <path
            d="M290 150Q302 210 284 288"
            stroke="#ff3b2a"
            strokeWidth="7"
            fill="none"
          />
          <path
            d="M352 470Q346 420 300 398"
            stroke="#ff3b2a"
            strokeWidth="8"
            fill="none"
          />
          <path
            d="M350 300Q352 360 320 410"
            stroke="#ff3b2a"
            strokeWidth="7"
            fill="none"
          />
        </g>
      </g>
    </svg>
  );
}

const WHITE_EDGE = {
  stroke: "#fff",
  strokeWidth: 6,
  strokeLinejoin: "round" as const,
};

/** A small pixel robot on a die-cut sticker. */
export function RobotSticker() {
  return (
    <svg viewBox="0 0 90 110" aria-hidden>
      <rect
        x="6"
        y="6"
        width="78"
        height="98"
        rx="26"
        fill="#f4f1ea"
        {...WHITE_EDGE}
      />
      <rect
        x="6"
        y="6"
        width="78"
        height="98"
        rx="26"
        fill="none"
        stroke="#1d1d1d"
        strokeWidth="1"
      />
      <g shapeRendering="crispEdges" fill="#1d1d1d">
        <rect x="41" y="18" width="8" height="8" />
        <rect x="25" y="26" width="40" height="30" />
        <rect x="21" y="60" width="48" height="30" />
        <rect x="13" y="62" width="8" height="20" />
        <rect x="69" y="62" width="8" height="20" />
      </g>
      <g shapeRendering="crispEdges">
        <rect
          x="31"
          y="34"
          width="8"
          height="8"
          fill="#a6f04a"
          className="px-blink"
        />
        <rect
          x="51"
          y="34"
          width="8"
          height="8"
          fill="#a6f04a"
          className="px-blink"
        />
        <rect x="35" y="46" width="20" height="4" fill="#ff2a2a" />
        <rect x="29" y="68" width="32" height="6" fill="#2440ff" />
      </g>
      <ellipse
        cx="45"
        cy="55"
        rx="40"
        ry="50"
        fill="none"
        stroke="#1d1d1d"
        strokeWidth="0.8"
        strokeDasharray="2 3"
      />
    </svg>
  );
}

export function FlowerSticker() {
  return (
    <svg viewBox="0 0 60 60" aria-hidden>
      <circle cx="30" cy="30" r="27" fill="#fff" />
      {[0, 72, 144, 216, 288].map((a) => (
        <ellipse
          key={a}
          cx="30"
          cy="15"
          rx="8"
          ry="12"
          fill="#b77bff"
          stroke="#1d1d1d"
          strokeWidth="1.5"
          transform={`rotate(${a} 30 30)`}
        />
      ))}
      <circle
        cx="30"
        cy="30"
        r="8"
        fill="#ffd21f"
        stroke="#1d1d1d"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function BadgeSticker() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden>
      <defs>
        <path id="px-ring" d="M32 32m-21 0a21 21 0 1 1 42 0a21 21 0 1 1-42 0" />
      </defs>
      <circle cx="32" cy="32" r="30" fill="#fff" />
      <circle
        cx="32"
        cy="32"
        r="27"
        fill="#14205e"
        stroke="#1d1d1d"
        strokeWidth="1.5"
      />
      <text
        fontSize="6.5"
        fontFamily="JetBrains Mono Variable, monospace"
        fill="#cfd8ff"
        letterSpacing="1.2"
      >
        <textPath href="#px-ring">LOCAL · FIRST · LOCAL · FIRST ·</textPath>
      </text>
      <path
        d="M27 24v7M37 24v7M24 31h16v4a8 8 0 0 1-16 0zM32 43v6"
        stroke="#a6f04a"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function OvalSticker({ text }: { text: string }) {
  return (
    <svg viewBox="0 0 150 60" aria-hidden>
      <ellipse
        cx="75"
        cy="30"
        rx="72"
        ry="27"
        fill="#ffd21f"
        stroke="#1d1d1d"
        strokeWidth="3"
      />
      <ellipse
        cx="75"
        cy="30"
        rx="65"
        ry="21"
        fill="none"
        stroke="#1d1d1d"
        strokeWidth="1"
      />
      <text
        x="75"
        y="35"
        textAnchor="middle"
        fontSize="15"
        fontWeight="900"
        fontStyle="italic"
        fontFamily="Space Grotesk Variable, sans-serif"
        fill="#1d1d1d"
      >
        {text}
      </text>
    </svg>
  );
}
