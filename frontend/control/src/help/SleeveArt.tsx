// Abstract record-sleeve covers for the FAQ crate. Each question gets a fixed motif and
// palette from its position, so the shelf looks the same on every visit.
import type { ReactNode } from "react";

const C = {
  cobalt: "#2440c4",
  cream: "#f1ead9",
  ink: "#15192a",
  lime: "#dfff70",
  clay: "#d4572f",
  violet: "#9f89ef",
  sky: "#9cc3e6",
};

// [background, shape, accent]
const PALETTES: [string, string, string][] = [
  [C.cobalt, C.cream, C.lime],
  [C.cream, C.ink, C.clay],
  [C.ink, C.clay, C.cream],
  [C.cream, C.cobalt, C.lime],
  [C.clay, C.cream, C.ink],
  [C.violet, C.ink, C.lime],
  [C.sky, C.cream, C.cobalt],
];

type Motif = (fg: string, accent: string) => ReactNode;

const MOTIFS: Motif[] = [
  // linked nodes
  (fg, accent) => (
    <>
      <path
        d="M50 46 24 82M50 46 76 82M24 82H76"
        stroke={fg}
        strokeWidth="2.5"
        fill="none"
      />
      <circle cx="50" cy="46" r="17" fill={fg} />
      <circle cx="50" cy="46" r="6" fill={accent} />
      <circle cx="24" cy="82" r="9" fill={fg} />
      <circle cx="76" cy="82" r="9" fill={fg} />
    </>
  ),
  // split disc
  (fg, accent) => (
    <>
      <path d="M50 20a32 32 0 0 0 0 64z" fill={fg} />
      <path d="M50 20a32 32 0 0 1 0 64z" fill={accent} />
      <path d="M14 96h72M14 102h48" stroke={fg} strokeWidth="2" />
    </>
  ),
  // sun over waves
  (fg, accent) => (
    <>
      <circle cx="50" cy="38" r="18" fill={fg} />
      <path
        d="M0 70q25-12 50 0t50 0M0 80q25-12 50 0t50 0M0 90q25-12 50 0t50 0M0 100q25-12 50 0t50 0"
        stroke={accent}
        strokeWidth="2"
        fill="none"
      />
    </>
  ),
  // nested arches
  (fg) => (
    <path
      d="M14 112V58a36 36 0 0 1 72 0v54M27 112V58a23 23 0 0 1 46 0v54M40 112V58a10 10 0 0 1 20 0v54"
      stroke={fg}
      strokeWidth="7"
      fill="none"
    />
  ),
  // progress ring
  (fg, accent) => (
    <>
      <circle cx="50" cy="52" r="26" stroke={fg} strokeWidth="7" fill="none" />
      <circle
        cx="50"
        cy="52"
        r="26"
        stroke={accent}
        strokeWidth="7"
        fill="none"
        strokeDasharray="118 164"
        transform="rotate(-90 50 52)"
      />
      <circle cx="50" cy="52" r="9" fill={fg} />
    </>
  ),
  // nested squares
  (fg, accent) => (
    <>
      <rect
        x="16"
        y="20"
        width="68"
        height="68"
        rx="6"
        stroke={fg}
        strokeWidth="3"
        fill="none"
      />
      <rect
        x="28"
        y="32"
        width="44"
        height="44"
        rx="4"
        stroke={fg}
        strokeWidth="3"
        fill="none"
      />
      <rect x="40" y="44" width="20" height="20" rx="2" fill={accent} />
    </>
  ),
  // diagonal bands
  (fg, accent) => (
    <>
      <path
        d="M-10 40 60-30M-10 70 90-30M-10 100 110-10M10 120 110 20"
        stroke={fg}
        strokeWidth="9"
      />
      <circle cx="72" cy="80" r="14" fill={accent} />
    </>
  ),
  // eclipse
  (fg, accent) => (
    <>
      <circle cx="46" cy="54" r="30" fill={fg} />
      <circle cx="60" cy="46" r="22" fill={accent} />
    </>
  ),
  // dot grid
  (fg, accent) => (
    <>
      {[0, 1, 2, 3].flatMap((row) =>
        [0, 1, 2, 3].map((col) => (
          <circle
            key={`${row}-${col}`}
            cx={20 + col * 20}
            cy={24 + row * 20}
            r={row === 1 && col === 2 ? 7 : 4.5}
            fill={row === 1 && col === 2 ? accent : fg}
          />
        )),
      )}
    </>
  ),
];

export function SleeveArt({ index }: { index: number }) {
  const [bg, fg, accent] = PALETTES[(index * 5) % PALETTES.length];
  const motif = MOTIFS[index % MOTIFS.length];
  return (
    <svg viewBox="0 0 100 110" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <rect width="100" height="110" fill={bg} />
      {motif(fg, accent)}
    </svg>
  );
}
