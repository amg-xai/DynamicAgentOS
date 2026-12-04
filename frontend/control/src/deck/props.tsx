// One procedural prop per role, floating at its sector's edge. A prop idles slowly and
// comes alive while that role's agents are working (level 0..1 from the reducer).
// Each prop is a few meshes (instanced where repeated) to keep the draw-call budget.
import { useLayoutEffect, useMemo, useRef, type ReactElement } from "react";
import { useFrame } from "@react-three/fiber";
import { useLabelPortal } from "./labelPortal";
import { Html } from "@react-three/drei";
import * as THREE from "three";
import { SCHEDULER_ACCENT, accentOf } from "./palette";

type PropProps = { color: string; level: number; still: boolean };

function useSpin(still: boolean, level: number, base = 0.4) {
  const ref = useRef<THREE.Group>(null);
  useFrame((_, delta) => {
    if (!still && ref.current) ref.current.rotation.y += delta * (base + level * 2);
  });
  return ref;
}

const glow = (color: string, opacity = 1) => <meshBasicMaterial color={color} transparent opacity={opacity} toneMapped={false} />;

function Trip({ color, level, still }: PropProps) {
  const globe = useSpin(still, level, 0.3);
  const plane = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (!plane.current) return;
    const a = still ? 0.6 : clock.elapsedTime * (0.6 + level * 1.8);
    plane.current.position.set(Math.cos(a) * 0.62, 0.15 + Math.sin(a * 2) * 0.12, Math.sin(a) * 0.62);
    plane.current.rotation.set(0, -a, Math.PI / 2);
  });
  return (
    <group>
      <group ref={globe}>
        <mesh>
          <sphereGeometry args={[0.34, 20, 14]} />
          <meshStandardMaterial color="#0b1624" emissive={color} emissiveIntensity={0.25 + level * 0.5} />
        </mesh>
        <mesh>
          <sphereGeometry args={[0.36, 12, 8]} />
          <meshBasicMaterial color={color} wireframe transparent opacity={0.5} toneMapped={false} />
        </mesh>
      </group>
      <mesh rotation={[Math.PI / 2.4, 0, 0]}>
        <torusGeometry args={[0.62, 0.006, 4, 60, Math.PI * 1.5]} />
        {glow(color, 0.5)}
      </mesh>
      <mesh ref={plane}>
        <coneGeometry args={[0.06, 0.18, 3]} />
        {glow("#ffffff")}
      </mesh>
    </group>
  );
}

