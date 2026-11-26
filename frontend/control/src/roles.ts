// Visual identity per role (colour + glyph). Role data itself always comes from GET /roles.
export const ROLE_LOOK: Record<string, { color: string; glyph: string }> = {
  developer: { color: "#3df5ff", glyph: "</>" },
  creator: { color: "#f472b6", glyph: "✦" },
  student: { color: "#a3e635", glyph: "∑" },
  mail: { color: "#60a5fa", glyph: "@" },
  shopping: { color: "#fbbf24", glyph: "₹" },
  trip: { color: "#2dd4bf", glyph: "✈" },
  home: { color: "#fb923c", glyph: "⌂" },
  assistant: { color: "#a78bfa", glyph: "◎" },
  food: { color: "#f97316", glyph: "◍" },
};

export const lookOf = (roleId: string) => ROLE_LOOK[roleId] ?? { color: "#94a3b8", glyph: "•" };

/** A generated tile image (data: URL, allowed by the page CSP) for the 3D role sphere. */
export function roleImage(roleId: string, name: string): string {
  const { color, glyph } = lookOf(roleId);
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const bg = ctx.createRadialGradient(size * 0.35, size * 0.3, 10, size / 2, size / 2, size * 0.75);
  bg.addColorStop(0, color);
  bg.addColorStop(0.55, "#1a1033");
  bg.addColorStop(1, "#05060a");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  for (let i = 0; i <= size; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = color;
  ctx.shadowBlur = 40;
  ctx.font = "bold 180px 'Space Grotesk Variable', sans-serif";
  ctx.fillText(glyph, size / 2, size * 0.44);
  ctx.shadowBlur = 0;
  ctx.font = "600 40px 'Space Grotesk Variable', sans-serif";
  ctx.fillText(name.split(" (")[0], size / 2, size * 0.8);
  return canvas.toDataURL("image/png");
}
