import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { EMPTY, REGION_SIZE, validObjectLabel } from '@adv/protocol';
import type { ObjectStore } from './objects.js';
import { CELL, interiorOf, siteBlock, siteItems, spawnPoint, type BuildingDef, type Site } from './buildings.js';
import { rollAbilities } from './stats.js';
import { log } from './logger.js';
import { buildingSite, BUSH_LEAVES, DIRT, GRASS, LEAVES, MAX_REGIONS, naturalCaveSite, terrainHeight, WATER, WATER_LEVEL, WorldStore } from './world.js';
import { CAVE_CELL, CAVE_MAX_X_OFFSET, CAVE_MIN_Z_OFFSET, CAVE_MAX_Z_OFFSET, caveBounds, caveLootLocations, type CaveSize, type CaveSite } from './caves.js';

export interface TownInit {
  key: string;
  name: string;
  roads: number[];
  /** A quest `building` init entry: one building in its own clearing, without roads. */
  standalone?: boolean;
  constraint?: PlacementConstraint;
  buildings: { name: string; def: BuildingDef; questRef?: string; contains?: QuestItem | QuestItem[] }[];
}
export interface CaveInit {
  key: string; name: string; size: CaveSize; questRef?: string; contains?: QuestItem | QuestItem[];
  constraint?: PlacementConstraint;
}
/** A quest `object` init entry: one floating object lying on the ground. */
export interface ObjectInit {
  key: string; object: number; label?: string; questRef?: string; constraint?: PlacementConstraint;
}
export interface PlacementConstraint { anchor: string; operator: 'lt' | 'gt'; distance: number }
export interface QuestItem { object: number; label?: string; cost?: number; questRef?: string }
export interface QuestDefinition {
  key: string; name: string; id?: string; predecessors?: string[];
  steps: { type: 'find' | 'get-object' | 'give-object'; target: string; object?: string; text: string }[];
}

function validQuestId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 &&
    id.trim() === id && !/[\u0000-\u001f\u007f]/.test(id);
}

function questRef(key: string, index: unknown): string {
  if (!Number.isInteger(index) || (index as number) < 0 || (index as number) > 0xffffffff) throw new Error('Invalid quest qindex');
  return JSON.stringify([key, index]);
}

function parseConstraint(raw: unknown, questKey: string): { constraint?: PlacementConstraint } {
  if (raw === undefined) return {};
  const value = raw as { anchor?: unknown; operator?: unknown; distance?: unknown };
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (value.operator !== 'lt' && value.operator !== 'gt') ||
      typeof value.distance !== 'number' || !Number.isFinite(value.distance) || value.distance < 0) {
    throw new Error(`Invalid placement constraint in quest "${questKey}"`);
  }
  if (value.anchor !== 'spawn' && (typeof value.anchor !== 'number' || !Number.isInteger(value.anchor) ||
      value.anchor < 0 || value.anchor > 0xffffffff)) throw new Error(`Invalid constraint anchor in quest "${questKey}"`);
  return { constraint: { anchor: value.anchor === 'spawn' ? 'spawn' : questRef(questKey, value.anchor),
    operator: value.operator, distance: value.distance } };
}

