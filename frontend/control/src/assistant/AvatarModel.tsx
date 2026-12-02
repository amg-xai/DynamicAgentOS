// A custom 3D avatar (your own rigged .glb, served by the backend), rendered with Babylon.js
// and animated with GSAP. The assistant's real state drives the model's own skeleton: the
// head follows the pointer and reacts per state, the spine breathes, the arms gesture; while
// speaking, the head nods and the model's emissive parts (eyes, lights) pulse with the
// speech's real loudness. Lighting comes from a studio environment built in code (bright
// panels captured by a reflection probe), so nothing but the model is downloaded.
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Engine } from "@babylonjs/core/Engines/engine";
import { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { ImportMeshAsync } from "@babylonjs/core/Loading/sceneLoader";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { ReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe";
import { Scene } from "@babylonjs/core/scene";
import "@babylonjs/loaders/glTF";
import gsap from "gsap";
import { useEffect, useRef } from "react";
import type { AvatarState } from "./store";
import { levels } from "./voice";

/** One arm and hand, in radians from the model's rest pose (mirrored for the left side). */
interface Arm {
  out: number; // raise the arm sideways
  fwd: number; // swing the arm forward
  elbow: number; // bend the elbow (forearm forward / up)
  twist: number; // turn the forearm (palm up +)
  wrist: number; // bend the wrist toward the palm
  curl: number; // middle, ring and little fingers: 0 open, 1 fist
  index: number; // index finger curl (0 points)
  thumb: number; // thumb curl (negative: thumb up)
}

interface Pose {
  lean: number; // head pitch (forward +)
  turn: number; // head yaw
  tilt: number; // head roll
  glow: number; // emissive strength
  radius: number; // camera distance (relative)
  wave: number; // right-hand wave (greeting)
  beat: number; // how much the hands gesture with the speech
  L: Arm;
  R: Arm;
}

// Values measured on a Mixamo rig in an A-pose: negative `out` brings the elbow in to the body.
const RELAXED: Arm = { out: -0.15, fwd: 0.08, elbow: 0.25, twist: 0, wrist: 0.1, curl: 0.35, index: 0.3, thumb: 0.2 };
const arm = (a: Partial<Arm>): Arm => ({ ...RELAXED, ...a });
// Forearm forward at chest height, palm turned up: the "explaining" hand.
const PRESENT = arm({ out: -0.4, fwd: 0.25, elbow: 1.2, twist: 0.9, wrist: -0.1, curl: 0.15, index: 0.08, thumb: 0 });

const POSES: Record<AvatarState, Pose> = {
  idle: { lean: 0, turn: 0, tilt: 0, glow: 1, radius: 1, wave: 0, beat: 0, L: arm({}), R: arm({}) },
  // A raised, open right hand that waves.
  greeting: {
    lean: -0.1, turn: 0, tilt: 0.12, glow: 2.2, radius: 0.94, wave: 1, beat: 0,
    L: arm({}),
    R: arm({ out: 1.25, fwd: 0.25, elbow: 1.7, twist: 0.3, wrist: 0, curl: 0, index: 0, thumb: 0 }),
  },
  // Leaning in, one hand forward and cupped.
  listening: {
    lean: 0.12, turn: 0.1, tilt: 0.16, glow: 1.5, radius: 0.9, wave: 0, beat: 0,
    L: arm({ out: -0.35, fwd: 0.2, elbow: 1.0, twist: 0.6, curl: 0.45, index: 0.35 }),
    R: arm({}),
  },
  // "One moment": the right index finger raised beside the helmet, the left forearm across.
  thinking: {
    lean: -0.16, turn: -0.18, tilt: -0.1, glow: 2.4, radius: 0.96, wave: 0, beat: 0,
    L: arm({ out: -0.5, fwd: 0.3, elbow: 1.3, twist: 0.2, curl: 0.6, index: 0.5 }),
    R: arm({ out: -0.7, fwd: 0.9, elbow: 2.1, twist: 0.4, wrist: 0, curl: 1, index: 0, thumb: 0.6 }),
  },
  // Both hands forward, palms up: they then beat, lift and open with the speech.
  speaking: { lean: 0.04, turn: 0, tilt: 0, glow: 1.6, radius: 0.92, wave: 0, beat: 1, L: PRESENT, R: PRESENT },
  // Thumbs up.
  success: {
    lean: -0.05, turn: 0, tilt: 0.08, glow: 2.6, radius: 0.95, wave: 0, beat: 0,
    L: arm({}),
    R: arm({ out: -0.3, fwd: 0.35, elbow: 1.3, twist: -0.6, wrist: 0, curl: 1, index: 1, thumb: -1 }),
  },
  // A shrug: elbows in, forearms out, palms open and up.
  error: {
    lean: 0.1, turn: 0, tilt: -0.06, glow: 0.5, radius: 1.04, wave: 0, beat: 0,
    L: arm({ out: -0.2, fwd: 0.1, elbow: 1.4, twist: 1.4, wrist: -0.2, curl: 0.1, index: 0, thumb: 0 }),
    R: arm({ out: -0.2, fwd: 0.1, elbow: 1.4, twist: 1.4, wrist: -0.2, curl: 0.1, index: 0, thumb: 0 }),
  },
};

/** Bright panels around the model, captured once into an environment for reflections. */
function studioEnvironment(scene: Scene) {
  const panels = [
    { pos: new Vector3(0, 6, 0), rot: new Vector3(Math.PI / 2, 0, 0), size: 10, color: "#ffffff", power: 1.6 },
    { pos: new Vector3(-6, 1, 2), rot: new Vector3(0, -Math.PI / 2, 0), size: 6, color: "#9fd8ff", power: 1.2 },
    { pos: new Vector3(6, 1, 2), rot: new Vector3(0, Math.PI / 2, 0), size: 6, color: "#ffd9a0", power: 1.1 },
    { pos: new Vector3(0, 1, -6), rot: new Vector3(0, Math.PI, 0), size: 8, color: "#ffffff", power: 0.6 },
    { pos: new Vector3(0, -4, 0), rot: new Vector3(-Math.PI / 2, 0, 0), size: 12, color: "#1b2533", power: 1 },
  ].map((p, i) => {
    const plane = MeshBuilder.CreatePlane(`panel${i}`, { size: p.size }, scene);
    plane.position = p.pos;
    plane.rotation = p.rot;
    const m = new StandardMaterial(`panelMat${i}`, scene);
    m.disableLighting = true;
    m.emissiveColor = Color3.FromHexString(p.color).scale(p.power);
    m.backFaceCulling = false;
    plane.material = m;
    return plane;
  });
  const probe = new ReflectionProbe("studio", 128, scene);
  probe.renderList?.push(...panels);
  probe.refreshRate = 0; // render once
  scene.environmentTexture = probe.cubeTexture;
  scene.environmentIntensity = 1.1;
  // The panels only exist for the probe; hide them from the camera.
  scene.onAfterRenderObservable.addOnce(() => panels.forEach((p) => (p.isVisible = false)));
}

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);

const find = (nodes: TransformNode[], part: string) => nodes.find((n) => new RegExp(`(?:^|:)${part}(?:_\\d+)?$`).test(n.name));

export default function AvatarModel({
  state,
  still = false,
  label,
  onFail,
  onProgress,
}: {
  state: AvatarState;
  still?: boolean;
  label: string;
  onFail: () => void;
  /** Download progress, 0 to 1; 1 once the model is on screen. */
  onProgress?: (done: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ ...POSES.idle, L: { ...POSES.idle.L }, R: { ...POSES.idle.R }, shake: 0 });
  const stateRef = useRef(state);
  stateRef.current = state;
  const pointer = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let disposed = false;
    const engine = new Engine(el, true, { stencil: true, alpha: true, antialias: true, adaptToDeviceRatio: true }, true);
    engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 1.5));
    const scene = new Scene(engine);
    scene.clearColor = new Color4(0, 0, 0, 0);
    const camera = new ArcRotateCamera("camera", Math.PI / 2, Math.PI / 2.1, 6, Vector3.Zero(), scene);
    camera.fov = 0.55;
    camera.minZ = 0.05;
    const sky = new HemisphericLight("sky", new Vector3(0, 1, 0), scene);
    sky.intensity = 0.35;
    const key = new DirectionalLight("key", new Vector3(-0.4, -0.7, -0.9), scene);
    key.intensity = 2.2;
    const rim = new PointLight("rim", new Vector3(-2, 2, -3), scene);
    rim.diffuse = Color3.FromHexString("#7fd8ff");
    rim.intensity = 30;
    studioEnvironment(scene);
    const glow = new GlowLayer("glow", scene, { mainTextureSamples: 2, blurKernelSize: 40 });
    glow.intensity = 0.8;

    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      pointer.current = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: ((e.clientY - r.top) / r.height) * 2 - 1 };
    };
    window.addEventListener("pointermove", onMove);
    const resize = new ResizeObserver(() => engine.resize());
    resize.observe(el);

    ImportMeshAsync("/assistant/avatar-model", scene, {
      pluginExtension: ".glb",
      onProgress: (e) => {
        if (e.lengthComputable && e.total) onProgress?.(Math.min(0.99, e.loaded / e.total));
      },
    })
      .then((result) => {
        if (disposed) return;
        const root = result.meshes[0];
        // Normalise: about 3.4 units tall, feet at 0, centred.
        const { min, max } = root.getHierarchyBoundingVectors(true);
        const height = Math.max(0.001, max.y - min.y);
        const scale = 3.4 / height;
        root.scaling.scaleInPlace(scale);
        root.position = new Vector3(-((min.x + max.x) / 2) * scale, -min.y * scale, -((min.z + max.z) / 2) * scale);
        const nodes = scene.transformNodes;
        const bones = {
          head: find(nodes, "Head"),
          neck: find(nodes, "Neck"),
          spine: find(nodes, "Spine2") ?? find(nodes, "Spine1"),
        };
        const side = (s: "Left" | "Right") => ({
          arm: find(nodes, `${s}Arm`),
          fore: find(nodes, `${s}ForeArm`),
          hand: find(nodes, `${s}Hand`),
          thumb: [1, 2, 3].map((j) => find(nodes, `${s}HandThumb${j}`)),
          index: [1, 2, 3].map((j) => find(nodes, `${s}HandIndex${j}`)),
          fingers: ["Middle", "Ring", "Pinky"].flatMap((f) => [1, 2, 3].map((j) => find(nodes, `${s}Hand${f}${j}`))),
        });
        const arms = { L: side("Left"), R: side("Right") };
        const all = [...Object.values(bones), ...Object.values(arms).flatMap((a) => [a.arm, a.fore, a.hand, ...a.thumb, ...a.index, ...a.fingers])];
        const rest = new Map(all.filter((b): b is TransformNode => Boolean(b)).map((b) => [b, (b.rotationQuaternion ?? Quaternion.FromEulerVector(b.rotation)).clone()]));
        // Frame the head and chest.
        root.computeWorldMatrix(true);
        bones.head?.computeWorldMatrix(true);
        const headY = bones.head ? bones.head.getAbsolutePosition().y : 3.4 * 0.9;
        // Wide, short stages (the floating panel) show head and shoulders; tall ones the chest too.
        const wide = () => el.clientWidth / Math.max(1, el.clientHeight) > 1.6;
        camera.setTarget(new Vector3(0, headY + (wide() ? 0.08 : -0.45), 0));
        const baseRadius = 2.9;
        // Emissive parts (eyes, lights, reactor): their glow follows state and speech.
        const glowing = scene.materials.filter((m) => (m as PBRMaterial).emissiveTexture || /light|reactor|eye/i.test(m.name)) as PBRMaterial[];
        const glowBase = new Map(glowing.map((m) => [m, m.emissiveIntensity ?? 1]));
        const start = performance.now();
        scene.onAfterRenderObservable.addOnce(() => onProgress?.(1));
        scene.onBeforeRenderObservable.add(() => {
          const v = live.current;
          const t = (performance.now() - start) / 1000;
          const s = stateRef.current;
          const p = still ? { x: 0, y: 0 } : pointer.current;
          const speech = s === "speaking" ? levels.mouth : s === "listening" ? levels.mic * 0.5 : 0;
          const breathe = still ? 0 : Math.sin(t * 1.6) * 0.015;
          const nod = speech * 0.12 * Math.sin(t * 9);
          const turn = (bone: TransformNode | undefined, yaw: number, pitch: number, roll: number) => {
            const base = bone && rest.get(bone);
            if (!bone || !base) return;
            // Bend (Z), then raise (X), then turn about the bone itself (Y), so a forearm's twist
            // never changes which way its elbow bends.
            bone.rotationQuaternion = base.multiply(Quaternion.RotationAxis(Z, roll)).multiply(Quaternion.RotationAxis(X, pitch)).multiply(Quaternion.RotationAxis(Y, yaw));
          };
          turn(bones.head, v.turn + p.x * 0.4, v.lean + p.y * 0.2 + nod, v.tilt + v.shake * Math.sin(t * 38) * 0.12);
          turn(bones.neck, 0, breathe, 0);
          turn(bones.spine, 0, breathe * 0.6, 0);
          // Arms and hands. On this rig X raises (negative) or lowers an arm and curls fingers,
          // Z swings forward (mirrored per side), Y turns the forearm.
          for (const key of ["L", "R"] as const) {
            const a = v[key];
            const b = arms[key];
            const m = key === "R" ? -1 : 1; // forward is -Z on the right, +Z on the left
            const phase = key === "R" ? 0 : 2.1;
            // Beats: the hands rise, open and turn with the speech, a little out of step.
            const beat = v.beat * speech * Math.sin(t * 5.2 + phase);
            const lift = v.beat * speech * 0.35;
            const wave = key === "R" ? v.wave * Math.sin(t * 9) * 0.45 : 0;
            const sway = still ? 0 : Math.sin(t * 1.3 + phase) * 0.03;
            turn(b.arm, 0, -a.out - beat * 0.06, m * (a.fwd + lift * 0.4 + sway));
            turn(b.fore, a.twist + beat * 0.25 + wave * 0.4, 0, m * (a.elbow + lift + beat * 0.18));
            turn(b.hand, 0, a.wrist + beat * 0.15, m * wave);
            const open = Math.max(0, beat) * 0.25; // fingers spread a little on each beat
            b.fingers.forEach((f, i) => turn(f, 0, Math.max(-0.1, a.curl - open) * [1.1, 1.3, 0.9][i % 3], 0));
            b.index.forEach((f, i) => turn(f, 0, Math.max(-0.1, a.index - open) * [1, 1.2, 0.8][i], 0));
            b.thumb.forEach((f, i) => turn(f, 0, a.thumb * [0.5, 0.7, 0.6][i], 0));
          }
          for (const m of glowing) m.emissiveIntensity = (glowBase.get(m) ?? 1) * (v.glow + speech * 2.2);
          const close = wide();
          camera.target.y += (headY + (close ? 0.08 : -0.45) - camera.target.y) * 0.1;
          camera.radius += (baseRadius * v.radius * (close ? 0.6 : fit(el)) - camera.radius) * 0.06;
        });
      })
      .catch(() => {
        if (!disposed) onFail();
      });

    engine.runRenderLoop(() => {
      if (!document.hidden) scene.render();
    });
    return () => {
      disposed = true;
      window.removeEventListener("pointermove", onMove);
      resize.disconnect();
      engine.stopRenderLoop();
      scene.dispose();
      engine.dispose();
    };
  }, [still, onFail, onProgress]);

  useEffect(() => {
    const pose = POSES[state];
    const tl = gsap.timeline({ defaults: { duration: still ? 0 : 0.8, ease: "power3.out", overwrite: "auto" } });
    const { L, R, ...rest } = pose;
    tl.to(live.current, { ...rest }, 0);
    tl.to(live.current.L, { ...L, duration: still ? 0 : 0.9 }, 0);
    tl.to(live.current.R, { ...R, duration: still ? 0 : 0.9 }, 0.05);
    if (!still && state === "error") tl.fromTo(live.current, { shake: 1 }, { shake: 0, duration: 0.8, ease: "power2.out" }, 0);
    return () => {
      tl.kill();
    };
  }, [state, still]);

  return <canvas ref={canvas} className="h-full w-full outline-none" role="img" aria-label={label} />;
}

/** Tall views need the camera further back to keep head and shoulders in frame. */
function fit(el: HTMLCanvasElement): number {
  return Math.max(1, 1.1 / (el.clientWidth / Math.max(1, el.clientHeight)));
}