function Shopping({ color, level, still }: PropProps) {
  const tags = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  useFrame(({ clock }) => {
    if (!tags.current) return;
    for (let i = 0; i < 4; i++) {
      // Tags lift from the cart and land on the rack (a comparison), faster when active.
      const u = still ? i / 4 : (clock.elapsedTime * (0.25 + level * 0.9) + i / 4) % 1;
      dummy.position.set(-0.28 + u * 0.6, 0.05 + Math.sin(u * Math.PI) * 0.45, 0);
      dummy.rotation.set(0, 0, u * Math.PI);
      dummy.updateMatrix();
      tags.current.setMatrixAt(i, dummy.matrix);
    }
    tags.current.instanceMatrix.needsUpdate = true;
  });
  return (
    <group>
      <mesh position={[-0.3, -0.12, 0]}>
        <boxGeometry args={[0.32, 0.2, 0.22]} />
        <meshStandardMaterial color="#1a0b22" emissive={color} emissiveIntensity={0.35 + level * 0.5} wireframe />
      </mesh>
      <mesh position={[0.36, 0.05, 0]}>
        <boxGeometry args={[0.04, 0.6, 0.3]} />
        {glow(color, 0.6)}
      </mesh>
      <instancedMesh ref={tags} args={[undefined, undefined, 4]}>
        <planeGeometry args={[0.11, 0.07]} />
        <meshBasicMaterial color="#ffd6fb" side={THREE.DoubleSide} toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function Home({ color, level, still }: PropProps) {
  const windows = useRef<THREE.InstancedMesh>(null);
  const nodes = useRef<THREE.InstancedMesh>(null);
  const tint = useMemo(() => new THREE.Color(), []);
  useLayoutEffect(() => {
    const d = new THREE.Object3D();
    [[-0.1, 0.02], [0.1, 0.02], [-0.1, -0.12], [0.1, -0.12]].forEach(([x, y], i) => {
      d.position.set(x, y, 0.151);
      d.updateMatrix();
      windows.current!.setMatrixAt(i, d.matrix);
    });
    [0, 1, 2].forEach((i) => {
      const a = (i / 3) * Math.PI * 2;
      d.position.set(Math.cos(a) * 0.45, -0.15, Math.sin(a) * 0.45);
      d.updateMatrix();
      nodes.current!.setMatrixAt(i, d.matrix);
    });
  }, []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    for (let i = 0; i < 4; i++) {
      const on = level > 0 && !still ? Math.sin(t * 2 + i * 1.7) > -0.2 : i === 0;
      windows.current!.setColorAt(i, tint.set(on ? "#fff1b8" : "#1f2937"));
    }
    for (let i = 0; i < 3; i++) {
      const blink = still ? 0.6 : 0.4 + Math.max(0, Math.sin(t * (2 + level * 6) + i * 2)) * 0.8;
      nodes.current!.setColorAt(i, tint.set(color).multiplyScalar(blink));
    }
    if (windows.current!.instanceColor) windows.current!.instanceColor.needsUpdate = true;
    if (nodes.current!.instanceColor) nodes.current!.instanceColor.needsUpdate = true;
  });
  return (
    <group>
      <mesh>
        <boxGeometry args={[0.4, 0.32, 0.3]} />
        <meshStandardMaterial color="#0d1f17" emissive={color} emissiveIntensity={0.15} />
      </mesh>
      <mesh position={[0, 0.27, 0]} rotation={[0, Math.PI / 4, 0]}>
        <coneGeometry args={[0.33, 0.22, 4]} />
        <meshStandardMaterial color="#0d1f17" emissive={color} emissiveIntensity={0.35} flatShading />
      </mesh>
      <instancedMesh ref={windows} args={[undefined, undefined, 4]}>
        <planeGeometry args={[0.08, 0.08]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={nodes} args={[undefined, undefined, 3]}>
        <sphereGeometry args={[0.04, 8, 8]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function Mail({ color, level, still }: PropProps) {
  const envelopes = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tint = useMemo(() => new THREE.Color(), []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    for (let i = 0; i < 6; i++) {
      // Envelopes drop through the funnel and land on one of two stacks.
      const u = still ? 1 : (t * (0.2 + level * 0.8) + i / 6) % 1;
      const stack = i % 2 ? 0.2 : -0.2;
      const x = u < 0.6 ? Math.sin(i * 2.1) * 0.25 * (1 - u / 0.6) : stack * ((u - 0.6) / 0.4);
      dummy.position.set(x, 0.55 - u * 0.85, 0);
      dummy.rotation.set(0, 0, (1 - u) * 0.6 * (i % 2 ? 1 : -1));
      dummy.updateMatrix();
      envelopes.current!.setMatrixAt(i, dummy.matrix);
      envelopes.current!.setColorAt(i, tint.set(i === 0 && level > 0 ? "#f43f5e" : "#e0fbff")); // urgent glows red
    }
    envelopes.current!.instanceMatrix.needsUpdate = true;
    if (envelopes.current!.instanceColor) envelopes.current!.instanceColor.needsUpdate = true;
  });
  return (
    <group>
      <mesh position={[0, 0.15, 0]} rotation={[Math.PI, 0, 0]}>
        <coneGeometry args={[0.3, 0.32, 24, 1, true]} />
        <meshBasicMaterial color={color} wireframe transparent opacity={0.5} toneMapped={false} />
      </mesh>
      <instancedMesh ref={envelopes} args={[undefined, undefined, 6]}>
        <boxGeometry args={[0.14, 0.09, 0.01]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function Scheduler({ level, still }: PropProps) {
  const ring = useSpin(still, level, 0.25);
  const blocks = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    for (let i = 0; i < 10; i++) {
      // Blocks snap from an outer orbit into their time slot on the ring.
      const a = (i / 10) * Math.PI * 2;
      const snap = still ? 1 : Math.min(1, Math.max(0, Math.sin(t * (0.6 + level * 1.6) + i * 0.7) * 1.4 + 0.4));
      const r = 0.42 + (1 - snap) * 0.25;
      dummy.position.set(Math.cos(a) * r, (1 - snap) * 0.2, Math.sin(a) * r);
      dummy.rotation.set(0, -a, 0);
      dummy.updateMatrix();
      blocks.current!.setMatrixAt(i, dummy.matrix);
    }
    blocks.current!.instanceMatrix.needsUpdate = true;
  });
  return (
    <group ref={ring}>
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.42, 0.02, 6, 48]} />
        {glow(SCHEDULER_ACCENT)}
      </mesh>
      <instancedMesh ref={blocks} args={[undefined, undefined, 10]}>
        <boxGeometry args={[0.1, 0.06, 0.05]} />
        <meshBasicMaterial color="#c4b5fd" toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function Developer({ color, level, still }: PropProps) {
  const cursor = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (cursor.current) cursor.current.visible = still || Math.sin(clock.elapsedTime * (4 + level * 6)) > 0;
  });
  return (
    <group>
      <mesh>
        <planeGeometry args={[0.55, 0.36]} />
        <meshBasicMaterial color="#0b1530" transparent opacity={0.9} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[-0.08, 0, 0.01]}>
        <torusGeometry args={[0.1, 0.012, 4, 3, Math.PI]} />
        {glow(color)}
      </mesh>
      <mesh ref={cursor} position={[0.12, -0.06, 0.01]}>
        <planeGeometry args={[0.04, 0.08]} />
        {glow(color)}
      </mesh>
    </group>
  );
}

function Creator({ color, level, still }: PropProps) {
  const star = useSpin(still, level, 0.8);
  return (
    <group ref={star}>
      <mesh>
        <octahedronGeometry args={[0.26, 0]} />
        <meshStandardMaterial color="#1f1206" emissive={color} emissiveIntensity={0.5 + level} flatShading />
      </mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.4, 0.01, 4, 40]} />
        {glow(color, 0.6)}
      </mesh>
    </group>
  );
}

