"""The sign-in page: a dark room lit by a water skylight, with fish drifting in the beam.

Self-contained HTML (inline style and script; /login carries no app CSP). The scene is
drawn on one canvas, pauses while the tab is hidden, and draws a single still frame
when the visitor asks for reduced motion. The form sits bottom-left, as plain HTML that
works without the script.
"""

from __future__ import annotations

_CSS = """
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;min-height:100vh;overflow-x:hidden;color:#f4f6fb;background:#04060a;
  font-family:"Inter","Segoe UI",system-ui,-apple-system,sans-serif;
  -webkit-font-smoothing:antialiased}
#scene{position:fixed;inset:0;width:100%;height:100%;z-index:0;display:block}
.veil{position:fixed;inset:0;z-index:1;pointer-events:none;
  background:linear-gradient(90deg,rgba(4,6,10,.82) 0%,rgba(4,6,10,.35) 42%,transparent 62%)}
.page{position:relative;z-index:2;min-height:100vh;display:flex;flex-direction:column;
  padding:22px clamp(20px,4vw,40px) clamp(22px,4vw,40px)}
.top{display:flex;align-items:center;gap:28px}
.brand{font-weight:700;font-size:15px;letter-spacing:-.01em}
.links{display:flex;gap:20px;font-size:12.5px;color:#aab1bf}
.pill{margin-left:auto;padding:7px 14px;border-radius:8px;background:#fff;color:#0b0d12;
  font-size:12.5px;font-weight:600}
.hero{margin-top:clamp(26px,6vh,72px);max-width:640px}
.eyebrow{margin:0 0 18px;font-size:11.5px;color:#aab1bf;letter-spacing:.01em}
.headline{margin:0;font-weight:500;font-size:clamp(34px,4.8vw,60px);line-height:1.04;
  letter-spacing:-.035em}
.headline span{display:block;opacity:0;transform:translateY(14px);
  animation:rise .9s cubic-bezier(.2,.8,.2,1) forwards}
.headline span:nth-child(2){animation-delay:.12s}
.headline span:nth-child(3){animation-delay:.24s}
@keyframes rise{to{opacity:1;transform:none}}
.panel{margin-top:auto;padding-top:28px;width:min(380px,100%)}
.lede{margin:0 0 16px;max-width:340px;font-size:13.5px;line-height:1.55;color:#aab1bf}
h2{margin:0 0 12px;font-size:15px;font-weight:600;letter-spacing:-.01em}
label{display:block;margin:10px 0 5px;font-size:12px;color:#aab1bf}
input{width:100%;padding:11px 13px;border-radius:9px;border:1px solid rgba(255,255,255,.14);
  background:rgba(10,14,22,.7);color:#f4f6fb;font-size:15px;backdrop-filter:blur(6px)}
input:focus{outline:2px solid #7fe3ff;border-color:transparent}
button,.google{display:inline-flex;align-items:center;justify-content:center;gap:9px;
  padding:10px 16px;border-radius:9px;font-size:13.5px;font-weight:600;cursor:pointer;
  text-decoration:none}
button{margin-top:16px;border:0;background:#fff;color:#0b0d12}
button:after{content:"\\2192";font-weight:500}
button:hover,.google:hover{filter:brightness(.92)}
.google{width:100%;background:rgba(255,255,255,.08);color:#f4f6fb;
  border:1px solid rgba(255,255,255,.18);backdrop-filter:blur(6px)}
.or{display:flex;align-items:center;gap:12px;margin:16px 0 0;color:#6f7787;font-size:11.5px}
.or:before,.or:after{content:"";flex:1;height:1px;background:rgba(255,255,255,.1)}
.msg{margin:0 0 12px;padding:9px 12px;border-radius:9px;font-size:13px}
.err{background:rgba(248,113,113,.14);color:#fecaca}
.info{background:rgba(127,227,255,.1);color:#c9f4ff}
.who{margin:16px 0 0;font-size:11.5px;line-height:1.5;color:#6f7787}
:focus-visible{outline:2px solid #7fe3ff;outline-offset:3px}
@media (max-width:760px){.links{display:none}
  .veil{background:linear-gradient(180deg,rgba(4,6,10,.55),rgba(4,6,10,.85))}}
@media (prefers-reduced-motion:reduce){.headline span{animation:none;opacity:1;transform:none}}
"""

