import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { EMPTY, BLOCK_DEF, REGION_SIZE, REGION_VOLUME, encodeRegion, decodeRegion,
  positionKey, validatePosition, type Position, type Region } from '@adv/protocol';
import { validObjectLabel, validAbilities, type Abilities, signCells, signCorners, signBacking, validSignShape, validSignText, type Sign, type SignShape } from '@adv/protocol';
import { buildingBlock, levelAt, nearBuilding, setBuildings as setBuildingDefinitions, siteInCell, siteItems, CELL as BUILDING_CELL, type BuildingDef, type Site } from './buildings.js';
import { CAVE_CELL, CAVE_MAX_X_OFFSET, CAVE_MIN_Z_OFFSET, CAVE_MAX_Z_OFFSET,
  caveAir, caveCellBounds, caveEntrance, caveFeature, caveSite, type CaveSite } from './caves.js';
import type { CombatJournal } from './combat-journal.js';
export { parseBuildings, CELL as BUILDING_CELL } from './buildings.js';

export const MAX_REGIONS = 4096;
const MAX_FILE = 64 * 1024 * 1024;
const MAX_EXPANDED = 128 * 1024 * 1024;

export const GRASS = 0, DIRT = 1, STONE = 2, LOG = 3, LEAVES = 4, WATER = 5, PLANKS = 6, WINDOW = 7, BUSH_STEM = 8, BUSH_LEAVES = 9, BERRIES = 10, SAND = 28, SNOW = 30;
export const AMETHYST = 31, CRYSTAL = 32;
export const WATER_LEVEL = 0;
const TREE_RADIUS = 2;
const FOREST_TREE_SPACING = 24;

export const MOUNTAIN_HEIGHT = 26;
export const LAKE_DEPTH = 9;
const SNOWLESS_PEAK = 14;
// Peaks higher than this wear a snowcap on their topmost block (above the highest bushes).
export const SNOW_LINE = 22;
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

// Floating objects that world-generated buildings hold inside this region.
export function buildingItemsIn(p: Position, seed: number): { object: number; at: Position }[] {
  const minX = p.x * REGION_SIZE, minY = p.y * REGION_SIZE, minZ = p.z * REGION_SIZE;
  const inside = (at: Position) => at.x >= minX && at.x < minX + REGION_SIZE && at.y >= minY && at.y < minY + REGION_SIZE &&
    at.z >= minZ && at.z < minZ + REGION_SIZE;
  const items: { object: number; at: Position }[] = [];
  for (let cz = Math.floor(minZ / BUILDING_CELL); cz <= Math.floor((minZ + REGION_SIZE - 1) / BUILDING_CELL); cz++) {
    for (let cx = Math.floor(minX / BUILDING_CELL); cx <= Math.floor((minX + REGION_SIZE - 1) / BUILDING_CELL); cx++) {
      const site = buildingSite(cx, cz, seed);
      if (site) items.push(...siteItems(site).filter(item => inside(item.at)));
    }
  }
  return items;
}

const caveSites = new Map<string, CaveSite | undefined>();
export function setBuildings(definitions: BuildingDef[]): void {
  setBuildingDefinitions(definitions);
  caveSites.clear();
}

export function naturalCaveSite(cx: number, cz: number, seed: number): CaveSite | undefined {
  const key = `${cx},${cz},${seed}`;
  if (!caveSites.has(key)) {
    if (caveSites.size >= 4096) caveSites.clear();
    caveSites.set(key, caveSite(cx, cz, seed, terrainHeight, (x, z, s) => nearBuilding(x, z, s, baseHeight)));
  }
  return caveSites.get(key);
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
  if (zone > 0.2) return FOREST_TREE_SPACING;
  if (zone < -0.05) return 0;
  return 70;
}

export function isForest(x: number, z: number, seed: number): boolean {
  const ground = terrainHeight(x, z, seed);
  return treeSpacing(x, z, seed) === FOREST_TREE_SPACING && ground > WATER_LEVEL && ground <= MAX_TREE_GROUND &&
    !desertZone(x, z, seed) && !nearBuilding(x, z, seed, baseHeight);
}

export function isGrassland(x: number, z: number, seed: number): boolean {
  const ground = terrainHeight(x, z, seed);
  return treeSpacing(x, z, seed) !== FOREST_TREE_SPACING && ground > WATER_LEVEL && ground <= MAX_TREE_GROUND &&
    !desertZone(x, z, seed) && !nearBuilding(x, z, seed, baseHeight);
}

