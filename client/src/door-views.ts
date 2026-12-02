import * as THREE from 'three';
import type { RegionData } from './bridge.js';
import type { TextureAtlas } from './textures.js';
import { isDoor, doorParts } from './doors.js';

const EMPTY = 65535;
const THICKNESS = 0.125;
const SWING_SECONDS = 0.3;
const faceTiles = [2, 3, 0, 1, 4, 5];

interface DoorView {
  region: string;
  signature: string;
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
  swing: number;
  open: boolean;
}

// Doors are drawn as thin slabs flush with a block edge, hinged at one end, so they can swing open and shut.
export class DoorViews {
  private readonly doors = new Map<string, DoorView>();

  constructor(private readonly scene: THREE.Scene, private readonly atlas: TextureAtlas) {}

  // Rescans a region's blocks; doors that changed state animate, new ones appear in place.
  setRegion(key: string, region: RegionData, size: number): void {
    const found = new Set<string>();
    for (let z = 0; z < size; z++) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const type = region.blocks[x + size * (y + size * z)];
          if (type === EMPTY || !isDoor(type) || doorParts(type).top) continue;
          const wx = region.x * size + x, wy = region.y * size + y, wz = region.z * size + z;
          const id = `${wx},${wy},${wz}`;
          found.add(id);
          const { axis, open, edge } = doorParts(type);
          const signature = `${axis},${edge}`;
          let door = this.doors.get(id);
          if (door && door.signature !== signature) { this.remove(id, door); door = undefined; }
          if (!door) {
            door = this.create(key, signature, axis, edge, type, wx, wy, wz);
            door.open = open;
            door.swing = open ? 1 : 0;
            this.rotate(door, axis, edge);
            this.doors.set(id, door);
          }
          door.region = key;
          door.open = open;
        }
      }
    }
    for (const [id, door] of this.doors) if (door.region === key && !found.has(id)) this.remove(id, door);
  }

  removeRegion(key: string): void {
    for (const [id, door] of this.doors) if (door.region === key) this.remove(id, door);
  }

  update(dt: number): void {
    for (const door of this.doors.values()) {
      const goal = Number(door.open);
      if (door.swing === goal) continue;
      door.swing += Math.sign(goal - door.swing) * Math.min(Math.abs(goal - door.swing), dt / SWING_SECONDS);
      const [axis, edge] = door.signature.split(',').map(Number);
      this.rotate(door, axis, edge);
    }
  }

  dispose(): void {
    for (const [id, door] of this.doors) this.remove(id, door);
  }

  private remove(id: string, door: DoorView): void {
    this.scene.remove(door.group);
    for (const geometry of door.geometries) geometry.dispose();
    this.doors.delete(id);
  }

  // The hinge is at the centre of the slab's low end; opening turns the slab by a quarter turn so it lies along the block's low side.
  // `pivot` is where the slab's outer edge corner sits within the block.
  private vectors(axis: number, edge: number): { pivot: [number, number]; along: [number, number]; inward: [number, number] } {
    const sign = edge === 0 ? 1 : -1;
    const base = edge === 0 ? 0 : 1;
    return axis === 0
      ? { pivot: [0, base], along: [1, 0], inward: [0, sign] }
      : { pivot: [base, 0], along: [0, 1], inward: [sign, 0] };
  }

  private rotate(door: DoorView, axis: number, edge: number): void {
    const { along, inward } = this.vectors(axis, edge);
    // Turning by +90 degrees about y sends (x, z) to (z, -x); pick the direction that lands on the inward vector.
    const turn = along[1] === inward[0] && -along[0] === inward[1] ? Math.PI / 2 : -Math.PI / 2;
    const eased = door.swing * door.swing * (3 - 2 * door.swing);
    door.group.rotation.y = turn * eased;
  }

  private create(region: string, signature: string, axis: number, edge: number, type: number, wx: number, wy: number, wz: number): DoorView {
    const { pivot, along, inward } = this.vectors(axis, edge);
    const group = new THREE.Group();
    group.position.set(wx + pivot[0] + (along[0] + inward[0]) * THICKNESS / 2, wy, wz + pivot[1] + (along[1] + inward[1]) * THICKNESS / 2);
    const geometries: THREE.BufferGeometry[] = [];
    for (const top of [false, true]) {
      const geometry = new THREE.BoxGeometry(Math.abs(along[0]) + Math.abs(inward[0]) * THICKNESS, 1,
        Math.abs(along[1]) + Math.abs(inward[1]) * THICKNESS);
      // The top half has its own texture row: the top variant of a door type is the next type id.
      const row = this.atlas.rows.get(type + (top ? 1 : 0)) ?? 0;
      const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
      for (let face = 0; face < 6; face++) {
        const tile = faceTiles[face];
        for (let corner = 0; corner < 4; corner++) {
          const i = face * 4 + corner;
          uv.setXY(i, (tile * 32 + 0.5 + uv.getX(i) * 31) / 192, 1 - (row * 32 + 31.5 - uv.getY(i) * 31) / this.atlas.height);
        }
      }
      geometries.push(geometry);
      const mesh = new THREE.Mesh(geometry, this.atlas.material);
      mesh.position.set(along[0] * (0.5 - THICKNESS / 2), top ? 1.5 : 0.5, along[1] * (0.5 - THICKNESS / 2));
      group.add(mesh);
    }
    this.scene.add(group);
    return { region, signature, group, geometries, swing: 0, open: false };
  }
}
