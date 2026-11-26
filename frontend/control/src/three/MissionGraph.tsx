// 3D mission graph: tasks are glass nodes, dependencies are light beams, energy particles
// travel along beams while the mission runs. Lazy-loaded; never rendered in Performance mode.
import { useMemo, useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Html, Line, OrbitControls } from "@react-three/drei";
import { Bloom, ChromaticAberration, EffectComposer, Vignette } from "@react-three/postprocessing";
import { BlendFunction } from "postprocessing";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { Task } from "@/api";
import { STATUS_COLOR } from "@/ui";

type Layout = Map<string, THREE.Vector3>;

function layout(tasks: Task[]): Layout {
  const depth = new Map<string, number>();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const visit = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const deps = byId.get(id)?.dependencies ?? [];
    const d = deps.length ? Math.max(...deps.map((x) => visit(x, seen))) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  tasks.forEach((t) => visit(t.id, new Set()));
  const layers = new Map<number, string[]>();
  tasks.forEach((t) => layers.set(depth.get(t.id)!, [...(layers.get(depth.get(t.id)!) ?? []), t.id]));
  const maxDepth = Math.max(0, ...layers.keys());
  const result: Layout = new Map();
  layers.forEach((ids, d) => {
    ids.forEach((id, i) => {
      const y = (i - (ids.length - 1) / 2) * 1.9;
      const z = Math.sin(i * 1.7 + d) * 0.9;
      result.set(id, new THREE.Vector3((d - maxDepth / 2) * 2.8, y, z));
    });
  });
  return result;
}

function Node({ task, position, selected, onSelect }: { task: Task; position: THREE.Vector3; selected: boolean; onSelect: () => void }) {
  const mesh = useRef<THREE.Mesh>(null);
  const halo = useRef<THREE.Mesh>(null);
  const color = STATUS_COLOR[task.status] ?? "#94a3b8";
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (mesh.current) {
      mesh.current.rotation.y = t * 0.4;
      mesh.current.rotation.x = Math.sin(t * 0.3) * 0.2;
      const pulse = task.status === "RUNNING" ? 1 + Math.sin(t * 6) * 0.08 : 1;
      mesh.current.scale.setScalar((selected ? 1.2 : 1) * pulse);
    }
    if (halo.current) {
      halo.current.rotation.z = t * 0.8;
      const material = halo.current.material as THREE.MeshBasicMaterial;
      material.opacity = 0.5 + Math.sin(t * 4) * 0.3;
    }
  });
  return (
    <group position={position}>
      <mesh
        ref={mesh}
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
        }}
        onPointerOver={() => (document.body.style.cursor = "pointer")}
        onPointerOut={() => (document.body.style.cursor = "")}
      >
        <icosahedronGeometry args={[0.55, 1]} />
        <meshPhysicalMaterial color={color} emissive={color} emissiveIntensity={selected ? 1.4 : 0.7} roughness={0.15} metalness={0.1} transmission={0.4} thickness={0.6} clearcoat={1} flatShading />
      </mesh>
      {task.status === "WAITING_APPROVAL" && (
        <mesh ref={halo}>
          <torusGeometry args={[0.85, 0.03, 8, 64]} />
          <meshBasicMaterial color="#ffb020" transparent toneMapped={false} />
        </mesh>
      )}
      <Html center position={[0, -0.95, 0]} distanceFactor={9} zIndexRange={[10, 0]}>
        <div className="pointer-events-none whitespace-nowrap rounded-md bg-black/60 px-2 py-0.5 text-center font-mono text-[11px] text-white">
          {task.title}
        </div>
      </Html>
    </group>
  );
}

function Beam({ from, to, active }: { from: THREE.Vector3; to: THREE.Vector3; active: boolean }) {
  const curve = useMemo(() => {
    const mid = from.clone().lerp(to, 0.5).add(new THREE.Vector3(0, 0, 0.8));
    return new THREE.QuadraticBezierCurve3(from, mid, to);
  }, [from, to]);
  const points = useMemo(() => curve.getPoints(32), [curve]);
  const sparks = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!sparks.current) return;
    const t = clock.getElapsedTime();
    sparks.current.children.forEach((child, i) => {
      child.position.copy(curve.getPoint((t * 0.45 + i / 3) % 1));
    });
  });
  return (
    <>
      <Line points={points} color={active ? "#8b5cf6" : "#3df5ff"} lineWidth={active ? 2.2 : 1.2} transparent opacity={active ? 0.9 : 0.45} toneMapped={false} />
      {active && (
        <group ref={sparks}>
          {[0, 1, 2].map((i) => (
            <mesh key={i}>
              <sphereGeometry args={[0.07, 12, 12]} />
              <meshBasicMaterial color="#e9d5ff" toneMapped={false} />
            </mesh>
          ))}
        </group>
      )}
    </>
  );
}

function Rig({ target, idle }: { target: THREE.Vector3 | null; idle: boolean }) {
  const controls = useRef<OrbitControlsImpl>(null);
  useFrame(() => {
    if (!controls.current) return;
    controls.current.target.lerp(target ?? new THREE.Vector3(), 0.06);
    controls.current.update();
  });
  return <OrbitControls ref={controls} enablePan={false} autoRotate={idle} autoRotateSpeed={0.6} minDistance={4} maxDistance={22} enableDamping />;
}

function Starfield() {
  const geometry = useMemo(() => {
    const positions = new Float32Array(900 * 3);
    for (let i = 0; i < positions.length; i++) positions[i] = (Math.random() - 0.5) * 60;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    return g;
  }, []);
  return (
    <points geometry={geometry}>
      <pointsMaterial size={0.05} color="#9fb4ff" transparent opacity={0.6} />
    </points>
  );
}

export default function MissionGraph({ tasks, selected, onSelect, running }: { tasks: Task[]; selected: string | null; onSelect: (id: string | null) => void; running: boolean }) {
  const positions = useMemo(() => layout(tasks), [tasks]);
  const target = selected ? positions.get(selected) ?? null : null;
  return (
    <Canvas camera={{ position: [0, 1.5, 11], fov: 50 }} dpr={[1, 1.5]} onPointerMissed={() => onSelect(null)} gl={{ antialias: true, alpha: true }}>
      <ambientLight intensity={0.4} />
      <pointLight position={[6, 6, 6]} intensity={60} color="#3df5ff" />
      <pointLight position={[-6, -4, 4]} intensity={50} color="#8b5cf6" />
      <Starfield />
      {tasks.flatMap((t) =>
        t.dependencies
          .filter((d) => positions.has(d))
          .map((d) => {
            const source = tasks.find((x) => x.id === d)!;
            const active = running && source.status === "COMPLETED" && (t.status === "RUNNING" || t.status === "READY");
            return <Beam key={`${d}->${t.id}`} from={positions.get(d)!} to={positions.get(t.id)!} active={active || t.status === "RUNNING"} />;
          }),
      )}
      {tasks.map((t) => (
        <Node key={t.id} task={t} position={positions.get(t.id)!} selected={selected === t.id} onSelect={() => onSelect(t.id)} />
      ))}
      <Rig target={target} idle={!selected} />
      <EffectComposer>
        <Bloom intensity={1.1} luminanceThreshold={0.2} luminanceSmoothing={0.3} mipmapBlur />
        <ChromaticAberration blendFunction={BlendFunction.NORMAL} offset={new THREE.Vector2(0.0006, 0.0006)} radialModulation={false} modulationOffset={0} />
        <Vignette eskil={false} offset={0.2} darkness={0.75} />
      </EffectComposer>
    </Canvas>
  );
}
