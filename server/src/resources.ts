import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { OBJECT_TYPES } from './objects.js';
import { parseBuildings, type BuildingDef } from './buildings.js';
import { loadQuests, type TownInit, type CaveInit, type QuestDefinition } from './quests.js';
import { parseCombatEntity, parseWeapon, type CombatEntity, type Weapon } from './combat.js';
import { encodeTextures, encodeEntities, encodeObjectDefs, EQUIPMENT_SLOTS, MAX_TEXTURE_BYTES, MAX_TEXTURES, type EquipmentSlot, type BlockTexture, type EntityTexture, type ObjectTexture } from '@adv/protocol';

const defaultManifest = fileURLToPath(new URL('../../resources/adv.json', import.meta.url));
const SUPPORTED_VERSION = '1.0';

export type CombatEntityTexture = EntityTexture & { mob: boolean; combat?: CombatEntity };
export type CombatObjectTexture = ObjectTexture & { weapon?: Weapon };

export async function loadTextures(filename = defaultManifest): Promise<{
  blocks: BlockTexture[]; entities: CombatEntityTexture[]; objects: CombatObjectTexture[]; buildings: BuildingDef[]; quests: TownInit[]; caves: CaveInit[]; questDefinitions: QuestDefinition[]; worldDir: string
}> {
  const manifestPath = await realpath(filename);
  if ((await stat(manifestPath)).size > 64 * 1024) throw new Error('Block manifest is too large');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!manifest || manifest.version !== SUPPORTED_VERSION) {
    throw new Error(`Unsupported manifest version ${JSON.stringify(manifest?.version)}; expected "${SUPPORTED_VERSION}"`);
  }
  if (typeof manifest.worlddir !== 'string' || !manifest.worlddir.trim() || manifest.worlddir.includes('\0')) {
    throw new Error('Manifest "worlddir" must be a non-empty path');
  }
  const directory = path.dirname(manifestPath);
  const worldDir = path.resolve(manifest.worlddir);
  if (!Array.isArray(manifest.blocks) || manifest.blocks.length < 1 || manifest.blocks.length > MAX_TEXTURES) {
    throw new Error('Invalid block manifest');
  }
  const textures: BlockTexture[] = [];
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
  for (const block of manifest.blocks) {
    if (!block || typeof block.name !== 'string' || !block.name) {
      throw new Error('Invalid block definition');
    }
    if (generated.has(block.id) && generated.get(block.id) !== block.name) {
      throw new Error(`Unexpected name for generated block type ${block.id}`);
    }
    if (block.id >= 33 && block.id <= 36 && (block.name !== torchNames[block.id - 33] || block.solid !== false)) {
      throw new Error('Torch blocks must have matching names and be non-solid');
    }
    if (block.solid !== undefined && typeof block.solid !== 'boolean') throw new Error('Block "solid" must be true or false');
    const png = await loadImage(block.image, 192);
    textures.push({ id: block.id, png, ...(block.solid === false ? { solid: false } : {}), ...equipOf(block) });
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
  for (const object of definitions) {
    if (!object || typeof object.name !== 'string' || typeof object.type !== 'string') {
      throw new Error('Invalid object definition');
    }
    if (!OBJECT_TYPES.has(object.type)) throw new Error(`Unknown object type "${object.type}"`);
    const weapon = object.weapon === undefined ? undefined : parseWeapon(object.weapon);
    objects.push({ name: object.name, type: object.type, png: await loadImage(object.image, 32), ...equipOf(object), ...(weapon ? { weapon } : {}) });
  }
  if (objects.some(object => object.type === 'torch') && torchNames.some((_, index) => !textures.some(block => block.id === 33 + index))) {
    throw new Error('Missing torch block textures');
  }
  if (objects.length) encodeObjectDefs(objects);
  const blockIds = new Map<string, number>(manifest.blocks.map((block: { name: string; id: number }) => [block.name, block.id]));
  const buildings = parseBuildings(manifest.buildings, blockIds, new Set(entities.map(entity => entity.name)));
  const solidBlocks = new Map<string, number>(manifest.blocks.filter((block: { solid?: boolean }) => block.solid !== false)
    .map((block: { name: string; id: number }) => [block.name, block.id]));
  const questDefinitions: QuestDefinition[] = [];
  const caves: CaveInit[] = [];
  const quests = await loadQuests(directory, manifest.quests, buildings, solidBlocks, objects.map(object => object.name), questDefinitions, caves);
  return { blocks: textures, entities, objects, buildings, quests, caves, questDefinitions, worldDir };
}
