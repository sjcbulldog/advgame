import * as THREE from 'three';
import type { WorldPosition } from './bridge.js';
import { EMPTY, type BlockLookup } from './terrain.js';
import { DAY_SECONDS, sunElevation } from './sky.js';

const AMETHYST = 31, CRYSTAL = 32;
const SEARCH_RADIUS = 14, MAX_VISITS = 5000;
const MAX_GLOWS = 4, MAX_OPENINGS = 2;
const directions = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;

interface Source extends WorldPosition { type: 'opening' | 'amethyst' | 'crystal' }
export interface CaveLightSample { underground: boolean | undefined; sources: Source[] }

function openToSky(x: number, y: number, z: number, getBlock: BlockLookup, solid: (type: number) => boolean): boolean | undefined {
  for (let dy = 1; dy <= 12; dy++) {
    const type = getBlock(x, y + dy, z);
    if (type === undefined) return undefined;
    if (type !== EMPTY && type !== 4 && type !== 7 && solid(type)) return false;
  }
  return true;
}

function belowTerrain(x: number, y: number, z: number, getBlock: BlockLookup, solid: (type: number) => boolean): boolean | undefined {
  for (let dy = 1; dy <= 12; dy++) {
    const type = getBlock(x, y + dy, z);
    if (type === undefined) return undefined;
    if (type !== EMPTY && solid(type) && (type === 0 || type === 1 || type === 2 || type === 28)) return true;
  }
  return false;
}

function addSource(sources: Source[], candidate: Source, max: number): void {
  const similar = sources.filter(source => source.type === candidate.type);
  if (similar.length >= max || similar.some(source =>
    Math.hypot(source.x - candidate.x, source.y - candidate.y, source.z - candidate.z) < 3.5)) return;
  sources.push(candidate);
}

export function sampleCaveLight(position: WorldPosition, getBlock: BlockLookup, solid: (type: number) => boolean): CaveLightSample {
  const start = { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
  const startType = getBlock(start.x, start.y, start.z);
  if (startType === undefined) return { underground: undefined, sources: [] };
  const underground = belowTerrain(start.x, start.y, start.z, getBlock, solid);
  if (underground !== true) return { underground, sources: [] };

  const queue = [{ ...start, distance: 0 }];
  const seen = new Set([`${start.x},${start.y},${start.z}`]);
  const sources: Source[] = [];
  let openings = 0, glows = 0;
  for (let i = 0; i < queue.length && i < MAX_VISITS; i++) {
    const { x, y, z, distance } = queue[i];
    if (openToSky(x, y, z, getBlock, solid) === true) {
      if (openings < MAX_OPENINGS) {
        const before = sources.length;
        addSource(sources, { x: x + 0.5, y: y + 0.5, z: z + 0.5, type: 'opening' }, MAX_OPENINGS);
        openings += sources.length - before;
      }
      continue;
    }
    if (distance >= SEARCH_RADIUS) continue;
    for (const [dx, dy, dz] of directions) {
      const nx = x + dx, ny = y + dy, nz = z + dz, key = `${nx},${ny},${nz}`;
      const type = getBlock(nx, ny, nz);
      if (glows < MAX_GLOWS && (type === AMETHYST || type === CRYSTAL)) {
        const before = sources.length;
        addSource(sources, { x: x + 0.5 + dx * 0.45, y: y + 0.5 + dy * 0.45, z: z + 0.5 + dz * 0.45,
          type: type === AMETHYST ? 'amethyst' : 'crystal' }, MAX_GLOWS);
        glows += sources.length - before;
      }
      if (type === undefined || (type !== EMPTY && solid(type)) || seen.has(key)) continue;
      seen.add(key);
      queue.push({ x: nx, y: ny, z: nz, distance: distance + 1 });
    }
  }
  return { underground: true, sources };
}

export class CaveLighting {
  private readonly lights: THREE.PointLight[];
  private sample: CaveLightSample = { underground: false, sources: [] };
  private lastSample = -Infinity;
  private dirty = true;
  private exposure = 1;

  constructor(private readonly scene: THREE.Scene, private readonly ambient: THREE.AmbientLight,
    private readonly sun: THREE.DirectionalLight) {
    this.lights = Array.from({ length: MAX_GLOWS + MAX_OPENINGS }, () => {
      const light = new THREE.PointLight(0xffffff, 0, 12, 2);
      this.scene.add(light);
      return light;
    });
  }

  invalidate(): void { this.dirty = true; }

  update(position: WorldPosition, getBlock: BlockLookup, solid: (type: number) => boolean,
    time: number, seconds: number, dt: number): void {
    if (time - this.lastSample >= 250 || (this.dirty && time - this.lastSample >= 50)) {
      const sample = sampleCaveLight(position, getBlock, solid);
      if (sample.underground !== undefined) this.sample = sample;
      this.lastSample = time;
      this.dirty = false;
    }
    const target = this.sample.underground ? 0.025 : 1;
    this.exposure = THREE.MathUtils.damp(this.exposure, target, 4, Math.max(0, dt));
    this.ambient.intensity *= this.exposure;
    this.sun.intensity *= this.exposure;
    const hour = (((seconds % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS) / DAY_SECONDS * 24;
    const daylight = Math.max(0, sunElevation(hour));
    for (let i = 0; i < this.lights.length; i++) {
      const light = this.lights[i], source = this.sample.sources[i];
      if (!source) { light.intensity = 0; continue; }
      light.position.set(source.x, source.y, source.z);
      light.color.setHex(source.type === 'opening' ? 0xffe6bd : source.type === 'amethyst' ? 0xc278ff : 0x56f5eb);
      light.distance = source.type === 'opening' ? 18 : 12;
      light.intensity = source.type === 'opening' ? 3 + 40 * daylight : 18;
    }
  }

  reset(): void {
    this.sample = { underground: false, sources: [] };
    this.exposure = 1;
    this.lastSample = -Infinity;
    this.dirty = true;
    for (const light of this.lights) light.intensity = 0;
  }

  dispose(): void {
    for (const light of this.lights) this.scene.remove(light);
  }
}