function Food({ color, level, still }: PropProps) {
  const steam = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  useFrame(({ clock }) => {
    for (let i = 0; i < 5; i++) {
      const u = still ? 0.4 : (clock.elapsedTime * (0.3 + level * 0.7) + i / 5) % 1;
      dummy.position.set(Math.sin(i * 1.9 + u * 6) * 0.08, 0.05 + u * 0.45, Math.cos(i * 1.3) * 0.06);
      dummy.scale.setScalar(0.4 + u);
      dummy.updateMatrix();
      steam.current!.setMatrixAt(i, dummy.matrix);
    }
    steam.current!.instanceMatrix.needsUpdate = true;
  });
  return (
    <group>
      <mesh rotation={[Math.PI, 0, 0]}>
        <sphereGeometry args={[0.28, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2]} />
        <meshStandardMaterial color="#14210a" emissive={color} emissiveIntensity={0.35 + level * 0.4} side={THREE.DoubleSide} />
      </mesh>
      <instancedMesh ref={steam} args={[undefined, undefined, 5]}>
        <sphereGeometry args={[0.04, 8, 8]} />
        <meshBasicMaterial color="#f7fee7" transparent opacity={0.5} toneMapped={false} />
      </instancedMesh>
    </group>
  );
}

function Assistant({ color, level, still }: PropProps) {
  const a = useSpin(still, level, 0.5);
  return (
    <group ref={a}>
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.3, 0.025, 8, 40]} />
        {glow(color)}
      </mesh>
      <mesh rotation={[0, 0, Math.PI / 2]}>
        <torusGeometry args={[0.3, 0.025, 8, 40]} />
        {glow("#ffffff", 0.7)}
      </mesh>
    </group>
  );
}

const PROPS: Record<string, (p: PropProps) => ReactElement> = {
  trip: Trip,
  shopping: Shopping,
  home: Home,
  mail: Mail,
  student: Scheduler,
  developer: Developer,
  creator: Creator,
  food: Food,
  assistant: Assistant,
};

export default function RoleProp({ role, name, pos, level, still }: { role: string; name: string; pos: THREE.Vector3; level: number; still: boolean }) {
  const portal = useLabelPortal();
  const Prop = PROPS[role];
  const color = accentOf(role);
  return (
    <group position={pos}>
      {Prop ? <Prop color={color} level={level} still={still} /> : null}
      <Html portal={portal} center position={[0, -0.62, 0]} distanceFactor={11} zIndexRange={[4, 0]} pointerEvents="none">
        <div className="select-none whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold" style={{ color, background: "rgb(0 0 0 / 0.55)", boxShadow: `inset 0 0 0 1px ${color}55`, opacity: 0.55 + level * 0.45 }}>
          {name}
        </div>
      </Html>
    </group>
  );
}
