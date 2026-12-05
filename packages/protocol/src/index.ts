import { Buffer } from 'node:buffer';
import { REGION_SIZE, REGION_VOLUME, EMPTY, EQUIPMENT_SLOTS, emptyEquipment, type EquipmentSlot, type Equipment, type Position, type Region } from '@adv/world';

export { REGION_SIZE, REGION_VOLUME, EMPTY, type Position, type Region };
export { TORCH_BASE, TORCH_TYPES, isTorch, torchNormal, BED_BASE, BED_TYPES, isBed, bedType, bedParts, bedPartner, type BedParts, CHEST_BASE, CHEST_TYPES, isChest, chestType, blockTools, matchesTool } from '@adv/world';
export { EQUIPMENT_SLOTS, emptyEquipment, type EquipmentSlot, type Equipment };
export const MAX_COORD = 65535;
export const MAX_FRAME = 512 * 1024;
export const MAX_TEXTURE_BYTES = 64 * 1024;
export const MAX_TEXTURES = 64;
export const VERSION = 20;
export enum Opcode { Login = 1, Welcome, GetRegion, Region, Error, GetTextures, Textures, GetEntities, Entities, GetActors, Actors, Move, Players, ObjectDefs, WorldObjects, Inventory, Hit, BlockChange, Hold, Time, Place, Use, Drop, Npcs, Signs, PlaceSign, HitSign, ObjectLabels, TalkNpc, NpcSay, TakeNpcItem, EndTalk, Stats, NpcInventory, BuyNpcItem, Quests, SelectQuest, GiveNpcItem, Bears, Respawn, Respawned, RespawnReady, RespawnFailed, Attack, CombatResult, GoldDrops, Progression, CombatEvent, CombatHealth, Equip, Equipment, MobDefeated, Snakes, Scorpions, ChestContents, ChestPut, ChestTake }
// A game day lasts one real hour.
export const DAY_SECONDS = 3600;

export interface Frame { opcode: Opcode; id: number; body: Buffer }
export interface PlayerState extends Position { heading: number; walking: boolean }
// Blocks are solid unless `solid` is explicitly false.
export interface BlockTexture { id: number; png: Uint8Array; solid?: boolean; equip?: EquipmentSlot; tools?: string }
export interface WorldObject extends Position { id: number; def: number }
export interface InventoryItem { id: number; def: number }
export interface EntityTexture { name: string; type: string; png: Uint8Array }
export interface ObjectTexture extends EntityTexture { id: number; equip?: EquipmentSlot; tools?: string; strength?: number }
export interface Actor extends Position { id: number; heading: number; walking: boolean }
// An NPC's ntity is its index in the entity list sent at login, which selects its skin.
export interface NpcActor extends Actor { entity: number }

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid protocol message');
}

function equipCode(slot?: EquipmentSlot): number {
  requireValid(slot === undefined || EQUIPMENT_SLOTS.includes(slot));
  return slot === undefined ? 0 : EQUIPMENT_SLOTS.indexOf(slot) + 1;
}

export function positionKey({ x, y, z }: Position): string {
  return `${x},${y},${z}`;
}

export function validatePosition(p: Position): void {
  requireValid(p && [p.x, p.y, p.z].every(v => Number.isInteger(v) && Math.abs(v) <= MAX_COORD));
}

export function validateWorldObjectPosition(p: Position): void {
  requireValid(p && [p.x, p.y, p.z].every(v => Number.isInteger(v) && Math.abs(v) <= (MAX_COORD + 3) * REGION_SIZE));
}

export function frame(opcode: Opcode, id: number, body: Uint8Array = Buffer.alloc(0)): Buffer {
  requireValid(Number.isInteger(id) && id > 0 && id <= 0xffffffff && body.length + 6 <= MAX_FRAME);
  const result = Buffer.alloc(10 + body.length);
  result.writeUInt32BE(6 + body.length);
  result[4] = VERSION;
  result[5] = opcode;
  result.writeUInt32BE(id, 6);
  result.set(body, 10);
  return result;
}

export class Decoder {
  private buffer = Buffer.alloc(0);