export async function loadQuests(directory: string, raw: unknown, buildings: BuildingDef[],
  blocks: ReadonlyMap<string, number>, objectDefinitions: readonly (string | { id: number; name: string })[] = [], definitionsOut: QuestDefinition[] = [],
  cavesOut: CaveInit[] = [], objectsOut: ObjectInit[] = []): Promise<TownInit[]> {
  const objectNames = new Map<number, string>(objectDefinitions.map((object, index) =>
    typeof object === 'string' ? [index, object] : [object.id, object.name]));
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 64) throw new Error('Invalid quests list');
  const result: TownInit[] = [];
  const seen = new Set<string>();
  const quests: QuestDefinition[] = [];
  const caves: CaveInit[] = [];
  const floating: ObjectInit[] = [];
  let initCount = 0;
  const byId = new Map<string, QuestDefinition>();
  const definitions = new Map(buildings.map(def => [def.id, def]));
  const definitionsByName = new Map(buildings.map(def => [def.name, def]));
  // `building` names a building definition by id or name; `id` is its deprecated spelling.
  const buildingDef = (entry: { building?: unknown; id?: unknown }, where: string): BuildingDef => {
    if (entry.building !== undefined && entry.id !== undefined) throw new Error(`${where} has both building and id`);
    const ref = entry.building ?? entry.id;
    const def = typeof ref === 'string' ? definitionsByName.get(ref) : definitions.get(ref as number);
    if (!def) throw new Error(`Unknown building ${JSON.stringify(ref)} for ${where}`);
    return def;
  };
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
    if (!quest || !Array.isArray(quest.init) || initCount + quest.init.length > 1024) {
      throw new Error(`Invalid init in quest "${filename}"`);
    }
    initCount += quest.init.length;
    const questKey = relative.replaceAll('\\', '/');
    if (quest.Name !== undefined && quest.name !== undefined) throw new Error(`Quest "${filename}" has both name and Name`);
    const questName = quest.name ?? quest.Name ?? path.basename(filename, path.extname(filename));
    if (typeof questName !== 'string' || !questName.trim() || Array.from(questName).length > 128) throw new Error(`Invalid name in quest "${filename}"`);
    if (quest.id !== undefined && !validQuestId(quest.id)) throw new Error(`Invalid id in quest "${filename}"`);
    if (quest.id !== undefined && byId.has(quest.id)) throw new Error(`Duplicate quest id "${quest.id}"`);
    if (quest.predecessors !== undefined && (!Array.isArray(quest.predecessors) ||
        quest.predecessors.length > 64 || !quest.predecessors.every(validQuestId) ||
        new Set(quest.predecessors).size !== quest.predecessors.length)) {
      throw new Error(`Invalid predecessors in quest "${filename}"`);
    }
    // `give` lets a standalone NPC building's qindex serve both find and give-object steps.
    type Target = { type: 'find' | 'get-object' | 'give-object'; target: string; name: string; npc?: boolean; give?: string };
    const targets = new Map<string, Target>();
    const features: (TownInit | CaveInit | ObjectInit)[] = [];
    const addTarget = (index: unknown, target: Target) => {
      if (index === undefined) return;
      const ref = questRef(questKey, index);
      if (targets.has(ref)) throw new Error(`Duplicate qindex in quest "${filename}"`);
      targets.set(ref, target);
    };
    for (const [index, entry] of quest.init.entries()) {
      if (!entry || (entry.type !== 'town' && entry.type !== 'cave' && entry.type !== 'building' && entry.type !== 'object')) {
        throw new Error(`Unsupported quest init type in "${filename}" at ${index}`);
      }
      if (entry.type === 'object') {
        // `id` (or `object`) names the object definition by id or name; `name` is the object's own label.
        if (entry.id !== undefined && entry.object !== undefined) throw new Error(`Object init in "${filename}" has both id and object`);
        if (entry.placed !== undefined && entry.placed !== false) throw new Error(`Object init in "${filename}" must be floating`);
        if (entry.name !== undefined && !validObjectLabel(entry.name)) throw new Error(`Invalid object name in "${filename}" at ${index}`);
        const parsed = parseContains({ object: entry.id ?? entry.object, name: entry.name, qindex: entry.qindex },
          '', '', objectNames, questKey, `object init ${index} in "${filename}"`).contains as QuestItem;
        if (parsed.questRef) addTarget(entry.qindex, { type: 'get-object', target: parsed.questRef, name: parsed.label ?? objectNames.get(parsed.object)! });
        const init: ObjectInit = { key: JSON.stringify([questKey, index]), object: parsed.object,
          ...(parsed.label === undefined ? {} : { label: parsed.label }),
          ...(parsed.questRef ? { questRef: parsed.questRef } : {}), ...parseConstraint(entry.constraint, questKey) };
        floating.push(init);
        features.push(init);
        continue;
      }
      if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 128) {
        throw new Error(`Invalid ${entry.type} name in "${filename}"`);
      }
      if (entry.type === 'cave') {
        if (entry.size !== 'small' && entry.size !== 'medium' && entry.size !== 'large') throw new Error(`Invalid cave size in "${filename}"`);
        const key = JSON.stringify([questKey, index]);
        const ref = entry.qindex === undefined ? undefined : questRef(questKey, entry.qindex);
        addTarget(entry.qindex, { type: 'find', target: key, name: entry.name });
        const parsed = parseContains(entry.contains, entry.name, entry.name, objectNames, questKey, `cave "${entry.name}"`);
        for (const item of parsed.contains ? Array.isArray(parsed.contains) ? parsed.contains : [parsed.contains] : []) {
          if (item.cost !== undefined) throw new Error(`Invalid object cost in cave "${entry.name}"`);
          if (item.questRef) {
            if (targets.has(item.questRef)) throw new Error(`Duplicate qindex in quest "${filename}"`);
            targets.set(item.questRef, { type: 'get-object', target: item.questRef, name: item.label ?? objectNames.get(item.object)! });
          }
        }
        const cave: CaveInit = { key, name: entry.name, size: entry.size, ...(ref ? { questRef: ref } : {}),
          ...parseConstraint(entry.constraint, questKey), ...parsed };
        caves.push(cave);
        features.push(cave);
        continue;
      }
      if (entry.type === 'building') {
        const def = buildingDef(entry, `building "${entry.name}"`);
        if (entry.buildings !== undefined || entry.road !== undefined || entry.roads !== undefined) {
          throw new Error(`Building "${entry.name}" cannot have roads or buildings; use a town`);
        }
        const key = JSON.stringify([questKey, index]);
        const buildingRef = entry.qindex === undefined ? undefined : questRef(questKey, entry.qindex);
        addTarget(entry.qindex, { type: 'find', target: key, name: entry.name, npc: !!def.npc, give: buildingRef });
        const parsed = parseContains(entry.contains, entry.name, entry.name, objectNames, questKey, `building "${entry.name}"`);
        for (const item of parsed.contains ? Array.isArray(parsed.contains) ? parsed.contains : [parsed.contains] : []) {
          if (item.questRef) {
            if (targets.has(item.questRef)) throw new Error(`Duplicate qindex in quest "${filename}"`);
            targets.set(item.questRef, { type: 'get-object', target: item.questRef, name: item.label ?? objectNames.get(item.object)! });
          }
        }
        const building: TownInit = { key, name: entry.name, roads: [], standalone: true,
          buildings: [{ name: entry.name, def, ...(buildingRef ? { questRef: buildingRef } : {}), ...parsed }],
          ...parseConstraint(entry.constraint, questKey) };
        result.push(building);
        features.push(building);
        continue;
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
      const townBuildings = entry.buildings.map((building: { id?: number; building?: unknown; name?: string; qindex?: unknown; contains?: unknown }) => {
        if (!building || typeof building !== 'object') throw new Error(`Invalid building in town "${entry.name}"`);
        const def = buildingDef(building, `a building in town "${entry.name}"`);
        if (building.name !== undefined && (typeof building.name !== 'string' || !building.name.trim() || building.name.length > 128)) {
          throw new Error(`Invalid building name in town "${entry.name}"`);
        }
        const buildingRef = building.qindex === undefined ? undefined : questRef(questKey, building.qindex);
        if (buildingRef) {
          addTarget(building.qindex, { type: 'give-object', target: buildingRef, name: building.name ?? def.name, npc: !!def.npc });
        }
        const parsed = parseContains(building.contains, building.name ?? def.name, entry.name, objectNames, questKey);
        for (const item of parsed.contains ? Array.isArray(parsed.contains) ? parsed.contains : [parsed.contains] : []) {
          if (item.questRef) {
            if (targets.has(item.questRef)) throw new Error(`Duplicate qindex in quest "${filename}"`);
            targets.set(item.questRef, { type: 'get-object', target: item.questRef, name: item.label ?? objectNames.get(item.object)! });
          }
        }
        return { name: building.name ?? def.name, def, ...(buildingRef ? { questRef: buildingRef } : {}), ...parsed };
      });
      const townKey = JSON.stringify([questKey, index]);
      addTarget(entry.qindex, { type: 'find', target: townKey, name: entry.name });
      const town: TownInit = { key: townKey, name: entry.name, roads: materials, buildings: townBuildings,
        ...parseConstraint(entry.constraint, questKey) };
      result.push(town);
      features.push(town);
    }
    for (const feature of features) {
      const constraint = feature.constraint;
      if (!constraint || constraint.anchor === 'spawn') continue;
      const anchor = targets.get(constraint.anchor);
      if (!anchor || anchor.type !== 'find') throw new Error(`Constraint anchor must name a town, cave or building qindex in "${filename}"`);
      constraint.anchor = anchor.target;
    }
    const featuresByKey = new Map(features.map(feature => [feature.key, feature]));
    const visitingFeatures = new Set<string>(), visitedFeatures = new Set<string>();
    const validateConstraint = (feature: TownInit | CaveInit | ObjectInit): void => {
      if (visitingFeatures.has(feature.key)) throw new Error(`Cyclic placement constraints in quest "${filename}"`);
      if (visitedFeatures.has(feature.key)) return;
      visitingFeatures.add(feature.key);
      const anchor = feature.constraint?.anchor;
      if (anchor && anchor !== 'spawn') validateConstraint(featuresByKey.get(anchor)!);
      visitingFeatures.delete(feature.key);
      visitedFeatures.add(feature.key);
    };
    for (const feature of features) validateConstraint(feature);
    const steps = quest.steps ?? [];
    if (!Array.isArray(steps) || steps.length > 256) throw new Error(`Invalid steps in quest "${filename}"`);
    const definition: QuestDefinition = { key: questKey, name: questName,
      ...(quest.id === undefined ? {} : { id: quest.id }),
      ...(quest.predecessors === undefined ? {} : { predecessors: quest.predecessors }),
      steps: steps.map((step: { type?: unknown; target?: unknown; town?: unknown; object?: unknown; building?: unknown; qindex?: unknown; text?: unknown }) => {
      if (!step || (step.type !== 'find' && step.type !== 'find-town' && step.type !== 'get-object' && step.type !== 'give-object')) throw new Error(`Unknown quest step type in "${filename}"`);
      if (step.qindex !== undefined) throw new Error(`Quest steps must use target, object or building references in "${filename}"`);
      const type = step.type === 'find-town' ? 'find' : step.type;
      if ((step.type === 'find' && step.town !== undefined) ||
          (step.type === 'find-town' && step.target !== undefined)) throw new Error(`Invalid find target in quest "${filename}"`);
      const referenced = targets.get(questRef(questKey, type === 'find' ? (step.type === 'find-town' ? step.town : step.target) : type === 'get-object' ? step.object : step.building));
      const target = type === 'give-object' && referenced?.give ? { ...referenced, type, target: referenced.give } : referenced;
      if (!target || target.type !== type) throw new Error(`Unknown ${type} target in quest "${filename}"`);
      if (step.type === 'give-object' && !target.npc) throw new Error(`give-object building has no NPC in quest "${filename}"`);
      const object = step.type === 'give-object' ? targets.get(questRef(questKey, step.object)) : undefined;
      if (step.type === 'give-object' && object?.type !== 'get-object') throw new Error(`Unknown give-object object in quest "${filename}"`);
      const text = step.text ?? (step.type === 'give-object' ? `Give ${object!.name} to ${target.name}` : `${type === 'find' ? 'Find' : 'Get'} ${target.name}`);
      if (typeof text !== 'string' || !text.trim() || Array.from(text).length > 256) throw new Error(`Invalid quest step text in "${filename}"`);
      return { type, target: target.target, ...(object ? { object: object.target } : {}), text };
    }) };
    quests.push(definition);
    if (definition.id !== undefined) byId.set(definition.id, definition);
  }
  const visiting = new Set<QuestDefinition>(), visited = new Set<QuestDefinition>();
  const validatePredecessors = (quest: QuestDefinition): void => {
    if (visiting.has(quest)) throw new Error(`Cyclic quest predecessors for "${quest.id ?? quest.key}"`);
    if (visited.has(quest)) return;
    visiting.add(quest);
    for (const id of quest.predecessors ?? []) {
      const predecessor = byId.get(id);
      if (!predecessor) throw new Error(`Unknown quest predecessor "${id}" in "${quest.key}"`);
      validatePredecessors(predecessor);
    }
    visiting.delete(quest);
    visited.add(quest);
  };
  for (const quest of quests) validatePredecessors(quest);
  definitionsOut.push(...quests);
  cavesOut.push(...caves);
  objectsOut.push(...floating);
  return result;
}

