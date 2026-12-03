import { doorType } from '@adv/protocol';

// Buildings are placed on a coarse grid of cells. Each cell holds at most one building whose position is a pure
// function of the seed, so every region sees the same building and the same levelled ground around it.
export interface BuildingDef {
  id: number; type: string; name: string;
  width: number; length: number; height: number; sides: number; floor: number; roof: number;
  // Optional glass block, placed in the wall on one of the three sides without the door.
  window?: number;
  // Optional counter block; a shop counter with room behind it for the NPC is built facing the door.
  counter?: number;
  // Name of the entity that keeps this building.
  npc?: string;
}

export const BUILDING_TYPES = new Set(['house']);
export const CELL = 64;
// Ground within one block of the walls is levelled; trees keep this far away so their leaves cannot touch the building.
const LEVEL_MARGIN = 1;
const TREE_MARGIN = 3;
const ATTEMPTS = 80;
const MAX_STEP = 3;
const SPAWN_CLEARANCE = 8;

export interface Site { def: BuildingDef; x: number; z: number; level: number; windowSide: number }
export type Ground = (x: number, z: number, seed: number) => number;

let defs: BuildingDef[] = [];
const sites = new Map<string, Site | null>();

export function setBuildings(definitions: BuildingDef[]): void {
  defs = definitions;
  sites.clear();
}

export function parseBuildings(raw: unknown, blockIds: ReadonlyMap<string, number> = new Map(),
  entityNames: ReadonlySet<string> = new Set()): BuildingDef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 64) throw new Error('Invalid building manifest');
  const ids = new Set<number>();
  return raw.map(entry => {
    if (!entry || typeof entry.name !== 'string' || typeof entry.type !== 'string' || !Number.isInteger(entry.id) || ids.has(entry.id)) {
      throw new Error('Invalid building definition');
    }
    ids.add(entry.id);
    if (!BUILDING_TYPES.has(entry.type)) throw new Error(`Unknown building type "${entry.type}"`);
    const size = (value: unknown, min: number, max: number, label: string) => {
      if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
        throw new Error(`Building "${entry.name}" ${label} must be an integer from ${min} to ${max}`);
      }
      return value as number;
    };
    const material = (part: string) => {
      const name = entry.materials?.[part];
      const id = typeof name === 'string' ? blockIds.get(name) : undefined;
      if (id === undefined) throw new Error(`Building "${entry.name}" ${part} material must name a block`);
      return id;
    };
    if (entry.npc !== undefined && (typeof entry.npc !== 'string' || !entityNames.has(entry.npc))) {
      throw new Error(`Building "${entry.name}" npc must name an entity`);
    }
    return {
      id: entry.id, type: entry.type, name: entry.name,
      width: size(entry.base?.width, 3, 24, 'base width'),
      length: size(entry.base?.length, 3, 24, 'base length'),
      height: size(entry.base?.height, 2, 12, 'base height'),
      sides: material('sides'), floor: material('floor'), roof: material('roof'),
      ...(entry.materials?.window !== undefined ? { window: material('window') } : {}),
      ...(entry.materials?.counter !== undefined ? { counter: material('counter') } : {}),
      ...(entry.npc !== undefined ? { npc: entry.npc } : {})
    };
  });
}

function mix(a: number, b: number, c: number, d: number): number {
  let n = (Math.imul(a, 668265263) ^ Math.imul(b, 374761393) ^ Math.imul(c, 1274126177) ^ Math.imul(d, 2246822519)) >>> 0;
  n = Math.imul(n ^ (n >>> 15), 2654435761) >>> 0;
  n = Math.imul(n ^ (n >>> 13), 1597334677) >>> 0;
  return (n ^ (n >>> 16)) >>> 0;
}

export interface CounterPlan {
  // Row (local z) of the counter, parallel to the front wall that holds the door.
  row: number;
  // Local x of the gap at one end of the counter, where the NPC walks out into the room.
  gap: number;
}

// The counter fills the room's width at row `row`, leaving customers the front and the NPC the back.
export function counterPlan(def: BuildingDef, windowSide: number): CounterPlan | undefined {
  if (def.counter === undefined) return undefined;
  const row = Math.max(2, Math.floor(def.length / 4));
  if (def.width < 4 || row > def.length - 3) return undefined;
  return { row, gap: windowSide % 2 === 0 ? 1 : def.width - 2 };
}

// Interior cells (local coordinates, inclusive) and the cell behind the counter where the NPC starts.
export function interiorOf(site: Site): { minX: number; maxX: number; minZ: number; maxZ: number; spawnX: number; spawnZ: number } {
  const { def } = site;
  const plan = counterPlan(def, site.windowSide);
  const spawnZ = plan ? plan.row + 1 : def.length >> 1;
  return { minX: 1, maxX: def.width - 2, minZ: 1, maxZ: def.length - 2, spawnX: def.width >> 1, spawnZ };
}

