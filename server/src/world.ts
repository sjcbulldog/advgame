import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { EMPTY, REGION_SIZE, REGION_VOLUME, encodeRegion, decodeRegion,
  positionKey, validatePosition, type Position, type Region } from '@adv/protocol';

export const MAX_REGIONS = 4096;
const MAX_FILE = 64 * 1024 * 1024;
const MAX_EXPANDED = 128 * 1024 * 1024;

export function terrainHeight(x: number, z: number, seed: number): number {
  return Math.floor(4 + 3 * Math.sin((x + seed % 1000) / 18) + 2 * Math.cos((z - seed % 997) / 15));
}

export const GRASS = 0, DIRT = 1, STONE = 2, LOG = 3, LEAVES = 4;
const TREE_RADIUS = 2;

function treeHash(x: number, z: number, seed: number): number {
  let n = (Math.imul(x, 668265263) ^ Math.imul(z, 374761393) ^ Math.imul(seed, 1274126177)) >>> 0;
  n = Math.imul(n ^ (n >>> 13), 1103515245) >>> 0;
  return (n ^ (n >>> 16)) >>> 0;
}

function treeHeight(x: number, z: number, seed: number): number | undefined {
  // Roughly one column in 40 grows a tree; the area around the spawn point stays clear.
  if (Math.abs(x) <= 4 && Math.abs(z) <= 4) return undefined;
  const value = treeHash(x, z, seed);
  return value % 40 === 0 ? 4 + (value >>> 8) % 3 : undefined;
}

export function isTrunk(x: number, z: number, seed: number): boolean {
  return treeHeight(x, z, seed) !== undefined;
}

// Trees are a pure function of position and seed, so they cross region borders consistently.
export function treeBlocks(x: number, z: number, seed: number): Map<number, number> {
  const blocks = new Map<number, number>();
  for (let dz = -TREE_RADIUS; dz <= TREE_RADIUS; dz++) {
    for (let dx = -TREE_RADIUS; dx <= TREE_RADIUS; dx++) {
      const height = treeHeight(x + dx, z + dz, seed);
      if (height === undefined) continue;
      const base = terrainHeight(x + dx, z + dz, seed) + 1;
      const top = base + height - 1;
      if (dx === 0 && dz === 0) {
        for (let y = base; y <= top; y++) blocks.set(y, LOG);
        continue;
      }
      const reach = Math.max(Math.abs(dx), Math.abs(dz));
      const corner = Math.abs(dx) === Math.abs(dz) && reach === TREE_RADIUS;
      const layers: [number, boolean][] = [
        [top - 1, !corner], [top, !corner], [top + 1, reach <= 1], [top + 2, reach <= 1 && (dx === 0 || dz === 0)]
      ];
      for (const [y, present] of layers) {
        if (present && !blocks.has(y)) blocks.set(y, LEAVES);
      }
    }
  }
  const trunk = treeHeight(x, z, seed);
  if (trunk !== undefined) {
    const base = terrainHeight(x, z, seed) + 1;
    for (let y = base; y < base + trunk; y++) blocks.set(y, LOG);
  }
  return blocks;
}

export function generateRegion(p: Position, seed: number): Region {
  validatePosition(p);
  const blocks = new Uint16Array(REGION_VOLUME).fill(EMPTY);
  for (let z = 0; z < REGION_SIZE; z++) {
    for (let x = 0; x < REGION_SIZE; x++) {
      const wx = p.x * REGION_SIZE + x, wz = p.z * REGION_SIZE + z;
      const top = terrainHeight(wx, wz, seed);
      const trees = treeBlocks(wx, wz, seed);
      for (let y = 0; y < REGION_SIZE; y++) {
        const altitude = p.y * REGION_SIZE + y;
        const index = x + REGION_SIZE * (y + REGION_SIZE * z);
        if (altitude <= top) {
          blocks[index] = altitude === top ? GRASS : altitude > top - 4 ? DIRT : STONE;
        } else {
          const tree = trees.get(altitude);
          if (tree !== undefined) blocks[index] = tree;
        }
      }
    }
  }
  return { ...p, blocks };
}

export class WorldStore {
  private readonly regions = new Map<string, Region>();

  constructor(readonly seed: number) {
    if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647) throw new Error('Invalid world seed');
  }

  get size(): number { return this.regions.size; }

  getRegion(p: Position): Region {
    validatePosition(p);
    const key = positionKey(p);
    let region = this.regions.get(key);
    if (!region) {
      if (this.regions.size >= MAX_REGIONS) throw new Error('World region limit reached');
      region = generateRegion(p, this.seed);
      this.regions.set(key, region);
    }
    return region;
  }

  getBlock(p: Position): number {
    const region = this.getRegion({ x: Math.floor(p.x / REGION_SIZE), y: Math.floor(p.y / REGION_SIZE), z: Math.floor(p.z / REGION_SIZE) });
    return region.blocks[this.index(p)];
  }

  // Returns the changed region so callers can announce the new block.
  setBlock(p: Position, type: number): Region {
    const region = this.getRegion({ x: Math.floor(p.x / REGION_SIZE), y: Math.floor(p.y / REGION_SIZE), z: Math.floor(p.z / REGION_SIZE) });
    region.blocks[this.index(p)] = type;
    return region;
  }

  private index(p: Position): number {
    const mod = (v: number) => ((v % REGION_SIZE) + REGION_SIZE) % REGION_SIZE;
    return mod(p.x) + REGION_SIZE * (mod(p.y) + REGION_SIZE * mod(p.z));
  }

  async save(filename: string): Promise<void> {
    const snapshot = gzipSync(JSON.stringify({
      version: 1, generator: 1, seed: this.seed,
      regions: [...this.regions.values()].map(r => encodeRegion(r).toString('base64'))
    }));
    await mkdir(path.dirname(filename), { recursive: true });
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, snapshot, { flag: 'wx' });
      await rename(temporary, filename);
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  static async load(filename: string, defaultSeed: number): Promise<WorldStore> {
    let data: Buffer;
    try {
      if ((await stat(filename)).size > MAX_FILE) throw new Error('World file is too large');
      data = await readFile(filename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new WorldStore(defaultSeed);
      throw error;
    }
    const parsed = JSON.parse(gunzipSync(data, { maxOutputLength: MAX_EXPANDED }).toString('utf8'));
    if (!parsed || parsed.version !== 1 || parsed.generator !== 1 ||
        !Array.isArray(parsed.regions) || parsed.regions.length > MAX_REGIONS) throw new Error('Unsupported world file');
    const world = new WorldStore(parsed.seed);
    for (const encoded of parsed.regions) {
      if (typeof encoded !== 'string' || encoded.length > 12000 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(encoded)) {
        throw new Error('Invalid saved region');
      }
      const region = decodeRegion(Buffer.from(encoded, 'base64'));
      const key = positionKey(region);
      if (world.regions.has(key)) throw new Error('Duplicate saved region');
      world.regions.set(key, region);
    }
    return world;
  }
}
