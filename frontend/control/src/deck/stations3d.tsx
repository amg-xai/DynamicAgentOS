// Tool stations on the deck's rim, and the energy beams agents send to them. A beam exists
// only while the reducer says an agent is in a logged tool call (or the scheduler's logged
// solver step); packets run along it and the pod flashes when the call lands.
import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useLabelPortal } from "./labelPortal";
import { Html, Line } from "@react-three/drei";
import * as THREE from "three";
import ActivityIcon from "@/components/ActivityIcon";
import type { Placed } from "./layout";
import { accentOf } from "./palette";
import type { DeckLive } from "./reducer";
import { STATIONS, type StationMode } from "./stations";

const MODE_COLOR: Record<StationMode, string> = { OFFLINE: "#94a3b8", FREE: "#3df5ff", LIVE: "#f43f5e", LOCAL: "#a78bfa" };
const FLASH_MS = 900;

function Pod({ id, pos, label, icon, mode, hitAt, still }: { id: string; pos: THREE.Vector3; label: string; icon: string; mode: StationMode; hitAt: number; still: boolean }) {
  const portal = useLabelPortal();
  const glow = useRef<THREE.Mesh>(null);
  const shell = useRef<THREE.Mesh>(null);
  useFrame(({ clock }, delta) => {
    const flash = Math.max(0, 1 - (Date.now() - hitAt) / FLASH_MS);
    if (glow.current) {
      const m = glow.current.material as THREE.MeshBasicMaterial;
      m.opacity = 0.35 + flash * 0.65;
      glow.current.scale.setScalar(1 + flash * 0.6);
    }
    if (shell.current && !still) shell.current.rotation.y += delta * (0.3 + flash * 4);
    if (shell.current && !still) shell.current.position.y = Math.sin(clock.elapsedTime * 1.1 + pos.x) * 0.06;
  });
  return (
    <group position={pos}>
      <mesh ref={shell}>
        <octahedronGeometry args={[0.34, 0]} />
        <meshStandardMaterial color="#111827" emissive={MODE_COLOR[mode]} emissiveIntensity={0.35} metalness={0.6} roughness={0.25} flatShading transparent opacity={0.9} />
      </mesh>
      <mesh ref={glow} position={[0, -0.55, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.28, 0.42, 32]} />
        <meshBasicMaterial color={MODE_COLOR[mode]} transparent opacity={0.35} toneMapped={false} side={THREE.DoubleSide} />
      </mesh>
      <Html portal={portal} center position={[0, 0.62, 0]} distanceFactor={11} zIndexRange={[5, 0]} pointerEvents="none">
        <div data-station={id} className="flex select-none flex-col items-center gap-0.5 whitespace-nowrap">
          <span className="flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-slate-100">
            <ActivityIcon name={icon} size={12} />
            {label}
          </span>
          <span className="rounded px-1 font-mono text-[9px] font-bold tracking-widest" style={{ color: MODE_COLOR[mode], background: `${MODE_COLOR[mode]}22` }}>
            {mode}
          </span>
        </div>
      </Html>
    </group>
  );
}

function Beam({ from, to, color, still }: { from: THREE.Vector3; to: THREE.Vector3; color: string; still: boolean }) {
  const curve = useMemo(() => {
    const mid = from.clone().lerp(to, 0.5).add(new THREE.Vector3(0, 1.1, 0));
    return new THREE.QuadraticBezierCurve3(from, mid, to);
  }, [from, to]);
  const points = useMemo(() => curve.getPoints(28), [curve]);
  const packets = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!packets.current) return;
    packets.current.children.forEach((packet, k) => {
      const u = still ? 0.5 : (clock.elapsedTime * 0.9 + k / 3) % 1;
      packet.position.copy(curve.getPoint(u));
    });
  });
  return (
    <group>
      <Line points={points} color={color} lineWidth={2} transparent opacity={0.85} toneMapped={false} dashed dashSize={0.25} gapSize={0.12} />
      <group ref={packets}>
        {[0, 1, 2].map((k) => (
          <mesh key={k}>
            <sphereGeometry args={[0.06, 8, 8]} />
            <meshBasicMaterial color="#ffffff" toneMapped={false} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

export default function Stations({
  positions,
  modes,
  live,
  agents,
  still,
}: {
  positions: Record<string, THREE.Vector3>;
  modes: Record<string, StationMode>;
  live: DeckLive;
  agents: Placed[];
  still: boolean;
}) {
  const busy = agents.filter((a) => {
    const s = live.agents[a.id];
    return s?.status === "using_tool" && s.station && positions[s.station];
  });
  return (
    <group>
      {STATIONS.map((s) => (
        <Pod key={s.id} id={s.id} pos={positions[s.id]} label={s.label} icon={s.icon} mode={modes[s.id] ?? "OFFLINE"} hitAt={live.stationHits[s.id] ?? 0} still={still} />
      ))}
      {busy.slice(0, 8).map((a) => (
        <Beam key={`${a.id}-${live.agents[a.id].since}`} from={a.pos} to={positions[live.agents[a.id].station!]} color={accentOf(a.role)} still={still} />
      ))}
    </group>
  );
}
