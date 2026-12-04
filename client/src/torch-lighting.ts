import * as THREE from 'three';
import { isTorch, torchNormal } from '@adv/world';
import type { RegionData, WorldPosition } from './bridge.js';
import { EMPTY, type BlockLookup } from './terrain.js';

const RANGE = 14;
const MAX_MOUNTED = 4;

export class TorchLighting {
  private readonly sources = new Map<string, THREE.Vector3[]>();
  private readonly mounted: THREE.PointLight[];
  private readonly carried: THREE.PointLight;
  private lastUpdate = -Infinity;

  constructor(private readonly scene: THREE.Scene) {
    const make = () => {
      const light = new THREE.PointLight(0xffb35c, 0, RANGE, 2);
      this.scene.add(light);
      return light;
    };
    this.mounted = Array.from({ length: MAX_MOUNTED }, make);
    this.carried = make();
  }

  setRegion(key: string, region: RegionData, size: number): void {
    const sources: THREE.Vector3[] = [];
    for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const type = region.blocks[x + size * (y + size * z)];
      if (!isTorch(type)) continue;
      const normal = torchNormal(type);
      sources.push(new THREE.Vector3(region.x * size + x + 0.5 - normal.x * 0.18,
        region.y * size + y + 0.85, region.z * size + z + 0.5 - normal.z * 0.18));
    }
    this.sources.set(key, sources);
    this.lastUpdate = -Infinity;
  }

  removeRegion(key: string): void {
    this.sources.delete(key);
    this.lastUpdate = -Infinity;
  }

  update(camera: THREE.Camera, held: boolean, getBlock: BlockLookup, solid: (type: number) => boolean, time: number): void {
    this.carried.intensity = held ? 28 : 0;
    this.carried.position.copy(camera.position);
    if (time - this.lastUpdate < 150) return;
    this.lastUpdate = time;
    const nearby = [...this.sources.values()].flat()
      .filter(source => source.distanceToSquared(camera.position) < RANGE * RANGE)
      .sort((a, b) => a.distanceToSquared(camera.position) - b.distanceToSquared(camera.position));
    const visible = nearby.filter(source => {
      const distance = source.distanceTo(camera.position);
      const steps = Math.ceil(distance * 4);
      for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const x = Math.floor(camera.position.x + (source.x - camera.position.x) * t);
        const y = Math.floor(camera.position.y + (source.y - camera.position.y) * t);
        const z = Math.floor(camera.position.z + (source.z - camera.position.z) * t);
        const type = getBlock(x, y, z);
        if (type === undefined || (type !== EMPTY && solid(type))) return false;
      }
      return true;
    }).slice(0, MAX_MOUNTED);
    for (let i = 0; i < this.mounted.length; i++) {
      const source = visible[i], light = this.mounted[i];
      light.intensity = source ? 28 : 0;
      if (source) light.position.copy(source);
    }
  }

  clear(): void {
    this.sources.clear();
    this.lastUpdate = -Infinity;
    for (const light of [...this.mounted, this.carried]) light.intensity = 0;
  }

  dispose(): void {
    this.clear();
    for (const light of [...this.mounted, this.carried]) this.scene.remove(light);
  }
}
