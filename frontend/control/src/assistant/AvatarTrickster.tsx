// The assistant's avatar: an original Norse "god of mischief" trickster (mythology, not any
// film character), built with Babylon.js and animated with GSAP. Procedural: no model or
// texture downloads. A lean pale face with high cheekbones, long black hair slicked back to the
// shoulders, a gold circlet with twisted back-swept horns, blue-green eyes, arched brows (one
// raised: sly), a half-smile that opens when he speaks, a dark collar with gold piping,
// orbiting rune rings, emerald sparks and a rune pedestal.
// Every expression is driven by the assistant's real state; the mouth follows real audio.
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Engine } from "@babylonjs/core/Engines/engine";
import { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { ParticleSystem } from "@babylonjs/core/Particles/particleSystem";
import { Scene } from "@babylonjs/core/scene";
import gsap from "gsap";
import { useEffect, useRef } from "react";
import type { AvatarState } from "./store";
import { levels } from "./voice";

// How each state looks. GSAP tweens the live values toward these.
interface Look {
  lean: number; // head forward/back (radians)
  tilt: number; // head side tilt
  eye: number; // eye glow
  browL: number; // brow lift (left, right)
  browR: number;
  smirk: number; // 0 neutral .. 1 full sly smirk
  runes: number; // rune ring speed
  sparks: number; // particles per second
  magic: string; // rune and spark colour
  radius: number; // camera distance
}

const EMERALD = "#34f5a0";
const EYES = "#5fd6e0"; // blue-green
const LOOKS: Record<AvatarState, Look> = {
  idle: { lean: 0, tilt: 0.04, eye: 0.9, browL: 0, browR: 0.06, smirk: 0.7, runes: 0.25, sparks: 14, magic: EMERALD, radius: 6.2 },
  greeting: { lean: 0.12, tilt: -0.1, eye: 1.4, browL: 0.06, browR: 0.12, smirk: 1, runes: 1.1, sparks: 70, magic: EMERALD, radius: 5.8 },
  listening: { lean: 0.16, tilt: 0.12, eye: 1.2, browL: 0.05, browR: 0.05, smirk: 0.35, runes: 0.5, sparks: 24, magic: "#7cf9d0", radius: 5.6 },
  thinking: { lean: -0.12, tilt: -0.06, eye: 1.8, browL: -0.04, browR: 0.1, smirk: 0.5, runes: 2.6, sparks: 60, magic: "#b7ff5c", radius: 6.0 },
  speaking: { lean: 0.06, tilt: 0.02, eye: 1.2, browL: 0.02, browR: 0.08, smirk: 0.45, runes: 0.7, sparks: 22, magic: EMERALD, radius: 5.7 },
  success: { lean: 0.04, tilt: 0.08, eye: 1.6, browL: 0.1, browR: 0.16, smirk: 1, runes: 1.4, sparks: 90, magic: "#ffd166", radius: 5.9 },
  error: { lean: -0.06, tilt: -0.04, eye: 0.6, browL: -0.06, browR: -0.06, smirk: 0.1, runes: 0.1, sparks: 6, magic: "#ff4d6d", radius: 6.4 },
};

const hex = (value: string) => Color3.FromHexString(value);

function material(scene: Scene, name: string, diffuse: string, opts: { specular?: string; power?: number; emissive?: string; alpha?: number } = {}) {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = hex(diffuse);
  m.specularColor = hex(opts.specular ?? "#222222");
  m.specularPower = opts.power ?? 32;
  if (opts.emissive) m.emissiveColor = hex(opts.emissive);
  if (opts.alpha !== undefined) m.alpha = opts.alpha;
  return m;
}

/** A soft round sprite for sparks, drawn in code (no image download). */
function sparkTexture(scene: Scene) {
  const tex = new DynamicTexture("spark", 64, scene, false);
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.35, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  tex.hasAlpha = true;
  tex.update();
  return tex;
}

/** A tapering horn along a twisted, back-swept curve (side = -1 left, 1 right). */
function horn(scene: Scene, side: number, parent: TransformNode, gold: StandardMaterial) {
  const path: Vector3[] = [];
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Up from the temple, sweeping back and out, with a slight twist: back-swept, not tall.
    const x = side * (0.4 + 0.62 * t + 0.04 * Math.sin(t * Math.PI * 3));
    const y = 0.5 + 0.95 * Math.sin(t * Math.PI * 0.55) - 0.3 * t * t;
    const z = 0.12 - 0.85 * t * t + 0.04 * Math.cos(t * Math.PI * 3);
    path.push(new Vector3(x, y, z));
  }
  const tube = MeshBuilder.CreateTube(`horn${side}`, { path, radiusFunction: (i) => 0.13 * (1 - i / steps) ** 0.8 + 0.01, tessellation: 18, cap: 3 }, scene);
  tube.material = gold;
  tube.parent = parent;
  return tube;
}

