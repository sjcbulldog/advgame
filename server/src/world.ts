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

export function generateRegion(p: Position, seed: number): Region {
  validatePosition(p);
  const blocks = new Uint16Array(REGION_VOLUME).fill(EMPTY);
  for (let z = 0; z < REGION_SIZE; z++) {
    for (let x = 0; x < REGION_SIZE; x++) {
      const top = terrainHeight(p.x * REGION_SIZE + x, p.z * REGION_SIZE + z, seed);
      for (let y = 0; y < REGION_SIZE; y++) {
        const altitude = p.y * REGION_SIZE + y;
        if (altitude <= top) {
          blocks[x + REGION_SIZE * (y + REGION_SIZE * z)] = altitude === top ? 0 : altitude > top - 4 ? 1 : 2;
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