export function isDesert(x: number, z: number, seed: number): boolean {
  const ground = terrainHeight(x, z, seed);
  return ground > WATER_LEVEL && ground <= MAX_TREE_GROUND &&
    desertZone(x, z, seed) && !nearBuilding(x, z, seed, baseHeight);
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
  const caves: CaveSite[] = [];
  const minX = p.x * REGION_SIZE, maxX = minX + REGION_SIZE - 1;
  const minZ = p.z * REGION_SIZE, maxZ = minZ + REGION_SIZE - 1;
  for (let cz = Math.floor((minZ - CAVE_MAX_Z_OFFSET) / CAVE_CELL); cz <= Math.floor((maxZ - CAVE_MIN_Z_OFFSET) / CAVE_CELL); cz++) {
    for (let cx = Math.floor((minX - CAVE_MAX_X_OFFSET) / CAVE_CELL); cx <= Math.floor(maxX / CAVE_CELL); cx++) {
      const bounds = caveCellBounds(cx, cz, seed);
      if (!bounds || bounds.maxX < minX || bounds.minX > maxX || bounds.maxZ < minZ || bounds.minZ > maxZ) continue;
      const cave = naturalCaveSite(cx, cz, seed);
      if (cave) caves.push(cave);
    }
  }
  for (let z = 0; z < REGION_SIZE; z++) {
    for (let x = 0; x < REGION_SIZE; x++) {
      const wx = p.x * REGION_SIZE + x, wz = p.z * REGION_SIZE + z;
      const top = terrainHeight(wx, wz, seed);
      const desert = top > WATER_LEVEL && top <= MAX_TREE_GROUND && desertZone(wx, wz, seed);
      const trees = treeBlocks(wx, wz, seed);
      const bushes = bushBlocks(wx, wz, seed);
      const entrance = caves.some(cave => caveEntrance(cave, wx, wz));
      for (let y = 0; y < REGION_SIZE; y++) {
        const altitude = p.y * REGION_SIZE + y;
        const index = x + REGION_SIZE * (y + REGION_SIZE * z);
        if (altitude <= top) {
          // Lake beds are dirt and high peaks are bare stone rather than grass.
          let feature: ReturnType<typeof caveFeature>;
          for (const cave of caves) {
            feature = caveFeature(cave, wx, altitude, wz);
            if (feature) break;
          }
          if (feature) blocks[index] = feature === 'water' ? WATER : feature === 'amethyst' ? AMETHYST : CRYSTAL;
          else if (caves.some(cave => caveAir(cave, wx, altitude, wz))) blocks[index] = EMPTY;
          else if (altitude === top) blocks[index] = buildingBlock(wx, altitude, wz, seed, baseHeight) ?? (desert ? SAND : top < WATER_LEVEL ? DIRT : top > SNOWLESS_PEAK ? STONE : GRASS);
          else blocks[index] = altitude > top - 4 && top <= SNOWLESS_PEAK ? (desert ? SAND : DIRT) : STONE;
        } else if (altitude <= WATER_LEVEL) {
          blocks[index] = WATER;
        } else {
          const built = buildingBlock(wx, altitude, wz, seed, baseHeight);
          const tree = built ?? (entrance ? undefined : trees.get(altitude) ?? bushes.get(altitude));
          if (tree !== undefined) blocks[index] = tree;
          else if (altitude === top + 1 && top > SNOW_LINE) blocks[index] = SNOW;
        }
      }
    }
  }
  return { ...p, blocks };
}

// A shopkeeper-style NPC that lives inside a building: it starts at (spawnX, spawnZ) and never leaves the
// inclusive interior cell ranges. `y` is the feet level (the block above the floor).
export interface NpcStock { id: number; object: number; label?: string; cost?: number; questRef?: string }
export interface TownBounds { key: string; x: number; z: number; level: number; width: number; length: number; height: number }
export interface QuestCave { key: string; x: number; z: number; ground: number }
export interface NpcHome {
  entity: string;
  questRef?: string;
  y: number;
  minX: number; maxX: number; minZ: number; maxZ: number;
  spawnX: number; spawnZ: number;
  // An object (by definition id, with an optional custom name) the NPC carries until a player accepts it.
  gives?: { object: number; label?: string; cost?: number; questRef?: string };
  stock?: NpcStock[];
  initialStock?: NpcStock[];
  abilities?: Abilities;
  gold?: number;
}

const MAX_NPC_HOMES = 256;
const MAX_SIGNS = 4096;

function validSign(sign: unknown): sign is Sign {
  const s = sign as Sign;
  return !!s && Number.isSafeInteger(s.id) && s.id > 0 && validSignShape(s) && validSignText(s.text);
}

