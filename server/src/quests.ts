import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { EMPTY, REGION_SIZE, validObjectLabel } from '@adv/protocol';
import type { ObjectStore } from './objects.js';
import { CELL, interiorOf, siteBlock, type BuildingDef, type Site } from './buildings.js';
import { rollAbilities } from './stats.js';
import { log } from './logger.js';
import { buildingSite, DIRT, GRASS, MAX_REGIONS, terrainHeight, WorldStore } from './world.js';

export interface TownInit {
  key: string;
  name: string;
  roads: number[];
  buildings: { name: string; def: BuildingDef; contains?: { object: number; label?: string } }[];
}

export async function loadQuests(directory: string, raw: unknown, buildings: BuildingDef[],
  blocks: ReadonlyMap<string, number>, objectNames: readonly string[] = []): Promise<TownInit[]> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 64) throw new Error('Invalid quests list');
  const result: TownInit[] = [];
  const seen = new Set<string>();
  const definitions = new Map(buildings.map(def => [def.id, def]));
  for (const filename of raw) {
    if (typeof filename !== 'string' || !filename.trim() || filename.length > 512 ||
        filename.includes('\0') || path.isAbsolute(filename)) throw new Error('Invalid quest path');
    const relative = path.normalize(filename);
    if (seen.has(relative)) throw new Error(`Duplicate quest path "${filename}"`);
    seen.add(relative);
    log.info(`Processing quest "${filename}"`);
    const questPath = path.resolve(directory, relative);
    if ((await stat(questPath)).size > 1024 * 1024) throw new Error(`Quest "${filename}" is too large`);
    const quest = JSON.parse(await readFile(questPath, 'utf8'));
    if (!quest || !Array.isArray(quest.init) || result.length + quest.init.length > 1024) {
      throw new Error(`Invalid init in quest "${filename}"`);
    }
    for (const [index, entry] of quest.init.entries()) {
      if (!entry || entry.type !== 'town') throw new Error(`Unsupported quest init type in "${filename}" at ${index}`);
      if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 128) {
        throw new Error(`Invalid town name in "${filename}"`);
      }
      if (entry.road !== undefined && entry.roads !== undefined) throw new Error(`Town "${entry.name}" has both road and roads`);
      const roads = entry.road ?? entry.roads;
      if (!Array.isArray(roads) || roads.length < 1 || roads.length > 8) throw new Error(`Invalid roads for town "${entry.name}"`);
      const materials = roads.map((name: unknown) => {
        const id = typeof name === 'string' ? blocks.get(name) : undefined;
        if (id === undefined) throw new Error(`Unknown or non-solid road material "${name}"`);
        return id;
      });
      if (!Array.isArray(entry.buildings) || entry.buildings.length < 1 || entry.buildings.length > MAX_TOWN_BUILDINGS) {
        throw new Error(`Invalid buildings for town "${entry.name}": expected a list of 1 to ${MAX_TOWN_BUILDINGS} buildings, ` +
          `found ${Array.isArray(entry.buildings) ? entry.buildings.length : typeof entry.buildings}`);
      }
      const townBuildings = entry.buildings.map((building: { id?: number; name?: string; contains?: unknown }) => {
        const def = building && definitions.get(building.id as number);
        if (!def) throw new Error(`Unknown building id ${JSON.stringify(building?.id)} in town "${entry.name}"`);
        if (building.name !== undefined && (typeof building.name !== 'string' || !building.name.trim() || building.name.length > 128)) {
          throw new Error(`Invalid building name in town "${entry.name}"`);
        }
        return { name: building.name ?? def.name, def, ...parseContains(building.contains, building.name ?? def.name, entry.name, objectNames) };
      });
      result.push({ key: JSON.stringify([relative.replaceAll('\\', '/'), index]), name: entry.name, roads: materials, buildings: townBuildings });
    }
  }
  return result;
}

// A building's "contains" field names the object (by definition id or name) it holds and optionally a custom name for it.
function parseContains(raw: unknown, building: string, town: string, objectNames: readonly string[]): { contains?: { object: number; label?: string } } {
  if (raw === undefined) return {};
  const where = `building "${building}" in town "${town}"`;
  const contains = raw as { object?: unknown; name?: unknown };
  if (!contains || typeof contains !== 'object') throw new Error(`Invalid contains for ${where}`);
  const object = typeof contains.object === 'string' ? objectNames.indexOf(contains.object) : contains.object;
  if (typeof object !== 'number' || !Number.isInteger(object) || object < 0 || object >= objectNames.length) {
    throw new Error(`Unknown object ${JSON.stringify(contains.object)} contained in ${where}`);
  }
  if (contains.name !== undefined && !validObjectLabel(contains.name)) throw new Error(`Invalid object name contained in ${where}`);
  return { contains: { object, ...(contains.name === undefined ? {} : { label: contains.name as string }) } };
}

