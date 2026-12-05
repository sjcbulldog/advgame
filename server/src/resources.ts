import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { OBJECT_TYPES } from './objects.js';
import { parseBuildings, type BuildingDef } from './buildings.js';
import { loadQuests, type TownInit, type CaveInit, type ObjectInit, type QuestDefinition } from './quests.js';
import { parseCombatEntity, parseWeapon, type CombatEntity, type Weapon } from './combat.js';
import { STARTING_GOLD } from './stats.js';
import { encodeTextures, encodeEntities, encodeObjectDefs, EQUIPMENT_SLOTS, MAX_TEXTURE_BYTES, MAX_TEXTURES, BLOCK_DEF, BED_BASE, BED_TYPES, CHEST_BASE, CHEST_TYPES, type EquipmentSlot, type BlockTexture, type EntityTexture, type ObjectTexture } from '@adv/protocol';

const defaultManifest = fileURLToPath(new URL('../../resources/adv.json', import.meta.url));
const SUPPORTED_VERSION = '1.0';

export type CombatEntityTexture = EntityTexture & { mob: boolean; combat?: CombatEntity };
export type CombatObjectTexture = ObjectTexture & { weapon?: Weapon };
export interface NewPlayers { gold: number; spawn: { x: number; z: number } }
// Matches the coordinate limit for saved town and cave metadata.
const MAX_SPAWN = 1000000;

function parseNewPlayers(manifest: Record<string, unknown>): NewPlayers {
  if (manifest.newPlayers !== undefined && manifest.newplayers !== undefined) throw new Error('Manifest has both "newPlayers" and "newplayers"');
  const raw = manifest.newPlayers ?? manifest.newplayers;
  if (raw === undefined) return { gold: STARTING_GOLD, spawn: { x: 0, z: 0 } };
  const plain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!plain(raw) || Object.keys(raw).some(key => key !== 'gold' && key !== 'spawn')) throw new Error('Manifest "newPlayers" must be an object with "gold" and "spawn"');
  const gold = raw.gold ?? STARTING_GOLD;
  if (!Number.isSafeInteger(gold) || (gold as number) < 0 || (gold as number) > 0xffffffff) throw new Error('Manifest "newPlayers.gold" must be an integer from 0 to 4294967295');
  const spawn = raw.spawn ?? { x: 0, z: 0 };
  if (!plain(spawn) || Object.keys(spawn).some(key => key !== 'x' && key !== 'z') ||
      ![spawn.x, spawn.z].every(v => Number.isSafeInteger(v) && Math.abs(v as number) <= MAX_SPAWN)) {
    throw new Error(`Manifest "newPlayers.spawn" must be { "x", "z" } with integers from -${MAX_SPAWN} to ${MAX_SPAWN}`);
  }
  return { gold: gold as number, spawn: { x: spawn.x as number, z: spawn.z as number } };
}

