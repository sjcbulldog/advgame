import * as THREE from 'three';
import { isBed, bedParts, bedPartner } from '@adv/world';
import type { RegionData } from './bridge.js';

export interface BedCell { x: number; y: number; z: number; type: number }

// A drawn bed: `length` cells along its axis from (x, z) and `width` cells across; the head lies at the +axis end when headPositive.
export interface BedLayout { x: number; y: number; z: number; axis: number; headPositive: boolean; length: number; width: number }

const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

// Beds lying side by side or end to end that exactly fill a rectangle are drawn as one big bed; anything else is drawn pair by pair.
export function layoutBeds(cells: Iterable<BedCell>): BedLayout[] {
  const byKey = new Map<string, BedCell>();
  for (const cell of cells) if (isBed(cell.type)) byKey.set(cellKey(cell.x, cell.y, cell.z), cell);
  const paired = (cell: BedCell, group: Map<string, BedCell>) => {
    const p = bedPartner(cell.type, cell);
    const other = group.get(cellKey(p.x, p.y, p.z));
    if (!other) return undefined;
    const back = bedPartner(other.type, other);
    return back.x === cell.x && back.z === cell.z && bedParts(other.type).head !== bedParts(cell.type).head ? other : undefined;
  };
  const layouts: BedLayout[] = [];
  const seen = new Set<string>();
  for (const [start, first] of byKey) {
    if (seen.has(start)) continue;
    const { axis, headPositive } = bedParts(first.type);
    const group = new Map<string, BedCell>([[start, first]]);
    seen.add(start);
    const queue = [first];
    while (queue.length) {
      const cell = queue.pop()!;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const key = cellKey(cell.x + dx, cell.y, cell.z + dz);
        const next = byKey.get(key);
        if (!next || seen.has(key)) continue;
        const parts = bedParts(next.type);
        if (parts.axis !== axis || parts.headPositive !== headPositive) continue;
        seen.add(key);
        group.set(key, next);
        queue.push(next);
      }
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const cell of group.values()) {
      minX = Math.min(minX, cell.x); maxX = Math.max(maxX, cell.x);
      minZ = Math.min(minZ, cell.z); maxZ = Math.max(maxZ, cell.z);
    }
    const sizeX = maxX - minX + 1, sizeZ = maxZ - minZ + 1;
    const rectangle = group.size === sizeX * sizeZ && [...group.values()].every(cell => paired(cell, group));
    const shape = (x: number, z: number, sx: number, sz: number): BedLayout =>
      ({ x, y: first.y, z, axis, headPositive, length: axis === 0 ? sx : sz, width: axis === 0 ? sz : sx });
    if (rectangle) { layouts.push(shape(minX, minZ, sizeX, sizeZ)); continue; }
    const drawn = new Set<BedCell>();
    for (const cell of group.values()) {
      if (drawn.has(cell)) continue;
      const other = paired(cell, group);
      drawn.add(cell);
      if (other) drawn.add(other);
      const x = Math.min(cell.x, other?.x ?? cell.x), z = Math.min(cell.z, other?.z ?? cell.z);
      layouts.push(shape(x, z, other && axis === 0 ? 2 : 1, other && axis === 1 ? 2 : 1));
    }
  }
  return layouts;
}

const materials = {
  frame: new THREE.MeshStandardMaterial({ color: 0x7a4b26, roughness: 0.85 }),
  board: new THREE.MeshStandardMaterial({ color: 0x563219, roughness: 0.85 }),
  mattress: new THREE.MeshStandardMaterial({ color: 0xf1ede4, roughness: 0.95 }),
  pillow: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 }),
  blanket: new THREE.MeshStandardMaterial({ color: 0xb8323a, roughness: 0.9 })
};

// Bed blocks are not part of the region meshes; every loaded bed cell is collected here and the beds are redrawn when any change.
export class BedViews {
  private readonly cells = new Map<string, BedCell & { region: string }>();
  private readonly group = new THREE.Group();
  private dirty = false;

  constructor(private readonly scene: THREE.Scene) {
    this.scene.add(this.group);
  }

  setRegion(key: string, region: RegionData, size: number): void {
    this.drop(key);
    for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const type = region.blocks[x + size * (y + size * z)];
      if (!isBed(type)) continue;
      const wx = region.x * size + x, wy = region.y * size + y, wz = region.z * size + z;
      this.cells.set(cellKey(wx, wy, wz), { x: wx, y: wy, z: wz, type, region: key });
      this.dirty = true;
    }
  }

  removeRegion(key: string): void {
    this.drop(key);
  }

  // Number of bed meshes groups currently drawn (one per layout).
  get count(): number { return this.group.children.length; }

  update(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.clear();
    for (const layout of layoutBeds(this.cells.values())) this.group.add(this.build(layout));
  }

  reset(): void {
    this.clear();
    this.cells.clear();
    this.dirty = false;
  }

  dispose(): void {
    this.reset();
    this.scene.remove(this.group);
  }

  private drop(key: string): void {
    for (const [id, cell] of this.cells) if (cell.region === key) { this.cells.delete(id); this.dirty = true; }
  }

  private clear(): void {
    for (const child of [...this.group.children]) {
      child.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose(); });
      this.group.remove(child);
    }
  }

  // Parts are laid out in bed coordinates: u runs along the bed (0..length), v across it (0..width).
  private build(layout: BedLayout): THREE.Group {
    const bed = new THREE.Group();
    const { length, width, axis, headPositive } = layout;
    bed.position.set(layout.x, layout.y, layout.z);
    const box = (u0: number, u1: number, y0: number, y1: number, v0: number, v1: number, material: THREE.Material) => {
      if (!headPositive) [u0, u1] = [length - u1, length - u0];
      const [x0, x1, z0, z1] = axis === 0 ? [u0, u1, v0, v1] : [v0, v1, u0, u1];
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), material);
      mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      bed.add(mesh);
    };
    // With headPositive the head end is at u = length.
    const head = length;
    for (const u of [0.04, head - 0.16]) for (const v of [0.04, width - 0.16]) box(u, u + 0.12, 0, 0.12, v, v + 0.12, materials.board);
    box(0.02, head - 0.02, 0.12, 0.32, 0.02, width - 0.02, materials.frame);
    box(0.05, head - 0.1, 0.32, 0.5, 0.06, width - 0.06, materials.mattress);
    box(head - 0.1, head, 0, 0.95, 0, width, materials.board);
    box(0, 0.08, 0, 0.6, 0, width, materials.board);
    for (let cell = 0; cell < width; cell++) box(head - 0.55, head - 0.14, 0.5, 0.64, cell + 0.12, cell + 0.88, materials.pillow);
    box(0.06, head - 0.7, 0.28, 0.56, 0.03, width - 0.03, materials.blanket);
    return bed;
  }
}
