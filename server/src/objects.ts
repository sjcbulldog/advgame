import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EMPTY, REGION_SIZE, type InventoryItem, type PlayerState, type Position,
  type WorldObject, MAX_INVENTORY, MAX_WORLD_OBJECTS, BLOCK_DEF, DOOR_BASE, DOOR_TYPES, BED_BASE, BED_TYPES, CHEST_BASE, CHEST_TYPES, MAX_CHEST_ITEMS, positionKey, type ChestItem, EQUIPMENT_SLOTS, emptyEquipment, type EquipmentSlot, type Equipment, validObjectLabel, validateWorldObjectPosition, type ObjectLabel } from '@adv/protocol';
import { GRASS, DIRT, STONE, LOG, WINDOW, SAND, SNOW, AMETHYST, CRYSTAL, type NpcStock } from './world.js';
import type { CombatJournal } from './combat-journal.js';

// Object types the program knows how to handle; adv.json objects must use one of them.
export const OBJECT_TYPES = new Set(['sword', 'axe', 'shovel', 'pickaxe', 'hammer', 'door', 'sign', 'snowcap', 'torch', 'bed', 'chest']);

// The tool type needed to break each kind of block; other blocks cannot be mined.
export const BLOCK_TOOLS = new Map<number, string>([[GRASS, 'shovel'], [DIRT, 'shovel'], [SAND, 'shovel'], [STONE, 'pickaxe'], [AMETHYST, 'pickaxe'], [CRYSTAL, 'pickaxe'], [LOG, 'axe'], [WINDOW, 'hammer'], [SNOW, 'shovel'],
  ...Array.from({ length: DOOR_TYPES }, (_, i): [number, string] => [DOOR_BASE + i, 'hammer']),
  ...Array.from({ length: BED_TYPES }, (_, i): [number, string] => [BED_BASE + i, 'hammer']),
  ...Array.from({ length: CHEST_TYPES }, (_, i): [number, string] => [CHEST_BASE + i, 'hammer'])]);

const FILE = 'objects.json';
// Objects this close to a player (in blocks) fly to them at this speed (blocks per second); the client animates the same motion.
export const ATTRACT_RANGE = 2;
export const ATTRACT_SPEED = 6;

interface Stored { id: number; name: string; label?: string; questRef?: string; block?: number; userId?: string; npcHome?: number; npcSlot?: number; chest?: string; x?: number; y?: number; z?: number }

const CHEST_KEY = /^-?\d+,-?\d+,-?\d+$/;

// Objects live either in the world (a free block above a solid block) or in a player's inventory.
export class ObjectStore {
  private readonly objects = new Map<number, Stored>();
  private readonly placed = new Set<string>();
  private readonly held = new Map<string, number>();
  private readonly equipped = new Map<string, Partial<Equipment>>();
  private readonly initializedPlayers = new Set<string>();
  private readonly attracted = new Map<number, { since: number; delay: number }>();
  private nextId = 1;
  private writing: Promise<void> = Promise.resolve();
  revision = 0;
  private dirty = false;

  private constructor(private readonly filename: string, private readonly names: string[], private readonly types: string[],
    private readonly journal?: CombatJournal) {}

