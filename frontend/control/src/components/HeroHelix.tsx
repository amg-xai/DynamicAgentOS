// Landing hero: a twisting column of glass rings around a liquid-amber core, with the crew's
// role tiles orbiting it. Click a tile to open that role. Built in-house (no video, no
// external textures): lighting is procedural (Lightformers), tiles are the same generated
// images the role sphere uses. Still under reduced motion; paused in a hidden tab.
import { Billboard, Environment, Lightformer } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { usePageVisible, useReducedMotion } from "@/deck/quality";
import { go } from "@/lib/router";
import { lookOf, roleImage } from "@/roles";

const RINGS = 42;
const HEIGHT = 4.4;

/** The spine the rings and the core follow: a gentle S that drifts over time. */
function spine(t: number, time: number, out = new THREE.Vector3()): THREE.Vector3 {
  const y = (t - 0.5) * HEIGHT;
  return out.set(Math.sin(y * 0.9 + time * 0.35) * 0.55, y, Math.cos(y * 0.7 + time * 0.25) * 0.35);
}

function Helix({ still }: { still: boolean }) {
  const rings = useRef<THREE.InstancedMesh>(null);
  const core = useRef<THREE.Mesh>(null);
  const group = useRef<THREE.Group>(null);
  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), n: new THREE.Vector3(), s: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), flat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2) }), []);
  const ringGeometry = useMemo(() => new THREE.TorusGeometry(0.72, 0.065, 14, 56), []);
  const coreGeometry = useRef<THREE.TubeGeometry | null>(null);

  const layout = (time: number) => {
    const mesh = rings.current;
    if (!mesh) return;
    for (let i = 0; i < RINGS; i++) {
      const t = i / (RINGS - 1);
      spine(t, time, tmp.p);
      spine(Math.min(1, t + 0.01), time, tmp.n).sub(tmp.p).normalize();
      tmp.q.setFromUnitVectors(tmp.up, tmp.n);
      // Turn each ring flat to the spine, with a slow twist travelling up the column.
      tmp.q.multiply(tmp.flat);
      const pulse = 1 + 0.07 * Math.sin(t * 14 - time * 2.2);
      const taper = 0.75 + 0.35 * Math.sin(Math.PI * t);
      tmp.s.setScalar(pulse * taper);
      tmp.m.compose(tmp.p, tmp.q, tmp.s);
      mesh.setMatrixAt(i, tmp.m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    const curve = new THREE.CatmullRomCurve3(Array.from({ length: 24 }, (_, i) => spine(i / 23, time)));
    const next = new THREE.TubeGeometry(curve, 96, 0.3, 16, false);
    if (core.current) {
      coreGeometry.current?.dispose();
      core.current.geometry = next;
      coreGeometry.current = next;
    }
  };

  useEffect(() => {
    layout(0);
    return () => coreGeometry.current?.dispose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFrame(({ clock }, delta) => {
    if (still) return;
    const time = clock.elapsedTime;
    layout(time);
    if (group.current) group.current.rotation.y += delta * 0.18;
  });

  return (
    <group ref={group} rotation={[0.42, 0, -0.32]}>
      <instancedMesh ref={rings} args={[ringGeometry, undefined, RINGS]}>
        <meshPhysicalMaterial color="#eef6ff" transmission={1} thickness={0.6} roughness={0.06} ior={1.45} iridescence={0.35} iridescenceIOR={1.3} clearcoat={1} attenuationColor="#bfe3ff" attenuationDistance={2.5} />
      </instancedMesh>
      <mesh ref={core}>
        <meshPhysicalMaterial color="#ff9d1f" metalness={0.9} roughness={0.18} clearcoat={1} emissive="#ff7a00" emissiveIntensity={0.25} />
      </mesh>
    </group>
  );
}

interface Tile {
  id: string;
  name: string;
}

function Tiles({ roles, still, onHover }: { roles: Tile[]; still: boolean; onHover: (id: string | null) => void }) {
  const group = useRef<THREE.Group>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const textures = useMemo(() => {
    const loader = new THREE.TextureLoader();
    return roles.map((r) => {
      const texture = loader.load(roleImage(r.id, r.name));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      return texture;
    });
  }, [roles]);
  useEffect(() => () => textures.forEach((t) => t.dispose()), [textures]);
  const { gl } = useThree();
  useEffect(() => {
    gl.domElement.style.cursor = hovered ? "pointer" : "";
  }, [hovered, gl]);

  useFrame((_, delta) => {
    if (!still && group.current && !hovered) group.current.rotation.y -= delta * 0.12;
  });

  return (
    <group ref={group} rotation={[0.22, 0, 0.06]}>
      {roles.map((role, i) => {
        const angle = (i / roles.length) * Math.PI * 2;
        const y = Math.sin(angle * 2) * 0.45;
        const active = hovered === role.id;
        return (
          <Billboard key={role.id} position={[Math.cos(angle) * 2.55, y, Math.sin(angle) * 2.55]}>
            <mesh
              scale={active ? 1.22 : 1}
              onPointerOver={(e) => {
                e.stopPropagation();
                setHovered(role.id);
                onHover(role.id);
              }}
              onPointerOut={() => {
                setHovered(null);
                onHover(null);
              }}
              onClick={(e) => {
                e.stopPropagation();
                go("roles", role.id);
              }}
            >
              <planeGeometry args={[0.9, 0.9]} />
              <meshBasicMaterial map={textures[i]} transparent toneMapped={false} />
            </mesh>
            <mesh position={[0, 0, -0.01]} scale={active ? 1.3 : 1.08}>
              <planeGeometry args={[0.9, 0.9]} />
              <meshBasicMaterial color={lookOf(role.id).color} transparent opacity={active ? 0.55 : 0.18} toneMapped={false} />
            </mesh>
          </Billboard>
        );
      })}
    </group>
  );
}

function Rig() {
  const { camera, pointer } = useThree();
  useFrame(() => {
    camera.position.x += (pointer.x * 0.6 - camera.position.x) * 0.04;
    camera.position.y += (pointer.y * 0.35 - camera.position.y) * 0.04;
    camera.lookAt(0, 0, 0);
  });
  return null;
}

export default function HeroHelix({ roles }: { roles: Tile[] }) {
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const [hover, setHover] = useState<string | null>(null);
  const name = roles.find((r) => r.id === hover)?.name;

  return (
    <div className="relative h-[460px] w-full md:h-[520px]">
      <Canvas
        dpr={[1, 1.5]}
        camera={{ position: [0, 0, 8.6], fov: 40 }}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
        frameloop={!visible ? "never" : reduced ? "demand" : "always"}
        aria-hidden
      >
        <ambientLight intensity={0.35} />
        <directionalLight position={[4, 6, 5]} intensity={1.6} />
        <pointLight position={[-3, -2, 3]} intensity={18} color="#3df5ff" />
        <pointLight position={[3, 2, -2]} intensity={14} color="#8b5cf6" />
        <Environment resolution={256}>
          <Lightformer form="rect" intensity={3} position={[0, 4, 4]} scale={[8, 2, 1]} />
          <Lightformer form="rect" intensity={1.5} color="#3df5ff" position={[-5, 0, 2]} scale={[2, 6, 1]} />
          <Lightformer form="rect" intensity={1.5} color="#ffb020" position={[5, -1, 1]} scale={[2, 6, 1]} />
          <Lightformer form="ring" intensity={2} position={[0, -4, -3]} scale={4} />
        </Environment>
        <Helix still={reduced} />
        <Tiles roles={roles} still={reduced} onHover={setHover} />
        {!reduced && <Rig />}
      </Canvas>
      <div className="pointer-events-none absolute inset-x-0 bottom-2 text-center font-mono text-[11px] uppercase tracking-[0.3em] text-slate-400" aria-live="polite">
        {name ? `Open ${name} →` : "Your crew · click a role"}
      </div>
      {/* The same roles as real buttons, for keyboards and screen readers. */}
      <ul className="sr-only" aria-label="Roles">
        {roles.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => go("roles", r.id)}>
              Open {r.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
