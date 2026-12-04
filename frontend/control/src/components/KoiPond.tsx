// The Autopilot hero: a deep red stage with one huge word and a koi that swims a slow
// figure eight through it, passing in front of the letters on one loop and behind them
// on the next, under twinkling sparkles. The fish is drawn on two canvases (one behind
// the word, one in front) and pauses when off screen; still mode draws one frame.
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

interface P {
  x: number;
  y: number;
}

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEGMENTS = 26;
const PATCHES = [
  { f: 0.06, o: 0.1, r: 0.85, c: "#e8401f" },
  { f: 0.3, o: 0.45, r: 1.05, c: "#f2652e" },
  { f: 0.36, o: -0.55, r: 0.7, c: "#d9311c" },
  { f: 0.55, o: -0.2, r: 0.95, c: "#ef5526" },
  { f: 0.74, o: 0.35, r: 0.6, c: "#f47a3e" },
];

/** A closed figure-eight path, sampled finely and indexed by arc length. */
function buildPath(w: number, h: number) {
  const n = 1600;
  const pts: P[] = [];
  const len: number[] = [0];
  for (let i = 0; i <= n; i++) {
    const th = (i / n) * Math.PI * 2;
    pts.push({
      x: w / 2 + w * 0.47 * Math.cos(th),
      y: h * 0.52 + h * 0.3 * Math.sin(2 * th) * (1 - 0.15 * Math.cos(th)),
    });
    if (i)
      len.push(
        len[i - 1] +
          Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y),
      );
  }
  const total = len[n];
  const at = (s: number): P => {
    const d = ((s % total) + total) % total;
    let lo = 0;
    let hi = n;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (len[mid] <= d) lo = mid;
      else hi = mid;
    }
    const k = (d - len[lo]) / (len[hi] - len[lo] || 1);
    return {
      x: pts[lo].x + (pts[hi].x - pts[lo].x) * k,
      y: pts[lo].y + (pts[hi].y - pts[lo].y) * k,
    };
  };
  return { at, total };
}

/** A translucent fin: a fan of soft lobes with fine rays. */
function fin(
  ctx: CanvasRenderingContext2D,
  base: P,
  angle: number,
  length: number,
  spread: number,
  t: number,
  lobes: number,
  wave: number,
) {
  const tips: P[] = [];
  for (let k = 0; k <= lobes; k++) {
    const u = k / lobes - 0.5;
    const a = angle + u * spread + Math.sin(t * 3.2 - k * 0.55) * wave;
    const l =
      length *
      (0.78 + 0.22 * Math.sin(k * 1.9 + t * 2.1)) *
      (1 - Math.abs(u) * 0.35);
    tips.push({ x: base.x + Math.cos(a) * l, y: base.y + Math.sin(a) * l });
  }
  ctx.beginPath();
  ctx.moveTo(base.x, base.y);
  ctx.lineTo(tips[0].x, tips[0].y);
  for (let k = 1; k < tips.length; k++) {
    const m = {
      x: (tips[k - 1].x + tips[k].x) / 2,
      y: (tips[k - 1].y + tips[k].y) / 2,
    };
    const out = {
      x: m.x + (m.x - base.x) * 0.12,
      y: m.y + (m.y - base.y) * 0.12,
    };
    ctx.quadraticCurveTo(out.x, out.y, tips[k].x, tips[k].y);
  }
  ctx.closePath();
  const g = ctx.createRadialGradient(
    base.x,
    base.y,
    length * 0.05,
    base.x,
    base.y,
    length,
  );
  g.addColorStop(0, "rgba(255,236,224,0.95)");
  g.addColorStop(0.55, "rgba(255,196,170,0.75)");
  g.addColorStop(1, "rgba(255,150,120,0.35)");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "rgba(226,92,60,0.35)";
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  for (const tip of tips) {
    ctx.moveTo(base.x, base.y);
    ctx.quadraticCurveTo(
      base.x + (tip.x - base.x) * 0.5 + (tip.y - base.y) * 0.06,
      base.y + (tip.y - base.y) * 0.5 - (tip.x - base.x) * 0.06,
      tip.x,
      tip.y,
    );
  }
  ctx.stroke();
}