  static async open(directory: string, names: string[], types: string[] = [], journal?: CombatJournal): Promise<ObjectStore> {
    const store = new ObjectStore(path.join(directory, FILE), names, types, journal);
    try {
      const data = JSON.parse(await readFile(store.filename, 'utf8'));
      store.nextId = Number.isSafeInteger(data.nextId) && data.nextId > 0 ? data.nextId : 1;
      for (const key of Array.isArray(data.placed) ? data.placed : []) if (typeof key === 'string') store.placed.add(key);
      for (const [userId, id] of Object.entries(data.held && typeof data.held === 'object' ? data.held : {})) {
        if (Number.isSafeInteger(id)) store.held.set(userId, id as number);
      }
      for (const object of Array.isArray(data.objects) ? data.objects : []) {
        const block = Number.isInteger(object.block) && object.block >= 0 && object.block < EMPTY ? object.block : undefined;
        if (!Number.isSafeInteger(object.id) || (block === undefined && !names.includes(object.name))) continue;
        const where = typeof object.userId === 'string' ? { userId: object.userId } :
          Number.isInteger(object.npcHome) && object.npcHome > 0 && Number.isInteger(object.npcSlot) && object.npcSlot > 0 && object.npcSlot <= 0xffff &&
            ![...store.objects.values()].some(item => item.npcHome === object.npcHome && item.npcSlot === object.npcSlot) ?
            { npcHome: object.npcHome, npcSlot: object.npcSlot } :
          typeof object.chest === 'string' && CHEST_KEY.test(object.chest) ? { chest: object.chest } :
          [object.x, object.y, object.z].every(Number.isInteger) ? { x: object.x, y: object.y, z: object.z } : undefined;
        if (where) store.objects.set(object.id, { id: object.id, name: block === undefined ? object.name : '', ...(block === undefined ? {} : { block }),
          ...(block === undefined && validObjectLabel(object.label) ? { label: object.label } : {}),
          ...(block === undefined && typeof object.questRef === 'string' && object.questRef.length > 0 && object.questRef.length <= 1024 ? { questRef: object.questRef } : {}), ...where });
        store.nextId = Math.max(store.nextId, object.id + 1);
      }
      if (Array.isArray(data.initializedPlayers)) {
        for (const id of data.initializedPlayers) if (typeof id === 'string') store.initializedPlayers.add(id);
      } else {
        for (const object of store.objects.values()) if (object.userId !== undefined) store.initializedPlayers.add(object.userId);
        for (const id of store.held.keys()) store.initializedPlayers.add(id);
      }
      for (const [userId, slots] of Object.entries(data.equipped ?? {})) {
        if (!slots || typeof slots !== 'object') continue;
        for (const slot of EQUIPMENT_SLOTS) {
          if (slot === 'hands') continue;
          const item = (slots as Partial<Equipment>)[slot];
          if (Number.isSafeInteger(item) && item! > 0) store.setEquipped(userId, slot, item!);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return store;
  }

  private change(): void { this.revision++; this.dirty = true; }

  initializePlayer(userId: string, torch: number | undefined, existing: boolean): void {
    if (this.initializedPlayers.has(userId)) return;
    if (!existing && torch !== undefined) {
      if (this.inventory(userId).length >= MAX_INVENTORY) throw new Error('Inventory is full');
      if (!this.createItem(torch, { userId })) throw new Error('Could not create starting torch');
    }
    this.initializedPlayers.add(userId);
    this.change();
  }

  private def(object: Stored): number {
    return object.block !== undefined ? BLOCK_DEF | object.block : this.names.indexOf(object.name);
  }

  // The held item must still be carried by the user; 0 means nothing is held.
  heldBy(userId: string): number {
    const id = this.held.get(userId) ?? 0;
    return this.objects.get(id)?.userId === userId ? id : 0;
  }

  setHeld(userId: string, id: number): void {
    this.setEquipped(userId, 'hands', id);
  }

  equipment(userId: string): Equipment {
    const result = emptyEquipment();
    for (const slot of EQUIPMENT_SLOTS) {
      const id = slot === 'hands' ? this.held.get(userId) : this.equipped.get(userId)?.[slot];
      if (id && this.objects.get(id)?.userId === userId) result[slot] = id;
    }
    return result;
  }

  private clearEquippedItem(userId: string, id: number): void {
    if (this.held.get(userId) === id) this.held.delete(userId);
    const slots = this.equipped.get(userId);
    if (slots) for (const slot of EQUIPMENT_SLOTS) if (slots[slot] === id) delete slots[slot];
  }

  setEquipped(userId: string, slot: EquipmentSlot, id: number): boolean {
    if (!EQUIPMENT_SLOTS.includes(slot) || (id !== 0 && this.objects.get(id)?.userId !== userId)) return false;
    if (this.equipment(userId)[slot] === id) return true;
    if (id) this.clearEquippedItem(userId, id);
    if (slot === 'hands') {
      if (id) this.held.set(userId, id);
      else this.held.delete(userId);
    } else {
      const slots = this.equipped.get(userId) ?? {};
      if (id) slots[slot] = id;
      else delete slots[slot];
      this.equipped.set(userId, slots);
    }
    this.change();
    return true;
  }

  validateEquipment(slotFor: (def: number) => EquipmentSlot): void {
    for (const userId of new Set([...this.held.keys(), ...this.equipped.keys()])) {
      for (const [slot, id] of Object.entries(this.equipment(userId))) {
        const item = this.objects.get(id);
        if (item && slotFor(this.def(item)) !== slot) this.setEquipped(userId, slot as EquipmentSlot, 0);
      }
    }
  }

  drop(userId: string, itemId: number, at: Position): boolean {
    const object = this.objects.get(itemId);
    if (object?.userId !== userId) return false;
    delete object.userId;
    object.x = at.x; object.y = at.y; object.z = at.z;
    this.clearEquippedItem(userId, itemId);
    this.attracted.delete(itemId);
    this.change();
    return true;
  }

  dropPlayerInventory(userId: string, at: Position): number {
    validateWorldObjectPosition(at);
    let count = 0;
    for (const object of this.objects.values()) {
      if (object.userId !== userId) continue;
      delete object.userId;
      object.x = at.x; object.y = at.y; object.z = at.z;
      this.attracted.delete(object.id);
      count++;
    }
    const held = this.held.delete(userId);
    const equipped = this.equipped.delete(userId);
    if (count || held || equipped) this.change();
    return count;
  }

  dropNpcInventory(home: number, stock: readonly NpcStock[], at: Position): number {
    validateWorldObjectPosition(at);
    if (!Number.isSafeInteger(home) || home <= 0 || !Array.isArray(stock) ||
        this.nextId + stock.length - 1 > 0xffffffff || stock.some(item =>
          !Number.isInteger(item.object) || item.object < 0 || item.object >= this.names.length ||
          (item.label !== undefined && !validObjectLabel(item.label)) ||
          (item.questRef !== undefined && (typeof item.questRef !== 'string' || !item.questRef.length || item.questRef.length > 1024)))) {
      throw new Error('Invalid NPC inventory');
    }
    let count = 0;
    for (const object of this.objects.values()) {
      if (object.npcHome !== home) continue;
      delete object.npcHome; delete object.npcSlot;
      object.x = at.x; object.y = at.y; object.z = at.z;
      this.attracted.delete(object.id);
      count++;
    }
    for (const item of stock) {
      this.objects.set(this.nextId, { id: this.nextId, name: this.names[item.object],
        ...(item.label === undefined ? {} : { label: item.label }),
        ...(item.questRef === undefined ? {} : { questRef: item.questRef }), x: at.x, y: at.y, z: at.z });
      this.nextId++;
      count++;
    }
    if (count) this.change();
    return count;
  }

  // The tool type of an inventory item, if the user carries it and it is a tool.
  toolOf(userId: string, itemId: number): string | undefined {
    const object = this.objects.get(itemId);
    return object?.userId === userId && object.block === undefined ? this.types[this.names.indexOf(object.name)] : undefined;
  }

  // Objects resting on a mined block fall until something solid is below them.
  settleAbove(at: Position, land: (x: number, y: number, z: number) => number): void {
    for (const object of this.objects.values()) {
      if (object.x !== at.x || object.z !== at.z || object.y === undefined || object.y <= at.y) continue;
      const y = land(object.x, object.y, object.z);
      if (y !== object.y) { object.y = y; this.change(); }
    }
  }

  // Spends one carried item (such as a door being placed); returns whether the item was carried.
  consume(userId: string, itemId: number): boolean {
    const object = this.objects.get(itemId);
    if (object?.userId !== userId || object.block !== undefined) return false;
    this.objects.delete(itemId);
    this.clearEquippedItem(userId, itemId);
    this.change();
    return true;
  }

  // A quest item: an object of the given definition index, optionally with its own name, lying in a cell or carried by a user.
  createItem(def: number, where: { at: Position } | { userId: string }, label?: string, questRef?: string): boolean {
    if (!Number.isInteger(def) || def < 0 || def >= this.names.length || (label !== undefined && !validObjectLabel(label)) ||
        (questRef !== undefined && (!questRef.length || questRef.length > 1024))) return false;
    const base = { id: this.nextId, name: this.names[def], ...(label === undefined ? {} : { label }), ...(questRef === undefined ? {} : { questRef }) };
    this.objects.set(this.nextId, 'at' in where ? { ...base, x: where.at.x, y: where.at.y, z: where.at.z } : { ...base, userId: where.userId });
    this.nextId++;
    this.change();
    return true;
  }

  hasQuestItem(userId: string, questRef: string): boolean {
    return [...this.objects.values()].some(item => item.userId === userId && item.questRef === questRef);
  }

  createBlock(block: number, userId: string): boolean {
    if (!Number.isInteger(block) || block < 0 || block >= BLOCK_DEF ||
        this.inventory(userId).length >= MAX_INVENTORY || this.nextId > 0xffffffff) return false;
    this.objects.set(this.nextId, { id: this.nextId, name: '', block, userId });
    this.nextId++;
    this.change();
    return true;
  }

  hasQuestRef(questRef: string): boolean {
    return [...this.objects.values()].some(item => item.questRef === questRef);
  }

  questItemPosition(questRef: string): Position | undefined {
    const matches = [...this.objects.values()].filter(item => item.questRef === questRef);
    const item = matches.length === 1 ? matches[0] : undefined;
    return item?.x === undefined || item.y === undefined || item.z === undefined ? undefined :
      { x: item.x, y: item.y, z: item.z };
  }

  questItemLocation(questRef: string): { x: number; z: number } | { userId: string } | { npcHome: number } | undefined {
    const item = [...this.objects.values()].find(object => object.questRef === questRef);
    if (!item) return undefined;
    if (item.userId !== undefined) return { userId: item.userId };
    if (item.npcHome !== undefined) return { npcHome: item.npcHome };
    if (item.chest !== undefined) {
      const [x, , z] = item.chest.split(',').map(Number);
      return { x: x + 0.5, z: z + 0.5 };
    }
    if (item.x !== undefined && item.z !== undefined) return { x: item.x + 0.5, z: item.z + 0.5 };
    return undefined;
  }

  npcInventory(home: number): { id: number; def: number; label?: string; questRef?: string }[] {
    return [...this.objects.values()].flatMap(item => item.npcHome === home && item.npcSlot !== undefined ?
      [{ id: item.npcSlot, def: this.def(item), ...(item.label ? { label: item.label } : {}), ...(item.questRef ? { questRef: item.questRef } : {}) }] : []);
  }

  giveNpc(userId: string, itemId: number, home: number, existingSlots: number[]): { questRef?: string } | undefined {
    const item = this.objects.get(itemId);
    if (!item || item.userId !== userId) return undefined;
    const used = new Set([...existingSlots, ...this.npcInventory(home).map(entry => entry.id)]);
    if (used.size >= 64) return undefined;
    let slot = 1;
    while (used.has(slot)) slot++;
    delete item.userId;
    item.npcHome = home;
    item.npcSlot = slot;
    this.clearEquippedItem(userId, itemId);
    this.change();
    return { ...(item.questRef ? { questRef: item.questRef } : {}) };
  }

  takeNpc(userId: string, home: number, slot: number): boolean {
    const item = [...this.objects.values()].find(object => object.npcHome === home && object.npcSlot === slot);
    if (!item) return false;
    delete item.npcHome; delete item.npcSlot;
    item.userId = userId;
    this.change();
    return true;
  }

  restoreQuestItem(questRef: string, def: number, label?: string): boolean {
    const matches = [...this.objects.values()].filter(item => item.block === undefined && item.name === this.names[def] &&
      item.label === label && (item.questRef === undefined || item.questRef === questRef));
    if (matches.length !== 1 || matches[0].questRef !== undefined) return false;
    matches[0].questRef = questRef;
    this.change();
    return true;
  }

  // Items stored in the chest at the position, in the order they were put there.
  chestItems(at: Position): ChestItem[] {
    const key = positionKey(at);
    return [...this.objects.values()].flatMap(item => item.chest === key ?
      [{ id: item.id, def: this.def(item), ...(item.label ? { label: item.label } : {}) }] : []);
  }

  putInChest(userId: string, itemId: number, at: Position): boolean {
    const item = this.objects.get(itemId);
    if (item?.userId !== userId || this.chestItems(at).length >= MAX_CHEST_ITEMS) return false;
    delete item.userId;
    item.chest = positionKey(at);
    this.clearEquippedItem(userId, itemId);
    this.change();
    return true;
  }

  takeFromChest(userId: string, itemId: number, at: Position): boolean {
    const item = this.objects.get(itemId);
    if (item?.chest !== positionKey(at) || this.inventory(userId).length >= MAX_INVENTORY) return false;
    delete item.chest;
    item.userId = userId;
    this.change();
    return true;
  }

  // A chest that is broken spills what it held into the world.
  spillChest(at: Position, onto: Position): number {
    validateWorldObjectPosition(onto);
    const key = positionKey(at);
    let count = 0;
    for (const item of this.objects.values()) {
      if (item.chest !== key) continue;
      delete item.chest;
      item.x = onto.x; item.y = onto.y; item.z = onto.z;
      count++;
    }
    if (count) this.change();
    return count;
  }

  // Custom names of the given objects (those that have one).
  labels(ids: Iterable<number>): ObjectLabel[] {
    const result: ObjectLabel[] = [];
    for (const id of ids) {
      const label = this.objects.get(id)?.label;
      if (label !== undefined) result.push({ id, text: label });
    }
    return result;
  }

  // A broken door becomes an ordinary world object floating in the cell it came from.
  addItem(type: string, at: Position): boolean {
    const index = this.types.indexOf(type);
    if (index < 0) return false;
    this.objects.set(this.nextId, { id: this.nextId, name: this.names[index], x: at.x, y: at.y, z: at.z });
    this.nextId++;
    this.change();
    return true;
  }

  // A mined block becomes an ordinary world object floating in the cell it came from.
  addBlock(block: number, at: Position): void {
    this.objects.set(this.nextId, { id: this.nextId, name: '', block, x: at.x, y: at.y, z: at.z });
    this.nextId++;
    this.change();
  }

  near(center: Position, radius: number): WorldObject[] {
    const result: WorldObject[] = [];
    for (const object of this.objects.values()) {
      if (object.x === undefined || object.y === undefined || object.z === undefined) continue;
      if (Math.abs(Math.floor(object.x / REGION_SIZE) - center.x) > radius ||
        Math.abs(Math.floor(object.y / REGION_SIZE) - center.y) > radius ||
        Math.abs(Math.floor(object.z / REGION_SIZE) - center.z) > radius) continue;
      result.push({ id: object.id, def: this.def(object), x: object.x, y: object.y, z: object.z });
      if (result.length >= MAX_WORLD_OBJECTS) break;
    }
    return result;
  }

  inventory(userId: string): InventoryItem[] {
    const items: InventoryItem[] = [];
    for (const object of this.objects.values()) {
      if (object.userId === userId) items.push({ id: object.id, def: this.def(object) });
      if (items.length >= MAX_INVENTORY) break;
    }
    return items;
  }

  // Entering the block that holds an object moves it into the player's inventory.
  // Moves are reported a few times per second, so the path since the last report is swept too.
  pickup(userId: string, state: PlayerState, previous?: PlayerState): boolean {
    const cells = new Set<string>();
    const distance = previous ? Math.hypot(state.x - previous.x, state.y - previous.y, state.z - previous.z) : 0;
    const steps = distance > 0 && distance < 64 ? Math.ceil(distance / 0.25) : 0;
    for (let i = 0; i <= steps; i++) {
      const t = steps ? i / steps : 1;
      const p = previous ? {
        x: previous.x + (state.x - previous.x) * t, y: previous.y + (state.y - previous.y) * t,
        z: previous.z + (state.z - previous.z) * t
      } : state;
      cells.add(`${Math.floor(p.x)},${Math.floor(p.y + 1e-6)},${Math.floor(p.z)}`);
    }
    let carried = this.inventory(userId).length;
    let picked = false;
    for (const object of this.objects.values()) {
      if (carried >= MAX_INVENTORY) break;
      if (object.userId !== undefined || !cells.has(`${object.x},${object.y},${object.z}`)) continue;
      delete object.x; delete object.y; delete object.z;
      object.userId = userId;
      carried++;
      picked = true;
    }
    if (picked) this.change();
    return picked;
  }

  // Objects within ATTRACT_RANGE of the player drift toward them and are collected once they have had time to arrive.
  // Call regularly with the current time so that standing still still collects nearby objects.
  attract(userId: string, state: PlayerState, now: number): boolean {
    const eye = { x: state.x, y: state.y + 0.9, z: state.z };
    let carried = this.inventory(userId).length;
    let picked = false;
    for (const object of this.objects.values()) {
      if (object.userId !== undefined || object.x === undefined || object.y === undefined || object.z === undefined) continue;
      const distance = Math.hypot(object.x + 0.5 - eye.x, object.y + 0.5 - eye.y, object.z + 0.5 - eye.z);
      if (distance > ATTRACT_RANGE) { this.attracted.delete(object.id); continue; }
      let entry = this.attracted.get(object.id);
      if (!entry) { entry = { since: now, delay: distance / ATTRACT_SPEED * 1000 }; this.attracted.set(object.id, entry); }
      if (now - entry.since < entry.delay || carried >= MAX_INVENTORY) continue;
      this.attracted.delete(object.id);
      delete object.x; delete object.y; delete object.z;
      object.userId = userId;
      carried++;
      picked = true;
    }
    if (picked) this.change();
    return picked;
  }

  save(): Promise<void> {
    if (!this.dirty) return this.writing;
    this.dirty = false;
    const snapshot = JSON.stringify({ nextId: this.nextId, placed: [...this.placed], held: Object.fromEntries(this.held),
      equipped: Object.fromEntries(this.equipped), initializedPlayers: [...this.initializedPlayers], objects: [...this.objects.values()] });
    if (this.journal) {
      this.writing = this.journal.write({ file: FILE, data: Buffer.from(snapshot) }).catch(error => { this.dirty = true; throw error; });
      return this.writing;
    }
    this.writing = this.writing.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filename), { recursive: true });
      const temporary = `${this.filename}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.filename);
    });
    return this.writing;
  }
}
