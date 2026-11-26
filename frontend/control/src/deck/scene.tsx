// The command deck: a dark glass platform, light beams, a star field and the Mission
// Engine core. Decorative only: everything it shows is also in the accessible HUD.
// Budget: ~20 draw calls before bloom; particles are one Points object; colours and
// speeds are tweened every frame (no teleporting); reduced motion renders a still pose.
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import * as THREE from "three";
import type { Task } from "@/api";
import Creatures, { effectiveStatus } from "./agents3d";
import TaskGraph from "./graph3d";
import { layoutAgents, propPosition, roleAngles, stationPositions, type DeckAgent } from "./layout";
import { BASE, CORE_COLOR, type CoreState } from "./palette";
import RoleProp from "./props";
import { TIERS, type Tier } from "./quality";
import type { DeckLive } from "./reducer";
import type { StationMode } from "./stations";
import Stations from "./stations3d";

export interface DebugStats {
  fps: number;
  calls: number;
  triangles: number;
  tier: string;
  dpr: number;
}

// ---------------------------------------------------------------- core

const SPEED: Record<CoreState, number> = { idle: 0.35, thinking: 1.8, error: 0.6, done: 1.1 };

function Core({ state, still }: { state: CoreState; still: boolean }) {
  const crystal = useRef<THREE.Mesh>(null);
  const shell = useRef<THREE.Mesh>(null);
  const rings = useRef<THREE.Group>(null);
  const light = useRef<THREE.PointLight>(null);
  const color = useMemo(() => new THREE.Color(CORE_COLOR.idle), []);
  const target = useMemo(() => new THREE.Color(), []);
  const speed = useRef(SPEED.idle);
  const flashAt = useRef(-1);
  const { invalidate } = useThree();

  useEffect(() => {
    if (state === "done") flashAt.current = performance.now();
    invalidate();
  }, [state, invalidate]);

  useFrame((frame, delta) => {
    const t = frame.clock.elapsedTime;
    target.set(CORE_COLOR[state]);
    color.lerp(target, still ? 1 : Math.min(1, delta * 3));
    speed.current += (SPEED[state] - speed.current) * Math.min(1, delta * 2);
    const flash = flashAt.current >= 0 ? Math.max(0, 1 - (performance.now() - flashAt.current) / 1400) : 0;
    const flicker = state === "error" && !still ? (Math.random() < 0.12 ? 0.35 : 1) : 1;
    const breathe = still ? 1 : 1 + Math.sin(t * (state === "thinking" ? 3.2 : 1.2)) * 0.04;

    if (crystal.current) {
      const material = crystal.current.material as THREE.MeshStandardMaterial;
      material.emissive.copy(color);
      material.emissiveIntensity = (0.8 + flash * 2.4) * flicker;
      crystal.current.scale.setScalar(breathe * (1 + flash * 0.15));
      if (!still) crystal.current.rotation.y += delta * speed.current * 0.6;
    }
    if (shell.current) {
      const material = shell.current.material as THREE.MeshBasicMaterial;
      material.color.copy(color);
      material.opacity = (0.12 + flash * 0.3) * flicker;
      if (!still) shell.current.rotation.y -= delta * speed.current * 0.3;
    }
    if (rings.current) {
      rings.current.children.forEach((ring, i) => {
        const material = (ring as THREE.Mesh).material as THREE.MeshBasicMaterial;
        material.color.copy(color);
        material.opacity = (0.55 + flash * 0.45) * flicker;
        if (!still) {
          ring.rotation.z += delta * speed.current * (i % 2 ? -1 : 1) * (0.6 + i * 0.35);
          ring.rotation.x += delta * speed.current * 0.15 * (i + 1);
        }
      });
    }
    if (light.current) {
      light.current.color.copy(color);
      light.current.intensity = (9 + flash * 30) * flicker;
    }
  });

  return (
    <group position={[0, 1.6, 0]}>
      <mesh ref={crystal}>
        <icosahedronGeometry args={[0.62, 1]} />
        <meshStandardMaterial color="#0b1020" emissive={CORE_COLOR.idle} emissiveIntensity={0.8} roughness={0.25} metalness={0.4} flatShading />
      </mesh>
      <mesh ref={shell}>
        <icosahedronGeometry args={[0.95, 2]} />
        <meshBasicMaterial wireframe transparent opacity={0.12} color={CORE_COLOR.idle} toneMapped={false} />
      </mesh>
      <group ref={rings}>
        {[1.25, 1.5, 1.78].map((radius, i) => (
          <mesh key={radius} rotation={[Math.PI / 2 + i * 0.5, i * 0.7, 0]}>
            <torusGeometry args={[radius, 0.012 + i * 0.004, 8, 120]} />
            <meshBasicMaterial transparent opacity={0.55} color={CORE_COLOR.idle} toneMapped={false} />
          </mesh>
        ))}
      </group>
      <pointLight ref={light} intensity={9} distance={14} decay={1.6} />
    </group>
  );
}