// A building's "contains" field names the object (by definition id or name) it holds and optionally a custom name for it.
function parseContains(raw: unknown, building: string, town: string, objectNames: ReadonlyMap<number, string>, questKey: string,
  where = `building "${building}" in town "${town}"`): { contains?: TownInit['buildings'][number]['contains'] } {
  if (raw === undefined) return {};
  if (Array.isArray(raw)) {
    if (!raw.length || raw.length > 64 || raw.some(item => item === undefined || Array.isArray(item))) throw new Error(`Invalid contains for ${where}`);
    return { contains: raw.map(item => parseContains(item, building, town, objectNames, questKey, where).contains as QuestItem) };
  }
  const contains = raw as { object?: unknown; name?: unknown; cost?: unknown; qindex?: unknown };
  if (!contains || typeof contains !== 'object') throw new Error(`Invalid contains for ${where}`);
  const object = typeof contains.object === 'string' ? [...objectNames].find(([, name]) => name === contains.object)?.[0] : contains.object;
  if (typeof object !== 'number' || !objectNames.has(object)) {
    throw new Error(`Unknown object ${JSON.stringify(contains.object)} contained in ${where}`);
  }
  if (contains.name !== undefined && !validObjectLabel(contains.name)) throw new Error(`Invalid object name contained in ${where}`);
  if (contains.cost !== undefined && (!Number.isInteger(contains.cost) || (contains.cost as number) < 0 || (contains.cost as number) > 0xffffffff)) throw new Error(`Invalid object cost contained in ${where}`);
  return { contains: { object, ...(contains.name === undefined ? {} : { label: contains.name as string }),
    ...(contains.cost === undefined ? {} : { cost: contains.cost as number }),
    ...(contains.qindex === undefined ? {} : { questRef: questRef(questKey, contains.qindex) }) } };
}