  push(data: Buffer): Frame[] {
    requireValid(data.length + this.buffer.length <= 1024 * 1024);
    this.buffer = Buffer.concat([this.buffer, data]);
    const result: Frame[] = [];
    let offset = 0;
    while (this.buffer.length - offset >= 4) {
      const length = this.buffer.readUInt32BE(offset);
      requireValid(length >= 6 && length <= MAX_FRAME);
      if (this.buffer.length - offset < length + 4) break;
      const packet = this.buffer.subarray(offset + 4, offset + 4 + length);
      requireValid(packet[0] === VERSION && packet[1] >= Opcode.Login && packet[1] <= Opcode.ChestTake);
      const id = packet.readUInt32BE(2);
      requireValid(id !== 0 && result.length < 256);
      result.push({ opcode: packet[1], id, body: Buffer.from(packet.subarray(6)) });
      offset += length + 4;
    }
    this.buffer = Buffer.from(this.buffer.subarray(offset));
    return result;
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

export interface QuestStatus {
  id: number; name: string; active: boolean; completed: boolean; step: string; progress: number;
  target?: { x: number; z: number };
  recentSteps?: string[];
}
export function encodeQuests(quests: QuestStatus[]): Buffer {
  requireValid(Array.isArray(quests) && quests.length <= 64 && quests.filter(q => q.active).length <= 1 &&
    new Set(quests.map(q => q.id)).size === quests.length);
  const entries = quests.map(q => {
    requireValid(Number.isInteger(q.id) && q.id >= 0 && q.id < 64 && typeof q.name === 'string' &&
      q.name.length > 0 && Array.from(q.name).length <= 128 && typeof q.step === 'string' &&
      Array.from(q.step).length <= 256 && typeof q.active === 'boolean' && typeof q.completed === 'boolean' &&
      !(q.active && q.completed) && Number.isInteger(q.progress) && q.progress >= 0 && q.progress <= 256 &&
      (q.target === undefined || (q.active && [q.target.x, q.target.z].every(v => Number.isFinite(v) && Math.abs(v) <= 0x7fffffff))) &&
      (q.recentSteps === undefined || (Array.isArray(q.recentSteps) && q.recentSteps.length <= q.progress &&
        q.recentSteps.every(text => typeof text === 'string' && Array.from(text).length > 0 && Array.from(text).length <= 256))));
    const name = Buffer.from(q.name), step = Buffer.from(q.step);
    const header = Buffer.alloc(10);
    header.writeUInt8(q.id, 0); header.writeUInt8(Number(q.active) | (Number(q.completed) << 1) | (q.target ? 4 : 0), 1);
    header.writeUInt16BE(name.length, 2); header.writeUInt16BE(step.length, 4);
    header.writeUInt16BE(q.progress, 6);
    header.writeUInt16BE(q.recentSteps?.length ?? 0, 8);
    const target = q.target ? Buffer.alloc(16) : Buffer.alloc(0);
    if (q.target) { target.writeDoubleBE(q.target.x, 0); target.writeDoubleBE(q.target.z, 8); }
    const recent = (q.recentSteps ?? []).map(text => {
      const bytes = Buffer.from(text), length = Buffer.alloc(2);
      length.writeUInt16BE(bytes.length);
      return Buffer.concat([length, bytes]);
    });
    return Buffer.concat([header, name, step, target, ...recent]);
  });
  return Buffer.concat([Buffer.from([quests.length]), ...entries]);
}

export function decodeQuests(body: Buffer): QuestStatus[] {
  requireValid(body.length >= 1 && body[0] <= 64);
  let offset = 1;
  const quests: QuestStatus[] = [];
  for (let i = 0; i < body[0]; i++) {
    requireValid(offset + 10 <= body.length);
    const id = body[offset], flags = body[offset + 1], a = body.readUInt16BE(offset + 2), b = body.readUInt16BE(offset + 4);
    const progress = body.readUInt16BE(offset + 6), hasTarget = (flags & 4) !== 0;
    const recentCount = body.readUInt16BE(offset + 8);
    requireValid(id < 64 && [0, 1, 2, 5].includes(flags) && progress <= 256 &&
      recentCount <= progress && a > 0 && a <= 512 && b <= 1024 && offset + 10 + a + b + (hasTarget ? 16 : 0) <= body.length);
    const name = utf8.decode(body.subarray(offset + 10, offset + 10 + a));
    const step = utf8.decode(body.subarray(offset + 10 + a, offset + 10 + a + b));
    requireValid(Array.from(name).length <= 128 && Array.from(step).length <= 256);
    offset += 10 + a + b;
    let target: QuestStatus['target'];
    if (hasTarget) {
      target = { x: body.readDoubleBE(offset), z: body.readDoubleBE(offset + 8) };
      requireValid([target.x, target.z].every(v => Number.isFinite(v) && Math.abs(v) <= 0x7fffffff));
      offset += 16;
    }
    const recentSteps: string[] = [];
    for (let j = 0; j < recentCount; j++) {
      requireValid(offset + 2 <= body.length);
      const length = body.readUInt16BE(offset); offset += 2;
      requireValid(length > 0 && length <= 1024 && offset + length <= body.length);
      const text = utf8.decode(body.subarray(offset, offset + length)); offset += length;
      requireValid(Array.from(text).length <= 256);
      recentSteps.push(text);
    }
    quests.push({ id, name, active: (flags & 1) !== 0, completed: (flags & 2) !== 0, step, progress,
      ...(target ? { target } : {}), ...(recentSteps.length ? { recentSteps } : {}) });
  }
  requireValid(offset === body.length && quests.filter(q => q.active).length <= 1 && new Set(quests.map(q => q.id)).size === quests.length);
  return quests;
}

export function encodeSelectQuest(id: number): Buffer {
  requireValid(Number.isInteger(id) && id >= 0 && id < 64);
  return Buffer.from([id]);
}
export function decodeSelectQuest(body: Buffer): number {
  requireValid(body.length === 1 && body[0] < 64);
  return body[0];
}

export function encodeLogin(login: string, password: string): Buffer {
  requireValid(typeof login === 'string' && typeof password === 'string');
  const name = Buffer.from(login);
  const secret = Buffer.from(password);
  requireValid(name.length > 0 && name.length <= 64 && secret.length > 0 && secret.length <= 256);
  const body = Buffer.alloc(4 + name.length + secret.length);
  body.writeUInt16BE(name.length);
  body.writeUInt16BE(secret.length, 2);
  body.set(name, 4);
  body.set(secret, 4 + name.length);
  return body;
}

export function decodeLogin(body: Buffer): { login: string; password: string } {
  requireValid(body.length >= 4);
  const a = body.readUInt16BE(0);
  const b = body.readUInt16BE(2);
  requireValid(a > 0 && a <= 64 && b > 0 && b <= 256 && body.length === 4 + a + b);
  return { login: utf8.decode(body.subarray(4, 4 + a)), password: utf8.decode(body.subarray(4 + a)) };
}

export function encodePosition(p: Position): Buffer {
  validatePosition(p);
  const result = Buffer.alloc(12);
  result.writeInt32BE(p.x);
  result.writeInt32BE(p.y, 4);
  result.writeInt32BE(p.z, 8);
  return result;
}

export function decodePosition(body: Buffer): Position {
  requireValid(body.length === 12);
  const p = { x: body.readInt32BE(), y: body.readInt32BE(4), z: body.readInt32BE(8) };
  validatePosition(p);
  return p;
}

export function encodeRegion(region: Region): Buffer {
  requireValid(region.blocks.length === REGION_VOLUME);
  const runs: number[] = [];
  for (let i = 0; i < region.blocks.length;) {
    const type = region.blocks[i];
    let end = i + 1;
    while (end < region.blocks.length && region.blocks[end] === type) end++;
    runs.push(type, end - i);
    i = end;
  }
  const compressed = runs.length * 2 < REGION_VOLUME * 2;
  const data = compressed ? runs : region.blocks;
  const body = Buffer.alloc(13 + data.length * 2);
  body.set(encodePosition(region));
  body[12] = compressed ? 1 : 0;
  for (let i = 0; i < data.length; i++) body.writeUInt16BE(data[i], 13 + i * 2);
  return body;
}

export function decodeRegion(body: Buffer): Region {
  requireValid(body.length >= 13 && body.length <= 13 + REGION_VOLUME * 2);
  const p = decodePosition(body.subarray(0, 12));
  const blocks = new Uint16Array(REGION_VOLUME);
  if (body[12] === 0) {
    requireValid(body.length === 13 + REGION_VOLUME * 2);
    for (let i = 0; i < blocks.length; i++) blocks[i] = body.readUInt16BE(13 + i * 2);
  } else {
    requireValid(body[12] === 1 && (body.length - 13) % 4 === 0);
    let offset = 0;
    for (let i = 13; i < body.length; i += 4) {
      const type = body.readUInt16BE(i);
      const count = body.readUInt16BE(i + 2);
      requireValid(count > 0 && offset + count <= blocks.length);
      blocks.fill(type, offset, offset + count);
      offset += count;
    }
    requireValid(offset === blocks.length);
  }
  return { ...p, blocks };
}

export function encodeTextures(textures: BlockTexture[]): Buffer {
  requireValid(textures.length > 0 && textures.length <= MAX_TEXTURES);
  const ids = new Set<number>();
  let length = 2;
  for (const texture of textures) {
    requireValid(Number.isInteger(texture.id) && texture.id >= 0 && texture.id < EMPTY &&
      !ids.has(texture.id) && texture.png.length > 0 && texture.png.length <= MAX_TEXTURE_BYTES &&
      (texture.solid === undefined || typeof texture.solid === 'boolean'));
    ids.add(texture.id);
    length += 9 + texture.png.length + toolBytes(texture.tools).length;
  }
  requireValid(length <= MAX_FRAME - 6);
  const body = Buffer.alloc(length);
  body.writeUInt16BE(textures.length);
  let offset = 2;
  for (const texture of textures) {
    body.writeUInt16BE(texture.id, offset);
    body[offset + 2] = Number(texture.solid === false) | (equipCode(texture.equip) << 1);
    body.writeUInt32BE(texture.png.length, offset + 3);
    const tools = toolBytes(texture.tools);
    body.writeUInt16BE(tools.length, offset + 7);
    body.set(texture.png, offset + 9);
    body.set(tools, offset + 9 + texture.png.length);
    offset += 9 + texture.png.length + tools.length;
  }
  return body;
}

export function decodeTextures(body: Buffer): BlockTexture[] {
  requireValid(body.length >= 2 && body.length <= MAX_FRAME - 6);
  const count = body.readUInt16BE();
  requireValid(count > 0 && count <= MAX_TEXTURES);
  const textures: BlockTexture[] = [];
  const ids = new Set<number>();
  let offset = 2;
  for (let i = 0; i < count; i++) {
    requireValid(offset + 9 <= body.length);
    const id = body.readUInt16BE(offset);
    const flags = body[offset + 2];
    const size = body.readUInt32BE(offset + 3);
    const toolsSize = body.readUInt16BE(offset + 7);
    requireValid(id < EMPTY && (flags >> 1) <= EQUIPMENT_SLOTS.length && !ids.has(id) && size > 0 && size <= MAX_TEXTURE_BYTES && offset + 9 + size + toolsSize <= body.length);
    ids.add(id);
    const png = Buffer.from(body.subarray(offset + 9, offset + 9 + size));
    const tools = utf8.decode(body.subarray(offset + 9 + size, offset + 9 + size + toolsSize));
    toolBytes(tools);
    textures.push({ id, png, ...(flags & 1 ? { solid: false } : {}),
      ...(tools ? { tools } : {}),
      ...(flags >> 1 ? { equip: EQUIPMENT_SLOTS[(flags >> 1) - 1] } : {}) });
    offset += 9 + size + toolsSize;
  }
  requireValid(offset === body.length);
  return textures;
}

export function encodeEntities(entities: EntityTexture[]): Buffer {
  requireValid(entities.length > 0 && entities.length <= MAX_TEXTURES);
  const names = new Set<string>();
  const entries = entities.map(entity => {
    requireValid(typeof entity.name === 'string' && typeof entity.type === 'string' &&
      /^[a-zA-Z0-9_ -]{1,64}$/.test(entity.name) && /^[a-zA-Z0-9_-]{1,64}$/.test(entity.type) &&
      !names.has(entity.name) && entity.png.length > 0 && entity.png.length <= MAX_TEXTURE_BYTES);
    names.add(entity.name);
    return { ...entity, nameBytes: Buffer.from(entity.name), typeBytes: Buffer.from(entity.type) };
  });
  const length = 2 + entries.reduce((sum, entry) =>
    sum + 6 + entry.nameBytes.length + entry.typeBytes.length + entry.png.length, 0);
  requireValid(length <= MAX_FRAME - 6);
  const body = Buffer.alloc(length);
  body.writeUInt16BE(entries.length);
  let offset = 2;
  for (const entry of entries) {
    body[offset] = entry.nameBytes.length;
    body[offset + 1] = entry.typeBytes.length;
    body.writeUInt32BE(entry.png.length, offset + 2);
    offset += 6;
    body.set(entry.nameBytes, offset); offset += entry.nameBytes.length;
    body.set(entry.typeBytes, offset); offset += entry.typeBytes.length;
    body.set(entry.png, offset); offset += entry.png.length;
  }
  return body;
}

export function decodeEntities(body: Buffer): EntityTexture[] {
  requireValid(body.length >= 2 && body.length <= MAX_FRAME - 6);
  const count = body.readUInt16BE();
  requireValid(count > 0 && count <= MAX_TEXTURES);
  const entities: EntityTexture[] = [];
  const names = new Set<string>();
  let offset = 2;
  for (let i = 0; i < count; i++) {
    requireValid(offset + 6 <= body.length);
    const nameSize = body[offset], typeSize = body[offset + 1], size = body.readUInt32BE(offset + 2);
    offset += 6;
    requireValid(nameSize > 0 && nameSize <= 64 && typeSize > 0 && typeSize <= 64 &&
      size > 0 && size <= MAX_TEXTURE_BYTES && offset + nameSize + typeSize + size <= body.length);
    const name = utf8.decode(body.subarray(offset, offset + nameSize)); offset += nameSize;
    const type = utf8.decode(body.subarray(offset, offset + typeSize)); offset += typeSize;
    requireValid(/^[a-zA-Z0-9_ -]{1,64}$/.test(name) && /^[a-zA-Z0-9_-]{1,64}$/.test(type) && !names.has(name));
    names.add(name);
    entities.push({ name, type, png: Buffer.from(body.subarray(offset, offset + size)) });
    offset += size;
  }
  requireValid(offset === body.length);
  return entities;
}

const PLAYER_STATE_SIZE = 29;

export function encodePlayerState(state: PlayerState): Buffer {
  requireValid(state && [state.x, state.y, state.z].every(v => Number.isFinite(v) && Math.abs(v) <= (MAX_COORD + 3) * REGION_SIZE) &&
    Number.isFinite(state.heading) && Math.abs(state.heading) <= Math.PI * 2 + 1e-6 &&
    typeof state.walking === 'boolean');
  const body = Buffer.alloc(PLAYER_STATE_SIZE);
  body.writeDoubleBE(state.x);
  body.writeDoubleBE(state.y, 8);
  body.writeDoubleBE(state.z, 16);
  body.writeFloatBE(state.heading, 24);
  body[28] = state.walking ? 1 : 0;
  return body;
}

export function decodePlayerState(body: Buffer): PlayerState {
  requireValid(body.length === PLAYER_STATE_SIZE && body[28] <= 1);
  const state = {
    x: body.readDoubleBE(), y: body.readDoubleBE(8), z: body.readDoubleBE(16),
    heading: body.readFloatBE(24), walking: body[28] === 1
  };
  encodePlayerState(state);
  return state;
}

// Display names cannot contain control characters, so a NUL separates the optional saved state.
export function encodeWelcome(displayName: string, state?: PlayerState): Buffer {
  const name = Buffer.from(displayName);
  return state ? Buffer.concat([name, Buffer.from([0]), encodePlayerState(state)]) : name;
}

export function decodeWelcome(body: Buffer): { displayName: string; state?: PlayerState } {
  const separator = body.indexOf(0);
  if (separator < 0) return { displayName: utf8.decode(body) };
  return { displayName: utf8.decode(body.subarray(0, separator)), state: decodePlayerState(body.subarray(separator + 1)) };
}

export function encodeActors(actors: Actor[]): Buffer {
  requireValid(actors.length <= 128);
  const body = Buffer.alloc(2 + actors.length * 33);
  body.writeUInt16BE(actors.length);
  for (const [i, actor] of actors.entries()) {
    const offset = 2 + i * 33;
    requireValid(Number.isInteger(actor.id) && actor.id > 0 && actor.id <= 0xffffffff &&
      [actor.x, actor.y, actor.z].every(v => Number.isFinite(v) && Math.abs(v) <= (MAX_COORD + 3) * REGION_SIZE) &&
      Number.isFinite(actor.heading) && Math.abs(actor.heading) <= Math.PI * 2 + 1e-6 &&
      typeof actor.walking === 'boolean');
    body.writeUInt32BE(actor.id, offset);
    body.writeDoubleBE(actor.x, offset + 4);
    body.writeDoubleBE(actor.y, offset + 12);
    body.writeDoubleBE(actor.z, offset + 20);
    body.writeFloatBE(actor.heading, offset + 28);
    body[offset + 32] = actor.walking ? 1 : 0;
  }
  return body;
}

export function decodeActors(body: Buffer): Actor[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= 128 && body.length === 2 + body.readUInt16BE() * 33);
  const actors: Actor[] = [];
  const ids = new Set<number>();
  for (let offset = 2; offset < body.length; offset += 33) {
    const actor = {
      id: body.readUInt32BE(offset), x: body.readDoubleBE(offset + 4),
      y: body.readDoubleBE(offset + 12), z: body.readDoubleBE(offset + 20),
      heading: body.readFloatBE(offset + 28), walking: body[offset + 32] === 1
    };
    requireValid(body[offset + 32] <= 1 && !ids.has(actor.id));
    encodeActors([actor]);
    ids.add(actor.id);
    actors.push(actor);
  }
  return actors;
}

export function encodeNpcs(npcs: NpcActor[]): Buffer {
  requireValid(npcs.length <= 128);
  const body = Buffer.alloc(2 + npcs.length * 34);
  body.writeUInt16BE(npcs.length);
  for (const [i, npc] of npcs.entries()) {
    requireValid(Number.isInteger(npc.entity) && npc.entity >= 0 && npc.entity < MAX_TEXTURES);
    const offset = 2 + i * 34;
    encodeActors([npc]).copy(body, offset, 2);
    body[offset + 33] = npc.entity;
  }
  return body;
}

export function decodeNpcs(body: Buffer): NpcActor[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= 128 && body.length === 2 + body.readUInt16BE() * 34);
  const npcs: NpcActor[] = [];
  for (let offset = 2; offset < body.length; offset += 34) {
    const entity = body[offset + 33];
    requireValid(entity < MAX_TEXTURES);
    const [actor] = decodeActors(Buffer.concat([Buffer.from([0, 1]), body.subarray(offset, offset + 33)]));
    npcs.push({ ...actor, entity });
  }
  requireValid(new Set(npcs.map(npc => npc.id)).size === npcs.length);
  return npcs;
}

