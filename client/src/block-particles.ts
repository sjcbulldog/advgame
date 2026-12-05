import * as THREE from 'three';
import type { WorldPosition } from './bridge.js';

interface Chip { mesh: THREE.Mesh; velocity: THREE.Vector3; spin: THREE.Vector3 }
interface Burst { group: THREE.Group; materials: THREE.MeshBasicMaterial[]; chips: Chip[]; elapsed: number }

const LIFETIME = 0.6;
const CHIPS = 14;
const MAX_BURSTS = 12;
const GRAVITY = 9;
const FALLBACK_COLORS = [0x8a8a8a, 0x6f6f6f, 0xa5a5a5];

// Chips of a struck block that fly off the face that was hit, fall and fade.
export class BlockParticles {
  private readonly bursts: Burst[] = [];
  private readonly geometry = new THREE.BoxGeometry(0.09, 0.09, 0.09);

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion: () => boolean = () => false,
    private readonly random: () => number = Math.random) {}

  // block is the struck cell; normal points out of the struck face (toward the player).
  burst(block: WorldPosition, normal: WorldPosition, colors: readonly number[] = FALLBACK_COLORS): void {
    if (this.bursts.length >= MAX_BURSTS) this.remove(this.bursts[0]);
    const palette = colors.length ? colors : FALLBACK_COLORS;
    const materials = palette.map(color => new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false }));
    const group = new THREE.Group();
    group.name = 'block-hit-particles';
    const n = new THREE.Vector3(normal.x, normal.y, normal.z);
    if (n.lengthSq() === 0) n.set(0, 1, 0);
    n.normalize();
    // Two axes across the struck face to scatter the chips over it.
    const across = Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const u = new THREE.Vector3().crossVectors(n, across).normalize();
    const v = new THREE.Vector3().crossVectors(n, u).normalize();
    const face = new THREE.Vector3(block.x + 0.5, block.y + 0.5, block.z + 0.5).addScaledVector(n, 0.52);
    const still = this.reducedMotion();
    const chips: Chip[] = [];
    const count = still ? 6 : CHIPS;
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(this.geometry, materials[i % materials.length]);
      mesh.position.copy(face).addScaledVector(u, (this.random() - 0.5) * 0.7).addScaledVector(v, (this.random() - 0.5) * 0.7);
      mesh.rotation.set(this.random() * Math.PI, this.random() * Math.PI, 0);
      mesh.scale.setScalar(0.6 + this.random() * 0.8);
      group.add(mesh);
      const velocity = still ? new THREE.Vector3() : n.clone().multiplyScalar(1.2 + this.random() * 1.6)
        .addScaledVector(u, (this.random() - 0.5) * 2.2).addScaledVector(v, (this.random() - 0.5) * 2.2);
      if (!still) velocity.y += 1.2 + this.random() * 1.2;
      chips.push({ mesh, velocity, spin: new THREE.Vector3(this.random() * 12 - 6, this.random() * 12 - 6, 0) });
    }
    this.scene.add(group);
    this.bursts.push({ group, materials, chips, elapsed: 0 });
  }

  get active(): number { return this.bursts.length; }

  update(dt: number): void {
    const still = this.reducedMotion();
    for (const burst of [...this.bursts]) {
      burst.elapsed += dt;
      if (burst.elapsed >= LIFETIME) { this.remove(burst); continue; }
      const fade = 1 - burst.elapsed / LIFETIME;
      for (const material of burst.materials) material.opacity = Math.min(1, fade * 1.6);
      if (still) continue;
      for (const chip of burst.chips) {
        chip.mesh.position.addScaledVector(chip.velocity, dt);
        chip.velocity.y -= GRAVITY * dt;
        chip.mesh.rotation.x += chip.spin.x * dt;
        chip.mesh.rotation.y += chip.spin.y * dt;
      }
    }
  }

  private remove(burst: Burst): void {
    this.scene.remove(burst.group);
    for (const material of burst.materials) material.dispose();
    this.bursts.splice(this.bursts.indexOf(burst), 1);
  }

  clear(): void { for (const burst of [...this.bursts]) this.remove(burst); }
  dispose(): void { this.clear(); this.geometry.dispose(); }
}

// A few representative colours from a block's side face in the texture atlas row (192x32, six 32px faces).
export function samplePalette(pixels: Uint8ClampedArray, width: number, count = 4): number[] {
  const colors: number[] = [];
  const points = [[5, 6], [21, 9], [11, 22], [26, 26], [16, 16], [8, 28]];
  for (const [x, y] of points.slice(0, count)) {
    const i = (y * width + x) * 4;
    if (pixels[i + 3] < 128) continue;
    colors.push((pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]);
  }
  return colors;
}