const MAX_LINE_BUILDINGS = 8;
const MAX_TOWN_BUILDINGS = 64;
const CROSS_ROAD_WIDTH = 3;

interface TownSite { name: string; x: number; z: number; level: number }

interface Placement { building: TownInit['buildings'][number]; index: number; dx: number; dz: number }
interface TownLayout { width: number; length: number; rowZ: number[]; placements: Placement[]; roadX?: number }

interface HorizontalPosition { x: number; z: number }
// Saved town/cave metadata limits feature coordinates to one million blocks.
const MIN_BLOCK = -1000000;
const MAX_BLOCK = 1000000;

function constraintAnchor(world: WorldStore, constraint?: PlacementConstraint): HorizontalPosition | undefined {
  if (!constraint) return undefined;
  if (constraint.anchor === 'spawn') { const spawn = spawnPoint(); return { x: spawn.x + 0.5, z: spawn.z + 0.5 }; }
  const town = world.getTown(constraint.anchor);
  if (town) return { x: town.x + town.width / 2, z: town.z + town.length / 2 };
  const cave = world.getCave(constraint.anchor);
  if (cave) return { x: cave.x + 0.5, z: cave.z + 0.5 };
  throw new Error(`Placement constraint anchor ${constraint.anchor} has no saved location`);
}

function meetsConstraint(position: HorizontalPosition, anchor: HorizontalPosition | undefined,
  constraint?: PlacementConstraint): boolean {
  if (!constraint || !anchor) return true;
  const distance = Math.hypot(position.x - anchor.x, position.z - anchor.z);
  return constraint.operator === 'lt' ? distance < constraint.distance : distance > constraint.distance;
}

function inWorld(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
  return minX >= MIN_BLOCK && minZ >= MIN_BLOCK && maxX <= MAX_BLOCK && maxZ <= MAX_BLOCK;
}

// Keep the original ring order for unconstrained features. Distant searches sample
// ring edges rather than visiting an unbounded number of cells inside each ring.
function* placementCells(spacing: number, firstRing: number, anchor?: HorizontalPosition,
  constraint?: PlacementConstraint, offsetX = 0, offsetZ = 0): Generator<HorizontalPosition> {
  const originX = anchor ? Math.round((anchor.x - offsetX) / spacing) || 0 : 0;
  const originZ = anchor ? Math.round((anchor.z - offsetZ) / spacing) || 0 : 0;
  const farthest = anchor ? Math.hypot(Math.max(anchor.x - MIN_BLOCK, MAX_BLOCK - anchor.x),
    Math.max(anchor.z - MIN_BLOCK, MAX_BLOCK - anchor.z)) : 0;
  if (constraint?.operator === 'gt' && constraint.distance >= farthest) return;
  const start = constraint?.operator === 'gt' ? Math.max(0, Math.floor(constraint.distance / spacing / Math.SQRT2) - 1)
    : anchor ? 0 : firstRing;
  const end = anchor ? Math.min(start + 30, constraint?.operator === 'lt'
    ? Math.ceil(constraint.distance / spacing) + 1 : start + 30) : 30;
  for (let ring = start; ring <= end; ring++) {
    const step = anchor ? Math.max(1, Math.ceil(ring / 64)) : 1;
    for (let dz = -ring; dz <= ring; dz = Math.min(dz + step, ring)) {
      if (Math.abs(dz) === ring) {
        for (let dx = -ring; dx <= ring; dx = Math.min(dx + step, ring)) {
          yield { x: originX + dx, z: originZ + dz };
          if (dx === ring) break;
        }
      } else {
        yield { x: originX - ring, z: originZ + dz };
        yield { x: originX + ring, z: originZ + dz };
      }
      if (dz === ring) break;
    }
  }
}