function build(canvas: HTMLCanvasElement) {
  const engine = new Engine(canvas, true, { stencil: true, alpha: true, antialias: true, adaptToDeviceRatio: true }, true);
  engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 1.5));
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0, 0, 0, 0);

  const camera = new ArcRotateCamera("camera", Math.PI / 2, Math.PI / 2.08, 6.2, new Vector3(0, 0.15, 0), scene);
  camera.fov = 0.62;
  camera.minZ = 0.1;

  // Light: a cool sky fill, a warm key with soft shadows, an emerald rim, a gold kicker.
  const sky = new HemisphericLight("sky", new Vector3(0, 1, 0), scene);
  sky.intensity = 0.32;
  sky.groundColor = hex("#0b1a14");
  const key = new DirectionalLight("key", new Vector3(-0.5, -0.9, -0.8), scene);
  key.position = new Vector3(3, 5, 5);
  key.intensity = 0.95;
  const rim = new PointLight("rim", new Vector3(-1.6, 1.4, -2.2), scene);
  rim.diffuse = hex(EMERALD);
  rim.intensity = 1.6;
  const kick = new PointLight("kick", new Vector3(2, -0.4, 1.8), scene);
  kick.diffuse = hex("#ffcf70");
  kick.intensity = 0.55;

  const skin = material(scene, "skin", "#c9ad94", { specular: "#2a2520", power: 14 });
  const hair = material(scene, "hair", "#0f1114", { specular: "#4a5560", power: 64 });
  const gold = material(scene, "gold", "#a87418", { specular: "#ffe08a", power: 80, emissive: "#3a2506" });
  const cloth = material(scene, "cloth", "#1b2230", { specular: "#4a5670", power: 40 });
  const dark = material(scene, "mouth", "#1a0b0b", { specular: "#000000" });
  const eyeMat = material(scene, "eyes", "#2aa", { emissive: EYES });
  const gemMat = material(scene, "gem", "#0b3", { emissive: EMERALD });
  const browMat = material(scene, "brows", "#0c0d10");
  const runeMat = material(scene, "runes", "#000000", { emissive: EMERALD, alpha: 0.85 });
  runeMat.disableLighting = true;
  const stone = material(scene, "stone", "#14171c", { specular: "#2b3038", power: 20 });

  const root = new TransformNode("trickster", scene);
  const head = new TransformNode("head", scene);
  head.parent = root;
  head.position.y = 0.35;

  // Face: an elongated skull with a narrower jaw and a sharp chin.
  const skull = MeshBuilder.CreateSphere("skull", { diameter: 1.6, segments: 48 }, scene);
  skull.scaling = new Vector3(0.74, 1.04, 0.86);
  const jaw = MeshBuilder.CreateSphere("jaw", { diameter: 1, segments: 32 }, scene);
  jaw.scaling = new Vector3(0.54, 0.52, 0.62);
  jaw.position = new Vector3(0, -0.44, 0.1);
  // High cheekbones: two soft ridges under the eyes.
  const cheeks = [-1, 1].map((side) => {
    const cheek = MeshBuilder.CreateSphere(`cheek${side}`, { diameter: 0.3, segments: 16 }, scene);
    cheek.scaling = new Vector3(1.15, 0.55, 0.6);
    cheek.position = new Vector3(side * 0.33, -0.1, 0.5);
    cheek.rotation.z = side * 0.35;
    return cheek;
  });
  const nose = MeshBuilder.CreateCylinder("nose", { height: 0.32, diameterTop: 0.03, diameterBottom: 0.11, tessellation: 12 }, scene);
  nose.rotation.x = -0.25;
  nose.position = new Vector3(0, -0.02, 0.69);
  for (const m of [skull, jaw, nose, ...cheeks]) {
    m.material = skin;
    m.parent = head;
  }
  // Hair: slicked back, covering the crown and falling behind the ears.
  const crown = MeshBuilder.CreateSphere("crown", { diameter: 1.66, segments: 40 }, scene);
  crown.scaling = new Vector3(0.86, 0.82, 0.92);
  crown.position = new Vector3(0, 0.33, -0.1);
  crown.material = hair;
  crown.parent = head;
  const peak = MeshBuilder.CreateCylinder("peak", { height: 0.3, diameterTop: 0.34, diameterBottom: 0, tessellation: 3 }, scene);
  peak.rotation.x = -0.35;
  peak.position = new Vector3(0, 0.47, 0.6);
  peak.material = hair;
  peak.parent = head;
  for (const side of [-1, 1]) {
    const temple = MeshBuilder.CreateCapsule(`temple${side}`, { height: 0.75, radius: 0.12, tessellation: 12 }, scene);
    temple.position = new Vector3(side * 0.63, 0.06, -0.08);
    temple.rotation.z = side * -0.15;
    temple.material = hair;
    temple.parent = head;
    const lock = MeshBuilder.CreateCapsule(`lock${side}`, { height: 1.75, radius: 0.16, tessellation: 16 }, scene);
    lock.position = new Vector3(side * 0.52, -0.58, -0.22);
    lock.rotation.z = side * 0.14;
    lock.rotation.x = 0.18;
    lock.material = hair;
    lock.parent = head;
  }
  const curtain = MeshBuilder.CreateCapsule("curtain", { height: 1.7, radius: 0.5, tessellation: 24 }, scene);
  curtain.scaling = new Vector3(1.05, 1, 0.5);
  curtain.position = new Vector3(0, -0.5, -0.42);
  curtain.material = hair;
  curtain.parent = head;
  // Gold circlet with twisted, back-swept horns.
  const circlet = MeshBuilder.CreateTorus("circlet", { diameter: 1.42, thickness: 0.06, tessellation: 64 }, scene);
  circlet.scaling = new Vector3(1, 1, 1.08);
  circlet.rotation.x = 0.3;
  circlet.position = new Vector3(0, 0.42, -0.06);
  circlet.material = gold;
  circlet.parent = head;
  const gem = MeshBuilder.CreateSphere("gem", { diameter: 0.11, segments: 16 }, scene);
  gem.position = new Vector3(0, 0.36, 0.69);
  gem.material = gemMat;
  gem.parent = head;
  const horns = [horn(scene, -1, head, gold), horn(scene, 1, head, gold)];

  // Eyes, brows and the smirk.
  const eyes: Mesh[] = [];
  const brows: Mesh[] = [];
  for (const side of [-1, 1]) {
    const eye = MeshBuilder.CreateSphere(`eye${side}`, { diameter: 0.15, segments: 16 }, scene);
    eye.scaling = new Vector3(1.25, 0.62, 0.6);
    eye.position = new Vector3(side * 0.24, 0.1, 0.66);
    eye.rotation.z = side * -0.18; // almond, tilted up at the outer corner
    eye.material = eyeMat;
    eye.parent = head;
    eyes.push(eye);
    const brow = MeshBuilder.CreateTube(
      `brow${side}`,
      { path: [new Vector3(side * 0.1, 0.22, 0.7), new Vector3(side * 0.24, 0.29, 0.69), new Vector3(side * 0.38, 0.25, 0.62)], radius: 0.034, tessellation: 8, updatable: false },
      scene,
    );
    brow.material = browMat;
    brow.parent = head;
    brows.push(brow);
  }
  const mouth = MeshBuilder.CreateSphere("mouth", { diameter: 0.3, segments: 24 }, scene);
  mouth.scaling = new Vector3(1, 0.08, 0.35);
  mouth.position = new Vector3(0, -0.38, 0.66);
  mouth.material = dark;
  mouth.parent = head;
  const lip = MeshBuilder.CreateTube(
    "smirk",
    { path: [new Vector3(-0.14, -0.385, 0.7), new Vector3(0, -0.39, 0.725), new Vector3(0.11, -0.37, 0.71), new Vector3(0.16, -0.34, 0.69)], radius: 0.022, tessellation: 8 },
    scene,
  );
  lip.material = material(scene, "lip", "#6e3b33");
  lip.parent = head;

  // Neck, high collar with gold trim, shoulders.
  const neck = MeshBuilder.CreateCylinder("neck", { height: 0.7, diameterTop: 0.42, diameterBottom: 0.5, tessellation: 24 }, scene);
  neck.position.y = -0.62;
  neck.material = skin;
  neck.parent = root;
  const collar = MeshBuilder.CreateCylinder("collar", { height: 0.62, diameterTop: 1.0, diameterBottom: 0.7, tessellation: 40, arc: 0.78, enclose: true }, scene);
  collar.rotation.y = Math.PI * 1.22;
  collar.position.y = -0.62;
  collar.material = cloth;
  collar.parent = root;
  const trim = MeshBuilder.CreateTorus("trim", { diameter: 0.98, thickness: 0.045, tessellation: 48 }, scene);
  trim.position.y = -0.32;
  trim.material = gold;
  trim.parent = root;
  for (const side of [-1, 1]) {
    const piping = MeshBuilder.CreateTube(
      `piping${side}`,
      { path: [new Vector3(side * 0.42, -0.34, 0.25), new Vector3(side * 0.22, -0.62, 0.38), new Vector3(0, -0.86, 0.46)], radius: 0.022, tessellation: 8 },
      scene,
    );
    piping.material = gold;
    piping.parent = root;
  }
  const shoulders = MeshBuilder.CreateSphere("shoulders", { diameter: 2, segments: 32 }, scene);
  shoulders.scaling = new Vector3(1.05, 0.32, 0.55);
  shoulders.position.y = -1.05;
  shoulders.material = cloth;
  shoulders.parent = root;
  const clasp = MeshBuilder.CreateTorus("clasp", { diameter: 0.22, thickness: 0.05, tessellation: 24 }, scene);
  clasp.rotation.x = Math.PI / 2;
  clasp.position = new Vector3(0, -0.98, 0.5);
  clasp.material = gold;
  clasp.parent = root;

  // Rune rings and the pedestal.
  const rings = new TransformNode("rings", scene);
  rings.parent = root;
  rings.position.y = 0.3;
  const ringA = MeshBuilder.CreateTorus("ringA", { diameter: 2.9, thickness: 0.018, tessellation: 96 }, scene);
  ringA.rotation.x = Math.PI / 2.3;
  const ringB = MeshBuilder.CreateTorus("ringB", { diameter: 3.3, thickness: 0.012, tessellation: 96 }, scene);
  ringB.rotation.x = Math.PI / 1.75;
  ringB.rotation.y = 0.5;
  for (const r of [ringA, ringB]) {
    r.material = runeMat;
    r.parent = rings;
  }
  const pedestal = MeshBuilder.CreateCylinder("pedestal", { height: 0.25, diameterTop: 2.2, diameterBottom: 2.5, tessellation: 64 }, scene);
  pedestal.position.y = -1.42;
  pedestal.material = stone;
  const circle = MeshBuilder.CreateTorus("runeCircle", { diameter: 1.95, thickness: 0.03, tessellation: 96 }, scene);
  circle.position.y = -1.28;
  circle.material = runeMat;

  // Shadows and glow.
  const shadows = new ShadowGenerator(1024, key);
  shadows.useBlurExponentialShadowMap = true;
  shadows.blurKernel = 16;
  for (const m of [skull, crown, jaw, shoulders, collar, curtain, ...horns]) shadows.addShadowCaster(m);
  pedestal.receiveShadows = true;
  const glow = new GlowLayer("glow", scene, { mainTextureSamples: 2, blurKernelSize: 48 });
  glow.intensity = 0.75;

  // Emerald sparks.
  const sparks = new ParticleSystem("sparks", 220, scene);
  sparks.particleTexture = sparkTexture(scene);
  sparks.emitter = new Vector3(0, 0.1, 0);
  sparks.minEmitBox = new Vector3(-1.5, -1.2, -1);
  sparks.maxEmitBox = new Vector3(1.5, 1.4, 1);
  sparks.color1 = new Color4(0.2, 0.96, 0.63, 1);
  sparks.color2 = new Color4(0.7, 1, 0.4, 1);
  sparks.colorDead = new Color4(0, 0.3, 0.15, 0);
  sparks.minSize = 0.02;
  sparks.maxSize = 0.07;
  sparks.minLifeTime = 1.2;
  sparks.maxLifeTime = 2.6;
  sparks.emitRate = 14;
  sparks.blendMode = ParticleSystem.BLENDMODE_ADD;
  sparks.direction1 = new Vector3(-0.1, 0.4, -0.1);
  sparks.direction2 = new Vector3(0.1, 0.8, 0.1);
  sparks.minEmitPower = 0.05;
  sparks.maxEmitPower = 0.25;
  sparks.start();

  return { engine, scene, camera, root, head, eyes, brows, mouth, lip, rings, runeMat, eyeMat, skin, sparks, circle };
}

