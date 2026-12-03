import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { EMPTY, REGION_SIZE, REGION_VOLUME, encodeRegion, decodeRegion,
  positionKey, validatePosition, type Position, type Region } from '@adv/protocol';
import { buildingBlock, levelAt, nearBuilding, siteInCell, type Site } from './buildings.js';
export { setBuildings, parseBuildings, CELL as BUILDING_CELL } from './buildings.js';

export const MAX_REGIONS = 4096;
const MAX_FILE = 64 * 1024 * 1024;
const MAX_EXPANDED = 128 * 1024 * 1024;

export const GRASS = 0, DIRT = 1, STONE = 2, LOG = 3, LEAVES = 4, WATER = 5, PLANKS = 6, WINDOW = 7, BUSH_STEM = 8, BUSH_LEAVES = 9, BERRIES = 10, SAND = 28;
export const WATER_LEVEL = 0;
const TREE_RADIUS = 2;

export const MOUNTAIN_HEIGHT = 26;
export const LAKE_DEPTH = 9;
const SNOWLESS_PEAK = 14;
const MAX_TREE_GROUND = 10;

const smooth = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };

// Distance from spawn (Chebyshev) beyond which the terrain is allowed to depart from the gentle starting hills.
function awayFromSpawn(x: number, z: number, inner: number, outer: number): number {
  return smooth((Math.max(Math.abs(x), Math.abs(z)) - inner) / (outer - inner));
}

// Lakes are broad depressions where a smooth periodic field exceeds a threshold. The depth ramps up smoothly from the shore.
function lakeStrength(x: number, z: number, seed: number): number {
  const field = (Math.sin((x + seed % 613) / 21) + Math.cos((z - seed % 577) / 25) + Math.sin((x - z + seed % 211) / 37)) / 3;
  return smooth((field - 0.55) / 0.35) * awayFromSpawn(x, z, 12, 20);
}

// Mountains are ridged, so they form chains and peaks rather than uniform bumps.
function mountainStrength(x: number, z: number, seed: number): number {
  const field = (Math.sin((x - seed % 701) / 47 + Math.cos(z / 61)) + Math.cos((z + seed % 509) / 53 - Math.sin(x / 71)) + Math.sin((x + z) / 89)) / 3;
  const ridge = 1 - Math.abs(Math.sin((x * 0.6 + z * 0.8) / 11 + field * 4)) * 0.35;
  return smooth((field - 0.2) / 0.4) * ridge * awayFromSpawn(x, z, 30, 60);
}

export function terrainHeight(x: number, z: number, seed: number): number {
  return levelAt(x, z, seed, baseHeight) ?? baseHeight(x, z, seed);
}

// The building planned for a grid cell, for tests and tools.
export function buildingSite(cx: number, cz: number, seed: number): Site | null {
  return siteInCell(cx, cz, seed, baseHeight);
}

function baseHeight(x: number, z: number, seed: number): number {
  const lake = lakeStrength(x, z, seed);
  const mountain = mountainStrength(x, z, seed) * (1 - lake);
  const land = 4 + 3 * Math.sin((x + seed % 1000) / 18) + 2 * Math.cos((z - seed % 997) / 15) + MOUNTAIN_HEIGHT * mountain;
  return Math.floor(land + (-LAKE_DEPTH - land) * lake);
}

// Broad, seed-dependent arid zones avoid the starting area and do not alter terrain height.
function desertZone(x: number, z: number, seed: number): boolean {
  const field = (Math.sin((x + seed % 1543) / 72) + Math.cos((z - seed % 1549) / 68) +
    Math.sin((x + z + seed % 617) / 93)) / 3;
  return awayFromSpawn(x, z, 32, 64) * field > 0.35;
}

// Forests and open fields are broad zones; elsewhere trees are scattered.
function treeSpacing(x: number, z: number, seed: number): number {
  const zone = (Math.sin((x + seed % 389) / 33) + Math.cos((z - seed % 439) / 29) + Math.sin((x + z) / 53)) / 3;
  if (zone > 0.2) return 12;
  if (zone < -0.05) return 0;
  return 70;
}

function treeHash(x: number, z: number, seed: number): number {
  let n = (Math.imul(x, 668265263) ^ Math.imul(z, 374761393) ^ Math.imul(seed, 1274126177)) >>> 0;
  n = Math.imul(n ^ (n >>> 13), 1103515245) >>> 0;
  return (n ^ (n >>> 16)) >>> 0;
}

