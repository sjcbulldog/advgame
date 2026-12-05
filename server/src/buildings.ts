import { doorType, bedType, isBed, chestType, EMPTY, TORCH_BASE } from '@adv/protocol';

// An object a building is furnished with: placed ones become world blocks (beds, torches, chests), the others float inside.
export interface BuildingItem { object: number; placed: boolean; kind?: 'bed' | 'torch' | 'chest' }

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
  contains?: BuildingItem[];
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
let spawn = { x: 0, z: 0 };
const sites = new Map<string, Site | null>();

// The new-player spawn column; generated buildings keep clear of it and quest constraints can anchor to it.
export function setSpawnPoint(point: { x: number; z: number }): void {
  spawn = { x: point.x, z: point.z };
  sites.clear();
}

export function spawnPoint(): { x: number; z: number } {
  return { ...spawn };
}

export function setBuildings(definitions: BuildingDef[]): void {
  defs = definitions;
  sites.clear();
}

export function parseBuildings(raw: unknown, blockIds: ReadonlyMap<string, number> = new Map(),
  entityNames: ReadonlySet<string> = new Set(), objects: readonly { id?: number; name: string; type: string }[] = []): BuildingDef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 64) throw new Error('Invalid building manifest');
  const ids = new Set<number>();
  const names = new Set<string>();
  return raw.map(entry => {
    if (!entry || typeof entry.name !== 'string' || typeof entry.type !== 'string' || !Number.isInteger(entry.id) || ids.has(entry.id)) {
      throw new Error('Invalid building definition');
    }
    // Quests reference buildings by id or by name.
    if (names.has(entry.name)) throw new Error(`Duplicate building name "${entry.name}"`);
    ids.add(entry.id);
    names.add(entry.name);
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
    const contains = parseContents(entry.contains, entry.name, objects);
    const def: BuildingDef = {
      id: entry.id, type: entry.type, name: entry.name,
      width: size(entry.base?.width, 3, 24, 'base width'),
      length: size(entry.base?.length, 3, 24, 'base length'),
      height: size(entry.base?.height, 2, 12, 'base height'),
      sides: material('sides'), floor: material('floor'), roof: material('roof'),
      ...(entry.materials?.window !== undefined ? { window: material('window') } : {}),
      ...(entry.materials?.counter !== undefined ? { counter: material('counter') } : {}),
      ...(entry.npc !== undefined ? { npc: entry.npc } : {}),
      ...(contains ? { contains } : {})
    };
    // Every window placement must leave room for the contents.
    for (let side = 0; side < 3; side++) contentsLayout(def, side);
    return def;
  });
}

