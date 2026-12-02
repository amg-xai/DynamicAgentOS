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

interface Pose {
  lean: number; // head pitch (forward +)
  turn: number; // head yaw
  tilt: number; // head roll
  glow: number; // emissive strength
  armL: number; // arm raise (radians)
  armR: number;
  radius: number; // camera distance (relative)
}

const POSES: Record<AvatarState, Pose> = {
  idle: { lean: 0, turn: 0, tilt: 0, glow: 1, armL: 0, armR: 0, radius: 1 },
  greeting: { lean: -0.1, turn: 0, tilt: 0.12, glow: 2.2, armL: 0, armR: 1.1, radius: 0.94 },
  listening: { lean: 0.12, turn: 0.1, tilt: 0.16, glow: 1.5, armL: 0, armR: 0, radius: 0.9 },
  thinking: { lean: -0.16, turn: -0.18, tilt: -0.1, glow: 2.4, armL: 0, armR: 0.55, radius: 0.96 },
  speaking: { lean: 0.04, turn: 0, tilt: 0, glow: 1.6, armL: 0.18, armR: 0.18, radius: 0.92 },
  success: { lean: -0.05, turn: 0, tilt: 0.08, glow: 2.6, armL: 0, armR: 0.8, radius: 0.95 },
  error: { lean: 0.1, turn: 0, tilt: -0.06, glow: 0.5, armL: 0, armR: 0, radius: 1.04 },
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
  const live = useRef({ ...POSES.idle, shake: 0 });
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
          armL: find(nodes, "LeftArm"),
          armR: find(nodes, "RightArm"),
        };
        const rest = new Map(Object.values(bones).filter(Boolean).map((b) => [b!, (b!.rotationQuaternion ?? Quaternion.FromEulerVector(b!.rotation)).clone()]));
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
            bone.rotationQuaternion = base.multiply(Quaternion.RotationYawPitchRoll(yaw, pitch, roll));
          };
          turn(bones.head, v.turn + p.x * 0.4, v.lean + p.y * 0.2 + nod, v.tilt + v.shake * Math.sin(t * 38) * 0.12);
          turn(bones.neck, 0, breathe, 0);
          turn(bones.spine, 0, breathe * 0.6, 0);
          turn(bones.armL, 0, 0, -v.armL - speech * 0.08 * Math.sin(t * 3));
          turn(bones.armR, 0, 0, v.armR + speech * 0.08 * Math.sin(t * 3 + 1));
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
    tl.to(live.current, { ...pose }, 0);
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
