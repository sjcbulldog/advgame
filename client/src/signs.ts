import * as THREE from 'three';
import { EYE_HEIGHT } from './first-person.js';
import type { WorldPosition, SignData as Sign } from './bridge.js';

// Must match the sign geometry in @adv/protocol: faces 0..3 have outward normals +z, +x, -z, -x and the sign extends to the viewer's right.
const NORMALS = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const signNormal = (face: number): { x: number; z: number } => ({ x: NORMALS[face][0], z: NORMALS[face][1] });
function signCells(sign: Sign): WorldPosition[] {
  const normal = signNormal(sign.face);
  const cells: WorldPosition[] = [];
  for (let h = 0; h < sign.height; h++) {
    for (let w = 0; w < sign.width; w++) cells.push({ x: sign.x + normal.z * w, y: sign.y + h, z: sign.z - normal.x * w });
  }
  return cells;
}

// How far a sign floats in front of its wall so it does not z-fight with the block face.
const OFFSET = 0.02;
const PIXELS_PER_BLOCK = 64;
const PADDING = 0.08;

// The sign's panel as a rectangle: its center, outward normal and half extents along the right and up directions.
export function signPlane(sign: Sign): { center: THREE.Vector3; normal: THREE.Vector3; right: THREE.Vector3 } {
  const normal = signNormal(sign.face);
  const right = new THREE.Vector3(normal.z, 0, -normal.x);
  const cells = signCells(sign);
  const first = cells[0], last = cells[cells.length - 1];
  // The panel lies on the wall surface: the cell's side that touches the block behind it.
  const wall = new THREE.Vector3((first.x + last.x) / 2 + 0.5 - normal.x * (0.5 - OFFSET), (first.y + last.y) / 2 + 0.5, (first.z + last.z) / 2 + 0.5 - normal.z * (0.5 - OFFSET));
  return { center: wall, normal: new THREE.Vector3(normal.x, 0, normal.z), right };
}

// The distance along the view ray to the nearest sign within reach that it crosses, if any.
export function pickSign(position: WorldPosition, heading: number, pitch: number, reach: number, signs: Iterable<Sign>): { sign: Sign; distance: number } | undefined {
  const origin = new THREE.Vector3(position.x, position.y + EYE_HEIGHT, position.z);
  const dir = new THREE.Vector3(-Math.sin(heading) * Math.cos(pitch), Math.sin(pitch), -Math.cos(heading) * Math.cos(pitch));
  let best: { sign: Sign; distance: number } | undefined;
  for (const sign of signs) {
    const { center, normal, right } = signPlane(sign);
    const facing = dir.dot(normal);
    if (facing >= 0) continue;
    const distance = center.clone().sub(origin).dot(normal) / facing;
    if (distance < 0 || distance > reach || (best && distance >= best.distance)) continue;
    const offset = origin.clone().addScaledVector(dir, distance).sub(center);
    if (Math.abs(offset.dot(right)) <= sign.width / 2 && Math.abs(offset.y) <= sign.height / 2) best = { sign, distance };
  }
  return best;
}

// Greedy word wrap of the text into lines no wider than `width`, honouring explicit newlines.
export function wrapText(text: string, width: (line: string) => number, limit: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      for (let piece = word; piece;) {
        const trial = line ? `${line} ${piece}` : piece;
        if (width(trial) <= limit) { line = trial; piece = ''; continue; }
        if (line) { lines.push(line); line = ''; continue; }
        // A single word wider than the sign is broken by characters.
        let cut = 1;
        while (cut < piece.length && width(piece.slice(0, cut + 1)) <= limit) cut++;
        lines.push(piece.slice(0, cut));
        piece = piece.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}

function paint(sign: Sign): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = sign.width * PIXELS_PER_BLOCK;
  canvas.height = sign.height * PIXELS_PER_BLOCK;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = '#c9a36a';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = '#6b4a24';
    context.lineWidth = 4;
    context.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
    const margin = PADDING * PIXELS_PER_BLOCK;
    const inner = { width: canvas.width - margin * 2, height: canvas.height - margin * 2 };
    context.fillStyle = '#2b1a0a';
    context.textBaseline = 'top';
    // Pick the largest font whose wrapped text fits the sign.
    let size = Math.min(inner.height, 24), lines: string[] = [];
    for (; size >= 6; size -= 2) {
      context.font = `bold ${size}px sans-serif`;
      lines = wrapText(sign.text, line => context.measureText(line).width, inner.width);
      if (lines.length * size * 1.15 <= inner.height) break;
    }
    const lineHeight = size * 1.15;
    const top = margin + Math.max(0, (inner.height - lines.length * lineHeight) / 2);
    lines.forEach((line, i) => {
      context.fillText(line, margin + (inner.width - context.measureText(line).width) / 2, top + i * lineHeight);
    });
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

// Draws every sign as a textured panel flat against its wall.
export class SignViews {
  private readonly views = new Map<number, { signature: string; mesh: THREE.Mesh }>();
  private latest = new Map<number, Sign>();

  constructor(private readonly scene: THREE.Scene) {}

  get signs(): Iterable<Sign> { return this.latest.values(); }

  setSigns(signs: Sign[]): void {
    this.latest = new Map(signs.map(sign => [sign.id, sign]));
    for (const [id, view] of this.views) if (!this.latest.has(id)) this.remove(id, view);
    for (const sign of signs) {
      const signature = JSON.stringify(sign);
      const existing = this.views.get(sign.id);
      if (existing?.signature === signature) continue;
      if (existing) this.remove(sign.id, existing);
      const texture = paint(sign);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sign.width, sign.height), new THREE.MeshLambertMaterial({ map: texture }));
      const { center, normal } = signPlane(sign);
      mesh.position.copy(center);
      mesh.rotation.y = Math.atan2(normal.x, normal.z);
      this.scene.add(mesh);
      this.views.set(sign.id, { signature, mesh });
    }
  }

  dispose(): void {
    for (const [id, view] of this.views) this.remove(id, view);
    this.latest.clear();
  }

  private remove(id: number, view: { mesh: THREE.Mesh }): void {
    this.scene.remove(view.mesh);
    view.mesh.geometry.dispose();
    const material = view.mesh.material as THREE.MeshLambertMaterial;
    material.map?.dispose();
    material.dispose();
    this.views.delete(id);
  }
}