export const MAX_WORLD_OBJECTS = 256;
export const MAX_INVENTORY = 512;
export interface GoldDrop extends Position { id: number; amount: number }

export function encodeGoldDrops(drops: GoldDrop[]): Buffer {
  requireValid(Array.isArray(drops) && drops.length <= MAX_WORLD_OBJECTS);
  const body = Buffer.alloc(2 + drops.length * 20);
  body.writeUInt16BE(drops.length);
  const ids = new Set<number>();
  for (const [i, drop] of drops.entries()) {
    requireValid(Number.isInteger(drop.id) && drop.id > 0 && drop.id <= 0xffffffff && !ids.has(drop.id) &&
      Number.isInteger(drop.amount) && drop.amount > 0 && drop.amount <= 0xffffffff);
    validateWorldObjectPosition(drop);
    ids.add(drop.id);
    const offset = 2 + i * 20;
    body.writeUInt32BE(drop.id, offset);
    body.writeInt32BE(drop.x, offset + 4);
    body.writeInt32BE(drop.y, offset + 8);
    body.writeInt32BE(drop.z, offset + 12);
    body.writeUInt32BE(drop.amount, offset + 16);
  }
  return body;
}

export function decodeGoldDrops(body: Buffer): GoldDrop[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= MAX_WORLD_OBJECTS && body.length === 2 + body.readUInt16BE() * 20);
  const drops: GoldDrop[] = [];
  for (let offset = 2; offset < body.length; offset += 20) drops.push({
    id: body.readUInt32BE(offset), x: body.readInt32BE(offset + 4), y: body.readInt32BE(offset + 8),
    z: body.readInt32BE(offset + 12), amount: body.readUInt32BE(offset + 16)
  });
  encodeGoldDrops(drops);
  return drops;
}

