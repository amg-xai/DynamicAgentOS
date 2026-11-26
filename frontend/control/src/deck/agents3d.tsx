// Agent creatures: a floating geometric body with a glowing eye that follows the camera
// (the gaze idea from the research site's creature.js) and a halo. All 61 agents are drawn
// with three instanced meshes; thinking swirls and done-bursts share two point clouds.
// Every state is tweened per frame from the reducer's (status, since).
import { useEffect, useMemo, useRef } from "react";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { accentOf } from "./palette";
import type { Placed } from "./layout";
import type { AgentStatus, DeckLive } from "./reducer";

const DONE_DECAY_MS = 5000;
const SWIRL_PER_AGENT = 8;
const SWIRL_MAX = 240;
const BURST_PER = 18;
const BURST_MAX = 360;

const STATUS_TINT: Partial<Record<AgentStatus, string>> = {
  waiting_approval: "#ffb020",
  done: "#34d399",
  failed: "#f43f5e",
};

export function effectiveStatus(status: AgentStatus | undefined, since: number, now: number): AgentStatus {
  if (!status) return "idle";
  if (status === "done" && now - since > DONE_DECAY_MS) return "idle";
  return status;
}

export default function Creatures({
  agents,
  live,
  stations,
  still,
  hovered,
  onHover,
  onSelect,
}: {
  agents: Placed[];
  live: DeckLive;
  stations: Record<string, THREE.Vector3>;
  still: boolean;
  hovered: string | null;
  onHover: (id: string | null, at?: { x: number; y: number }) => void;
  onSelect: (id: string) => void;
}) {
  const count = agents.length;
  const bodies = useRef<THREE.InstancedMesh>(null);
  const eyes = useRef<THREE.InstancedMesh>(null);
  const halos = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const colors = useMemo(() => agents.map((a) => new THREE.Color(accentOf(a.role)).multiplyScalar(0.5)), [agents]);
  const target = useMemo(() => new THREE.Color(), []);
  const eyeColor = useMemo(() => new THREE.Color(), []);
  const toCamera = useMemo(() => new THREE.Vector3(), []);
  const world = useMemo(() => new THREE.Vector3(), []);

  // Point clouds: thinking swirls and done bursts (one draw call each).
  const swirl = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SWIRL_MAX * 3), 3));
    g.setDrawRange(0, 0);
    return g;
  }, []);
  const burst = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(BURST_MAX * 3), 3));
    g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(BURST_MAX * 3), 3));
    return g;
  }, []);
  const particles = useRef<{ p: THREE.Vector3; v: THREE.Vector3; life: number; c: THREE.Color }[]>([]);
  const inverse = useMemo(() => new THREE.Matrix4(), []);
  const lean = useMemo(() => new THREE.Vector3(), []);
  const seenDone = useRef<Record<string, number>>({});
  useEffect(() => () => {
    swirl.dispose();
    burst.dispose();
  }, [swirl, burst]);

  useFrame(({ clock, camera }, delta) => {
    if (!bodies.current || !eyes.current || !halos.current) return;
    const t = clock.elapsedTime;
    const now = Date.now();
    const parent = bodies.current.parent;
    if (parent) inverse.copy(parent.matrixWorld).invert(); // once per frame, not per agent
    let swirlN = 0;
    const swirlPos = swirl.attributes.position.array as Float32Array;

    agents.forEach((agent, i) => {
      const state = live.agents[agent.id];
      const status = effectiveStatus(state?.status, state?.since ?? 0, now);
      const age = now - (state?.since ?? 0);
      const base = agent.pos;
      let x = base.x;
      let y = base.y + (still ? 0 : Math.sin(t * 1.6 + i * 1.3) * 0.05);
      let z = base.z;
      let scale = 1;

      // State poses.
      if (status === "queued") scale = 0.82;
      if (status === "waiting_approval" && !still) y += Math.abs(Math.sin(t * 5)) * 0.16; // hand-raise bounce
      if (status === "failed" && age < 1400 && !still) x += Math.sin(t * 70) * 0.05; // shake
      if (status === "using_tool" && state?.station && stations[state.station]) {
        lean.copy(stations[state.station]).sub(base).normalize().multiplyScalar(0.14);
        x += lean.x;
        z += lean.z;
      }
      if (agent.id === hovered) scale *= 1.25;

      // Colour: role accent, brighter when active, tinted for waiting / done / failed.
      target.set(STATUS_TINT[status] ?? accentOf(agent.role));
      const bright = status === "idle" ? 0.55 : status === "queued" ? 0.3 : status === "done" && age > 1500 ? 0.7 : 1.15;
      target.multiplyScalar(bright);
      if (status === "failed" && !still && Math.random() < 0.15) target.setRGB(1, 0.1, 0.2); // glitch
      colors[i].lerp(target, still ? 1 : Math.min(1, delta * 4));

      dummy.position.set(x, y, z);
      dummy.rotation.set(still ? 0 : t * 0.4 + i, still ? 0 : t * 0.6 + i, 0);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      bodies.current!.setMatrixAt(i, dummy.matrix);
      bodies.current!.setColorAt(i, colors[i]);

      // Eye: looks toward the camera; scans side to side while thinking.
      world.set(x, y, z);
      if (parent) parent.localToWorld(world);
      toCamera.copy(camera.position).sub(world).normalize();
      if (parent) toCamera.transformDirection(inverse);
      const scan = (status === "thinking" || status === "using_tool") && !still ? Math.sin(t * 5 + i) * 0.06 : 0;
      dummy.position.set(x + toCamera.x * 0.2 + scan, y + 0.03 + toCamera.y * 0.1, z + toCamera.z * 0.2);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(status === "queued" ? 0.6 : status === "idle" ? 0.85 : 1);
      dummy.updateMatrix();
      eyes.current!.setMatrixAt(i, dummy.matrix);
      eyeColor.set(status === "failed" ? "#ff4d6d" : status === "waiting_approval" ? "#ffd27a" : "#ffffff").multiplyScalar(status === "queued" ? 0.35 : status === "idle" ? 0.7 : 1.6);
      eyes.current!.setColorAt(i, eyeColor);

      // Halo under the body: a wide pulse while waiting, steady otherwise.
      dummy.position.set(x, base.y - 0.32, z);
      dummy.rotation.set(-Math.PI / 2, 0, 0);
      const pulse = status === "waiting_approval" && !still ? 1 + Math.sin(t * 4) * 0.25 : 1;
      dummy.scale.setScalar((status === "queued" ? 0.75 : 1) * pulse);
      dummy.updateMatrix();
      halos.current!.setMatrixAt(i, dummy.matrix);
      halos.current!.setColorAt(i, colors[i]);

      // Thinking swirl.
      if ((status === "thinking" || status === "using_tool") && !still && swirlN + SWIRL_PER_AGENT <= SWIRL_MAX) {
        for (let k = 0; k < SWIRL_PER_AGENT; k++) {
          const a = t * 3 + (k / SWIRL_PER_AGENT) * Math.PI * 2 + i;
          swirlPos[swirlN * 3] = x + Math.cos(a) * 0.36;
          swirlPos[swirlN * 3 + 1] = y + Math.sin(a * 1.7) * 0.12;
          swirlPos[swirlN * 3 + 2] = z + Math.sin(a) * 0.36;
          swirlN++;
        }
      }

      // Done: one confetti burst per completion.
      if (state?.status === "done" && seenDone.current[agent.id] !== state.since && age < 800) {
        seenDone.current[agent.id] = state.since;
        if (!still) {
          for (let k = 0; k < BURST_PER; k++) {
            if (particles.current.length >= BURST_MAX) particles.current.shift();
            particles.current.push({
              p: new THREE.Vector3(x, y, z),
              v: new THREE.Vector3((Math.random() - 0.5) * 2.2, Math.random() * 2.4 + 0.6, (Math.random() - 0.5) * 2.2),
              life: 1.2,
              c: new THREE.Color().setHSL(Math.random(), 0.9, 0.62),
            });
          }
        }
      }
    });

    bodies.current.instanceMatrix.needsUpdate = true;
    eyes.current.instanceMatrix.needsUpdate = true;
    halos.current.instanceMatrix.needsUpdate = true;
    if (bodies.current.instanceColor) bodies.current.instanceColor.needsUpdate = true;
    if (eyes.current.instanceColor) eyes.current.instanceColor.needsUpdate = true;
    if (halos.current.instanceColor) halos.current.instanceColor.needsUpdate = true;
    swirl.setDrawRange(0, swirlN);
    swirl.attributes.position.needsUpdate = true;

    // Burst physics.
    const bp = burst.attributes.position.array as Float32Array;
    const bc = burst.attributes.color.array as Float32Array;
    particles.current = particles.current.filter((q) => (q.life -= delta) > 0);
    particles.current.forEach((q, n) => {
      q.v.y -= delta * 3.2;
      q.p.addScaledVector(q.v, delta);
      bp[n * 3] = q.p.x;
      bp[n * 3 + 1] = q.p.y;
      bp[n * 3 + 2] = q.p.z;
      const fade = Math.min(1, q.life * 1.5);
      bc[n * 3] = q.c.r * fade;
      bc[n * 3 + 1] = q.c.g * fade;
      bc[n * 3 + 2] = q.c.b * fade;
    });
    burst.setDrawRange(0, particles.current.length);
    burst.attributes.position.needsUpdate = true;
    burst.attributes.color.needsUpdate = true;
  });

  const hover = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (e.instanceId === undefined) return;
    onHover(agents[e.instanceId].id, { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY });
  };

  return (
    <group>
      <instancedMesh
        ref={bodies}
        args={[undefined, undefined, count]}
        onPointerMove={hover}
        onPointerOut={() => onHover(null)}
        onClick={(e) => {
          e.stopPropagation();
          if (e.instanceId !== undefined) onSelect(agents[e.instanceId].id);
        }}
      >
        <dodecahedronGeometry args={[0.2, 0]} />
        <meshStandardMaterial color="#ffffff" emissive="#000000" roughness={0.3} metalness={0.5} toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={eyes} args={[undefined, undefined, count]} raycast={() => null}>
        <sphereGeometry args={[0.07, 12, 12]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={halos} args={[undefined, undefined, count]} raycast={() => null}>
        <torusGeometry args={[0.28, 0.012, 6, 40]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.7} toneMapped={false} />
      </instancedMesh>
      <points geometry={swirl}>
        <pointsMaterial size={0.05} color="#e9d5ff" transparent opacity={0.9} depthWrite={false} toneMapped={false} />
      </points>
      <points geometry={burst}>
        <pointsMaterial size={0.09} vertexColors transparent opacity={0.95} depthWrite={false} toneMapped={false} />
      </points>
    </group>
  );
}