function validNpcHome(home: unknown): home is NpcHome {
  const h = home as NpcHome;
  const validItem = (item: NpcHome['gives']) => !!item && Number.isInteger(item.object) && item.object >= 0 && item.object < BLOCK_DEF &&
    (item.label === undefined || validObjectLabel(item.label)) &&
    (item.questRef === undefined || (typeof item.questRef === 'string' && item.questRef.length > 0 && item.questRef.length <= 1024)) &&
    (item.cost === undefined || (Number.isInteger(item.cost) && item.cost >= 0 && item.cost <= 0xffffffff));
  const validStock = (stock: NpcStock[]) => Array.isArray(stock) && stock.length <= 64 &&
    stock.every(item => validItem(item) && Number.isInteger(item.id) && item.id > 0 && item.id <= 0xffff) &&
    new Set(stock.map(item => item.id)).size === stock.length;
  return !!h && typeof h.entity === 'string' && h.entity.length > 0 && h.entity.length <= 64 &&
    (h.questRef === undefined || (typeof h.questRef === 'string' && h.questRef.length > 0 && h.questRef.length <= 1024)) &&
    [h.y, h.minX, h.maxX, h.minZ, h.maxZ, h.spawnX, h.spawnZ].every(v => Number.isInteger(v) && Math.abs(v) <= 1_000_000) &&
    h.minX <= h.spawnX && h.spawnX <= h.maxX && h.minZ <= h.spawnZ && h.spawnZ <= h.maxZ &&
    (h.abilities === undefined || validAbilities(h.abilities)) &&
    (h.gold === undefined || (Number.isInteger(h.gold) && h.gold >= 0 && h.gold <= 10)) &&
    (h.gives === undefined || validItem(h.gives)) &&
    (h.stock === undefined || (h.gives === undefined && validStock(h.stock))) &&
    (h.initialStock === undefined || validStock(h.initialStock));
}

export class WorldStore {
  private journal?: { coordinator: CombatJournal; filename: string };
  private readonly npcHomeList: NpcHome[] = [];
  private readonly towns = new Map<string, TownBounds>();
  private readonly caves = new Map<string, QuestCave>();
  private readonly signList = new Map<number, Sign>();
  private nextSignId = 1;
  private readonly regions = new Map<string, Region>();
  private readonly completedQuestInits = new Set<string>();
  // Called once for every region the generator creates (never for regions loaded from a save).
  onGenerate?: (region: Region) => void;