export default function AvatarTrickster({ state, still = false, particles = true, label }: { state: AvatarState; still?: boolean; particles?: boolean; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const world = useRef<ReturnType<typeof build> | null>(null);
  // Live values GSAP tweens and the render loop reads.
  const live = useRef({ ...LOOKS.idle, magicR: 0.2, magicG: 0.96, magicB: 0.63, shake: 0, hop: 0 });
  const pointer = useRef({ x: 0, y: 0 });
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const w = build(el);
    world.current = w;
    if (!particles) w.sparks.stop();
    const start = performance.now();
    let blink = { next: 2.5, t: 0 };
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      pointer.current = { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: ((e.clientY - r.top) / r.height) * 2 - 1 };
    };
    window.addEventListener("pointermove", onMove);

    w.scene.onBeforeRenderObservable.add(() => {
      const v = live.current;
      const t = (performance.now() - start) / 1000;
      const dt = w.engine.getDeltaTime() / 1000;
      const s = stateRef.current;
      const p = still ? { x: 0, y: 0 } : pointer.current;
      // Float, follow the pointer a little, lean and tilt by state, shake on error.
      w.root.position.y = v.hop + (still ? 0 : Math.sin(t * 1.1) * 0.05);
      w.head.rotation.y += (p.x * 0.35 - w.head.rotation.y) * 0.06;
      w.head.rotation.x += (p.y * 0.15 - v.lean - w.head.rotation.x) * 0.06;
      w.head.rotation.z = v.tilt + v.shake * Math.sin(t * 38) * 0.06;
      // Eyes: glow, blink now and then, glance up while thinking.
      blink.t += dt;
      let open = 1;
      if (blink.t > blink.next) {
        const ph = blink.t - blink.next;
        open = ph < 0.1 ? 1 - ph / 0.1 : ph < 0.2 ? (ph - 0.1) / 0.1 : 1;
        if (ph > 0.2) blink = { next: 2.5 + Math.random() * 3.5, t: 0 };
      }
      for (const e of w.eyes) {
        e.scaling.y = 0.62 * Math.max(0.08, open) * (s === "listening" ? 1.15 : 1);
        e.position.y = 0.1 + (s === "thinking" && !still ? 0.015 + Math.sin(t * 1.4) * 0.01 : 0);
      }
      w.eyeMat.emissiveColor = new Color3(0.37 * v.eye, 0.84 * Math.min(1.4, v.eye), 0.88 * Math.min(1.3, v.eye));
      // Brows: the sly one stays raised.
      w.brows[0].position.y = v.browL;
      w.brows[1].position.y = v.browR;
      w.brows[0].rotation.z = -v.browL * 0.8;
      // Mouth: real speech level while speaking, mic level while listening; the smirk otherwise.
      const level = s === "speaking" ? levels.mouth : s === "listening" ? levels.mic * 0.4 : 0;
      const target = 0.08 + level * 0.55;
      w.mouth.scaling.y += (target - w.mouth.scaling.y) * 0.4;
      w.lip.position.y = -level * 0.06;
      w.lip.rotation.z = (v.smirk - 0.5) * 0.25 * (1 - level);
      // Magic: rune rings, colour, sparks; a faint shape-shifting shimmer on the skin.
      w.rings.rotation.y += dt * v.runes;
      w.rings.rotation.z += dt * v.runes * 0.4;
      const magic = new Color3(v.magicR, v.magicG, v.magicB);
      w.runeMat.emissiveColor = magic.scale(0.75 + 0.25 * Math.sin(t * (s === "thinking" ? 6 : 2)));
      w.sparks.color1 = new Color4(v.magicR, v.magicG, v.magicB, 1);
      w.sparks.emitRate = particles && !still ? v.sparks : 0;
      const shimmer = still ? 0 : Math.max(0, Math.sin(t * 0.7)) ** 24 * 0.18;
      w.skin.emissiveColor = new Color3(shimmer * 0.2, shimmer, shimmer * 0.6);
      w.camera.radius += (v.radius * fit(el) - w.camera.radius) * 0.05;
    });

    // Rendering pauses while the page is hidden (another tab, minimised) and resumes after.
    w.engine.runRenderLoop(() => {
      if (!document.hidden) w.scene.render();
    });
    const ro = new ResizeObserver(() => w.engine.resize());
    ro.observe(el);
    return () => {
      window.removeEventListener("pointermove", onMove);
      ro.disconnect();
      w.engine.stopRenderLoop();
      w.scene.dispose();
      w.engine.dispose();
      world.current = null;
    };
  }, [still, particles]);

  // State changes: GSAP moves every live value to the new look.
  useEffect(() => {
    const look = LOOKS[state];
    const v = live.current;
    const magic = Color3.FromHexString(look.magic);
    const d = still ? 0 : 0.7;
    const tl = gsap.timeline({ defaults: { duration: d, ease: "power3.out", overwrite: "auto" } });
    tl.to(v, { lean: look.lean, tilt: look.tilt, eye: look.eye, browL: look.browL, browR: look.browR, smirk: look.smirk, runes: look.runes, sparks: look.sparks, radius: look.radius, magicR: magic.r, magicG: magic.g, magicB: magic.b }, 0);
    if (!still && state === "greeting") tl.fromTo(v, { hop: 0 }, { hop: 0.12, duration: 0.35, ease: "power2.out", yoyo: true, repeat: 1 }, 0);
    if (!still && state === "success") tl.fromTo(v, { hop: 0 }, { hop: 0.08, duration: 0.25, ease: "power2.out", yoyo: true, repeat: 1 }, 0);
    if (!still && state === "error") tl.fromTo(v, { shake: 1 }, { shake: 0, duration: 0.8, ease: "power2.out" }, 0);
    return () => {
      tl.kill();
    };
  }, [state, still]);

  return <canvas ref={canvas} className="h-full w-full outline-none" role="img" aria-label={label} />;
}

/** Keep the whole figure in frame for any canvas shape (tall views need more distance). */
function fit(el: HTMLCanvasElement): number {
  const aspect = el.clientWidth / Math.max(1, el.clientHeight);
  return Math.max(1, 1.05 / aspect);
}