// Up to 8 buildings stand in one row; larger towns use a square grid, each row with its own road.
// A grid also gets a cross road down the middle, at right angles to the rows' roads, joining them.
function layoutTown(town: TownInit): TownLayout {
  if (town.standalone) {
    const building = town.buildings[0];
    // A clearing with room in front of the door and a margin around the other walls.
    return { width: building.def.width + 4, length: building.def.length + 7, rowZ: [],
      placements: [{ building, index: 0, dx: 2, dz: 4 }] };
  }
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
  const anchor = constraintAnchor(world, town.constraint);
  const spacing = anchor ? REGION_SIZE : CELL;
  // Prefer dry land; if no flat dry site exists (large towns), accept shallow lakes, which get filled in.
  for (const minGround of [1, -6]) {
    for (const cell of placementCells(spacing, 2, anchor, town.constraint, width / 2, length / 2)) {
      const x = cell.x * spacing, z = cell.z * spacing, maxX = x + width - 1, maxZ = z + length - 1;
      if (!inWorld(x, z, maxX, maxZ) ||
          !meetsConstraint({ x: x + width / 2, z: z + length / 2 }, anchor, town.constraint)) continue;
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
  throw new Error(`Could not find unexplored terrain for ${town.standalone ? 'building' : 'town'} "${town.name}"${town.constraint ? ' satisfying its placement constraint' : ''}`);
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
    if (town.roads.length) {
      const road = town.roads.length === 1 ? town.roads[0] : town.roads[1 + index % (town.roads.length - 1)];
      for (let dz = 5; dz <= 7; dz++) world.setBlock({ x: doorX, y: level, z: z + offsetZ - 8 + dz }, road);
    }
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
    for (const item of siteItems(site)) {
      if (!objects?.createItem(item.object, { at: item.at })) log.warning(`Could not place object ${item.object} in "${building.name}" in town "${town.name}"`);
    }
    const { contains } = building;
    if (building.def.npc) {
      const initialStock = (contains ? Array.isArray(contains) ? contains : [contains] : [])
        .map((item, i) => ({ id: i + 1, ...item }));
      world.addNpcHome({ entity: building.def.npc, y: level + 1, ...(building.questRef ? { questRef: building.questRef } : {}),
        minX: bx + room.minX, maxX: bx + room.maxX, minZ: site.z + room.minZ, maxZ: site.z + room.maxZ,
        spawnX: bx + room.spawnX, spawnZ: site.z + room.spawnZ, abilities: rollAbilities(),
        initialStock,
        ...(contains ? Array.isArray(contains) ? { stock: contains.map((item, i) => ({ id: i + 1, ...item })) } : { gives: contains } : {}) });
      log.info(`Placed ${building.def.npc} in "${building.name}" in town "${town.name}"`);
    } else if (contains) {
      // Without an NPC the object floats inside the building.
      const at = { x: bx + room.spawnX, y: level + 1, z: site.z + room.spawnZ };
      for (const item of Array.isArray(contains) ? contains : [contains]) {
        if (objects?.createItem(item.object, { at }, item.label, item.questRef)) log.info(`Placed object ${item.object} in "${building.name}" in town "${town.name}"`);
        else log.warning(`Could not place object ${item.object} in "${building.name}" in town "${town.name}"`);
      }
    }
  }
}

export function initializeTowns(world: WorldStore, quests: TownInit[], objects?: ObjectStore): TownSite[] {
  const created: TownSite[] = [];
  for (const town of quests) {
    if (world.hasQuestInit(town.key)) continue;
    log.info(`Generating ${town.standalone ? 'building' : 'town'} "${town.name}"`);
    const site = findTownSite(world, town);
    createTown(world, town, site, objects);
    const layout = layoutTown(town);
    world.addTown({ key: town.key, x: site.x, z: site.z, level: site.level, width: layout.width, length: layout.length,
      height: Math.max(...town.buildings.map(b => b.def.height + Math.ceil(b.def.length / 2) + 2)) });
    world.completeQuestInit(town.key);
    created.push(site);
  }
  return created;
}

export function initializeQuestFeatures(world: WorldStore, towns: TownInit[], caves: CaveInit[], objects: ObjectStore,
  floating: ObjectInit[] = []): { towns: TownSite[]; caves: CaveSite[]; objects: number } {
  type Feature = { feature: TownInit | CaveInit | ObjectInit; type: 'town' | 'cave' | 'object' };
  const features = new Map<string, Feature>([
    ...towns.map(feature => [feature.key, { feature, type: 'town' as const }] as const),
    ...caves.map(feature => [feature.key, { feature, type: 'cave' as const }] as const),
    ...floating.map(feature => [feature.key, { feature, type: 'object' as const }] as const)
  ]);
  const ordered: Feature[] = [];
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (key: string): void => {
    if (visited.has(key)) return;
    if (visiting.has(key)) throw new Error('Cyclic placement constraints');
    const entry = features.get(key);
    if (!entry) {
      if (world.getTown(key) || world.getCave(key)) return;
      throw new Error(`Unknown placement constraint anchor ${key}`);
    }
    visiting.add(key);
    const saved = entry.type === 'cave' ? world.getCave(key) : world.hasQuestInit(key);
    const anchor = entry.feature.constraint?.anchor;
    if (!saved && anchor && anchor !== 'spawn') visit(anchor);
    visiting.delete(key);
    visited.add(key);
    ordered.push(entry);
  };
  for (const key of features.keys()) visit(key);
  const created: { towns: TownSite[]; caves: CaveSite[]; objects: number } = { towns: [], caves: [], objects: 0 };
  for (const { feature, type } of ordered) {
    if (type === 'town') created.towns.push(...initializeTowns(world, [feature as TownInit], objects));
    else if (type === 'cave') created.caves.push(...initializeCaves(world, [feature as CaveInit], objects));
    else if (initializeObject(world, feature as ObjectInit, objects)) created.objects++;
  }
  return created;
}

function surfaceAbove(world: WorldStore, x: number, z: number): number | undefined {
  const top = Math.max(terrainHeight(x, z, world.seed), WATER_LEVEL) + 24;
  for (let y = top; y > top - 48; y--) {
    const type = world.getBlock({ x, y, z });
    if (type === EMPTY) continue;
    if (type === WATER || type === LEAVES || type === BUSH_LEAVES) return undefined;
    return world.getBlock({ x, y: y + 1, z }) === EMPTY && world.getBlock({ x, y: y + 2, z }) === EMPTY ? y + 1 : undefined;
  }
  return undefined;
}

// Lays a quest object on open ground once; later starts leave it (or whoever took it) alone.
export function initializeObject(world: WorldStore, init: ObjectInit, objects: ObjectStore): boolean {
  if (world.hasQuestInit(init.key)) return false;
  const name = init.label ?? `object ${init.object}`;
  if (init.questRef && objects.hasQuestRef(init.questRef)) {
    log.warning(`Quest item ${init.questRef} already exists; not placing a duplicate "${name}"`);
    world.completeQuestInit(init.key);
    return false;
  }
  const anchor = constraintAnchor(world, init.constraint);
  for (const cell of placementCells(1, 0, anchor, init.constraint)) {
    if (!meetsConstraint({ x: cell.x + 0.5, z: cell.z + 0.5 }, anchor, init.constraint)) continue;
    if (!inWorld(cell.x, cell.z, cell.x, cell.z)) continue;
    if (world.size + 4 > MAX_REGIONS) break;
    const y = surfaceAbove(world, cell.x, cell.z);
    if (y === undefined) continue;
    const at = { x: cell.x, y, z: cell.z };
    if (!objects.createItem(init.object, { at }, init.label, init.questRef)) throw new Error(`Could not place quest object "${name}"`);
    world.completeQuestInit(init.key);
    log.info(`Placed quest object "${name}" at (${at.x}, ${at.y}, ${at.z})`);
    return true;
  }
  throw new Error(`Could not find open ground for quest object "${name}"${init.constraint ? ' satisfying its placement constraint' : ''}`);
}

export function initializeCaves(world: WorldStore, caves: CaveInit[], objects: ObjectStore): CaveSite[] {
  const created: CaveSite[] = [];
  for (const cave of caves) {
    if (world.getCave(cave.key)) continue;
    const initialized = world.hasQuestInit(cave.key);
    let site: CaveSite | undefined;
    if (initialized) {
      const candidates = new Map<string, CaveSite>();
      for (const item of cave.contains ? Array.isArray(cave.contains) ? cave.contains : [cave.contains] : []) {
        const at = item.questRef && objects.questItemPosition(item.questRef);
        if (!at) continue;
        for (let cx = Math.floor((at.x - CAVE_MAX_X_OFFSET) / CAVE_CELL); cx <= Math.floor(at.x / CAVE_CELL); cx++) {
          for (let cz = Math.floor((at.z - CAVE_MAX_Z_OFFSET) / CAVE_CELL); cz <= Math.floor((at.z - CAVE_MIN_Z_OFFSET) / CAVE_CELL); cz++) {
            const candidate = naturalCaveSite(cx, cz, world.seed);
            if (!candidate || candidate.size !== cave.size) continue;
            const locations = [{ x: candidate.centerX, y: candidate.floor, z: candidate.z }, ...caveLootLocations(candidate, world.seed)];
            if (locations.some(p => p.x === at.x && p.y === at.y && p.z === at.z) &&
                world.getLoadedBlock(at) === EMPTY &&
                world.getLoadedBlock({ ...at, y: at.y - 1 }) !== undefined &&
                world.getLoadedBlock({ ...at, y: at.y - 1 }) !== EMPTY &&
                world.getLoadedBlock({ x: candidate.x, y: candidate.ground + 1, z: candidate.z }) === EMPTY &&
                !world.hasCaveAt(candidate.x, candidate.z)) {
              candidates.set(`${candidate.x},${candidate.z}`, candidate);
            }
          }
        }
      }
      if (candidates.size === 1) {
        site = [...candidates.values()][0];
        world.addCave({ key: cave.key, x: site.x, z: site.z, ground: site.ground });
        created.push(site);
        log.info(`Recovered cave "${cave.name}" at (${site.x}, ${site.ground}, ${site.z})`);
        continue;
      }
      log.warning(`Could not recover cave "${cave.name}"; creating a replacement without moving existing objects`);
    }
    const anchor = constraintAnchor(world, cave.constraint);
    for (const cell of placementCells(CAVE_CELL, 1, anchor, cave.constraint, 16, 32)) {
      const candidate = naturalCaveSite(cell.x, cell.z, world.seed);
      if (!candidate || candidate.size !== cave.size) continue;
      if (!meetsConstraint({ x: candidate.x + 0.5, z: candidate.z + 0.5 }, anchor, cave.constraint)) continue;
      const bounds = caveBounds(candidate);
      if (!inWorld(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ)) continue;
      if (world.hasGeneratedColumns(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ)) continue;
      site = candidate;
      break;
    }
    if (!site) throw new Error(`Could not find unexplored terrain for cave "${cave.name}"${cave.constraint ? ' satisfying its placement constraint' : ''}`);
    const bounds = caveBounds(site);
    const minRX = Math.floor(bounds.minX / REGION_SIZE), maxRX = Math.floor(bounds.maxX / REGION_SIZE);
    const minRZ = Math.floor(bounds.minZ / REGION_SIZE), maxRZ = Math.floor(bounds.maxZ / REGION_SIZE);
    const minRY = Math.floor(bounds.minY / REGION_SIZE), maxRY = Math.floor(Math.max(site.ground + 3, bounds.maxY) / REGION_SIZE);
    const needed = (maxRX - minRX + 1) * (maxRZ - minRZ + 1) * (maxRY - minRY + 1);
    if (world.size + needed > MAX_REGIONS) throw new Error(`Not enough world region capacity for cave "${cave.name}"`);
    for (let x = minRX; x <= maxRX; x++) for (let z = minRZ; z <= maxRZ; z++) for (let y = minRY; y <= maxRY; y++) {
      world.getRegion({ x, y, z });
    }
    const locations = caveLootLocations(site, world.seed).filter(at => {
      const below = world.getLoadedBlock({ ...at, y: at.y - 1 });
      return world.getLoadedBlock(at) === EMPTY && world.getLoadedBlock({ ...at, y: at.y + 1 }) === EMPTY &&
        below !== undefined && below !== EMPTY && below !== 5;
    });
    if (!locations.length) throw new Error(`Invalid cave chamber for "${cave.name}"`);
    let placed = 0;
    for (const item of initialized ? [] : cave.contains ? Array.isArray(cave.contains) ? cave.contains : [cave.contains] : []) {
      const alreadyExists = item.questRef && (objects.hasQuestRef(item.questRef) ||
        world.npcHomes.some(home => [...(home.gives ? [home.gives] : home.stock ?? []), ...(home.initialStock ?? [])]
          .some(stock => stock.questRef === item.questRef)));
      if (alreadyExists) {
        log.warning(`Quest item ${item.questRef} already exists; not placing a duplicate in cave "${cave.name}"`);
        continue;
      }
      const at = locations[placed++ % locations.length];
      if (!objects.createItem(item.object, { at }, item.label, item.questRef)) {
        throw new Error(`Could not place object ${item.object} in cave "${cave.name}"`);
      }
    }
    world.addCave({ key: cave.key, x: site.x, z: site.z, ground: site.ground });
    world.completeQuestInit(cave.key);
    created.push(site);
    log.info(`Created cave "${cave.name}" at (${site.x}, ${site.ground}, ${site.z})`);
  }
  return created;
}

// Recover original stock only when a saved NPC and its original building match uniquely.
export function restoreNpcInitialStock(world: WorldStore, quests: TownInit[]): boolean {
  const candidates = new Map<(typeof world.npcHomes)[number], TownInit['buildings'][number]>();
  const counts = new Map<(typeof world.npcHomes)[number], number>();
  for (const town of quests) {
    const site = world.getTown(town.key);
    if (!site) continue;
    for (const place of layoutTown(town).placements) {
      const building = place.building;
      if (!building.def.npc) continue;
      const buildingSite: Site = { def: building.def, x: site.x + place.dx, z: site.z + place.dz, level: site.level, windowSide: place.index % 3 };
      const room = interiorOf(buildingSite);
      const matches = world.npcHomes.filter(home => home.entity === building.def.npc && home.y === site.level + 1 &&
        home.spawnX === buildingSite.x + room.spawnX && home.spawnZ === buildingSite.z + room.spawnZ &&
        (!home.questRef || home.questRef === building.questRef));
      if (matches.length !== 1) continue;
      const home = matches[0];
      counts.set(home, (counts.get(home) ?? 0) + 1);
      candidates.set(home, building);
    }
  }
  let changed = false;
  for (const [home, building] of candidates) {
    if (home.initialStock !== undefined || counts.get(home) !== 1) continue;
    const contains = building.contains ? Array.isArray(building.contains) ? building.contains : [building.contains] : [];
    home.initialStock = contains.map((item, i) => ({ id: i + 1, ...item }));
    changed = true;
  }
  return changed;
}

export function initializeTorchStock(world: WorldStore, quests: TownInit[], objects: ObjectStore, torch: number): boolean {
  if (torch < 0) return false;
  let changed = false;
  for (const town of quests) {
    const site = world.getTown(town.key);
    if (!site) continue;
    for (const place of layoutTown(town).placements) {
      const { building } = place;
      const contents = building.contains ? Array.isArray(building.contains) ? building.contains : [building.contains] : [];
      const torches = contents.filter(item => item.object === torch && (item.cost ?? 0) === 0);
      if (!building.def.npc || !torches.length) continue;
      const key = JSON.stringify(['torch-stock-v1', town.key, place.index]);
      if (world.hasQuestInit(key)) continue;
      const room = interiorOf({ def: building.def, x: site.x + place.dx, z: site.z + place.dz,
        level: site.level, windowSide: place.index % 3 });
      const matches = world.npcHomes.filter(home => home.entity === building.def.npc && home.y === site.level + 1 &&
        home.spawnX === site.x + place.dx + room.spawnX && home.spawnZ === site.z + place.dz + room.spawnZ);
      if (matches.length !== 1) continue;
      const home = matches[0];
      if (!(home.initialStock ?? []).some(item => item.object === torch)) {
        const stock = home.gives ? [{ id: 1, ...home.gives }] : home.stock ?? [];
        const gifts = objects.npcInventory(world.npcHomes.indexOf(home) + 1);
        if (stock.length + gifts.length + torches.length > 64) continue;
        const used = new Set([...stock, ...(home.initialStock ?? []), ...gifts].map(item => item.id));
        const added = torches.map(item => {
          let id = 1;
          while (used.has(id)) id++;
          used.add(id);
          return { ...item, id };
        });
        delete home.gives;
        home.stock = [...stock, ...added];
        home.initialStock = [...(home.initialStock ?? stock), ...added];
      }
      world.completeQuestInit(key);
      changed = true;
    }
  }
  return changed;
}

// Older snapshots have no town locations or quest item identities. Migrate only unambiguous matches.
export function restoreQuestWorld(world: WorldStore, quests: TownInit[], objects: ObjectStore): { worldChanged: boolean; objectsChanged: boolean } {
    let worldChanged = false, objectsChanged = false;
    const refs = new Map<string, Set<string>>();
    for (const town of quests) for (const building of town.buildings) {
      for (const item of building.contains ? Array.isArray(building.contains) ? building.contains : [building.contains] : []) {
        if (!item.questRef) continue;
        const key = JSON.stringify([item.object, item.label ?? null]);
        const set = refs.get(key) ?? new Set<string>();
        set.add(item.questRef); refs.set(key, set);
      }
    }
    const npcRefs = new Set<string>();
    for (const home of world.npcHomes) for (const item of home.gives ? [home.gives] : home.stock ?? []) {
      const matches = refs.get(JSON.stringify([item.object, item.label ?? null]));
      if (!item.questRef && item.label && matches?.size === 1) { item.questRef = [...matches][0]; worldChanged = true; }
      if (item.questRef) npcRefs.add(item.questRef);
    }
    for (const [key, matches] of refs) {
      if (matches.size !== 1 || npcRefs.has([...matches][0])) continue;
      const [def, label] = JSON.parse(key) as [number, string | null];
      const ref = [...matches][0];
      if (label && objects.restoreQuestItem(ref, def, label)) objectsChanged = true;
      if (!objects.hasQuestRef(ref)) log.warning(`Cannot locate quest item ${ref} in existing world`);
    }
    for (const town of quests) {
      if (!world.hasQuestInit(town.key) || world.getTown(town.key)) continue;
      const layout = layoutTown(town);
      const candidates = new Map<string, { x: number; z: number; level: number; matches: number }>();
      for (const place of layout.placements) for (const sign of world.signs) {
        if (sign.text !== place.building.name || sign.face !== 2) continue;
        const above = place.building.def.height >= 3;
        const x = sign.x - place.dx - (place.building.def.width >> 1) - (sign.width === 3 || !above ? 1 : 0);
        const z = sign.z - place.dz + 1, level = sign.y - (above ? 3 : 2);
        const key = `${x},${z},${level}`;
        const candidate = candidates.get(key) ?? { x, z, level, matches: 0 };
        candidate.matches++;
        candidates.set(key, candidate);
      }
      let found = [...candidates.values()].filter(c => c.matches >= Math.min(2, town.buildings.length) &&
        !quests.some(other => { const used = world.getTown(other.key); return used && used.x === c.x && used.z === c.z; }));
      const desired = town.buildings.flatMap(b => b.contains ? Array.isArray(b.contains) ? b.contains : [b.contains] : [])
        .flatMap(item => item.questRef ? [item.questRef] : []);
      const withItems = found.filter(c => world.npcHomes.some(home => home.spawnX >= c.x && home.spawnX < c.x + layout.width &&
        home.spawnZ >= c.z && home.spawnZ < c.z + layout.length &&
        (home.gives ? [home.gives] : home.stock ?? []).some(item => item.questRef && desired.includes(item.questRef))));
      if (withItems.length) found = withItems;
      if (found.length !== 1) { log.warning(`Cannot uniquely locate existing town "${town.name}" for quests`); continue; }
      const site = found[0];
      world.addTown({ key: town.key, x: site.x, z: site.z, level: site.level, width: layout.width, length: layout.length,
        height: Math.max(...town.buildings.map(b => b.def.height + Math.ceil(b.def.length / 2) + 2)) });
      worldChanged = true;
    }
    for (const town of quests) {
      const site = world.getTown(town.key);
      if (!site) continue;
      for (const place of layoutTown(town).placements) {
        const { building } = place;
        if (!building.questRef || !building.def.npc || world.npcHomes.some(home => home.questRef === building.questRef)) continue;
        const buildingSite: Site = { def: building.def, x: site.x + place.dx, z: site.z + place.dz, level: site.level, windowSide: place.index % 3 };
        const room = interiorOf(buildingSite);
        const matches = world.npcHomes.filter(home => home.entity === building.def.npc && home.y === site.level + 1 &&
          home.spawnX === buildingSite.x + room.spawnX && home.spawnZ === buildingSite.z + room.spawnZ && !home.questRef);
        if (matches.length === 1) { matches[0].questRef = building.questRef; worldChanged = true; }
        else log.warning(`Cannot uniquely locate NPC in "${building.name}" for quests`);
      }
    }
    return { worldChanged, objectsChanged };
}

// Older world snapshots did not retain quest prices. Restore only unambiguous matches.
export function restoreNpcPrices(world: WorldStore, quests: TownInit[]): boolean {
    const prices = new Map<string, Set<number>>();
    for (const town of quests) for (const building of town.buildings) {
      if (!building.def.npc || !building.contains) continue;
      for (const item of Array.isArray(building.contains) ? building.contains : [building.contains]) {
        const key = JSON.stringify([building.def.npc, item.object, item.label ?? null]);
        const values = prices.get(key) ?? new Set<number>();
        values.add(item.cost ?? 0);
        prices.set(key, values);
      }
    }
    let changed = false;
    for (const home of world.npcHomes) {
      for (const item of home.gives ? [home.gives] : home.stock ?? []) {
        if (item.cost !== undefined) continue;
        const values = prices.get(JSON.stringify([home.entity, item.object, item.label ?? null]));
        if (values && values.size > 1) throw new Error('Cannot determine price for an existing NPC item; quest prices conflict');
        if (values?.size === 1) { item.cost = [...values][0]; changed = true; }
      }
    }
    return changed;
}