const MAX_LINE_BUILDINGS = 8;
const MAX_TOWN_BUILDINGS = 64;
const CROSS_ROAD_WIDTH = 3;

interface TownSite { name: string; x: number; z: number; level: number }

interface Placement { building: TownInit['buildings'][number]; index: number; dx: number; dz: number }
interface TownLayout { width: number; length: number; rowZ: number[]; placements: Placement[]; roadX?: number }

// Up to 8 buildings stand in one row; larger towns use a square grid, each row with its own road.
// A grid also gets a cross road down the middle, at right angles to the rows' roads, joining them.
function layoutTown(town: TownInit): TownLayout {
  const count = town.buildings.length;
  const grid = count > MAX_LINE_BUILDINGS;
  const columns = grid ? Math.ceil(Math.sqrt(count)) : count;
  const rows: TownInit['buildings'][] = [];
  for (let first = 0; first < count; first += columns) rows.push(town.buildings.slice(first, first + columns));
  // Columns share one x offset so the cross road runs straight through every row.
  const columnX: number[] = [];
  let x = 2, roadX: number | undefined;
  for (let column = 0; column < columns; column++) {
    if (grid && column === columns >> 1) { roadX = x; x += CROSS_ROAD_WIDTH + 4; }
    columnX.push(x);
    x += Math.max(...rows.filter(row => row[column]).map(row => row[column].def.width + 4));
  }
  const placements: Placement[] = [];
  const rowZ: number[] = [];
  let length = 0;
  for (const [rowIndex, row] of rows.entries()) {
    for (const [column, building] of row.entries()) {
      placements.push({ building, index: rowIndex * columns + column, dx: columnX[column], dz: length + 8 });
    }
    rowZ.push(length);
    length += Math.max(...row.map(building => building.def.length)) + 10;
  }
  return { width: x - 1, length, rowZ, placements, roadX };
}
function findTownSite(world: WorldStore, town: TownInit): TownSite {
  const { width, length } = layoutTown(town);
  // Prefer dry land; if no flat dry site exists (large towns), accept shallow lakes, which get filled in.
  for (const minGround of [1, -6]) for (let ring = 2; ring <= 30; ring++) {
    for (let dz = -ring; dz <= ring; dz++) for (let dx = -ring; dx <= ring; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
      const x = dx * CELL, z = dz * CELL, maxX = x + width - 1, maxZ = z + length - 1;
      if (world.hasGeneratedColumns(x, z, maxX, maxZ)) continue;
      let collision = false;
      for (let cz = Math.floor((z - 3) / CELL); cz <= Math.floor((maxZ + 3) / CELL) && !collision; cz++) {
        for (let cx = Math.floor((x - 3) / CELL); cx <= Math.floor((maxX + 3) / CELL); cx++) {
          const site = buildingSite(cx, cz, world.seed);
          if (site && site.x - 3 <= maxX && site.x + site.def.width + 2 >= x &&
              site.z - 3 <= maxZ && site.z + site.def.length + 2 >= z) { collision = true; break; }
        }
      }
      if (collision) continue;
      let min = Infinity, max = -Infinity, sum = 0;
      for (let tz = z; tz <= maxZ && max - min <= 12; tz++) for (let tx = x; tx <= maxX; tx++) {
        const height = terrainHeight(tx, tz, world.seed);
        min = Math.min(min, height); max = Math.max(max, height); sum += height;
      }
      if (min < minGround || max > 16 || max - min > 12) continue;
      const level = Math.round(sum / (width * length));
      const highest = Math.max(max + 8, level + Math.max(...town.buildings.map(b => b.def.height + 1 + Math.floor((b.def.length - 1) / 2))));
      const columns = (Math.floor(maxX / REGION_SIZE) - Math.floor(x / REGION_SIZE) + 1) *
        (Math.floor(maxZ / REGION_SIZE) - Math.floor(z / REGION_SIZE) + 1);
      if (world.size + columns * (Math.floor(highest / REGION_SIZE) + 1) > MAX_REGIONS) {
        throw new Error(`Not enough world region capacity for town "${town.name}"`);
      }
      return { name: town.name, x, z, level };
    }
  }
  throw new Error(`Could not find unexplored terrain for town "${town.name}"`);
}