export function encodeProgression(progression: { xp: number; level: number }): Buffer {
  requireValid(Number.isInteger(progression.xp) && progression.xp >= 0 && progression.xp <= 0xffffffff &&
    Number.isInteger(progression.level) && progression.level >= 1 && progression.level <= 65535);
  const body = Buffer.alloc(6);
  body.writeUInt32BE(progression.xp);
  body.writeUInt16BE(progression.level, 4);
  return body;
}

export function decodeProgression(body: Buffer): { xp: number; level: number } {
  requireValid(body.length === 6);
  const progression = { xp: body.readUInt32BE(), level: body.readUInt16BE(4) };
  encodeProgression(progression);
  return progression;
}
// Objects and inventory items whose def has this flag are mined blocks; the low bits hold the block type.
export const BLOCK_DEF = 0x8000;
export const HITS_TO_BREAK = 8;

// A placed door is two stacked blocks of types DOOR_BASE..DOOR_BASE+15; the offset holds top (1), axis (2), open (4) and edge (8) bits.
// Axis 0 spans the x direction when closed (thin in z); axis 1 spans z. A closed door sits flush with the low (0) or high (1)
// edge of its block along its thin direction, and swings open about its low end into the block.
export const DOOR_BASE = 12;
export const DOOR_TYPES = 16;
export const isDoor = (type: number): boolean => type >= DOOR_BASE && type < DOOR_BASE + DOOR_TYPES;
export const doorType = (top: boolean, axis: number, open: boolean, edge = 0): number =>
  DOOR_BASE + Number(top) + 2 * axis + 4 * Number(open) + 8 * edge;
export const doorParts = (type: number): { top: boolean; axis: number; open: boolean; edge: number } =>
  ({ top: Boolean((type - DOOR_BASE) & 1), axis: ((type - DOOR_BASE) >> 1) & 1, open: Boolean((type - DOOR_BASE) & 4), edge: ((type - DOOR_BASE) >> 3) & 1 });

// A placement names the empty cell, the inventory item and the block that was aimed at.
export function encodePlace(place: Position & { item: number; target: Position }): Buffer {
  return Buffer.concat([encodeHit(place), encodePosition(place.target)]);
}

export function decodePlace(body: Buffer): Position & { item: number; target: Position } {
  requireValid(body.length === 28);
  return { ...decodeHit(body.subarray(0, 16)), target: decodePosition(body.subarray(16)) };
}

export function isValidDef(def: number): boolean {
  return Number.isInteger(def) && def >= 0 && (def < BLOCK_DEF || (def >= BLOCK_DEF && def - BLOCK_DEF < EMPTY && def <= 0xffff));
}

function toolBytes(tools?: string): Buffer {
  requireValid(tools === undefined || (typeof tools === 'string' && tools.length <= 1024 &&
    (tools === '' || tools.split(',').every(type => /^[a-zA-Z0-9_-]{1,64}$/.test(type.trim())))));
  return Buffer.from(tools ?? '');
}

// Entity-style sprites followed by bounded tool/equipment metadata.
export function encodeObjectDefs(objects: ObjectTexture[]): Buffer {
  const ids = new Set<number>();
  const metadata = Buffer.concat(objects.map(object => {
    requireValid(Number.isInteger(object.id) && object.id >= 0 && object.id < BLOCK_DEF && !ids.has(object.id));
    ids.add(object.id);
    const tools = toolBytes(object.tools);
    requireValid(object.strength === undefined || (Number.isInteger(object.strength) && object.strength >= 1 && object.strength <= 0xffffffff));
    const header = Buffer.alloc(9);
    header.writeUInt16BE(object.id);
    header[2] = equipCode(object.equip);
    header.writeUInt32BE(object.strength ?? 0, 3);
    header.writeUInt16BE(tools.length, 7);
    return Buffer.concat([header, tools]);
  }));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(metadata.length);
  const body = Buffer.concat([encodeEntities(objects), metadata, size]);
  requireValid(body.length <= MAX_FRAME - 6);
  return body;
}

