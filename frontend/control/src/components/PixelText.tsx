// Chunky 5×7 pixel lettering drawn as SVG, with a darker under-edge on every pixel, that
// types itself out (with a caret) once it scrolls into view. The real text is kept for
// screen readers; still mode shows everything at once.
import { useEffect, useRef, useState } from "react";
import { useInView } from "motion/react";

const G: Record<string, string[]> = {
  A: [" ### ", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  B: ["#### ", "#   #", "#   #", "#### ", "#   #", "#   #", "#### "],
  C: [" ### ", "#   #", "#    ", "#    ", "#    ", "#   #", " ### "],
  D: ["#### ", "#   #", "#   #", "#   #", "#   #", "#   #", "#### "],
  E: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#####"],
  F: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#    "],
  G: [" ### ", "#   #", "#    ", "# ###", "#   #", "#   #", " ####"],
  H: ["#   #", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  I: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "#####"],
  J: ["  ###", "   # ", "   # ", "   # ", "   # ", "#  # ", " ##  "],
  K: ["#   #", "#  # ", "# #  ", "##   ", "# #  ", "#  # ", "#   #"],
  L: ["#    ", "#    ", "#    ", "#    ", "#    ", "#    ", "#####"],
  M: ["#   #", "## ##", "# # #", "# # #", "#   #", "#   #", "#   #"],
  N: ["#   #", "##  #", "# # #", "#  ##", "#   #", "#   #", "#   #"],
  O: [" ### ", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
  Q: [" ### ", "#   #", "#   #", "#   #", "# # #", "#  # ", " ## #"],
  R: ["#### ", "#   #", "#   #", "#### ", "# #  ", "#  # ", "#   #"],
  S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
  T: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "  #  "],
  U: ["#   #", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  V: ["#   #", "#   #", "#   #", "#   #", "#   #", " # # ", "  #  "],
  W: ["#   #", "#   #", "#   #", "# # #", "# # #", "## ##", "#   #"],
  X: ["#   #", "#   #", " # # ", "  #  ", " # # ", "#   #", "#   #"],
  Y: ["#   #", "#   #", " # # ", "  #  ", "  #  ", "  #  ", "  #  "],
  Z: ["#####", "    #", "   # ", "  #  ", " #   ", "#    ", "#####"],
  "0": [" ### ", "#   #", "#  ##", "# # #", "##  #", "#   #", " ### "],
  "1": ["  #  ", " ##  ", "  #  ", "  #  ", "  #  ", "  #  ", " ### "],
  "2": [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  "3": ["#####", "   # ", "  #  ", "   # ", "    #", "#   #", " ### "],
  "4": ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
  "5": ["#####", "#    ", "#### ", "    #", "    #", "#   #", " ### "],
  "6": ["  ## ", " #   ", "#    ", "#### ", "#   #", "#   #", " ### "],
  "7": ["#####", "    #", "   # ", "  #  ", " #   ", " #   ", " #   "],
  "8": [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
  "9": [" ### ", "#   #", "#   #", " ####", "    #", "   # ", " ##  "],
  "?": [" ### ", "#   #", "    #", "   # ", "  #  ", "     ", "  #  "],
  "!": ["  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "     ", "  #  "],
  ".": ["     ", "     ", "     ", "     ", "     ", " ##  ", " ##  "],
  ",": ["     ", "     ", "     ", "     ", " ##  ", "  #  ", " #   "],
  "-": ["     ", "     ", "     ", "#####", "     ", "     ", "     "],
  _: ["     ", "     ", "     ", "     ", "     ", "     ", "#####"],
  "/": ["    #", "    #", "   # ", "  #  ", " #   ", "#    ", "#    "],
  ":": ["     ", " ##  ", " ##  ", "     ", " ##  ", " ##  ", "     "],
  "&": [" ##  ", "#  # ", "# #  ", " #   ", "# # #", "#  # ", " ## #"],
  "+": ["     ", "  #  ", "  #  ", "#####", "  #  ", "  #  ", "     "],
  "(": ["   # ", "  #  ", " #   ", " #   ", " #   ", "  #  ", "   # "],
  ")": [" #   ", "  #  ", "   # ", "   # ", "   # ", "  #  ", " #   "],
  "'": ["  #  ", "  #  ", " #   ", "     ", "     ", "     ", "     "],
};

/** One path per character: every lit pixel as a unit square. */
function glyphPath(ch: string, x0: number, dy = 0): string {
  const rows = G[ch.toUpperCase()];
  if (!rows) return "";
  let d = "";
  rows.forEach((row, y) => {
    for (let x = 0; x < 5; x++)
      if (row[x] === "#") d += `M${x0 + x} ${y + dy}h1.02v1.02h-1.02z`;
  });
  return d;
}

/** Count characters up to `length` once `start` is true. */
export function useTyping(
  length: number,
  start: boolean,
  delay = 0,
  speed = 55,
  still = false,
) {
  const [n, setN] = useState(still ? length : 0);
  useEffect(() => {
    if (still) {
      setN(length);
      return;
    }
    if (!start) return;
    let timer = 0;
    const begin = window.setTimeout(() => {
      timer = window.setInterval(() => {
        setN((v) => {
          if (v >= length) {
            window.clearInterval(timer);
            return v;
          }
          return v + 1;
        });
      }, speed);
    }, delay);
    return () => {
      window.clearTimeout(begin);
      window.clearInterval(timer);
    };
  }, [length, start, delay, speed, still]);
  return n;
}

export default function PixelText({
  text,
  px = 6,
  color = "#a6f04a",
  shade = "#3f7a16",
  delay = 0,
  speed = 55,
  caret = false,
  still = false,
  start: startProp,
  className = "",
}: {
  text: string;
  px?: number;
  color?: string;
  shade?: string;
  delay?: number;
  speed?: number;
  caret?: boolean;
  still?: boolean;
  start?: boolean;
  className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.4 });
  const start = startProp ?? seen;
  const n = useTyping(text.length, start, delay, speed, still);
  const w = Math.max(1, text.length * 6 - 1);
  const typing = n < text.length;
  return (
    <span className={`px-text ${className}`}>
      <span className="sr-only">{text}</span>
      <svg
        ref={ref}
        viewBox={`0 0 ${w + 1} 8.3`}
        style={{ width: (w + 1) * px }}
        shapeRendering="crispEdges"
        aria-hidden
      >
        {[...text].map((ch, i) => (
          <g key={i} opacity={i < n ? 1 : 0}>
            <path d={glyphPath(ch, i * 6, 0.32)} fill={shade} />
            <path d={glyphPath(ch, i * 6)} fill={color} />
          </g>
        ))}
        {(caret || typing) && start && (
          <rect
            className="px-caret"
            x={Math.min(n, text.length) * 6 - 0.4}
            y={-0.3}
            width={0.45}
            height={8.4}
            fill={color}
          />
        )}
      </svg>
    </span>
  );
}

/** Plain text that types itself out, with the space it will need reserved. */
export function Typed({
  text,
  start,
  delay = 0,
  speed = 28,
  still = false,
  className = "",
}: {
  text: string;
  start: boolean;
  delay?: number;
  speed?: number;
  still?: boolean;
  className?: string;
}) {
  const n = useTyping(text.length, start, delay, speed, still);
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden>
        {text.slice(0, n)}
        {n < text.length && start && <span className="px-bar">▌</span>}
        <span className="invisible">{text.slice(n)}</span>
      </span>
    </span>
  );
}
