// Records for the Roles screen: every role is an album with its own stage colour, a
// duotone cover (an abstract profile with light trails) and a vinyl disc that carries
// the same art under its grooves, with a black centre label.
import type { Role } from "@/api";
import { lookOf } from "@/roles";

/** Flat, bold stage colours, one per role (the screen floods to this colour). */
const STAGE: Record<string, string> = {
  developer: "#2337c6",
  creator: "#8e0f4f",
  student: "#a4d63b",
  mail: "#1474c4",
  shopping: "#f6c40c",
  trip: "#0c8c80",
  home: "#d2460f",
  assistant: "#5a35c9",
  food: "#c41c3b",
};
const FALLBACK = [
  "#2337c6",
  "#d2460f",
  "#a4d63b",
  "#8e0f4f",
  "#f6c40c",
  "#0c8c80",
];

export function stageOf(roleId: string, index = 0): string {
  return STAGE[roleId] ?? FALLBACK[index % FALLBACK.length];
}

/** Dark ink on light stages, white on dark ones. */
export function inkOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#14121c" : "#ffffff";
}

export const shortName = (role: Role) => role.name.split(" (")[0];

const HEAD =
  "M64 200C66 176 58 162 60 142C46 130 42 104 54 78C68 46 108 32 138 46C160 57 168 82 162 100L174 120C176 125 172 128 167 128L165 139C168 143 163 146 160 146C163 153 158 160 150 160C139 160 132 165 132 180L134 200Z";

/** A duotone cover: a glowing profile with light trails streaming back from it. */
export function RoleCover({ role, index }: { role: Role; index: number }) {
  const stage = stageOf(role.id, index);
  const look = lookOf(role.id);
  const id = `vn-${role.id}`;
  const flip = index % 2 === 1;
  const trails = 5 + (index % 3);
  return (
    <svg viewBox="0 0 200 200" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <radialGradient id={`${id}-bg`} cx="0.6" cy="0.4" r="0.8">
          <stop offset="0" stopColor={stage} stopOpacity="0.55" />
          <stop offset="0.6" stopColor="#120f1c" />
          <stop offset="1" stopColor="#07060b" />
        </radialGradient>
        <linearGradient id={`${id}-skin`} x1="0.2" y1="0" x2="0.9" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="0.35" stopColor={look.color} />
          <stop offset="1" stopColor={stage} />
        </linearGradient>
      </defs>
      <rect width="200" height="200" fill={`url(#${id}-bg)`} />
      <g transform={flip ? "translate(200 0) scale(-1 1)" : undefined}>
        {Array.from({ length: trails }, (_, i) => {
          const y = 58 + i * 15;
          return (
            <path
              key={i}
              d={`M${92 - i * 3} ${y}C${60 - i * 6} ${y - 18 + i * 4} ${30} ${y + 24 - i * 2} -10 ${y + 6 + i * 5}`}
              stroke={i % 2 ? look.color : stage}
              strokeWidth={4 - i * 0.4}
              strokeLinecap="round"
              fill="none"
              opacity={0.85 - i * 0.08}
            />
          );
        })}
        <path d={HEAD} fill={`url(#${id}-skin)`} />
        <path
          d="M112 82C124 74 140 76 150 86"
          stroke="#120f1c"
          strokeWidth="3"
          strokeLinecap="round"
          fill="none"
          opacity="0.55"
        />
        <circle cx="96" cy="108" r="10" fill={stage} opacity="0.8" />
      </g>
    </svg>
  );
}

/** A vinyl record with the role's art under the grooves and a black centre label. */
export function Disc({
  role,
  index,
  spin = false,
}: {
  role: Role;
  index: number;
  spin?: boolean;
}) {
  return (
    <span className="vn-disc" data-spin={spin || undefined}>
      <span className="vn-disc-art">
        <RoleCover role={role} index={index} />
      </span>
      <span className="vn-grooves" />
      <span className="vn-label">
        <b>{shortName(role)}</b>
        <i>AgentOS</i>
        <i>{role.agents.length} agents</i>
      </span>
    </span>
  );
}