function drawFish(
  ctx: CanvasRenderingContext2D,
  spine: P[],
  len: number,
  t: number,
) {
  const n = spine.length;
  const maxW = len * 0.115;
  const head = (i: number) => {
    const a = spine[Math.max(0, i - 1)];
    const b = spine[Math.min(n - 1, i + 1)];
    return Math.atan2(a.y - b.y, a.x - b.x);
  };
  const widthAt = (f: number) =>
    maxW *
    (f < 0.2
      ? 0.62 + 0.38 * Math.sin((f / 0.2) * (Math.PI / 2))
      : f < 0.45
        ? 1
        : 1 - ((f - 0.45) / 0.55) ** 1.3 * 0.82);
  const side = (i: number, s: number): P => {
    const a = head(i) + (s * Math.PI) / 2;
    const w = widthAt(i / (n - 1));
    return { x: spine[i].x + Math.cos(a) * w, y: spine[i].y + Math.sin(a) * w };
  };

  ctx.save();
  ctx.shadowColor = "rgba(60,0,4,0.35)";
  ctx.shadowBlur = len * 0.08;
  ctx.shadowOffsetY = len * 0.05;

  // Tail, then the fins that sit under the body.
  const tail = spine[n - 1];
  const back = head(n - 1) + Math.PI;
  fin(ctx, tail, back, len * 0.62, 1.7, t, 11, 0.24);
  const pIdx = Math.round(n * 0.24);
  const pv = Math.round(n * 0.55);
  for (const s of [-1, 1]) {
    const flap = Math.sin(t * 2.6 + (s > 0 ? 0 : 1.4)) * 0.35;
    fin(
      ctx,
      side(pIdx, s),
      head(pIdx) + Math.PI + s * (1.05 + flap),
      len * 0.4,
      1.1,
      t,
      6,
      0.12,
    );
    fin(
      ctx,
      side(pv, s),
      head(pv) + Math.PI + s * 0.8,
      len * 0.22,
      0.7,
      t + 1,
      4,
      0.1,
    );
  }

  // Body.
  const left: P[] = [];
  const right: P[] = [];
  for (let i = 0; i < n; i++) {
    left.push(side(i, -1));
    right.push(side(i, 1));
  }
  const h0 = head(0);
  const outline = new Path2D();
  outline.moveTo(left[0].x, left[0].y);
  outline.quadraticCurveTo(
    spine[0].x + Math.cos(h0) * maxW * 1.2,
    spine[0].y + Math.sin(h0) * maxW * 1.2,
    right[0].x,
    right[0].y,
  );
  for (let i = 1; i < n; i++) outline.lineTo(right[i].x, right[i].y);
  for (let i = n - 1; i >= 0; i--) outline.lineTo(left[i].x, left[i].y);
  outline.closePath();
  ctx.fillStyle = "#fff2e6";
  ctx.fill(outline);
  ctx.restore();

  // Patches and a soft highlight, clipped to the body.
  ctx.save();
  ctx.clip(outline);
  for (const p of PATCHES) {
    const i = Math.round(p.f * (n - 1));
    const a = head(i) + Math.PI / 2;
    const c = {
      x: spine[i].x + Math.cos(a) * p.o * maxW,
      y: spine[i].y + Math.sin(a) * p.o * maxW,
    };
    const r = p.r * maxW;
    const g = ctx.createRadialGradient(c.x, c.y, r * 0.2, c.x, c.y, r);
    g.addColorStop(0, p.c);
    g.addColorStop(0.75, p.c);
    g.addColorStop(1, "rgba(239,85,38,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, r * 1.25, r, head(i), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "rgba(255,255,255,0.3)";
  ctx.lineWidth = maxW * 0.25;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (let i = 1; i < Math.round(n * 0.75); i++) {
    const p = side(i, -1);
    const q = { x: (p.x + spine[i].x * 2) / 3, y: (p.y + spine[i].y * 2) / 3 };
    if (i === 1) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  }
  ctx.stroke();
  ctx.restore();

  // Eyes.
  for (const s of [-1, 1]) {
    const a = head(1) + (s * Math.PI) / 2;
    const e = {
      x: spine[1].x + Math.cos(a) * maxW * 0.5,
      y: spine[1].y + Math.sin(a) * maxW * 0.5,
    };
    ctx.fillStyle = "#2a0807";
    ctx.beginPath();
    ctx.arc(e.x, e.y, maxW * 0.1, 0, Math.PI * 2);
    ctx.fill();
  }
}

function sparkle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  a: number,
) {
  ctx.save();
  ctx.globalAlpha = a;
  ctx.fillStyle = "#fff4d6";
  ctx.shadowColor = "rgba(255,240,200,0.9)";
  ctx.shadowBlur = r * 2.5;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.fill();
  ctx.restore();
}

export default function KoiPond({
  word,
  still = false,
  children,
}: {
  word: string;
  still?: boolean;
  children?: ReactNode;
}) {
  const backRef = useRef<HTMLCanvasElement>(null);
  const frontRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const backEl = backRef.current;
    const frontEl = frontRef.current;
    const back = backEl?.getContext("2d");
    const front = frontEl?.getContext("2d");
    if (!backEl || !frontEl || !back || !front) return;
    const r = rng(23);
    const stars = Array.from({ length: 16 }, () => ({
      x: r(),
      y: r(),
      size: 3 + r() * 7,
      phase: r() * Math.PI * 2,
      speed: 0.6 + r() * 1.2,
    }));
    let w = 0;
    let h = 0;
    let path = buildPath(1, 1);
    let frame = 0;
    let visible = true;
    let last = 0;

    const draw = (ms: number) => {
      // Nothing to draw while the stage has no size (hidden or mid-unmount).
      if (w < 2 || h < 2) return;
      const t = ms / 1000;
      back.clearRect(0, 0, w, h);
      front.clearRect(0, 0, w, h);
      for (const s of stars) {
        const a = 0.25 + 0.75 * Math.max(0, Math.sin(t * s.speed + s.phase));
        sparkle(back, s.x * w, s.y * h, s.size * (0.6 + 0.4 * a), a);
      }
      const len = Math.min(w, h * 1.6) * 0.46;
      const speed = Math.max(w, 400) * 0.075;
      const s0 = still ? path.total * 0.2 : t * speed + path.total * 0.12;
      const seg = len / (SEGMENTS - 1);
      const spine: P[] = [];
      for (let i = 0; i < SEGMENTS; i++) {
        const p = path.at(s0 - i * seg);
        // A swimming wave that grows towards the tail.
        const q = path.at(s0 - i * seg + 1);
        const a = Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 2;
        const sway = Math.sin(t * 4 - i * 0.42) * len * 0.035 * (i / SEGMENTS);
        spine.push({
          x: p.x + Math.cos(a) * sway,
          y: p.y + Math.sin(a) * sway,
        });
      }
      // In front of the word for one half of the loop, behind it for the other.
      const u = (((s0 % path.total) + path.total) % path.total) / path.total;
      drawFish(u < 0.5 ? front : back, spine, len, t);
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = backEl.clientWidth;
      h = backEl.clientHeight;
      for (const el of [backEl, frontEl]) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      back.setTransform(dpr, 0, 0, dpr, 0, 0);
      front.setTransform(dpr, 0, 0, dpr, 0, 0);
      path = buildPath(w, h);
      draw(last || 1000);
    };

    const loop = (ms: number) => {
      frame = requestAnimationFrame(loop);
      if (!visible || document.hidden || ms - last < 30) return;
      last = ms;
      draw(ms);
    };

    resize();
    const watch = new ResizeObserver(resize);
    watch.observe(backEl);
    const seen = new IntersectionObserver(
      ([e]) => (visible = e.isIntersecting),
    );
    seen.observe(backEl);
    if (!still) frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      seen.disconnect();
    };
  }, [still]);

  return (
    <section className="ap-hero">
      <canvas ref={backRef} className="ap-canvas" aria-hidden />
      <h1 className="ap-word" aria-label={word}>
        {word.split("").map((c, i) => (
          <span key={i} aria-hidden style={{ animationDelay: `${i * 0.05}s` }}>
            {c}
          </span>
        ))}
      </h1>
      <canvas ref={frontRef} className="ap-canvas ap-front" aria-hidden />
      {children}
    </section>
  );
}