function treeHeight(x: number, z: number, seed: number): number | undefined {
  // The area around the spawn point stays clear.
  if (Math.abs(x) <= 4 && Math.abs(z) <= 4) return undefined;
  if (nearBuilding(x, z, seed, baseHeight)) return undefined;
  const spacing = treeSpacing(x, z, seed);
  if (spacing === 0) return undefined;
  // No trees in lakes, at their edge, or on high mountain slopes.
  const ground = terrainHeight(x, z, seed);
  if (ground <= WATER_LEVEL || ground > MAX_TREE_GROUND || desertZone(x, z, seed)) return undefined;
  const value = treeHash(x, z, seed);
  return value % spacing === 0 ? 4 + (value >>> 8) % 3 : undefined;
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

// Short bushes (a stem, a ring of foliage and a second foliage layer, with some berries) are scattered thinly over
// mountain slopes, above the tree line and below the bare stone peaks. Like trees they are a pure function of position.
const BUSH_SPACING = 50;
const BUSH_MAX_GROUND = 22;

function bushBase(x: number, z: number, seed: number): number | undefined {
  if (nearBuilding(x, z, seed, baseHeight)) return undefined;
  if (desertZone(x, z, seed)) return undefined;
  const ground = terrainHeight(x, z, seed);
  if (ground <= MAX_TREE_GROUND || ground > BUSH_MAX_GROUND) return undefined;
  return treeHash(x, z, seed ^ 0x5bd1e995) % BUSH_SPACING === 0 ? ground + 1 : undefined;
}

export function bushBlocks(x: number, z: number, seed: number): Map<number, number> {
  const blocks = new Map<number, number>();
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const base = bushBase(x + dx, z + dz, seed);
      if (base === undefined) continue;
      if (dx === 0 && dz === 0) {
        blocks.set(base, BUSH_STEM);
        blocks.set(base + 1, BUSH_LEAVES);
      } else if (dx === 0 || dz === 0) {
        blocks.set(base, BUSH_LEAVES);
        blocks.set(base + 1, treeHash(x, z, seed) % 3 === 0 ? BERRIES : BUSH_LEAVES);
      }
    }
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
      const desert = top > WATER_LEVEL && top <= MAX_TREE_GROUND && desertZone(wx, wz, seed);
      const trees = treeBlocks(wx, wz, seed);
      const bushes = bushBlocks(wx, wz, seed);
      for (let y = 0; y < REGION_SIZE; y++) {
        const altitude = p.y * REGION_SIZE + y;
        const index = x + REGION_SIZE * (y + REGION_SIZE * z);
        if (altitude <= top) {
          // Lake beds are dirt and high peaks are bare stone rather than grass.
          if (altitude === top) blocks[index] = buildingBlock(wx, altitude, wz, seed, baseHeight) ?? (desert ? SAND : top < WATER_LEVEL ? DIRT : top > SNOWLESS_PEAK ? STONE : GRASS);
          else blocks[index] = altitude > top - 4 && top <= SNOWLESS_PEAK ? (desert ? SAND : DIRT) : STONE;
        } else if (altitude <= WATER_LEVEL) {
          blocks[index] = WATER;
        } else {
          const built = buildingBlock(wx, altitude, wz, seed, baseHeight);
          const tree = built ?? trees.get(altitude) ?? bushes.get(altitude);
          if (tree !== undefined) blocks[index] = tree;
        }
      }
    }
  }
  return { ...p, blocks };
}

export class WorldStore {
  private readonly regions = new Map<string, Region>();
  private readonly completedQuestInits = new Set<string>();

  constructor(readonly seed: number) {
    if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647) throw new Error('Invalid world seed');
  }

  get size(): number { return this.regions.size; }

  hasQuestInit(key: string): boolean { return this.completedQuestInits.has(key); }
  completeQuestInit(key: string): void {
    if (!key || key.length > 1024 || (!this.completedQuestInits.has(key) && this.completedQuestInits.size >= 1024)) {
      throw new Error('World quest initialization limit reached');
    }
    this.completedQuestInits.add(key);
  }

  hasGeneratedColumns(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    const minRX = Math.floor(minX / REGION_SIZE), maxRX = Math.floor(maxX / REGION_SIZE);
    const minRZ = Math.floor(minZ / REGION_SIZE), maxRZ = Math.floor(maxZ / REGION_SIZE);
    for (const region of this.regions.values()) {
      if (region.x >= minRX && region.x <= maxRX && region.z >= minRZ && region.z <= maxRZ) return true;
    }
    return false;
  }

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
      questInits: [...this.completedQuestInits],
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
    if (parsed.questInits !== undefined) {
      if (!Array.isArray(parsed.questInits) || parsed.questInits.length > 1024 ||
          parsed.questInits.some((key: unknown) => typeof key !== 'string' || key.length < 1 || key.length > 1024) ||
          new Set(parsed.questInits).size !== parsed.questInits.length) throw new Error('Invalid saved quest initialization');
      for (const key of parsed.questInits) world.completedQuestInits.add(key);
    }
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