function createTown(world: WorldStore, town: TownInit, location: TownSite, objects?: ObjectStore): void {
  const { x, z, level } = location;
  const { width, length, rowZ, placements, roadX } = layoutTown(town);
  for (let dz = 0; dz < length; dz++) for (let dx = 0; dx < width; dx++) {
    const wx = x + dx, wz = z + dz, top = terrainHeight(wx, wz, world.seed);
    for (let y = top + 1; y < level; y++) world.setBlock({ x: wx, y, z: wz }, DIRT);
    world.setBlock({ x: wx, y: level, z: wz }, GRASS);
    for (let y = level + 1; y <= Math.max(top + 8, level + 2); y++) world.setBlock({ x: wx, y, z: wz }, EMPTY);
  }
  for (const rz of rowZ) for (let dx = 1; dx < width - 1; dx++) for (let dz = 2; dz <= 4; dz++) {
    world.setBlock({ x: x + dx, y: level, z: z + rz + dz }, town.roads[0]);
  }
  if (roadX !== undefined) {
    for (let dx = roadX; dx < roadX + CROSS_ROAD_WIDTH; dx++) for (let dz = 2; dz <= rowZ[rowZ.length - 1] + 4; dz++) {
      world.setBlock({ x: x + dx, y: level, z: z + dz }, town.roads[0]);
    }
  }
  for (const { building, index, dx: offsetX, dz: offsetZ } of placements) {
    const bx = x + offsetX;
    const site: Site = { def: building.def, x: bx, z: z + offsetZ, level, windowSide: index % 3 };
    const doorX = bx + (building.def.width >> 1);
    const road = town.roads.length === 1 ? town.roads[0] : town.roads[1 + index % (town.roads.length - 1)];
    for (let dz = 5; dz <= 7; dz++) world.setBlock({ x: doorX, y: level, z: z + offsetZ - 8 + dz }, road);
    const height = building.def.height + 1 + Math.floor((building.def.length - 1) / 2);
    for (let dz = 0; dz < building.def.length; dz++) for (let dx = 0; dx < building.def.width; dx++) {
      for (let dy = 0; dy <= height; dy++) {
        const wx = bx + dx, wz = site.z + dz, y = level + dy;
        world.setBlock({ x: wx, y, z: wz }, siteBlock(site, wx, y, wz) ?? EMPTY);
      }
    }
    // A 1x1 sign with the building's name hangs on the front wall directly above the door (beside it if the wall is too low); the quest's name overrides the definition's.
    const above = building.def.height >= 3;
    // Face 2 extends toward -x from its first cell, so a 3-wide sign starting at doorX+1 is centred over the door.
    const solid = (type: number) => type !== EMPTY && type !== building.def.window;
    let sign = { x: above ? doorX + 1 : doorX + 1, y: level + (above ? 3 : 2), z: site.z - 1, face: 2, width: above ? 3 : 1, height: 1 };
    if (above && !world.signFits(sign, solid)) sign = { ...sign, x: doorX, width: 1 };
    if (building.def.height >= 2 && world.signFits(sign, solid)) {
      world.addSign(sign, building.name);
    } else {
      log.warning(`No room for a sign on "${building.name}" in town "${town.name}"`);
    }
    const room = interiorOf(site);
    const { contains } = building;
    if (building.def.npc) {
      world.addNpcHome({ entity: building.def.npc, y: level + 1,
        minX: bx + room.minX, maxX: bx + room.maxX, minZ: site.z + room.minZ, maxZ: site.z + room.maxZ,
        spawnX: bx + room.spawnX, spawnZ: site.z + room.spawnZ, abilities: rollAbilities(), ...(contains ? { gives: contains } : {}) });
      log.info(`Placed ${building.def.npc} in "${building.name}" in town "${town.name}"${contains ? ` carrying object ${contains.object}` : ''}`);
    } else if (contains) {
      // Without an NPC the object floats inside the building.
      const at = { x: bx + room.spawnX, y: level + 1, z: site.z + room.spawnZ };
      if (objects?.createItem(contains.object, { at }, contains.label)) log.info(`Placed object ${contains.object} in "${building.name}" in town "${town.name}"`);
      else log.warning(`Could not place object ${contains.object} in "${building.name}" in town "${town.name}"`);
    }
  }
}

export function initializeTowns(world: WorldStore, quests: TownInit[], objects?: ObjectStore): TownSite[] {
  const created: TownSite[] = [];
  for (const town of quests) {
    if (world.hasQuestInit(town.key)) continue;
    log.info(`Generating town "${town.name}"`);
    const site = findTownSite(world, town);
    createTown(world, town, site, objects);
    world.completeQuestInit(town.key);
    created.push(site);
  }
  return created;
}
