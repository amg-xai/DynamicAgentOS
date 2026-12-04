// The focused mission's task graph in 3D: one glowing node above the agent doing each
// task, dependency edges between them (dashed while pending, solid once the source is
// done), and packets that run along an edge when output is handed to the next task.
// Nodes reveal one by one in dependency order when a mission unfolds.
import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useLabelPortal } from "./labelPortal";
import { Html, Line } from "@react-three/drei";
import * as THREE from "three";
import type { Task } from "@/api";
import { effectiveStatus } from "./agents3d";
import type { Placed } from "./layout";
import { topoOrder } from "./order";
import type { AgentStatus, DeckLive } from "./reducer";

const NODE_COLOR: Record<AgentStatus, string> = {
  idle: "#64748b",
  queued: "#64748b",
  thinking: "#8b5cf6",
  using_tool: "#3df5ff",
  waiting_approval: "#ffb020",
  done: "#34d399",
  failed: "#f43f5e",
};
const LIFT = new THREE.Vector3(0, 1.05, 0);
const HANDOFF_MS = 1600;

/** A task's state: its agent's live state when known, otherwise the stored task status. */
function taskState(task: Task, live: DeckLive, now: number): AgentStatus {
  const state = live.agents[task.agent_id];
  if (state) {
    const s = effectiveStatus(state.status, state.since, now);
    return s === "idle" && task.status === "COMPLETED" ? "done" : s;
  }
  const map: Record<string, AgentStatus> = { COMPLETED: "done", RUNNING: "thinking", WAITING_APPROVAL: "waiting_approval", FAILED: "failed", BLOCKED: "failed" };
  return map[task.status] ?? "queued";
}

function Node({ pos, color, title, pulse }: { pos: THREE.Vector3; color: string; title: string; pulse: boolean }) {
  const portal = useLabelPortal();
  const mesh = useRef<THREE.Mesh>(null);
  const tint = useMemo(() => new THREE.Color(color), [color]);
  useFrame(({ clock }, delta) => {
    if (!mesh.current) return;
    const m = mesh.current.material as THREE.MeshBasicMaterial;
    m.color.lerp(tint, Math.min(1, delta * 5));
    const s = pulse ? 1 + Math.sin(clock.elapsedTime * 5) * 0.2 : 1;
    mesh.current.scale.setScalar(s);
    mesh.current.rotation.y += delta * 0.8;
  });
  return (
    <group position={pos}>
      <mesh ref={mesh}>
        <icosahedronGeometry args={[0.11, 0]} />
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
      <Html portal={portal} center position={[0, 0.24, 0]} distanceFactor={10} zIndexRange={[3, 0]} pointerEvents="none">
        <div className="select-none whitespace-nowrap rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-slate-100" style={{ boxShadow: `inset 0 0 0 1px ${color}66` }}>
          {title}
        </div>
      </Html>
    </group>
  );
}

function Edge({ from, to, solid, color, handoffAt, still }: { from: THREE.Vector3; to: THREE.Vector3; solid: boolean; color: string; handoffAt: number | null; still: boolean }) {
  const curve = useMemo(() => {
    const mid = from.clone().lerp(to, 0.5).add(new THREE.Vector3(0, 0.7, 0));
    return new THREE.QuadraticBezierCurve3(from, mid, to);
  }, [from, to]);
  const points = useMemo(() => curve.getPoints(24), [curve]);
  const packet = useRef<THREE.Mesh>(null);
  useFrame(() => {
    if (!packet.current) return;
    const age = handoffAt === null ? Infinity : Date.now() - handoffAt;
    packet.current.visible = !still && age < HANDOFF_MS;
    if (packet.current.visible) packet.current.position.copy(curve.getPoint(age / HANDOFF_MS));
  });
  return (
    <group>
      <Line points={points} color={color} lineWidth={solid ? 2.2 : 1.4} transparent opacity={solid ? 0.95 : 0.55} dashed={!solid} dashSize={0.18} gapSize={0.12} toneMapped={false} />
      <mesh ref={packet} visible={false}>
        <sphereGeometry args={[0.07, 10, 10]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </mesh>
    </group>
  );
}

export default function TaskGraph({ tasks, placed, live, revealed, still }: { tasks: Task[]; placed: Map<string, Placed>; live: DeckLive; revealed: number; still: boolean }) {
  const order = useMemo(() => topoOrder(tasks), [tasks]);
  const shown = new Set(order.slice(0, revealed));
  const now = Date.now();
  const pos = (task: Task) => {
    const agent = placed.get(task.agent_id);
    return agent ? agent.pos.clone().add(LIFT) : null;
  };
  return (
    <group>
      {tasks.flatMap((task) => {
        const to = pos(task);
        if (!to || !shown.has(task.id)) return [];
        return task.dependencies.map((dep) => {
          const source = tasks.find((t) => t.id === dep);
          const from = source ? pos(source) : null;
          if (!source || !from || !shown.has(dep)) return null;
          const sourceDone = taskState(source, live, now) === "done";
          const target = live.agents[task.agent_id];
          // Output passed on: the target woke up (queued -> running) right after the source finished.
          const handoff = sourceDone && target && (target.status === "thinking" || target.status === "using_tool" || target.status === "queued") ? target.since : null;
          return <Edge key={`${dep}->${task.id}`} from={from} to={to} solid={sourceDone} color={sourceDone ? "#34d399" : "#64748b"} handoffAt={handoff} still={still} />;
        });
      })}
      {tasks.map((task) => {
        const p = pos(task);
        if (!p || !shown.has(task.id)) return null;
        const state = taskState(task, live, now);
        return <Node key={task.id} pos={p} color={NODE_COLOR[state]} title={task.title} pulse={!still && (state === "thinking" || state === "using_tool" || state === "waiting_approval")} />;
      })}
    </group>
  );
}
