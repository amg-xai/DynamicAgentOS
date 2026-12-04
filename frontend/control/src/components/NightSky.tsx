// The Command deck's backdrop: a deep indigo night with twinkling stars and soft
// lavender-lit clouds drifting along the bottom, drawn on one canvas. Pauses when off
// screen or the tab is hidden; draws one still frame when `still` is set.
import { useEffect, useRef } from "react";

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Star {
  x: number;
  y: number;
  r: number;
  phase: number;
  speed: number;
}
interface Puff {
  x: number;
  y: number;
  r: number;
}
interface Cloud {
  x: number; // fraction of the width
  y: number; // fraction of the height (the cloud's base)
  scale: number;
  speed: number; // fraction of the width per second
  puffs: Puff[];
}

function makeStars(): Star[] {
  const r = rng(11);
  return Array.from({ length: 140 }, () => ({
    x: r(),
    y: r() * 0.75,
    r: 0.4 + r() * 1.1,
    phase: r() * Math.PI * 2,
    speed: 0.6 + r() * 1.6,
  }));
}

function makeClouds(): Cloud[] {
  const r = rng(5);
  const bank = (x: number, y: number, scale: number, speed: number): Cloud => ({
    x,
    y,
    scale,
    speed,
    puffs: Array.from({ length: 18 }, (_, i) => {
      const t = i / 17;
      return {
        x: t - 0.5 + (r() - 0.5) * 0.08,
        y: -Math.sin(t * Math.PI) * (0.25 + r() * 0.35) + (r() - 0.5) * 0.1,
        r: 0.12 + Math.sin(t * Math.PI) * 0.2 + r() * 0.1,
      };
    }),
  });
  return [
    bank(0.12, 0.85, 1.5, 0.004),
    bank(0.62, 0.92, 1.8, 0.003),
    bank(1.02, 0.83, 1.2, 0.0045),
    bank(0.35, 1.0, 2.1, 0.0025),
    bank(0.85, 1.05, 2.0, 0.002),
  ];
}

export default function NightSky({
  still = false,
  className = "",
}: {
  still?: boolean;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const stars = makeStars();
    const clouds = makeClouds();
    let w = 0;
    let h = 0;
    let frame = 0;
    let visible = true;
    let last = 0;

    const drawCloud = (c: Cloud, t: number) => {
      const cw = w * 0.42 * c.scale;
      const cx = (((c.x + t * c.speed) % 1.6) - 0.3) * w;
      const cy = c.y * h;
      // Lit from above by a violet glow: a dark periwinkle underside, then pale lavender tops.
      for (const pass of [0, 1]) {
        for (const p of c.puffs) {
          const x = cx + p.x * cw;
          const y = cy + p.y * cw * 0.45 + (pass ? 0 : cw * 0.05);
          const rad = p.r * cw * 0.55;
          const g = ctx.createRadialGradient(
            x - rad * 0.2,
            y - rad * 0.45,
            rad * 0.08,
            x,
            y,
            rad,
          );
          if (pass) {
            g.addColorStop(0, "rgba(246,240,255,0.95)");
            g.addColorStop(0.45, "rgba(196,178,248,0.75)");
            g.addColorStop(1, "rgba(120,104,220,0)");
          } else {
            g.addColorStop(0, "rgba(72,60,170,0.6)");
            g.addColorStop(1, "rgba(72,60,170,0)");
          }
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const draw = (ms: number) => {
      const t = ms / 1000;
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        const a = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
        ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      clouds.forEach((c) => drawCloud(c, t));
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = el.clientWidth;
      h = el.clientHeight;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(last);
    };

    const loop = (ms: number) => {
      frame = requestAnimationFrame(loop);
      if (!visible || document.hidden || ms - last < 33) return;
      last = ms;
      draw(ms);
    };

    resize();
    const watch = new ResizeObserver(resize);
    watch.observe(el);
    const seen = new IntersectionObserver(
      ([entry]) => (visible = entry.isIntersecting),
    );
    seen.observe(el);
    if (!still) frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      seen.disconnect();
    };
  }, [still]);

  return <canvas ref={canvas} className={className} aria-hidden />;
}