export function decodeObjectDefs(body: Buffer): ObjectTexture[] {
  requireValid(body.length >= 6 && body.length <= MAX_FRAME - 6);
  const count = body.readUInt16BE();
  const end = body.length - 4;
  const size = body.readUInt32BE(end);
  requireValid(count > 0 && count <= MAX_TEXTURES && size >= count * 9 && size <= end - 2);
  let offset = end - size;
  const objects = decodeEntities(body.subarray(0, offset));
  requireValid(objects.length === count);
  const ids = new Set<number>();
  const result = objects.map(object => {
    requireValid(offset + 9 <= end);
    const id = body.readUInt16BE(offset), code = body[offset + 2], strength = body.readUInt32BE(offset + 3), toolsSize = body.readUInt16BE(offset + 7);
    requireValid(id < BLOCK_DEF && !ids.has(id));
    ids.add(id);
    offset += 9;
    requireValid(offset + toolsSize <= end);
    const tools = utf8.decode(body.subarray(offset, offset + toolsSize));
    toolBytes(tools);
    offset += toolsSize;
    requireValid(code <= EQUIPMENT_SLOTS.length);
    return { ...object, id, ...(code ? { equip: EQUIPMENT_SLOTS[code - 1] } : {}),
      ...(tools ? { tools } : {}), ...(strength ? { strength } : {}) };
  });
  requireValid(offset === end);
  return result;
}

export function encodeWorldObjects(objects: WorldObject[]): Buffer {
  requireValid(objects.length <= MAX_WORLD_OBJECTS);
  const body = Buffer.alloc(2 + objects.length * 18);
  body.writeUInt16BE(objects.length);
  for (const [i, object] of objects.entries()) {
    const offset = 2 + i * 18;
    requireValid(Number.isInteger(object.id) && object.id > 0 && object.id <= 0xffffffff &&
      isValidDef(object.def));
    validateWorldObjectPosition(object);
    body.writeUInt32BE(object.id, offset);
    body.writeUInt16BE(object.def, offset + 4);
    body.writeInt32BE(object.x, offset + 6);
    body.writeInt32BE(object.y, offset + 10);
    body.writeInt32BE(object.z, offset + 14);
  }
  return body;
}

export function decodeWorldObjects(body: Buffer): WorldObject[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= MAX_WORLD_OBJECTS && body.length === 2 + body.readUInt16BE() * 18);
  const objects: WorldObject[] = [];
  const ids = new Set<number>();
  for (let offset = 2; offset < body.length; offset += 18) {
    const object = {
      id: body.readUInt32BE(offset), def: body.readUInt16BE(offset + 4),
      x: body.readInt32BE(offset + 6), y: body.readInt32BE(offset + 10), z: body.readInt32BE(offset + 14)
    };
    requireValid(!ids.has(object.id));
    encodeWorldObjects([object]);
    ids.add(object.id);
    objects.push(object);
  }
  return objects;
}

export function encodeInventory(items: InventoryItem[]): Buffer {
  requireValid(items.length <= MAX_INVENTORY);
  const body = Buffer.alloc(2 + items.length * 6);
  body.writeUInt16BE(items.length);
  for (const [i, item] of items.entries()) {
    requireValid(Number.isInteger(item.id) && item.id > 0 && item.id <= 0xffffffff &&
      isValidDef(item.def));
    body.writeUInt32BE(item.id, 2 + i * 6);
    body.writeUInt16BE(item.def, 6 + i * 6);
  }
  return body;
}

export function decodeInventory(body: Buffer): InventoryItem[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= MAX_INVENTORY && body.length === 2 + body.readUInt16BE() * 6);
  const items: InventoryItem[] = [];
  for (let offset = 2; offset < body.length; offset += 6) {
    const item = { id: body.readUInt32BE(offset), def: body.readUInt16BE(offset + 4) };
    encodeInventory([item]);
    items.push(item);
  }
  return items;
}

// A hit names the block and the inventory item used for it (0 for bare hands).
export function encodeHit(hit: Position & { item: number }): Buffer {
  requireValid(Number.isInteger(hit.item) && hit.item >= 0 && hit.item <= 0xffffffff);
  return Buffer.concat([encodePosition(hit), Buffer.from([hit.item >>> 24, hit.item >>> 16, hit.item >>> 8, hit.item].map(v => v & 0xff))]);
}

export function decodeHit(body: Buffer): Position & { item: number } {
  requireValid(body.length === 16);
  return { ...decodePosition(body.subarray(0, 12)), item: body.readUInt32BE(12) };
}

export function encodeBlockChange(change: Position & { type: number }): Buffer {
  requireValid(Number.isInteger(change.type) && change.type >= 0 && change.type <= EMPTY);
  const body = Buffer.alloc(14);
  body.set(encodePosition(change));
  body.writeUInt16BE(change.type, 12);
  return body;
}

export function decodeBlockChange(body: Buffer): Position & { type: number } {
  requireValid(body.length === 14);
  return { ...decodePosition(body.subarray(0, 12)), type: body.readUInt16BE(12) };
}

// The item a player holds, as an inventory item id; 0 means nothing. Sent by the client to change it and by the server to restore it.
export function encodeHold(item: number): Buffer {
  requireValid(Number.isInteger(item) && item >= 0 && item <= 0xffffffff);
  const body = Buffer.alloc(4);
  body.writeUInt32BE(item);
  return body;
}

export function decodeHold(body: Buffer): number {
  requireValid(body.length === 4);
  return body.readUInt32BE();
}

export function encodeEquip(slot: EquipmentSlot, item: number): Buffer {
  requireValid(EQUIPMENT_SLOTS.includes(slot));
  return Buffer.concat([Buffer.from([EQUIPMENT_SLOTS.indexOf(slot)]), encodeHold(item)]);
}

export function decodeEquip(body: Buffer): { slot: EquipmentSlot; item: number } {
  requireValid(body.length === 5 && body[0] < EQUIPMENT_SLOTS.length);
  return { slot: EQUIPMENT_SLOTS[body[0]], item: decodeHold(body.subarray(1)) };
}

export function encodeEquipment(equipment: Equipment): Buffer {
  const ids = EQUIPMENT_SLOTS.map(slot => equipment[slot]);
  requireValid(new Set(ids.filter(id => id !== 0)).size === ids.filter(id => id !== 0).length);
  return Buffer.concat(ids.map(encodeHold));
}

export function decodeEquipment(body: Buffer): Equipment {
  requireValid(body.length === EQUIPMENT_SLOTS.length * 4);
  const equipment = emptyEquipment();
  EQUIPMENT_SLOTS.forEach((slot, index) => { equipment[slot] = body.readUInt32BE(index * 4); });
  encodeEquipment(equipment);
  return equipment;
}

export enum CombatTargetKind { Player = 1, Npc, Bear, Snake, Scorpion }
export interface CombatTarget { kind: CombatTargetKind; id: number }
export interface CombatResult extends CombatTarget {
  hit: boolean; critical: boolean; damage: number; health: number; maxHealth: number;
}
export interface CombatEvent {
  attacker: CombatTarget;
  result: CombatResult;
  role: 0 | 1 | 2;
}
export interface CombatHealth extends CombatTarget { health: number; maxHealth: number }
export interface MobDefeated extends CombatTarget { name: string; gold: number }

export function encodeMobDefeated(defeat: MobDefeated): Buffer {
  requireValid(defeat && defeat.kind !== CombatTargetKind.Player &&
    typeof defeat.name === 'string' && /^[a-zA-Z0-9_ -]{1,64}$/.test(defeat.name) &&
    Number.isInteger(defeat.gold) && defeat.gold >= 0 && defeat.gold <= 0xffffffff);
  const body = Buffer.alloc(10 + defeat.name.length);
  encodeCombatTarget(defeat).copy(body);
  body.writeUInt32BE(defeat.gold, 5);
  body[9] = defeat.name.length;
  body.write(defeat.name, 10, 'ascii');
  return body;
}

export function decodeMobDefeated(body: Buffer): MobDefeated {
  requireValid(body.length >= 11 && body.length === 10 + body[9]);
  const defeat = { ...decodeCombatTarget(body.subarray(0, 5)), gold: body.readUInt32BE(5),
    name: utf8.decode(body.subarray(10)) };
  encodeMobDefeated(defeat);
  return defeat;
}

