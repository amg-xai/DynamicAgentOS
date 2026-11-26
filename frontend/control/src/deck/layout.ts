// Where everything sits on the deck: one sector per role around the core, that role's
// agents on arcs inside it, its prop at the sector's outer edge, stations on the rim.
import * as THREE from "three";
import { STATIONS } from "./stations";

export interface DeckAgent {
  id: string;
  name: string;
  role: string;
  capability: string | null;
  tools: string[];
  permissions: string[];
}

export interface Placed extends DeckAgent {
  pos: THREE.Vector3;
}

const PER_ROW = 6;
const ROW0 = 3.15;
const ROW_GAP = 0.8;

export function roleAngles(roles: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  roles.forEach((role, i) => {
    out[role] = (i / roles.length) * Math.PI * 2 + Math.PI / 2; // first role faces the camera
  });
  return out;
}

export function layoutAgents(agents: DeckAgent[], roles: string[]): Placed[] {
  const angles = roleAngles(roles);
  const sector = (Math.PI * 2) / Math.max(1, roles.length);
  const placed: Placed[] = [];
  for (const role of roles) {
    const members = agents.filter((a) => a.role === role).sort((a, b) => a.id.localeCompare(b.id));
    members.forEach((agent, i) => {
      const row = Math.floor(i / PER_ROW);
      const inRow = Math.min(PER_ROW, members.length - row * PER_ROW);
      const slot = i % PER_ROW;
      const spread = sector * 0.78;
      const a = angles[role] + (inRow > 1 ? (slot / (inRow - 1) - 0.5) * spread : 0);
      const r = ROW0 + row * ROW_GAP;
      placed.push({ ...agent, pos: new THREE.Vector3(Math.cos(a) * r, 0.75 + row * 0.12, Math.sin(a) * r) });
    });
  }
  return placed;
}

export function propPosition(angle: number): THREE.Vector3 {
  return new THREE.Vector3(Math.cos(angle) * 5.55, 1.55, Math.sin(angle) * 5.55);
}

export function stationPositions(): Record<string, THREE.Vector3> {
  const out: Record<string, THREE.Vector3> = {};
  STATIONS.forEach((station, i) => {
    const a = (i / STATIONS.length) * Math.PI * 2 + Math.PI / 2 + Math.PI / STATIONS.length;
    out[station.id] = new THREE.Vector3(Math.cos(a) * 7.3, 0.9, Math.sin(a) * 7.3);
  });
  return out;
}