// Looks for flat-enough ground in the cell and levels it for the building.
function planSite(cx: number, cz: number, seed: number, ground: Ground): Site | null {
  if (!defs.length) return null;
  const def = defs[mix(cx, cz, seed, 1) % defs.length];
  const room = (size: number) => CELL - size - 2 * TREE_MARGIN + 1;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const x = cx * CELL + TREE_MARGIN + mix(cx, cz, seed, 2 + attempt * 2) % room(def.width);
    const z = cz * CELL + TREE_MARGIN + mix(cx, cz, seed, 3 + attempt * 2) % room(def.length);
    if (x - TREE_MARGIN <= SPAWN_CLEARANCE && x + def.width + TREE_MARGIN > -SPAWN_CLEARANCE &&
        z - TREE_MARGIN <= SPAWN_CLEARANCE && z + def.length + TREE_MARGIN > -SPAWN_CLEARANCE) continue;
    let min = Infinity, max = -Infinity;
    for (let dz = -LEVEL_MARGIN; dz < def.length + LEVEL_MARGIN; dz++) {
      for (let dx = -LEVEL_MARGIN; dx < def.width + LEVEL_MARGIN; dx++) {
        const h = ground(x + dx, z + dz, seed);
        min = Math.min(min, h); max = Math.max(max, h);
      }
    }
    // Keep clear of lakes and mountain slopes.
    if (min < 2 || max > 9 || max - min > MAX_STEP) continue;
    return { def, x, z, level: ground(x + (def.width >> 1), z + (def.length >> 1), seed), windowSide: mix(x, z, seed, 999) % 3 };
  }
  return null;
}

export function siteInCell(cx: number, cz: number, seed: number, ground: Ground): Site | null {
  const key = `${seed}:${cx}:${cz}`;
  let site = sites.get(key);
  if (site === undefined) {
    if (sites.size > 50000) sites.clear();
    site = planSite(cx, cz, seed, ground);
    sites.set(key, site);
  }
  return site;
}

function siteAround(x: number, z: number, seed: number, ground: Ground, margin: number): Site | undefined {
  const site = siteInCell(Math.floor(x / CELL), Math.floor(z / CELL), seed, ground);
  if (!site) return undefined;
  const { def } = site;
  return x >= site.x - margin && x < site.x + def.width + margin && z >= site.z - margin && z < site.z + def.length + margin ? site : undefined;
}

// Ground level forced by a building at this column, if any.
export function levelAt(x: number, z: number, seed: number, ground: Ground): number | undefined {
  return siteAround(x, z, seed, ground, LEVEL_MARGIN)?.level;
}

export function nearBuilding(x: number, z: number, seed: number, ground: Ground): boolean {
  return siteAround(x, z, seed, ground, TREE_MARGIN) !== undefined;
}

// Block type for a building cell, or undefined where the building leaves the cell to the terrain.
// The roof slopes up from the front (low z) to the middle and down to the back; its length sets the slope.
export function buildingBlock(x: number, y: number, z: number, seed: number, ground: Ground): number | undefined {
  const site = siteAround(x, z, seed, ground, 0);
  if (!site) return undefined;
  return siteBlock(site, x, y, z);
}

export function siteBlock(site: Site, x: number, y: number, z: number): number | undefined {
  const { def } = site;
  const lx = x - site.x, lz = z - site.z, dy = y - site.level;
  if (lx < 0 || lx >= def.width || lz < 0 || lz >= def.length || dy < 0) return undefined;
  if (dy === 0) return def.floor;
  const edge = lx === 0 || lx === def.width - 1;
  const side = edge || lz === 0 || lz === def.length - 1;
  if (dy <= def.height) {
    const door = lz === 0 && lx === def.width >> 1 && dy <= 2;
    // The doorway holds a closed door flush with the outside of the front wall.
    if (door) return doorType(dy === 2, 0, false, 0);
    // One window, at eye height in the middle of a randomly chosen wall other than the front.
    if (def.window !== undefined && dy === Math.min(2, def.height)) {
      const [wx, wz] = [[def.width >> 1, def.length - 1], [0, def.length >> 1], [def.width - 1, def.length >> 1]][site.windowSide];
      if (lx === wx && lz === wz) return def.window;
    }
    if (dy === 1 && !side) {
      const plan = counterPlan(def, site.windowSide);
      if (plan && lz === plan.row && lx !== plan.gap) return def.counter;
    }
    return side ? def.sides : undefined;
  }
  // The roof gains one block of height per block of depth from either edge, so the base length sets its slope.
  const roof = def.height + 1 + Math.min(lz, def.length - 1 - lz);
  if (dy === roof) return def.roof;
  return dy < roof && edge ? def.sides : undefined;
}