export function encodeCombatTarget(target: CombatTarget): Buffer {
  requireValid(Number.isInteger(target.kind) && target.kind >= CombatTargetKind.Player && target.kind <= CombatTargetKind.Scorpion &&
    Number.isInteger(target.id) && target.id > 0 && target.id <= 0xffffffff);
  return Buffer.concat([Buffer.from([target.kind]), encodeHold(target.id)]);
}

export function decodeCombatTarget(body: Buffer): CombatTarget {
  requireValid(body.length === 5 && body[0] >= CombatTargetKind.Player && body[0] <= CombatTargetKind.Scorpion);
  const id = body.readUInt32BE(1);
  requireValid(id > 0);
  return { kind: body[0], id };
}

export function encodeCombatResult(result: CombatResult): Buffer {
  requireValid(typeof result.hit === 'boolean' && typeof result.critical === 'boolean' &&
    (!result.critical || result.hit) && Number.isInteger(result.damage) && result.damage >= 0 && result.damage <= 65535 &&
    (result.hit ? result.damage > 0 : result.damage === 0) &&
    Number.isInteger(result.maxHealth) && result.maxHealth >= 1 && result.maxHealth <= 65535 &&
    Number.isInteger(result.health) && result.health >= 0 && result.health <= result.maxHealth);
  const body = Buffer.alloc(12);
  encodeCombatTarget(result).copy(body);
  body[5] = Number(result.hit) | (Number(result.critical) << 1);
  body.writeUInt16BE(result.damage, 6);
  body.writeUInt16BE(result.health, 8);
  body.writeUInt16BE(result.maxHealth, 10);
  return body;
}

export function decodeCombatResult(body: Buffer): CombatResult {
  requireValid(body.length === 12 && (body[5] & ~3) === 0);
  const result = { ...decodeCombatTarget(body.subarray(0, 5)), hit: !!(body[5] & 1), critical: !!(body[5] & 2),
    damage: body.readUInt16BE(6), health: body.readUInt16BE(8), maxHealth: body.readUInt16BE(10) };
  encodeCombatResult(result);
  return result;
}

export function encodeCombatEvent(event: CombatEvent): Buffer {
  requireValid(event && (event.role === 0 || event.role === 1 || event.role === 2));
  return Buffer.concat([encodeCombatTarget(event.attacker), encodeCombatResult(event.result), Buffer.from([event.role])]);
}

export function decodeCombatEvent(body: Buffer): CombatEvent {
  requireValid(body.length === 18 && body[17] <= 2);
  return { attacker: decodeCombatTarget(body.subarray(0, 5)), result: decodeCombatResult(body.subarray(5, 17)), role: body[17] as 0 | 1 | 2 };
}

export function encodeCombatHealth(entries: CombatHealth[]): Buffer {
  requireValid(Array.isArray(entries) && entries.length <= 256);
  const body = Buffer.alloc(2 + entries.length * 9);
  body.writeUInt16BE(entries.length);
  const seen = new Set<string>();
  entries.forEach((entry, index) => {
    const key = `${entry.kind}:${entry.id}`;
    requireValid(!seen.has(key) && Number.isInteger(entry.maxHealth) && entry.maxHealth >= 1 && entry.maxHealth <= 65535 &&
      Number.isInteger(entry.health) && entry.health >= 0 && entry.health <= entry.maxHealth);
    seen.add(key);
    const offset = 2 + index * 9;
    encodeCombatTarget(entry).copy(body, offset);
    body.writeUInt16BE(entry.health, offset + 5);
    body.writeUInt16BE(entry.maxHealth, offset + 7);
  });
  return body;
}

export function decodeCombatHealth(body: Buffer): CombatHealth[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= 256 && body.length === 2 + body.readUInt16BE() * 9);
  const entries = Array.from({ length: body.readUInt16BE() }, (_, index) => {
    const offset = 2 + index * 9;
    return { ...decodeCombatTarget(body.subarray(offset, offset + 5)), health: body.readUInt16BE(offset + 5), maxHealth: body.readUInt16BE(offset + 7) };
  });
  encodeCombatHealth(entries);
  return entries;
}

// World time as seconds into the game day, in [0, DAY_SECONDS). Clients keep the clock running between updates.
export function encodeTime(seconds: number): Buffer {
  requireValid(Number.isFinite(seconds) && seconds >= 0 && seconds < DAY_SECONDS);
  const body = Buffer.alloc(8);
  body.writeDoubleBE(seconds);
  return body;
}

export function decodeTime(body: Buffer): number {
  requireValid(body.length === 8);
  const seconds = body.readDoubleBE();
  requireValid(Number.isFinite(seconds) && seconds >= 0 && seconds < DAY_SECONDS);
  return seconds;
}

// A sign is a flat panel on the face of a wall. (x, y, z) is the empty cell at its bottom-left as seen by a viewer facing the wall;
// `face` is the sign's outward normal (0 +z, 1 +x, 2 -z, 3 -x), and the sign extends `width` cells to the viewer's right and
// `height` cells up. Every corner cell must be empty and have a solid block behind it.
export const MAX_SIGN_AREA = 16;
export const MAX_SIGN_TEXT = 256;
export const MAX_SIGNS_SENT = 128;
export interface Sign extends Position { id: number; face: number; width: number; height: number; text: string }
export type SignShape = Position & { face: number; width: number; height: number };

const FACE_NORMALS = [[0, 1], [1, 0], [0, -1], [-1, 0]];

export function signNormal(face: number): { x: number; z: number } {
  requireValid(Number.isInteger(face) && face >= 0 && face < 4);
  return { x: FACE_NORMALS[face][0], z: FACE_NORMALS[face][1] };
}

export function validSignShape(sign: SignShape): boolean {
  return Number.isInteger(sign.face) && sign.face >= 0 && sign.face < 4 &&
    [sign.width, sign.height].every(v => Number.isInteger(v) && v >= 1 && v <= MAX_SIGN_AREA) &&
    sign.width * sign.height <= MAX_SIGN_AREA && [sign.x, sign.y, sign.z].every(v => Number.isInteger(v) && Math.abs(v) <= MAX_COORD * REGION_SIZE);
}

export function validSignText(text: unknown): text is string {
  return typeof text === 'string' && Array.from(text).length <= MAX_SIGN_TEXT && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text);
}

// The cells the sign covers, and for each the solid block that must lie behind it.
export function signCells(sign: SignShape): Position[] {
  const normal = signNormal(sign.face);
  const right = { x: normal.z, z: -normal.x };
  const cells: Position[] = [];
  for (let h = 0; h < sign.height; h++) {
    for (let w = 0; w < sign.width; w++) cells.push({ x: sign.x + right.x * w, y: sign.y + h, z: sign.z + right.z * w });
  }
  return cells;
}

export function signCorners(sign: SignShape): Position[] {
  const cells = signCells(sign);
  return [cells[0], cells[sign.width - 1], cells[cells.length - sign.width], cells[cells.length - 1]];
}

export const signBacking = (sign: SignShape, cell: Position): Position => {
  const normal = signNormal(sign.face);
  return { x: cell.x - normal.x, y: cell.y, z: cell.z - normal.z };
};

