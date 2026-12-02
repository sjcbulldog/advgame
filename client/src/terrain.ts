import { EMPTY } from '@adv/world';
import type { RegionData, WorldPosition } from './bridge.js';

export { EMPTY };
export type BlockLookup = (x: number, y: number, z: number) => number | undefined;

export class Terrain {
  private readonly regions = new Map<string, RegionData>();

  constructor(readonly regionSize: number) {}

  setRegion(region: RegionData): void {
    this.regions.set(`${region.x},${region.y},${region.z}`, region);
  }

  deleteRegion(region: WorldPosition): void {
    this.regions.delete(`${region.x},${region.y},${region.z}`);
  }

  clear(): void { this.regions.clear(); }

  getBlock(x: number, y: number, z: number): number | undefined {
    const size = this.regionSize;
    const rx = Math.floor(x / size);
    const ry = Math.floor(y / size);
    const rz = Math.floor(z / size);
    const region = this.regions.get(`${rx},${ry},${rz}`);
    return region?.blocks[(x - rx * size) + size * ((y - ry * size) + size * (z - rz * size))];
  }
}