  constructor(readonly seed: number) {
    if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647) throw new Error('Invalid world seed');
  }

  get size(): number { return this.regions.size; }

  useJournal(coordinator: CombatJournal, filename: string): void {
    this.journal = { coordinator, filename: path.resolve(filename) };
  }

  get npcHomes(): readonly NpcHome[] { return this.npcHomeList; }
  getTown(key: string): TownBounds | undefined { return this.towns.get(key); }
  getCave(key: string): QuestCave | undefined { return this.caves.get(key); }
  hasCaveAt(x: number, z: number): boolean {
    return [...this.caves.values()].some(cave => cave.x === x && cave.z === z);
  }
  addCave(cave: QuestCave): void {
    if (!cave || typeof cave.key !== 'string' || !cave.key.length || cave.key.length > 1024 ||
        ![cave.x, cave.z, cave.ground].every(v => Number.isInteger(v) && Math.abs(v) <= 1000000) ||
        this.caves.has(cave.key) || this.caves.size >= 1024 ||
        this.hasCaveAt(cave.x, cave.z)) throw new Error('Invalid quest cave');
    this.caves.set(cave.key, { ...cave });
  }
  addTown(town: TownBounds): void {
    if (!town || typeof town.key !== 'string' || !town.key.length || town.key.length > 1024 ||
        ![town.x, town.z, town.level, town.width, town.length, town.height].every(Number.isInteger) ||
        Math.abs(town.x) > 1000000 || Math.abs(town.z) > 1000000 || Math.abs(town.level) > 1000000 ||
        town.width < 1 || town.width > 2048 || town.length < 1 || town.length > 2048 || town.height < 1 || town.height > 64 ||
        this.towns.has(town.key) || this.towns.size >= 1024) throw new Error('Invalid town bounds');
    this.towns.set(town.key, { ...town });
  }
  addNpcHome(home: NpcHome): void {
    if (!validNpcHome(home) || this.npcHomeList.length >= MAX_NPC_HOMES) throw new Error('Invalid or too many NPC homes');
    this.npcHomeList.push(home);
  }

  takeNpcGift(home: NpcHome): void { delete home.gives; }

  getSign(id: number): Sign | undefined { return this.signList.get(id); }
  get signs(): readonly Sign[] { return [...this.signList.values()]; }

  // A sign fits when all its cells are empty and free of other signs, and each corner has a solid block behind it.
  signFits(shape: SignShape, solid: (type: number) => boolean): boolean {
    if (!validSignShape(shape)) return false;
    const cells = signCells(shape);
    if (!cells.every(cell => this.getBlock(cell) === EMPTY)) return false;
    if (!signCorners(shape).every(corner => solid(this.getBlock(signBacking(shape, corner))))) return false;
    const taken = new Set(cells.map(positionKey));
    for (const other of this.signList.values()) {
      if (signCells(other).some(cell => taken.has(positionKey(cell)))) return false;
    }
    return true;
  }

  addSign(shape: SignShape, text: string): Sign {
    if (!validSignShape(shape) || !validSignText(text) || this.signList.size >= MAX_SIGNS) throw new Error('Invalid or too many signs');
    const sign = { id: this.nextSignId++, x: shape.x, y: shape.y, z: shape.z, face: shape.face, width: shape.width, height: shape.height, text };
    this.signList.set(sign.id, sign);
    return sign;
  }

  removeSign(id: number): Sign | undefined {
    const sign = this.signList.get(id);
    this.signList.delete(id);
    return sign;
  }

  // Signs whose corners have lost their support are removed and returned.
  collapseSigns(solid: (type: number) => boolean): Sign[] {
    const fallen = [...this.signList.values()].filter(sign =>
      !signCorners(sign).every(corner => solid(this.getBlock(signBacking(sign, corner)))));
    for (const sign of fallen) this.signList.delete(sign.id);
    return fallen;
  }

  signsNear(center: Position, radius: number): Sign[] {
    const near = (v: number, c: number) => Math.abs(Math.floor(v / REGION_SIZE) - c) <= radius;
    return [...this.signList.values()].filter(s => near(s.x, center.x) && near(s.y, center.y) && near(s.z, center.z));
  }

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
      this.onGenerate?.(region);
    }
    return region;
  }

  getBlock(p: Position): number {
    const region = this.getRegion({ x: Math.floor(p.x / REGION_SIZE), y: Math.floor(p.y / REGION_SIZE), z: Math.floor(p.z / REGION_SIZE) });
    return region.blocks[this.index(p)];
  }

  getLoadedBlock(p: Position): number | undefined {
    const region = this.regions.get(positionKey({ x: Math.floor(p.x / REGION_SIZE), y: Math.floor(p.y / REGION_SIZE), z: Math.floor(p.z / REGION_SIZE) }));
    return region?.blocks[this.index(p)];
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

  save(filename: string): Promise<void> {
    const snapshot = gzipSync(JSON.stringify({
      version: 1, generator: 1, seed: this.seed,
      questInits: [...this.completedQuestInits],
      towns: [...this.towns.values()],
      caves: [...this.caves.values()],
      npcs: this.npcHomeList,
      signs: [...this.signList.values()],
      regions: [...this.regions.values()].map(r => encodeRegion(r).toString('base64'))
    }));
    if (this.journal) {
      if (path.resolve(filename) !== this.journal.filename) throw new Error('Unexpected world save path');
      return this.journal.coordinator.write({ file: 'world.adv.gz', data: snapshot });
    }
    return (async () => {
      await mkdir(path.dirname(filename), { recursive: true });
      const temporary = `${filename}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, snapshot, { flag: 'wx' });
        await rename(temporary, filename);
      } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    })();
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
    if (parsed.caves !== undefined) {
      if (!Array.isArray(parsed.caves) || parsed.caves.length > 1024) throw new Error('Invalid saved caves');
      for (const cave of parsed.caves) world.addCave(cave);
    }
    if (parsed.npcs !== undefined) {
      if (!Array.isArray(parsed.npcs) || parsed.npcs.length > MAX_NPC_HOMES || !parsed.npcs.every(validNpcHome)) {
        throw new Error('Invalid saved NPCs');
      }
      if (parsed.towns !== undefined) {
        if (!Array.isArray(parsed.towns) || parsed.towns.length > 1024) throw new Error('Invalid saved towns');
        for (const town of parsed.towns) world.addTown(town);
      }
      world.npcHomeList.push(...parsed.npcs);
    }
    if (parsed.signs !== undefined) {
      if (!Array.isArray(parsed.signs) || parsed.signs.length > MAX_SIGNS || !parsed.signs.every(validSign) ||
          new Set(parsed.signs.map((s: Sign) => s.id)).size !== parsed.signs.length) throw new Error('Invalid saved signs');
      for (const sign of parsed.signs as Sign[]) {
        world.signList.set(sign.id, sign);
        world.nextSignId = Math.max(world.nextSignId, sign.id + 1);
      }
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