_SCRIPT = """
(() => {
  const cv = document.getElementById("scene");
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const N = 112;
  const buf = document.createElement("canvas");
  buf.width = N; buf.height = N;
  const bctx = buf.getContext("2d");
  const img = bctx.createImageData(N, N);
  let W = 0, H = 0;

  // Water caustics: bright wandering ridges on a small buffer, scaled up when drawn.
  function caustics(t) {
    const d = img.data;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const px = (x / N) * 6.283 * 1.3 - 250, py = (y / N) * 6.283 * 1.3 - 250;
        let ix = px, iy = py, c = 1;
        for (let n = 0; n < 4; n++) {
          const tt = t * (1 - 3.5 / (n + 1));
          const nx = px + Math.cos(tt - ix) + Math.sin(tt + iy);
          const ny = py + Math.sin(tt - iy) + Math.cos(tt + ix);
          ix = nx; iy = ny;
          c += 1 / Math.hypot(px / (Math.sin(ix + tt) / 0.005), py / (Math.cos(iy + tt) / 0.005));
        }
        c = 1.17 - Math.pow(c / 4, 1.4);
        const v = Math.min(1, Math.pow(Math.abs(c), 8));
        const k = (y * N + x) * 4;
        d[k] = 255; d[k + 1] = 255; d[k + 2] = 255; d[k + 3] = v * 255;
      }
    }
    bctx.putImageData(img, 0, 0);
  }

  // A rhombus given by its centre, half width, half height and a slight skew.
  function rhombus(cx, cy, hw, hh, skew) {
    return [
      [cx - hw, cy - skew], [cx - hw * 0.08, cy - hh], [cx + hw, cy + skew], [cx + hw * 0.08, cy + hh],
    ];
  }
  function path(pts) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
  // Paint the caustic buffer into a rhombus with an affine map of its corners.
  function texture(pts, alpha) {
    const [a, b, , d] = pts;
    ctx.save();
    path(pts);
    ctx.clip();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "lighter";
    ctx.setTransform(
      ((b[0] - a[0]) / N) * dpr, ((b[1] - a[1]) / N) * dpr,
      ((d[0] - a[0]) / N) * dpr, ((d[1] - a[1]) / N) * dpr,
      a[0] * dpr, a[1] * dpr,
    );
    ctx.drawImage(buf, 0, 0);
    ctx.restore();
  }

  const rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const fish = Array.from({ length: 34 }, (_, i) => ({
    ox: rnd() * 2 - 1, oy: rnd() * 2 - 1, depth: 0.35 + rnd() * 0.65, size: 0.7 + rnd() * 0.65,
    phase: rnd() * 6.28, speed: 0.6 + rnd() * 0.8, teal: i % 9 === 4 || i % 13 === 7,
    x: 0, y: 0, a: 0,
  }));
  const motes = Array.from({ length: 70 }, () => ({ u: rnd(), v: rnd(), s: rnd() }));
  let dpr = 1, geo = null;

  function layout() {
    dpr = Math.min(devicePixelRatio || 1, 1.75);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const narrow = W < 760;
    const cx = narrow ? W * 0.62 : W * 0.74;
    const hw = Math.min(narrow ? W * 0.3 : W * 0.15, 250);
    const sky = rhombus(cx, H * 0.17, hw, hw * 0.4, hw * 0.06);
    const floor = rhombus(cx - hw * 0.2, H * 0.93, hw * 1.35, hw * 0.24, hw * 0.05);
    geo = { cx, hw, sky, floor };
  }

  function drawFish(f) {
    const len = (8 + f.depth * 9) * f.size * (geo.hw / 200 + 0.4);
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.a);
    if (Math.cos(f.a) < 0) ctx.scale(1, -1);
    ctx.globalAlpha = 0.55 + f.depth * 0.45;
    const g = ctx.createLinearGradient(len, 0, -len, 0);
    if (f.teal) { g.addColorStop(0, "#c9f6ff"); g.addColorStop(0.5, "#5cc6d8"); g.addColorStop(1, "#2a7f95"); }
    else { g.addColorStop(0, "#ffe0a6"); g.addColorStop(0.45, "#ff9a3c"); g.addColorStop(1, "#e2541f"); }
    ctx.fillStyle = g;
    const wag = Math.sin(f.t * 9 + f.phase) * len * 0.22;
    ctx.beginPath();
    ctx.moveTo(-len * 0.85, 0);
    ctx.lineTo(-len * 1.45, -len * 0.42 + wag);
    ctx.lineTo(-len * 1.3, wag * 0.4);
    ctx.lineTo(-len * 1.45, len * 0.42 + wag);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, 0, len, len * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.beginPath();
    ctx.ellipse(len * 0.2, -len * 0.12, len * 0.45, len * 0.08, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function frame(ms) {
    const t = ms / 1000;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#04060a";
    ctx.fillRect(0, 0, W, H);
    const { sky, floor, hw, cx } = geo;
    caustics(t * 0.55);

    // Glow in the room around the beam and the pool.
    const room = ctx.createRadialGradient(cx, H * 0.6, 10, cx, H * 0.6, hw * 3.2);
    room.addColorStop(0, "rgba(40,110,130,.28)");
    room.addColorStop(1, "rgba(4,6,10,0)");
    ctx.fillStyle = room;
    ctx.fillRect(0, 0, W, H);

    // The beam: from the skylight's lower edges down to the pool, with flickering rays.
    ctx.globalCompositeOperation = "lighter";
    const top = [sky[0], sky[3], sky[2]];
    const beam = ctx.createLinearGradient(0, sky[1][1], 0, floor[0][1]);
    beam.addColorStop(0, "rgba(120,210,230,.34)");
    beam.addColorStop(0.55, "rgba(60,150,175,.16)");
    beam.addColorStop(1, "rgba(60,150,175,.05)");
    ctx.fillStyle = beam;
    path([top[0], top[1], top[2], floor[2], floor[3], floor[0]]);
    ctx.fill();
    for (let i = 0; i < 46; i++) {
      const u = (i + 0.5) / 46;
      const flick = 0.5 + 0.5 * Math.sin(t * (0.7 + (i % 5) * 0.23) + i * 1.7);
      const sx = sky[0][0] + (sky[2][0] - sky[0][0]) * u;
      const sy = u < 0.5
        ? sky[0][1] + (sky[3][1] - sky[0][1]) * (u * 2)
        : sky[3][1] + (sky[2][1] - sky[3][1]) * ((u - 0.5) * 2);
      const fx = floor[0][0] + (floor[2][0] - floor[0][0]) * u;
      const fy = floor[0][1] + (floor[3][1] - floor[0][1]) * 0.6;
      const ray = ctx.createLinearGradient(sx, sy, fx, fy);
      ray.addColorStop(0, `rgba(190,240,255,${0.16 * flick})`);
      ray.addColorStop(1, "rgba(190,240,255,0)");
      ctx.strokeStyle = ray;
      ctx.lineWidth = 1 + (i % 4) * 1.6;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(fx, fy); ctx.stroke();
    }

    // Dust in the light.
    for (const m of motes) {
      const v = (m.v + t * 0.012 * (0.5 + m.s)) % 1;
      const y = sky[3][1] + (floor[0][1] - sky[3][1]) * v;
      const spread = hw * (0.9 + v * 0.5);
      const x = cx - hw * 0.1 * v + (m.u * 2 - 1) * spread * 0.8 + Math.sin(t * 0.5 + m.s * 9) * 6;
      ctx.fillStyle = `rgba(220,245,255,${0.25 + m.s * 0.35})`;
      ctx.fillRect(x, y, 1.4, 1.4);
    }

    // The pool of light on the floor.
    ctx.globalCompositeOperation = "source-over";
    path(floor);
    const pool = ctx.createRadialGradient(cx - hw * 0.2, floor[0][1], 4, cx - hw * 0.2, floor[0][1], hw * 1.4);
    pool.addColorStop(0, "rgba(150,215,225,.55)");
    pool.addColorStop(1, "rgba(60,120,140,.15)");
    ctx.fillStyle = pool;
    ctx.fill();
    texture(floor, 0.95);

    // The skylight: water seen from below, a bright rim, and its caustics.
    path(sky);
    const water = ctx.createLinearGradient(sky[0][0], sky[1][1], sky[2][0], sky[3][1]);
    water.addColorStop(0, "#1f6f86");
    water.addColorStop(0.5, "#3fa3b8");
    water.addColorStop(1, "#1b5f75");
    ctx.fillStyle = water;
    ctx.fill();
    texture(sky, 0.85);
    ctx.globalCompositeOperation = "lighter";
    path(sky);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(230,250,255,.75)";
    ctx.stroke();
    // Shallow inner walls of the opening.
    ctx.globalCompositeOperation = "source-over";
    const depth = hw * 0.07;
    ctx.fillStyle = "rgba(190,235,245,.5)";
    path([sky[0], sky[3], [sky[3][0], sky[3][1] + depth], [sky[0][0], sky[0][1] + depth]]);
    ctx.fill();
    ctx.fillStyle = "rgba(150,210,225,.35)";
    path([sky[3], sky[2], [sky[2][0], sky[2][1] + depth], [sky[3][0], sky[3][1] + depth]]);
    ctx.fill();

    // The school, wandering together inside the beam.
    const midY = sky[3][1] + (floor[0][1] - sky[3][1]) * 0.42;
    const tx = cx - hw * 0.05 + Math.sin(t * 0.23) * hw * 0.35;
    const ty = midY + Math.sin(t * 0.31 + 1) * hw * 0.35;
    for (const f of fish) {
      f.t = t;
      const gx = tx + f.ox * hw * 0.8 + Math.sin(t * f.speed * 0.7 + f.phase) * hw * 0.3;
      const gy = ty + f.oy * hw * 1.15 + Math.cos(t * f.speed * 0.5 + f.phase) * hw * 0.22;
      if (!f.x) { f.x = gx; f.y = gy; }
      const dx = gx - f.x, dy = gy - f.y;
      f.x += dx * 0.035; f.y += dy * 0.035;
      const want = Math.atan2(dy, dx + 0.0001);
      if (Math.hypot(dx, dy) > 0.6) f.a += Math.atan2(Math.sin(want - f.a), Math.cos(want - f.a)) * 0.08;
      drawFish(f);
    }
  }

  layout();
  addEventListener("resize", layout);
  if (still) { frame(4000); return; }
  let last = 0;
  const loop = (ms) => {
    requestAnimationFrame(loop);
    if (document.hidden || ms - last < 33) return;
    last = ms;
    frame(ms);
  };
  requestAnimationFrame(loop);
})();
"""

