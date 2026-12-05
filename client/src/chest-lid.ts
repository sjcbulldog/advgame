import * as THREE from 'three';
import { isChest, CHEST_BASE } from '@adv/world';
import type { TextureAtlas } from './textures.js';

// The lid is the top 11 of the texture's 32 rows (down to the iron band), drawn just outside the chest cube.
export const LID_HEIGHT = 11 / 32;
export const OPEN_ANGLE = (105 * Math.PI) / 180;
const SWING_SECONDS = 0.35;
const GROW = 0.004;
const faceTiles = [2, 3, 0, 1, 4, 5];
// Front direction of each chest facing: +x, -x, +z, -z.
const FRONTS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

interface Lid { x: number; y: number; z: number; group: THREE.Group; inside: THREE.Mesh; swing: number; open: boolean }

// Eased lid angle for an animation progress from 0 (shut) to 1 (open).
export function lidAngle(swing: number): number {
  const t = Math.min(1, Math.max(0, swing));
  return OPEN_ANGLE * t * t * (3 - 2 * t);
}

// An opened chest shows its lid swinging up about the back edge over a dark interior; it swings shut again on close.
export class ChestLids {
  private lid: Lid | undefined;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly insideMaterial = new THREE.MeshBasicMaterial({ color: 0x1c120a });

  constructor(private readonly scene: THREE.Scene, private readonly atlas: TextureAtlas) {}

  get swing(): number { return this.lid?.swing ?? 0; }

  open(x: number, y: number, z: number, type: number): void {
    if (!isChest(type)) return;
    if (this.lid && (this.lid.x !== x || this.lid.y !== y || this.lid.z !== z)) this.remove();
    if (!this.lid) this.lid = this.create(x, y, z, type);
    this.lid.open = true;
  }

  close(): void {
    if (this.lid) this.lid.open = false;
  }

  // The chest block itself went away: drop the lid at once.
  removeAt(x: number, y: number, z: number): void {
    if (this.lid && this.lid.x === x && this.lid.y === y && this.lid.z === z) this.remove();
  }

  update(dt: number): void {
    const lid = this.lid;
    if (!lid) return;
    const goal = Number(lid.open);
    lid.swing += Math.sign(goal - lid.swing) * Math.min(Math.abs(goal - lid.swing), dt / SWING_SECONDS);
    this.pose(lid);
    if (!lid.open && lid.swing === 0) this.remove();
  }

  dispose(): void {
    this.remove();
    this.insideMaterial.dispose();
  }

  private pose(lid: Lid): void {
    lid.group.quaternion.setFromAxisAngle(lid.group.userData.axis as THREE.Vector3, lidAngle(lid.swing));
    lid.inside.visible = lid.swing > 0;
  }

  private remove(): void {
    if (!this.lid) return;
    this.scene.remove(this.lid.group, this.lid.inside);
    for (const geometry of this.geometries) geometry.dispose();
    this.geometries.length = 0;
    this.lid = undefined;
  }

  private create(x: number, y: number, z: number, type: number): Lid {
    const [fx, fz] = FRONTS[type - CHEST_BASE];
    const group = new THREE.Group();
    // Hinged along the top back edge; turning about (-fz, 0, fx) lifts the front edge.
    group.position.set(x + 0.5 - fx * (0.5 + GROW), y + 1 + GROW, z + 0.5 - fz * (0.5 + GROW));
    group.userData.axis = new THREE.Vector3(-fz, 0, fx);
    const size = 1 + 2 * GROW;
    const geometry = new THREE.BoxGeometry(size, LID_HEIGHT + GROW, size);
    const row = this.atlas.rows.get(type) ?? 0;
    const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
    for (let face = 0; face < 6; face++) {
      const tile = faceTiles[face];
      const side = face !== 2 && face !== 3;
      for (let corner = 0; corner < 4; corner++) {
        const i = face * 4 + corner;
        const u = uv.getX(i), v = uv.getY(i);
        // Sides show only the lid's strip at the top of their tile; top and bottom show the whole tile.
        const pixelY = side ? 0.5 + (1 - v) * (LID_HEIGHT * 32 - 1) : 31.5 - v * 31;
        uv.setXY(i, (tile * 32 + 0.5 + u * 31) / 192, 1 - (row * 32 + pixelY) / this.atlas.height);
      }
    }
    this.geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, this.atlas.material);
    mesh.position.set(fx * size / 2, -(LID_HEIGHT + GROW) / 2, fz * size / 2);
    group.add(mesh);
    // A dark floor just above the cube's top stands for the inside of the open chest.
    const insideGeometry = new THREE.PlaneGeometry(0.86, 0.86);
    insideGeometry.rotateX(-Math.PI / 2);
    this.geometries.push(insideGeometry);
    const inside = new THREE.Mesh(insideGeometry, this.insideMaterial);
    inside.position.set(x + 0.5, y + 1 + GROW / 2, z + 0.5);
    inside.visible = false;
    this.scene.add(group, inside);
    const lid: Lid = { x, y, z, group, inside, swing: 0, open: false };
    this.pose(lid);
    return lid;
  }
}