function encodeSignBody(sign: SignShape & { text: string }): Buffer {
  requireValid(validSignShape(sign) && validSignText(sign.text));
  const text = Buffer.from(sign.text);
  const body = Buffer.alloc(17 + text.length);
  body.writeInt32BE(sign.x, 0); body.writeInt32BE(sign.y, 4); body.writeInt32BE(sign.z, 8);
  body[12] = sign.face; body[13] = sign.width; body[14] = sign.height;
  body.writeUInt16BE(text.length, 15);
  body.set(text, 17);
  return body;
}

function decodeSignBody(body: Buffer, offset: number): { sign: SignShape & { text: string }; end: number } {
  requireValid(body.length >= offset + 17);
  const length = body.readUInt16BE(offset + 15);
  const end = offset + 17 + length;
  requireValid(length <= MAX_SIGN_TEXT * 4 && body.length >= end);
  const sign = {
    x: body.readInt32BE(offset), y: body.readInt32BE(offset + 4), z: body.readInt32BE(offset + 8),
    face: body[offset + 12], width: body[offset + 13], height: body[offset + 14],
    text: utf8.decode(body.subarray(offset + 17, end))
  };
  requireValid(validSignShape(sign) && validSignText(sign.text));
  return { sign, end };
}

// A request to place a sign: the inventory item followed by the sign itself.
export function encodePlaceSign(place: SignShape & { item: number; text: string }): Buffer {
  requireValid(Number.isInteger(place.item) && place.item > 0 && place.item <= 0xffffffff);
  return Buffer.concat([encodeHold(place.item), encodeSignBody(place)]);
}

export function decodePlaceSign(body: Buffer): SignShape & { item: number; text: string } {
  requireValid(body.length >= 4);
  const { sign, end } = decodeSignBody(body, 4);
  requireValid(end === body.length);
  return { ...sign, item: body.readUInt32BE(0) };
}

// A hit on a placed sign: the sign id and the inventory item used (a hammer breaks it).
export function encodeHitSign(hit: { id: number; item: number }): Buffer {
  return Buffer.concat([encodeHold(hit.id), encodeHold(hit.item)]);
}

export function decodeHitSign(body: Buffer): { id: number; item: number } {
  requireValid(body.length === 8);
  return { id: body.readUInt32BE(0), item: body.readUInt32BE(4) };
}

export function encodeSigns(signs: Sign[]): Buffer {
  requireValid(signs.length <= MAX_SIGNS_SENT);
  const parts: Buffer[] = [Buffer.from([signs.length >> 8, signs.length & 0xff])];
  for (const sign of signs) {
    requireValid(Number.isInteger(sign.id) && sign.id > 0 && sign.id <= 0xffffffff);
    parts.push(encodeHold(sign.id), encodeSignBody(sign));
  }
  return Buffer.concat(parts);
}

export function decodeSigns(body: Buffer): Sign[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= MAX_SIGNS_SENT);
  const count = body.readUInt16BE();
  const signs: Sign[] = [];
  let offset = 2;
  for (let i = 0; i < count; i++) {
    requireValid(body.length >= offset + 4);
    const id = body.readUInt32BE(offset);
    requireValid(id > 0);
    const { sign, end } = decodeSignBody(body, offset + 4);
    signs.push({ id, ...sign });
    offset = end;
  }
  requireValid(offset === body.length && new Set(signs.map(sign => sign.id)).size === signs.length);
  return signs;
}
export const MAX_OBJECT_LABEL = 128;
export const MAX_LABELS_SENT = MAX_WORLD_OBJECTS + MAX_INVENTORY;
export interface ObjectLabel { id: number; text: string }

export function validObjectLabel(text: unknown): text is string {
  return typeof text === 'string' && text.length > 0 && Array.from(text).length <= MAX_OBJECT_LABEL && !/[\u0000-\u001f\u007f]/.test(text);
}

// Objects given a custom name (such as a quest item) have it sent here, keyed by object id; others use their definition's name.
export function encodeObjectLabels(labels: ObjectLabel[]): Buffer {
  requireValid(labels.length <= MAX_LABELS_SENT);
  const parts: Buffer[] = [Buffer.from([labels.length >> 8, labels.length & 0xff])];
  for (const label of labels) {
    requireValid(Number.isInteger(label.id) && label.id > 0 && label.id <= 0xffffffff && validObjectLabel(label.text));
    const text = Buffer.from(label.text);
    const head = Buffer.alloc(6);
    head.writeUInt32BE(label.id);
    head.writeUInt16BE(text.length, 4);
    parts.push(head, text);
  }
  return Buffer.concat(parts);
}

export function decodeObjectLabels(body: Buffer): ObjectLabel[] {
  requireValid(body.length >= 2 && body.readUInt16BE() <= MAX_LABELS_SENT);
  const count = body.readUInt16BE();
  const labels: ObjectLabel[] = [];
  let offset = 2;
  for (let i = 0; i < count; i++) {
    requireValid(body.length >= offset + 6);
    const id = body.readUInt32BE(offset), length = body.readUInt16BE(offset + 4);
    const end = offset + 6 + length;
    requireValid(id > 0 && length <= MAX_OBJECT_LABEL * 4 && body.length >= end);
    const label = { id, text: utf8.decode(body.subarray(offset + 6, end)) };
    requireValid(validObjectLabel(label.text));
    labels.push(label);
    offset = end;
  }
  requireValid(offset === body.length && new Set(labels.map(label => label.id)).size === labels.length);
  return labels;
}

// An NPC's reply to being spoken to; `offer` means it is offering the player an item the player may accept.
export const MAX_NPC_ITEMS = 64;
export interface NpcItem { id: number; def: number; cost: number; name: string }
export interface NpcInventory { npc: number; items: NpcItem[] }

export function encodeNpcInventory(inventory: NpcInventory): Buffer {
  requireValid(Number.isInteger(inventory.npc) && inventory.npc > 0 && inventory.npc <= 0xffffffff &&
    Array.isArray(inventory.items) && inventory.items.length <= MAX_NPC_ITEMS);
  const chunks = inventory.items.map(item => {
    requireValid(Number.isInteger(item.id) && item.id > 0 && item.id <= 0xffff &&
      isValidDef(item.def) &&
      Number.isInteger(item.cost) && item.cost >= 0 && item.cost <= 0xffffffff && validObjectLabel(item.name));
    const name = Buffer.from(item.name);
    const body = Buffer.alloc(10 + name.length);
    body.writeUInt16BE(item.id, 0); body.writeUInt16BE(item.def, 2); body.writeUInt32BE(item.cost, 4);
    body.writeUInt16BE(name.length, 8); name.copy(body, 10);
    return body;
  });
  requireValid(new Set(inventory.items.map(item => item.id)).size === inventory.items.length);
  const header = Buffer.alloc(5);
  header.writeUInt32BE(inventory.npc); header.writeUInt8(chunks.length, 4);
  return Buffer.concat([header, ...chunks]);
}

export function decodeNpcInventory(body: Buffer): NpcInventory {
  requireValid(body.length >= 5 && body.readUInt32BE() > 0 && body[4] <= MAX_NPC_ITEMS);
  const npc = body.readUInt32BE(), items: NpcItem[] = [];
  let offset = 5;
  for (let i = 0; i < body[4]; i++) {
    requireValid(offset + 10 <= body.length);
    const id = body.readUInt16BE(offset), def = body.readUInt16BE(offset + 2), cost = body.readUInt32BE(offset + 4);
    const length = body.readUInt16BE(offset + 8);
    requireValid(offset + 10 + length <= body.length);
    const name = utf8.decode(body.subarray(offset + 10, offset + 10 + length));
    requireValid(id > 0 && isValidDef(def) && validObjectLabel(name));
    items.push({ id, def, cost, name }); offset += 10 + length;
  }
  requireValid(offset === body.length && new Set(items.map(item => item.id)).size === items.length);
  return { npc, items };
}