function parseContents(raw: unknown, building: string, objects: readonly { id?: number; name: string; type: string }[]): BuildingItem[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 64) throw new Error(`Building "${building}" contains must be a list of at most 64 objects`);
  return raw.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Invalid contains entry in building "${building}"`);
    const index = objects.findIndex((object, index) => typeof item.object === 'string' ?
      object.name === item.object : (object.id ?? index) === item.object);
    const definition = objects[index];
    if (!definition) {
      throw new Error(`Unknown object ${JSON.stringify(item.object)} contained in building "${building}"`);
    }
    if (item.placed !== undefined && typeof item.placed !== 'boolean') throw new Error(`Building "${building}" contains placed must be true or false`);
    const placed = item.placed === true;
    const object = definition.id ?? index;
    const type = definition.type;
    if (placed && type !== 'bed' && type !== 'torch' && type !== 'chest') {
      throw new Error(`Object "${definition.name}" in building "${building}" cannot be placed; only beds, torches and chests can`);
    }
    return { object, placed, ...(placed ? { kind: type as 'bed' | 'torch' | 'chest' } : {}) };
  });
}

// Where a building's contents go, in local coordinates (dy is height above the floor block).
export interface ContentsLayout { blocks: Map<string, number>; floating: { object: number; lx: number; dy: number; lz: number }[] }

const layouts = new WeakMap<BuildingDef, Map<string, ContentsLayout>>();

// Which placed beds of a site are doubles (bit i for the i-th bed), chosen at random but fixed by the site's position.
export function siteDoubles(site: Site): number {
  return mix(site.x, site.z, site.level, 4242);
}

// Beds lie along the back wall with their heads against it, centred on it; each is a single or (bit set in `doubles`)
// a double of two beds side by side. Chests stand on the floor against the side walls, back first, facing in.
// Torches hang on the inside walls at eye height, spread from the middle of each wall;
// floating objects take the free floor cells nearest the middle of the room.
export function contentsLayout(def: BuildingDef, windowSide: number, doubles = 0): ContentsLayout {
  let cached = layouts.get(def);
  if (!cached) { cached = new Map(); layouts.set(def, cached); }
  const bedCount = def.contains?.filter(item => item.placed && item.kind === 'bed').length ?? 0;
  if (bedCount < 32) doubles &= (1 << bedCount) - 1;
  const cacheKey = `${windowSide}:${doubles >>> 0}`;
  const hit = cached.get(cacheKey);
  if (hit) return hit;
  const remember = (layout: ContentsLayout) => { cached.set(cacheKey, layout); return layout; };
  const blocks = new Map<string, number>();
  const floating: ContentsLayout['floating'] = [];
  const items = def.contains ?? [];
  const minX = 1, maxX = def.width - 2, minZ = 1, maxZ = def.length - 2, doorX = def.width >> 1;
  const plan = counterPlan(def, windowSide);
  const room = interiorOf({ def, x: 0, z: 0, level: 0, windowSide });
  const key = (lx: number, dy: number, lz: number) => `${lx},${dy},${lz}`;
  const floorFree = (lx: number, lz: number) => lx >= minX && lx <= maxX && lz >= minZ && lz <= maxZ &&
    !blocks.has(key(lx, 1, lz)) && !(lx === doorX && lz === minZ) && !(lx === room.spawnX && lz === room.spawnZ) &&
    !(plan && lz === plan.row);
  const order = (min: number, max: number) => {
    const middle = (min + max) / 2;
    return Array.from({ length: max - min + 1 }, (_, i) => min + i).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle) || a - b);
  };
  // Torch cells and the outward wall normal of the face each hangs on (as a torch block offset).
  const torchSpots: { lx: number; lz: number; face: number }[] = [];
  const walls = [
    order(minZ, maxZ).map(lz => ({ lx: minX, lz, face: 0, wx: 0, wz: lz })),
    order(minZ, maxZ).map(lz => ({ lx: maxX, lz, face: 1, wx: def.width - 1, wz: lz })),
    order(minX, maxX).map(lx => ({ lx, lz: maxZ, face: 3, wx: lx, wz: def.length - 1 })),
    order(minX, maxX).filter(lx => lx !== doorX).map(lx => ({ lx, lz: minZ, face: 2, wx: lx, wz: 0 }))
  ];
  const torchDy = Math.min(2, def.height);
  const site: Site = { def, x: 0, z: 0, level: 0, windowSide };
  for (let i = 0; i < Math.max(...walls.map(w => w.length)); i++) {
    for (const wall of walls) {
      const spot = wall[i];
      if (spot && siteBlock(site, spot.wx, torchDy, spot.wz, false) === def.sides) torchSpots.push(spot);
    }
  }
  const usedTorch = new Set<string>();
  // A bed is `width` bed objects side by side (2 = a double), head against the back wall at lz.
  const bedFits = (lx: number, lz: number, width: number) => {
    for (let i = 0; i < width; i++) if (!floorFree(lx + i, lz) || !floorFree(lx + i, lz - 1)) return false;
    // Keep a gap from other beds, or the client would draw them as one bigger bed.
    return [lx - 1, lx + width].every(x => !isBed(blocks.get(key(x, 1, lz)) ?? EMPTY) && !isBed(blocks.get(key(x, 1, lz - 1)) ?? EMPTY));
  };
  const putBed = (lx: number, lz: number, width: number) => {
    for (let i = 0; i < width; i++) {
      blocks.set(key(lx + i, 1, lz), bedType(true, 1, true));
      blocks.set(key(lx + i, 1, lz - 1), bedType(false, 1, true));
    }
  };
  const bedItems = items.filter(item => item.placed && item.kind === 'bed');
  const widths = bedItems.map((_, i) => (doubles >>> (i % 32)) & 1 ? 2 : 1);
  // All the beds together, centred on the back wall, when they fit there.
  const run = widths.reduce((sum, w) => sum + w, 0) + widths.length - 1;
  let start = Math.round((minX + maxX + 1 - run) / 2);
  const together = widths.length > 0 && start >= minX && start + run - 1 <= maxX &&
    widths.every((w, i) => bedFits(start + widths.slice(0, i).reduce((s, v) => s + v + 1, 0), maxZ, w));
  if (together) {
    for (const w of widths) { putBed(start, maxZ, w); start += w + 1; }
  } else {
    for (const width of widths) {
      let done = false;
      // Prefer the back wall and the middle of the room; a double that fits nowhere becomes a single.
      for (const w of width === 2 ? [2, 1] : [1]) {
        const lxs = Array.from({ length: maxX - minX + 2 - w }, (_, i) => minX + i)
          .sort((a, b) => Math.abs(a + (w - 1) / 2 - (minX + maxX) / 2) - Math.abs(b + (w - 1) / 2 - (minX + maxX) / 2) || a - b);
        for (let lz = maxZ; lz > minZ && !done; lz--) for (const lx of lxs) {
          if (!bedFits(lx, lz, w)) continue;
          putBed(lx, lz, w);
          done = true;
          break;
        }
        if (done) break;
      }
      if (!done) {
        // Doubles that crowd out a later bed give way to singles.
        if (doubles) return remember(contentsLayout(def, windowSide, 0));
        throw new Error(`Building "${def.name}" has no room for a bed`);
      }
    }
  }
  // Chests stand on the floor against the side walls, from the back of the room forward, then along the back wall;
  // each faces into the room.
  const chestSpots: { lx: number; lz: number; face: number }[] = [];
  for (let lz = maxZ; lz >= minZ; lz--) chestSpots.push({ lx: minX, lz, face: 0 }, { lx: maxX, lz, face: 1 });
  for (const lx of order(minX, maxX)) chestSpots.push({ lx, lz: maxZ, face: 3 });
  for (const item of items) {
    if (!item.placed || item.kind !== 'chest') continue;
    const spot = chestSpots.find(s => floorFree(s.lx, s.lz));
    if (!spot) {
      if (doubles) return remember(contentsLayout(def, windowSide, 0));
      throw new Error(`Building "${def.name}" has no wall room for a chest`);
    }
    blocks.set(key(spot.lx, 1, spot.lz), chestType(spot.face));
  }
  for (const item of items) {
    if (!item.placed || item.kind !== 'torch') continue;
    {
      const spot = torchSpots.find(s => !usedTorch.has(`${s.lx},${s.lz}`));
      if (!spot) throw new Error(`Building "${def.name}" has no wall room for a torch`);
      usedTorch.add(`${spot.lx},${spot.lz}`);
      blocks.set(key(spot.lx, torchDy, spot.lz), TORCH_BASE + spot.face);
    }
  }
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const floor: { lx: number; lz: number }[] = [];
  for (let lz = minZ; lz <= maxZ; lz++) for (let lx = minX; lx <= maxX; lx++) if (floorFree(lx, lz)) floor.push({ lx, lz });
  floor.sort((a, b) => Math.hypot(a.lx - cx, a.lz - cz) - Math.hypot(b.lx - cx, b.lz - cz) || a.lz - b.lz || a.lx - b.lx);
  let next = 0;
  for (const item of items) {
    if (item.placed) continue;
    if (!floor.length) {
      if (doubles) return remember(contentsLayout(def, windowSide, 0));
      throw new Error(`Building "${def.name}" has no floor room for its objects`);
    }
    const cell = floor[next++ % floor.length];
    floating.push({ object: item.object, lx: cell.lx, dy: 1, lz: cell.lz });
  }
  return remember({ blocks, floating });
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
    if (x - TREE_MARGIN <= spawn.x + SPAWN_CLEARANCE && x + def.width + TREE_MARGIN > spawn.x - SPAWN_CLEARANCE &&
        z - TREE_MARGIN <= spawn.z + SPAWN_CLEARANCE && z + def.length + TREE_MARGIN > spawn.z - SPAWN_CLEARANCE) continue;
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

// The building's floating objects at their world positions (the cell above the floor).
export function siteItems(site: Site): { object: number; at: { x: number; y: number; z: number } }[] {
  if (!site.def.contains) return [];
  return contentsLayout(site.def, site.windowSide, siteDoubles(site)).floating.map(item =>
    ({ object: item.object, at: { x: site.x + item.lx, y: site.level + item.dy, z: site.z + item.lz } }));
}

export function siteBlock(site: Site, x: number, y: number, z: number, furnished = true): number | undefined {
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
    if (side) return def.sides;
    return furnished && def.contains ? contentsLayout(def, site.windowSide, siteDoubles(site)).blocks.get(`${lx},${dy},${lz}`) : undefined;
  }
  // The roof gains one block of height per block of depth from either edge, so the base length sets its slope.
  const roof = def.height + 1 + Math.min(lz, def.length - 1 - lz);
  if (dy === roof) return def.roof;
  return dy < roof && edge ? def.sides : undefined;
}