_TEMPLATE = (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width,initial-scale=1">'
    '<meta name="color-scheme" content="dark">'
    "<title>Sign in · AgentOS</title><style>@@CSS@@</style></head><body>"
    '<canvas id="scene" aria-hidden="true"></canvas><div class="veil"></div>'
    '<div class="page"><header class="top"><span class="brand">AgentOS</span>'
    '<span class="links"><span>Missions</span><span>Agents</span><span>Approvals</span>'
    '<span>Memory</span></span><span class="pill">Private · this computer</span></header>'
    '<section class="hero"><p class="eyebrow">Mission Control · Sign in</p>'
    '<h1 class="headline"><span>Your agents,</span><span>one orchestrator,</span>'
    "<span>one sign-in.</span></h1></section>"
    '<main class="panel">'
    '<h2>@@TITLE@@</h2><p class="lede">@@SUBTITLE@@</p>@@MESSAGE@@@@GOOGLE@@@@FORM@@'
    '<p class="who">@@WHO@@</p></main></div><script>@@SCRIPT@@</script></body></html>'
)


def render(*, title: str, subtitle: str, message: str, google: str, form: str, who: str) -> str:
    """The full sign-in page. Every argument is trusted HTML built by the caller."""
    parts = {
        "@@CSS@@": _CSS,
        "@@SCRIPT@@": _SCRIPT,
        "@@TITLE@@": title,
        "@@SUBTITLE@@": subtitle,
        "@@MESSAGE@@": message,
        "@@GOOGLE@@": google,
        "@@FORM@@": form,
        "@@WHO@@": who,
    }
    page = _TEMPLATE
    for key, value in parts.items():
        page = page.replace(key, value)
    return page