export function encodeNpcPurchase(npc: number, item: number): Buffer {
  requireValid(Number.isInteger(npc) && npc > 0 && npc <= 0xffffffff && Number.isInteger(item) && item > 0 && item <= 0xffff);
  const body = Buffer.alloc(6); body.writeUInt32BE(npc); body.writeUInt16BE(item, 4); return body;
}

export function decodeNpcPurchase(body: Buffer): { npc: number; item: number } {
  requireValid(body.length === 6 && body.readUInt32BE() > 0 && body.readUInt16BE(4) > 0);
  return { npc: body.readUInt32BE(), item: body.readUInt16BE(4) };
}

export function encodeNpcGive(npc: number, item: number): Buffer {
  requireValid(Number.isInteger(npc) && npc > 0 && npc <= 0xffffffff && Number.isInteger(item) && item > 0 && item <= 0xffffffff);
  const body = Buffer.alloc(8); body.writeUInt32BE(npc); body.writeUInt32BE(item, 4); return body;
}
export function decodeNpcGive(body: Buffer): { npc: number; item: number } {
  requireValid(body.length === 8 && body.readUInt32BE() > 0 && body.readUInt32BE(4) > 0);
  return { npc: body.readUInt32BE(), item: body.readUInt32BE(4) };
}

// What an opened chest holds; `open` is false once the chest is gone, so the client closes it.
export const MAX_CHEST_ITEMS = 64;
export interface ChestItem { id: number; def: number; label?: string }
export interface ChestContents extends Position { open: boolean; items: ChestItem[] }

export function encodeChestContents(chest: ChestContents): Buffer {
  requireValid(Array.isArray(chest.items) && chest.items.length <= MAX_CHEST_ITEMS &&
    new Set(chest.items.map(item => item.id)).size === chest.items.length);
  const chunks = chest.items.map(item => {
    requireValid(Number.isInteger(item.id) && item.id > 0 && item.id <= 0xffffffff && isValidDef(item.def) &&
      (item.label === undefined || validObjectLabel(item.label)));
    const label = Buffer.from(item.label ?? '');
    const body = Buffer.alloc(8 + label.length);
    body.writeUInt32BE(item.id, 0); body.writeUInt16BE(item.def, 4); body.writeUInt16BE(label.length, 6); label.copy(body, 8);
    return body;
  });
  const header = Buffer.alloc(14);
  header.set(encodePosition(chest));
  header[12] = chest.open ? 1 : 0; header[13] = chunks.length;
  return Buffer.concat([header, ...chunks]);
}

export function decodeChestContents(body: Buffer): ChestContents {
  requireValid(body.length >= 14 && body[12] <= 1 && body[13] <= MAX_CHEST_ITEMS);
  const chest = decodePosition(body.subarray(0, 12));
  const items: ChestItem[] = [];
  let offset = 14;
  for (let i = 0; i < body[13]; i++) {
    requireValid(offset + 8 <= body.length);
    const id = body.readUInt32BE(offset), def = body.readUInt16BE(offset + 4), length = body.readUInt16BE(offset + 6);
    requireValid(id > 0 && isValidDef(def) && offset + 8 + length <= body.length);
    const label = length ? utf8.decode(body.subarray(offset + 8, offset + 8 + length)) : undefined;
    requireValid(label === undefined || validObjectLabel(label));
    items.push({ id, def, ...(label === undefined ? {} : { label }) });
    offset += 8 + length;
  }
  requireValid(offset === body.length && new Set(items.map(item => item.id)).size === items.length);
  return { ...chest, open: body[12] === 1, items };
}

// Moves one item between the player's inventory and the chest at the position.
export function encodeChestMove(move: Position & { item: number }): Buffer {
  requireValid(Number.isInteger(move.item) && move.item > 0 && move.item <= 0xffffffff);
  const body = Buffer.alloc(16);
  body.set(encodePosition(move));
  body.writeUInt32BE(move.item, 12);
  return body;
}

export function decodeChestMove(body: Buffer): Position & { item: number } {
  requireValid(body.length === 16 && body.readUInt32BE(12) > 0);
  return { ...decodePosition(body.subarray(0, 12)), item: body.readUInt32BE(12) };
}

export const MAX_NPC_SPEECH = 512;
export function encodeNpcSay(say: { npc: number; offer: boolean; text: string }): Buffer {
  requireValid(Number.isInteger(say.npc) && say.npc > 0 && say.npc <= 0xffffffff && say.text.length > 0 && Array.from(say.text).length <= MAX_NPC_SPEECH);
  const text = Buffer.from(say.text);
  const body = Buffer.alloc(5 + text.length);
  body.writeUInt32BE(say.npc);
  body[4] = say.offer ? 1 : 0;
  body.set(text, 5);
  return body;
}

export function decodeNpcSay(body: Buffer): { npc: number; offer: boolean; text: string } {
  requireValid(body.length > 5 && body.length <= 5 + MAX_NPC_SPEECH * 4 && body[4] <= 1);
  const say = { npc: body.readUInt32BE(0), offer: body[4] === 1, text: utf8.decode(body.subarray(5)) };
  requireValid(say.npc > 0 && Array.from(say.text).length <= MAX_NPC_SPEECH);
  return say;
}

// D&D style ability scores shared by players and NPCs, each 1..30.
export const ABILITIES = ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'] as const;
export type Ability = typeof ABILITIES[number];
export type Abilities = Record<Ability, number>;
export interface PlayerStats extends Abilities { health: number; maxHealth: number; gold: number }

export function validAbilities(value: unknown): value is Abilities {
  const abilities = value as Abilities | null;
  return !!abilities && typeof abilities === 'object' && ABILITIES.every(a => Number.isInteger(abilities[a]) && abilities[a] >= 1 && abilities[a] <= 30);
}

// The classic modifier: (score - 10) / 2, rounded down.
export function abilityModifier(score: number): number { return Math.floor((score - 10) / 2); }

export function validPlayerStats(value: unknown): value is PlayerStats {
  const stats = value as PlayerStats | null;
  return validAbilities(stats) && Number.isInteger(stats.maxHealth) && stats.maxHealth >= 1 && stats.maxHealth <= 0xffff &&
    Number.isInteger(stats.health) && stats.health >= 0 && stats.health <= stats.maxHealth &&
    Number.isInteger(stats.gold) && stats.gold >= 0 && stats.gold <= 0xffffffff;
}

// A player is dead, and the game over, when health reaches zero.
export function encodeStats(stats: PlayerStats): Buffer {
  requireValid(validPlayerStats(stats));
  const body = Buffer.alloc(ABILITIES.length + 8);
  ABILITIES.forEach((ability, i) => body.writeUInt8(stats[ability], i));
  body.writeUInt16BE(stats.health, 6);
  body.writeUInt16BE(stats.maxHealth, 8);
  body.writeUInt32BE(stats.gold, 10);
  return body;
}

export function decodeStats(body: Buffer): PlayerStats {
  requireValid(body.length === ABILITIES.length + 8);
  const stats = { health: body.readUInt16BE(6), maxHealth: body.readUInt16BE(8), gold: body.readUInt32BE(10) } as PlayerStats;
  ABILITIES.forEach((ability, i) => { stats[ability] = body.readUInt8(i); });
  requireValid(validPlayerStats(stats));
  return stats;
}