// ---------------------------------------------------------------- platform

function Ticks({ count = 120, radius = 5.6 }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      dummy.position.set(Math.cos(a) * radius, 0.02, Math.sin(a) * radius);
      dummy.rotation.set(0, -a, 0);
      dummy.scale.set(i % 10 === 0 ? 0.5 : 0.22, 1, 1);
      dummy.updateMatrix();
      mesh.current!.setMatrixAt(i, dummy.matrix);
    }
    mesh.current!.instanceMatrix.needsUpdate = true;
  }, [count, radius]);
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]}>
      <boxGeometry args={[1, 0.01, 0.025]} />
      <meshBasicMaterial color="#3df5ff" transparent opacity={0.45} toneMapped={false} />
    </instancedMesh>
  );
}

function Platform({ still }: { still: boolean }) {
  const spinner = useRef<THREE.Group>(null);
  useFrame((_, delta) => {
    if (!still && spinner.current) spinner.current.rotation.y += delta * 0.05;
  });
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[6.4, 96]} />
        <meshStandardMaterial color="#0a1020" metalness={0.7} roughness={0.55} transparent opacity={0.9} />
      </mesh>
      {[2.4, 4.1, 6.4].map((r, i) => (
        <mesh key={r} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01 + i * 0.002, 0]}>
          <ringGeometry args={[r - 0.03, r, 128]} />
          <meshBasicMaterial color={i === 2 ? "#8b5cf6" : "#3df5ff"} transparent opacity={0.35 - i * 0.06} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
      ))}
      <group ref={spinner}>
        <Ticks />
      </group>
    </group>
  );
}

// Soft light shafts at the platform's edge: brightest facing you and near the source,
// fading at the silhouette and the floor (a tiny shader; one draw call each).
const BEAM_VERTEX = /* glsl */ `
  varying float vHeight;
  varying float vFacing;
  void main() {
    vHeight = (position.y + 4.0) / 8.0;
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vec3 normal = normalize(normalMatrix * normal);
    vFacing = abs(dot(normal, normalize(-view.xyz)));
    gl_Position = projectionMatrix * view;
  }
`;
const BEAM_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vHeight;
  varying float vFacing;
  void main() {
    float alpha = uOpacity * pow(vFacing, 2.0) * smoothstep(0.0, 0.25, vHeight) * (0.3 + 0.7 * vHeight);
    gl_FragColor = vec4(uColor, alpha);
  }
