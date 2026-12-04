// A wildflower meadow at night, drawn on a canvas: dark stems and grass against a deep
// green-black sky, with out-of-focus flower heads (pink, butter yellow, violet, a few white)
// glowing as soft bokeh. Everything sways a little in the breeze; still mode draws one frame.
import { useEffect, useRef } from "react";

type Bloom = {
  x: number; // 0..1 across
  y: number; // 0..1 down
  r: number; // radius in px at 1x
  hue: string;
  depth: number; // 0 far .. 1 near
  phase: number;
};
type Stem = {
  x: number;
  h: number;
  lean: number;
  depth: number;
  phase: number;
};

const HUES = [
  "255 120 190", // pink
  "255 150 205",
  "250 214 110", // butter yellow
  "246 196 84",
  "176 128 255", // violet
  "150 110 240",
  "245 240 232", // white
];

function rand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeScene(seed: number, blooms: number, stems: number) {
  const r = rand(seed);
  const B: Bloom[] = Array.from({ length: blooms }, () => {
    const depth = r();
    return {
      x: r(),
      // Far flowers sit higher in the frame, near ones lower and larger.
      y: 0.28 + depth * 0.62 + (r() - 0.5) * 0.18,
      r: 5 + depth * depth * 34 + r() * 6,
      hue: HUES[Math.floor(r() * HUES.length)],
      depth,
      phase: r() * Math.PI * 2,
    };
  }).sort((a, b) => a.depth - b.depth);
  const S: Stem[] = Array.from({ length: stems }, () => {
    const depth = r();
    return {
      x: r(),
      h: 0.25 + depth * 0.55 + r() * 0.2,
      lean: (r() - 0.5) * 0.12,
      depth,
      phase: r() * Math.PI * 2,
    };
  }).sort((a, b) => a.depth - b.depth);
  return { B, S };
}

export default function NightGarden({
  seed = 7,
  blooms = 70,
  stems = 150,
  still = false,
  className = "",
}: {
  seed?: number;
  blooms?: number;
  stems?: number;
  still?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { B, S } = makeScene(seed, blooms, stems);
    let w = 0;
    let h = 0;
    let raf = 0;
    let visible = true;
    let last = 0;

    const draw = (t: number) => {
      if (w < 2 || h < 2) return;
      const dpr = canvas.width / w;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Sky: almost black, a little green low down, a faint violet haze up top.
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, "#0b0a12");
      sky.addColorStop(0.45, "#0b1310");
      sky.addColorStop(1, "#050807");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);
      const haze = ctx.createRadialGradient(
        w * 0.7,
        h * 0.1,
        0,
        w * 0.7,
        h * 0.1,
        w * 0.6,
      );
      haze.addColorStop(0, "rgb(120 90 170 / 0.16)");
      haze.addColorStop(1, "rgb(120 90 170 / 0)");
      ctx.fillStyle = haze;
      ctx.fillRect(0, 0, w, h);

      const sway = (phase: number, depth: number) =>
        Math.sin(t * 0.0006 + phase) * (2 + depth * 7);
      const scale = Math.max(0.6, Math.min(1.4, w / 1100));

      // Stems and grass, far ones fainter and thinner.
      ctx.lineCap = "round";
      for (const s of S) {
        const x = s.x * w;
        const top = h - s.h * h;
        const dx = sway(s.phase, s.depth) + s.lean * h;
        const g = 40 + Math.round(s.depth * 30);
        ctx.strokeStyle = `rgb(${g * 0.5} ${g} ${g * 0.6} / ${0.25 + s.depth * 0.5})`;
        ctx.lineWidth = (0.6 + s.depth * 2.2) * scale;
        ctx.beginPath();
        ctx.moveTo(x, h + 4);
        ctx.quadraticCurveTo(x + dx * 0.2, (h + top) / 2, x + dx, top);
        ctx.stroke();
      }

      // Bokeh flower heads: a soft disc with a brighter core, larger and softer up close.
      ctx.globalCompositeOperation = "lighter";
      for (const b of B) {
        const x = b.x * w + sway(b.phase, b.depth);
        const y = b.y * h + Math.cos(t * 0.0005 + b.phase) * 1.5;
        const r = b.r * scale;
        const a = 0.2 + b.depth * 0.32;
        const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 1.6);
        glow.addColorStop(0, `rgb(${b.hue} / ${a})`);
        glow.addColorStop(0.45, `rgb(${b.hue} / ${a * 0.7})`);
        glow.addColorStop(1, `rgb(${b.hue} / 0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, y, r * 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";

      // A dark band of foliage along the bottom, so text and cards sit on shadow.
      const floor = ctx.createLinearGradient(0, h * 0.7, 0, h);
      floor.addColorStop(0, "rgb(4 7 6 / 0)");
      floor.addColorStop(1, "rgb(4 7 6 / 0.85)");
      ctx.fillStyle = floor;
      ctx.fillRect(0, h * 0.7, w, h * 0.3);
    };

    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible || t - last < 33) return; // ~30 fps is plenty for a breeze
      last = t;
      draw(t);
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      if (w < 2 || h < 2) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      draw(performance.now());
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
    });
    io.observe(canvas);
    if (!still) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
  }, [seed, blooms, stems, still]);
  return <canvas ref={ref} className={className} aria-hidden />;
}
