import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { EMPTY, REGION_SIZE } from '@adv/protocol';
import { CELL, siteBlock, type BuildingDef, type Site } from './buildings.js';
import { buildingSite, DIRT, GRASS, MAX_REGIONS, terrainHeight, WorldStore } from './world.js';

export interface TownInit {
  key: string;
  name: string;
  roads: number[];
  buildings: { name: string; def: BuildingDef }[];
}

export async function loadQuests(directory: string, raw: unknown, buildings: BuildingDef[],
  blocks: ReadonlyMap<string, number>): Promise<TownInit[]> {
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
      if (!Array.isArray(entry.buildings) || entry.buildings.length < 1 || entry.buildings.length > 16) {
        throw new Error(`Invalid buildings for town "${entry.name}"`);
      }
      const townBuildings = entry.buildings.map((building: { id?: number; name?: string }) => {
        const def = building && definitions.get(building.id as number);
        if (!def) throw new Error(`Unknown building id in town "${entry.name}"`);
        if (typeof building.name !== 'string' || !building.name.trim() || building.name.length > 128) {
          throw new Error(`Invalid building name in town "${entry.name}"`);
        }
        return { name: building.name, def };
      });
      result.push({ key: JSON.stringify([relative.replaceAll('\\', '/'), index]), name: entry.name, roads: materials, buildings: townBuildings });
    }
  }
  return result;
}

interface TownSite { name: string; x: number; z: number; level: number }

function findTownSite(world: WorldStore, town: TownInit): TownSite {
  const width = town.buildings.reduce((sum, building) => sum + building.def.width + 4, 0) + 1;
  const length = Math.max(...town.buildings.map(building => building.def.length)) + 10;
  for (let ring = 2; ring <= 30; ring++) {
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
      if (min < 1 || max > 16 || max - min > 12) continue;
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

function createTown(world: WorldStore, town: TownInit, location: TownSite): void {
  const { x, z, level } = location;
  const width = town.buildings.reduce((sum, building) => sum + building.def.width + 4, 0) + 1;
  const length = Math.max(...town.buildings.map(building => building.def.length)) + 10;
  for (let dz = 0; dz < length; dz++) for (let dx = 0; dx < width; dx++) {
    const wx = x + dx, wz = z + dz, top = terrainHeight(wx, wz, world.seed);
    for (let y = top + 1; y < level; y++) world.setBlock({ x: wx, y, z: wz }, DIRT);
    world.setBlock({ x: wx, y: level, z: wz }, GRASS);
    for (let y = level + 1; y <= Math.max(top + 8, level + 2); y++) world.setBlock({ x: wx, y, z: wz }, EMPTY);
  }
  for (let dx = 1; dx < width - 1; dx++) for (let dz = 2; dz <= 4; dz++) {
    world.setBlock({ x: x + dx, y: level, z: z + dz }, town.roads[0]);
  }
  let bx = x + 2;
  for (const [index, building] of town.buildings.entries()) {
    const site: Site = { def: building.def, x: bx, z: z + 8, level, windowSide: index % 3 };
    const doorX = bx + (building.def.width >> 1);
    const road = town.roads.length === 1 ? town.roads[0] : town.roads[1 + index % (town.roads.length - 1)];
    for (let dz = 5; dz <= 7; dz++) world.setBlock({ x: doorX, y: level, z: z + dz }, road);
    const height = building.def.height + 1 + Math.floor((building.def.length - 1) / 2);
    for (let dz = 0; dz < building.def.length; dz++) for (let dx = 0; dx < building.def.width; dx++) {
      for (let dy = 0; dy <= height; dy++) {
        const wx = bx + dx, wz = site.z + dz, y = level + dy;
        world.setBlock({ x: wx, y, z: wz }, siteBlock(site, wx, y, wz) ?? EMPTY);
      }
    }
    bx += building.def.width + 4;
  }
}

export function initializeTowns(world: WorldStore, quests: TownInit[]): TownSite[] {
  const created: TownSite[] = [];
  for (const town of quests) {
    if (world.hasQuestInit(town.key)) continue;
    const site = findTownSite(world, town);
    createTown(world, town, site);
    world.completeQuestInit(town.key);
    created.push(site);
  }
  return created;
}