`;

function Beams({ still }: { still: boolean }) {
  const materials = useMemo(
    () =>
      [0, 1, 2, 3].map(
        (i) =>
          new THREE.ShaderMaterial({
            uniforms: { uColor: { value: new THREE.Color(i % 2 ? "#8b5cf6" : "#3df5ff") }, uOpacity: { value: 0.22 } },
            vertexShader: BEAM_VERTEX,
            fragmentShader: BEAM_FRAGMENT,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
          }),
      ),
    [],
  );
  useEffect(() => () => materials.forEach((m) => m.dispose()), [materials]);
  useFrame((frame) => {
    if (still) return;
    materials.forEach((m, i) => {
      m.uniforms.uOpacity.value = 0.2 + Math.sin(frame.clock.elapsedTime * 0.6 + i * 1.7) * 0.06;
    });
  });
  return (
    <group>
      {materials.map((material, i) => {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        return (
          <mesh key={i} position={[Math.cos(a) * 5.2, 4, Math.sin(a) * 5.2]} material={material}>
            <coneGeometry args={[1.3, 8, 32, 1, true]} />
          </mesh>
        );
      })}
    </group>
  );
}

function Starfield({ count, still }: { count: number; still: boolean }) {
  const points = useRef<THREE.Points>(null);
  const geometry = useMemo(() => {
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = 14 + Math.random() * 26;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = Math.abs(r * Math.cos(phi)) * 0.6 - 2;
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    return g;
  }, [count]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useFrame((_, delta) => {
    if (!still && points.current) points.current.rotation.y += delta * 0.008;
  });
  return (
    <points ref={points} geometry={geometry}>
      <pointsMaterial size={0.06} color="#9fb4ff" transparent opacity={0.7} sizeAttenuation depthWrite={false} />
    </points>
  );
}

// Gentle parallax that follows the pointer; reduced motion keeps the camera fixed.
// With a focus (the approval moment) it dollies in front of that agent and looks at it.
function CameraRig({ still, focus }: { still: boolean; focus: { current: THREE.Vector3 | null } }) {
  const look = useMemo(() => new THREE.Vector3(0, 1.2, 0), []);
  const goal = useMemo(() => new THREE.Vector3(), []);
  const aim = useMemo(() => new THREE.Vector3(), []);
  const outward = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, pointer }, delta) => {
    const k = still ? 1 : Math.min(1, delta * (focus.current ? 2.2 : 1.5));
    if (focus.current) {
      outward.set(focus.current.x, 0, focus.current.z).normalize();
      goal.copy(focus.current).addScaledVector(outward, 2.6);
      goal.y += 1.1;
      aim.copy(focus.current);
    } else {
      goal.set(still ? 0 : pointer.x * 1.1, 4 + (still ? 0 : pointer.y * 0.5), 10.5);
      aim.set(0, 1.2, 0);
    }
    camera.position.lerp(goal, k);
    look.lerp(aim, k);
    camera.lookAt(look);
  });
  return null;
}

/** Samples frame rate and draw calls for the ?debug=1 overlay (twice a second). */
function DebugProbe({ onStats, tier }: { onStats: (s: DebugStats) => void; tier: Tier }) {
  const { gl } = useThree();
  const frames = useRef(0);
  const last = useRef(performance.now());
  useEffect(() => {
    gl.info.autoReset = false; // count every pass of a frame, then reset ourselves
    return () => {
      gl.info.autoReset = true;
    };
  }, [gl]);
  // Negative priority: runs before the frame renders (a positive one would take over
  // rendering). The counters therefore describe the previous, complete frame.
  useFrame(() => {
    frames.current += 1;
    const now = performance.now();
    if (now - last.current >= 500) {
      onStats({
        fps: Math.round((frames.current * 1000) / (now - last.current)),
        calls: gl.info.render.calls,
        triangles: gl.info.render.triangles,
        tier: TIERS[tier].name,
        dpr: gl.getPixelRatio(),
      });
      frames.current = 0;
      last.current = now;
    }
    gl.info.reset();
  }, -1000);
  return null;
}

// ---------------------------------------------------------------- crew

export interface CrewProps {
  agents: DeckAgent[];
  graph: { tasks: Task[]; revealed: number } | null;
  focusAgent: string | null;
  roles: { id: string; name: string }[];
  live: DeckLive;
  modes: Record<string, StationMode>;
  hovered: string | null;
  onHover: (id: string | null, at?: { x: number; y: number }) => void;
  onSelect: (id: string) => void;
}

const ACTIVE = new Set(["thinking", "using_tool", "waiting_approval"]);

/** Agents, role props and tool stations on one slowly orbiting group. */
function Crew({
  agents,
  roles,
  live,
  modes,
  hovered,
  onHover,
  onSelect,
  graph,
  focusAgent,
  focusWorld,
  still,
}: CrewProps & { still: boolean; focusWorld: { current: THREE.Vector3 | null } }) {
  const group = useRef<THREE.Group>(null);
  const roleIds = useMemo(() => roles.map((r) => r.id), [roles]);
  const placed = useMemo(() => layoutAgents(agents, roleIds), [agents, roleIds]);
  const angles = useMemo(() => roleAngles(roleIds), [roleIds]);
  const stations = useMemo(() => stationPositions(), []);
  const now = Date.now();
  const level = (role: string) => {
    const members = placed.filter((a) => a.role === role);
    const busy = members.filter((a) => ACTIVE.has(effectiveStatus(live.agents[a.id]?.status, live.agents[a.id]?.since ?? 0, now))).length;
    return Math.min(1, busy / 2);
  };
  const placedById = useMemo(() => new Map(placed.map((a) => [a.id, a])), [placed]);
  useFrame((_, delta) => {
    if (!group.current) return;
    // Pause the orbit while you hover an agent or an approval is open.
    if (!still && !hovered && !focusAgent) group.current.rotation.y += delta * 0.02;
    const target = focusAgent ? placedById.get(focusAgent) : undefined;
    focusWorld.current = target ? group.current.localToWorld(target.pos.clone()) : null;
  });
  return (
    <group ref={group}>
      <Creatures agents={placed} live={live} stations={stations} still={still} hovered={hovered} onHover={onHover} onSelect={onSelect} />
      {roles.map((r) => (
        <RoleProp key={r.id} role={r.id} name={r.name.split(" (")[0]} pos={propPosition(angles[r.id])} level={level(r.id)} still={still} />
      ))}
      <Stations positions={stations} modes={modes} live={live} agents={placed} still={still} />
      {graph && <TaskGraph tasks={graph.tasks} placed={placedById} live={live} revealed={graph.revealed} still={still} />}
    </group>
  );
}

// ---------------------------------------------------------------- canvas

export default function DeckScene({
  core,
  still,
  visible,
  tier,
  onTier,
  onStats,
  onLost,
  crew,
}: {
  crew: CrewProps;
  core: CoreState;
  still: boolean;
  visible: boolean;
  tier: Tier;
  onTier: (tier: Tier) => void;
  onStats?: (stats: DebugStats) => void;
  onLost: () => void;
}) {
  const quality = TIERS[tier];
  const focusWorld = useRef<THREE.Vector3 | null>(null);
  return (
    <Canvas
      // A hidden tab renders nothing; reduced motion renders only when something changes.
      frameloop={!visible ? "never" : still ? "demand" : "always"}
      dpr={quality.dpr}
      camera={{ position: [0, 4, 10.5], fov: 45, near: 0.1, far: 80 }}
      gl={{ antialias: tier > 0, alpha: false, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        gl.domElement.addEventListener("webglcontextlost", (e) => {
          e.preventDefault();
          onLost();
        });
      }}
      aria-hidden
    >
      <color attach="background" args={[BASE]} />
      <fog attach="fog" args={[BASE, 12, 38]} />
      <ambientLight intensity={0.25} />
      <hemisphereLight args={["#3df5ff", "#05060a", 0.35]} />
      {!still && (
        // Frame times above ~20 ms step quality down; steady headroom steps it back up.
        <PerformanceMonitor
          bounds={() => [50, 58]}
          flipflops={3}
          onDecline={() => onTier(Math.max(0, tier - 1) as Tier)}
          onIncline={() => onTier(Math.min(2, tier + 1) as Tier)}
        />
      )}
      <Starfield count={quality.particles} still={still} />
      <Platform still={still} />
      <Beams still={still} />
      <Core state={core} still={still} />
      <Crew {...crew} still={still} focusWorld={focusWorld} />
      <CameraRig still={still} focus={focusWorld} />
      {quality.bloom && (
        <EffectComposer multisampling={0}>
          <Bloom intensity={0.7} luminanceThreshold={0.35} luminanceSmoothing={0.4} mipmapBlur />
          <Vignette eskil={false} offset={0.25} darkness={0.8} />
        </EffectComposer>
      )}
      {onStats && <DebugProbe onStats={onStats} tier={tier} />}
    </Canvas>
  );
}