export async function loadTextures(filename = defaultManifest): Promise<{
  blocks: BlockTexture[]; entities: CombatEntityTexture[]; objects: CombatObjectTexture[]; buildings: BuildingDef[]; quests: TownInit[]; caves: CaveInit[]; questObjects: ObjectInit[]; questDefinitions: QuestDefinition[]; worldDir: string; newPlayers: NewPlayers
}> {
  const manifestPath = await realpath(filename);
  if ((await stat(manifestPath)).size > 64 * 1024) throw new Error('Block manifest is too large');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!manifest || manifest.version !== SUPPORTED_VERSION) {
    throw new Error(`Unsupported manifest version ${JSON.stringify(manifest?.version)}; expected "${SUPPORTED_VERSION}"`);
  }
  const worldDirSetting = manifest.worldDir ?? manifest.worlddir;
  if (manifest.worldDir !== undefined && manifest.worlddir !== undefined) throw new Error('Manifest has both "worldDir" and "worlddir"');
  if (typeof worldDirSetting !== 'string' || !worldDirSetting.trim() || worldDirSetting.includes('\0')) {
    throw new Error('Manifest "worldDir" must be a non-empty path');
  }
  const newPlayers = parseNewPlayers(manifest);
  const directory = path.dirname(manifestPath);
  const worldDir = path.resolve(worldDirSetting);
  if (!Array.isArray(manifest.blocks) || manifest.blocks.length < 1 || manifest.blocks.length > MAX_TEXTURES) {
    throw new Error('Invalid block manifest');
  }
  const textures: BlockTexture[] = [];
  const toolsOf = (item: { tools?: unknown }): { tools?: string } => {
    if (item.tools === undefined) return {};
    if (typeof item.tools !== 'string' || item.tools.length > 1024 ||
        (item.tools !== '' && item.tools.split(',').some(type => !OBJECT_TYPES.has(type.trim())))) {
      throw new Error('Invalid tools: expected a comma-separated list of object types');
    }
    return item.tools === '' ? {} : { tools: [...new Set(item.tools.split(',').map(type => type.trim()))].join(',') };
  };
  const equipOf = (item: { equip?: EquipmentSlot }): { equip?: EquipmentSlot } => {
    if (item.equip === undefined) return {};
    if (!EQUIPMENT_SLOTS.includes(item.equip)) throw new Error('Invalid equipment slot');
    return { equip: item.equip };
  };
  const torchNames = ['torch_positive_x', 'torch_negative_x', 'torch_positive_z', 'torch_negative_z'];
  const generated = new Map<number, string>([[0, 'grass'], [1, 'dirt'], [2, 'stone'], [3, 'log'], [4, 'leaves'], [5, 'water'], [6, 'planks'], [7, 'window'], [8, 'bush_stem'], [9, 'bush_leaves'], [10, 'berries'], [11, 'bricks'], [28, 'sand'], [30, 'snow'], [31, 'amethyst'], [32, 'crystal']]);
  async function loadImage(image: string, width: number): Promise<Buffer> {
    if (typeof image !== 'string' || !/^textures\/[a-zA-Z0-9._-]+\.png$/i.test(image)) {
      throw new Error('Invalid texture path');
    }
    const imagePath = await realpath(path.join(directory, image));
    if (path.dirname(imagePath) !== path.join(directory, 'textures')) throw new Error('Texture must be in the textures directory');
    if ((await stat(imagePath)).size > MAX_TEXTURE_BYTES) throw new Error('Texture is too large');
    const png = await readFile(imagePath);
    if (png.length < 24 || !png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== 32) {
      throw new Error(`Invalid ${width}x32 PNG texture: ${image}`);
    }
    PNG.sync.read(png, { checkCRC: true });
    return png;
  }
  const blockNames = new Set<string>();
  for (const block of manifest.blocks) {
    if (!block || typeof block.name !== 'string' || !block.name) {
      throw new Error('Invalid block definition');
    }
    // Buildings, roads and quests reference blocks by name.
    if (blockNames.has(block.name)) throw new Error(`Duplicate block name "${block.name}"`);
    blockNames.add(block.name);
    if (generated.has(block.id) && generated.get(block.id) !== block.name) {
      throw new Error(`Unexpected name for generated block type ${block.id}`);
    }
    if (block.id >= 33 && block.id <= 36 && (block.name !== torchNames[block.id - 33] || block.solid !== false)) {
      throw new Error('Torch blocks must have matching names and be non-solid');
    }
    if (block.solid !== undefined && typeof block.solid !== 'boolean') throw new Error('Block "solid" must be true or false');
    const png = await loadImage(block.image, 192);
    textures.push({ id: block.id, png, ...(block.solid === false ? { solid: false } : {}), ...equipOf(block), ...toolsOf(block) });
  }
  encodeTextures(textures);
  for (const id of generated.keys()) {
    if (!textures.some(texture => texture.id === id)) throw new Error(`Missing generated block type ${id}`);
  }
  if (!Array.isArray(manifest.entities) || manifest.entities.length < 1 || manifest.entities.length > MAX_TEXTURES) {
    throw new Error('Invalid entity manifest');
  }
  const entities: CombatEntityTexture[] = [];
  for (const entity of manifest.entities) {
    if (!entity || typeof entity.name !== 'string' || typeof entity.type !== 'string') {
      throw new Error('Invalid entity definition');
    }
    const mob = entity.mob ?? false;
    if (typeof mob !== 'boolean') throw new Error('Entity "mob" must be true or false');
    const combat = entity.combat === undefined ? undefined : parseCombatEntity(mob, entity.combat);
    if (mob && !combat) throw new Error('Mob requires combat attributes');
    entities.push({ name: entity.name, type: entity.type, png: await loadImage(entity.image, 128), mob, ...(combat ? { combat } : {}) });
  }
  encodeEntities(entities);
  if (!entities.some(entity => entity.name === 'player' && entity.type === 'human')) {
    throw new Error('Missing human player entity');
  }
  const objects: CombatObjectTexture[] = [];
  const definitions = manifest.objects ?? [];
  if (!Array.isArray(definitions) || definitions.length > MAX_TEXTURES) {
    throw new Error('Invalid object manifest');
  }
  const objectIds = new Set<number>();
  for (const object of definitions) {
    if (!object || typeof object.name !== 'string' || typeof object.type !== 'string') {
      throw new Error('Invalid object definition');
    }
    if (!Number.isInteger(object.id) || object.id < 0 || object.id >= BLOCK_DEF) throw new Error(`Invalid object id for "${object.name}": expected an integer from 0 to ${BLOCK_DEF - 1}`);
    if (objectIds.has(object.id)) throw new Error(`Duplicate object id ${object.id}`);
    objectIds.add(object.id);
    // Saved objects and name references identify definitions by name.
    if (objects.some(other => other.name === object.name)) throw new Error(`Duplicate object name "${object.name}"`);
    if (!OBJECT_TYPES.has(object.type)) throw new Error(`Unknown object type "${object.type}"`);
    const weapon = object.weapon === undefined ? undefined : parseWeapon(object.weapon);
    if (object.strength !== undefined && (!Number.isInteger(object.strength) || object.strength < 1 || object.strength > 0xffffffff)) {
      throw new Error('Object strength must be an integer from 1 to 4294967295');
    }
    objects.push({ id: object.id, name: object.name, type: object.type, png: await loadImage(object.image, 32), ...equipOf(object),
      ...toolsOf(object), ...(object.strength === undefined ? {} : { strength: object.strength }), ...(weapon ? { weapon } : {}) });
  }
  if (objects.some(object => object.type === 'torch') && torchNames.some((_, index) => !textures.some(block => block.id === 33 + index))) {
    throw new Error('Missing torch block textures');
  }
  if (objects.some(object => object.type === 'bed') &&
      Array.from({ length: BED_TYPES }, (_, i) => BED_BASE + i).some(id => !textures.some(block => block.id === id && block.solid === false))) {
    throw new Error('Missing non-solid bed block textures (ids 37-44)');
  }
  if (objects.some(object => object.type === 'chest') &&
      Array.from({ length: CHEST_TYPES }, (_, i) => CHEST_BASE + i).some(id => !textures.some(block => block.id === id && block.solid !== false))) {
    throw new Error('Missing solid chest block textures (ids 45-48)');
  }
  if (objects.length) encodeObjectDefs(objects);
  const blockIds = new Map<string, number>(manifest.blocks.map((block: { name: string; id: number }) => [block.name, block.id]));
  const buildings = parseBuildings(manifest.buildings, blockIds, new Set(entities.map(entity => entity.name)), objects);
  const solidBlocks = new Map<string, number>(manifest.blocks.filter((block: { solid?: boolean }) => block.solid !== false)
    .map((block: { name: string; id: number }) => [block.name, block.id]));
  const questDefinitions: QuestDefinition[] = [];
  const caves: CaveInit[] = [];
  const questObjects: ObjectInit[] = [];
  const quests = await loadQuests(directory, manifest.quests, buildings, solidBlocks, objects, questDefinitions, caves, questObjects);
  return { blocks: textures, entities, objects, buildings, quests, caves, questObjects, questDefinitions, worldDir, newPlayers };
}
