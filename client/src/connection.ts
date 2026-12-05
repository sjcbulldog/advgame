import { EventEmitter } from 'node:events';
import { encodeEquip, decodeEquipment, decodeMobDefeated, type EquipmentSlot, type ObjectTexture } from '@adv/protocol';
import { createConnection, type Socket } from 'node:net';
import { Decoder, Opcode, REGION_SIZE, MAX_COORD, frame, encodeLogin, encodePosition, encodePlayerState, decodePlayerState, decodeWelcome,
  decodeRegion, decodeTextures, decodeEntities, decodeActors, decodeNpcs, decodeSigns, decodeObjectLabels, decodeNpcSay, decodeNpcInventory, encodeNpcPurchase, encodeNpcGive, decodeChestContents, encodeChestMove, decodeQuests, encodeSelectQuest, encodePlaceSign, encodeHitSign, decodeObjectDefs, decodeWorldObjects, decodeInventory, decodeBlockChange, encodeHit, encodePlace, decodeHold, encodeHold, decodeTime, decodeStats, positionKey, type Position, type Region,
  decodeCombatResult, decodeCombatEvent, decodeCombatHealth, encodeCombatTarget, decodeGoldDrops, decodeProgression, type CombatTarget, type PlayerState, type BlockTexture, type EntityTexture, type WorldObject, type InventoryItem } from '@adv/protocol';

export const VIEW_RADIUS = 2;
const MAX_IN_FLIGHT = 8;
const REQUEST_TIMEOUT = 15000;

export function surroundingRegions(position: Position): Position[] {
  const center = {
    x: Math.floor(position.x / REGION_SIZE),
    y: Math.floor(position.y / REGION_SIZE),
    z: Math.floor(position.z / REGION_SIZE)
  };
  const regions: Position[] = [];
  for (let z = -VIEW_RADIUS; z <= VIEW_RADIUS; z++) {
    for (let y = -VIEW_RADIUS; y <= VIEW_RADIUS; y++) {
      for (let x = -VIEW_RADIUS; x <= VIEW_RADIUS; x++) {
        regions.push({ x: center.x + x, y: center.y + y, z: center.z + z });
      }
    }
  }
  regions.sort((a, b) => distance(a, center) - distance(b, center));
  return regions;
}

function distance(a: Position, b: Position): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
}

export class WorldConnection extends EventEmitter {
  private socket?: Socket;
  private readonly cache = new Map<string, Region>();
  private wanted = new Map<string, Position>();
  private readonly pending = new Map<number, { key: string; timer: NodeJS.Timeout }>();
  private nextId = 5;
  private ready = false;
  private lastCenter = '';
  private actorCenter?: Position;
  private actorTimer?: NodeJS.Timeout;
  private actorRequest?: NodeJS.Timeout;

  constructor(private readonly port = 3847) { super(); }

  get connected(): boolean { return this.ready; }

  async login(login: string, password: string): Promise<{
    displayName: string; position?: PlayerState; textures: BlockTexture[]; entities: EntityTexture[]; objects: ObjectTexture[]
  }> {
    const body = encodeLogin(login, password);
    if (this.socket) throw new Error('Already connected or connecting');
    const socket = createConnection({ host: '127.0.0.1', port: this.port });
    this.socket = socket;
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    const decoder = new Decoder();
    return new Promise((resolve, reject) => {
      let authenticated = false;
      let welcomed = false;
      let textures: BlockTexture[] | undefined;
      let displayName = '';
      let position: PlayerState | undefined;
      let failure: string | undefined;
      let objectDefs: ObjectTexture[] = [];
      let earlyObjects: WorldObject[] | undefined;
      let earlyInventory: InventoryItem[] | undefined;
      let earlyHeld: number | undefined;
      let earlyEquipment: ReturnType<typeof decodeEquipment> | undefined;
      let earlyTime: number | undefined;
      let earlyStats: ReturnType<typeof decodeStats> | undefined;
      let earlyGold: ReturnType<typeof decodeGoldDrops> | undefined;
      let earlyProgression: ReturnType<typeof decodeProgression> | undefined;
      const earlyQuests: ReturnType<typeof decodeQuests>[] = [];
      const timer = setTimeout(() => socket.destroy(new Error('Login timed out')), 10000);
      socket.on('connect', () => {
        socket.write(frame(Opcode.Login, 1, body), () => body.fill(0));
      });
      socket.on('data', data => {
        try {
          for (const message of decoder.push(data)) {
            if (message.opcode === Opcode.Players) {
              if (authenticated) this.emit('players', decodeActors(message.body));
              continue;
            }
            if (message.opcode === Opcode.Bears) {
              if (authenticated) this.emit('bears', decodeActors(message.body));
              continue;
            }
            if (message.opcode === Opcode.Snakes) {
              if (authenticated) this.emit('snakes', decodeActors(message.body));
              continue;
            }
            if (message.opcode === Opcode.Scorpions) {
              if (authenticated) this.emit('scorpions', decodeActors(message.body));
              continue;
            }
            if (message.opcode === Opcode.Npcs) {
              if (authenticated) this.emit('npcs', decodeNpcs(message.body));
              continue;
            }
            if (message.opcode === Opcode.Signs) {
              if (authenticated) this.emit('signs', decodeSigns(message.body));
              continue;
            }
            if (message.opcode === Opcode.ObjectLabels) {
              if (authenticated) this.emit('objectlabels', decodeObjectLabels(message.body));
              continue;
            }
            if (message.opcode === Opcode.NpcSay) {
              if (authenticated) this.emit('npcsay', decodeNpcSay(message.body));
              continue;
            }
            if (message.opcode === Opcode.EndTalk) {
              const npc = decodeHold(message.body);
              if (!authenticated || npc === 0) throw new Error('Invalid conversation close');
              this.emit('end-talk', npc);
              continue;
            }
            if (message.opcode === Opcode.NpcInventory) {
              if (authenticated) this.emit('npcinventory', decodeNpcInventory(message.body));
              continue;
            }
            if (message.opcode === Opcode.ChestContents) {
              if (authenticated) this.emit('chestcontents', decodeChestContents(message.body));
              continue;
            }
            if (message.opcode === Opcode.Quests) {
              const quests = decodeQuests(message.body);
              if (authenticated) this.emit('quests', quests);
              else { if (earlyQuests.length >= 256) throw new Error('Too many quest updates'); earlyQuests.push(quests); }
              continue;
            }
            if (message.opcode === Opcode.ObjectDefs) {
              if (!authenticated) objectDefs = decodeObjectDefs(message.body);
              continue;
            }
            if (message.opcode === Opcode.WorldObjects) {
              const objects = decodeWorldObjects(message.body);
              if (authenticated) this.emit('worldobjects', objects); else earlyObjects = objects;
              continue;
            }
            if (message.opcode === Opcode.Hold) {
              const item = decodeHold(message.body);
              if (authenticated) this.emit('held', item); else earlyHeld = item;
              continue;
            }
            if (message.opcode === Opcode.Equipment) {
              const equipment = decodeEquipment(message.body);
              if (authenticated) this.emit('equipment', equipment); else earlyEquipment = equipment;
              continue;
            }
            if (message.opcode === Opcode.Time) {
              const seconds = decodeTime(message.body);
              if (authenticated) this.emit('time', seconds); else earlyTime = seconds;
              continue;
            }
            if (message.opcode === Opcode.Stats) {
              const stats = decodeStats(message.body);
              if (authenticated) this.emit('stats', stats); else earlyStats = stats;
              continue;
            }
            if (message.opcode === Opcode.GoldDrops) {
              const gold = decodeGoldDrops(message.body);
              if (authenticated) this.emit('gold', gold); else earlyGold = gold;
              continue;
            }
            if (message.opcode === Opcode.Progression) {
              const progression = decodeProgression(message.body);
              if (authenticated) this.emit('progression', progression); else earlyProgression = progression;
              continue;
            }
            if (message.opcode === Opcode.CombatResult) {
              if (!authenticated) throw new Error('Unexpected combat result');
              this.emit('combat-result', decodeCombatResult(message.body));
              continue;
            }
            if (message.opcode === Opcode.MobDefeated) {
              const defeat = decodeMobDefeated(message.body);
              if (authenticated) this.emit('mob-defeated', defeat);
              continue;
            }
            if (message.opcode === Opcode.CombatEvent) {
              const event = decodeCombatEvent(message.body);
              if (authenticated) this.emit('combat-event', event);
              continue;
            }
            if (message.opcode === Opcode.CombatHealth) {
              const health = decodeCombatHealth(message.body);
              if (authenticated) this.emit('combat-health', health);
              continue;
            }
            if (message.opcode === Opcode.Respawned) {
              if (!authenticated) throw new Error('Unexpected respawn');
              const next = decodePlayerState(message.body);
              if (next.walking) throw new Error('Invalid respawn');
              this.emit('respawned', next);
              continue;
            }
            if (message.opcode === Opcode.RespawnFailed) {
              if (!authenticated || message.body.length > 256) throw new Error('Invalid respawn error');
              this.emit('respawn-failed', message.body.toString('utf8'));
              continue;
            }
            if (message.opcode === Opcode.BlockChange) {
              if (authenticated) this.applyBlockChange(decodeBlockChange(message.body));
              continue;
            }
            if (message.opcode === Opcode.Inventory) {
              const items = decodeInventory(message.body);
              if (authenticated) this.emit('inventory', items); else earlyInventory = items;
              continue;
            }
            if (!authenticated) {
              if (!welcomed) {
                if (message.id !== 1) throw new Error('Invalid login response');
                if (message.opcode === Opcode.Error) throw new Error(message.body.toString('utf8'));
                if (message.opcode !== Opcode.Welcome || message.body.length > 256 + 30) throw new Error('Invalid login response');
                ({ displayName, state: position } = decodeWelcome(message.body));
                welcomed = true;
                socket.write(frame(Opcode.GetTextures, 2));
              } else {
                if (!textures) {
                  if (message.id !== 2) throw new Error('Invalid texture response');
                  if (message.opcode === Opcode.Error) throw new Error(message.body.toString('utf8'));
                  if (message.opcode !== Opcode.Textures) throw new Error('Invalid texture response');
                  textures = decodeTextures(message.body);
                  socket.write(frame(Opcode.GetEntities, 3));
                } else {
                  if (message.id !== 3) throw new Error('Invalid entity response');
                  if (message.opcode === Opcode.Error) throw new Error(message.body.toString('utf8'));
                  if (message.opcode !== Opcode.Entities) throw new Error('Invalid entity response');
                  const entities = decodeEntities(message.body);
                  authenticated = true;
                  this.ready = true;
                  this.actorTimer = setInterval(() => this.requestActors(), 500);
                  clearTimeout(timer);
                  resolve({ displayName, position, textures, entities, objects: objectDefs });
                  if (earlyObjects) this.emit('worldobjects', earlyObjects);
                  if (earlyInventory) this.emit('inventory', earlyInventory);
                  if (earlyHeld !== undefined) this.emit('held', earlyHeld);
                  if (earlyEquipment) this.emit('equipment', earlyEquipment);
                  if (earlyTime !== undefined) this.emit('time', earlyTime);
                  if (earlyStats) this.emit('stats', earlyStats);
                  if (earlyGold) this.emit('gold', earlyGold);
                  if (earlyProgression) this.emit('progression', earlyProgression);
                  for (const quests of earlyQuests) this.emit('quests', quests);
                }
              }
            } else {
              if (message.id === 4) {
                if (!this.actorRequest || message.opcode !== Opcode.Actors) throw new Error('Invalid actor response');
                clearTimeout(this.actorRequest);
                this.actorRequest = undefined;
                this.emit('actors', decodeActors(message.body));
                continue;
              }
              const request = this.pending.get(message.id);
              if (!request) throw new Error('Unexpected region response');
              clearTimeout(request.timer);
              this.pending.delete(message.id);
              if (message.opcode === Opcode.Error) throw new Error(message.body.toString('utf8'));
              if (message.opcode !== Opcode.Region) throw new Error('Invalid region response');
              const region = decodeRegion(message.body);
              if (positionKey(region) !== request.key) throw new Error('Mismatched region response');
              if (this.wanted.has(request.key)) {
                this.cache.set(request.key, region);
                this.emit('region', region);
              }
              this.pump();
            }
          }
        } catch (error) {
          socket.destroy(error as Error);
        }
      });
      socket.on('error', error => {
        failure = error.message;
        if (!authenticated) reject(new Error('Connection/login failed: ' + error.message));
      });
      socket.on('close', () => {
        clearTimeout(timer);
        clearInterval(this.actorTimer);
        clearTimeout(this.actorRequest);
        this.actorTimer = this.actorRequest = undefined;
        this.actorCenter = undefined;
        body.fill(0);
        for (const request of this.pending.values()) clearTimeout(request.timer);
        this.pending.clear();
        this.cache.clear();
        this.wanted.clear();
        this.lastCenter = '';
        this.ready = false;
        this.socket = undefined;
        if (!authenticated) reject(new Error('Connection closed before login'));
        this.emit('status', 'Disconnected');
        if (failure) this.emit('status', failure);
      });
    });
  }

  move(position: Position & { heading?: number; walking?: boolean; report?: boolean }): void {
    const limit = (MAX_COORD - VIEW_RADIUS) * REGION_SIZE;
    if (!position || ![position.x, position.y, position.z].every(v => Number.isFinite(v) && Math.abs(v) <= limit)) {
      throw new Error('Invalid world position');
    }
    if (!this.ready) throw new Error('Not connected');
    if (position.report && this.socket) {
      const heading = Number(position.heading ?? 0);
      if (!Number.isFinite(heading)) throw new Error('Invalid heading');
      const state = {
        x: position.x, y: position.y, z: position.z,
        heading: Math.atan2(Math.sin(heading), Math.cos(heading)), walking: position.walking === true
      };
      this.socket.write(frame(Opcode.Move, 4, encodePlayerState(state)));
    }
    this.actorCenter = {
      x: Math.floor(position.x / REGION_SIZE),
      y: Math.floor(position.y / REGION_SIZE),
      z: Math.floor(position.z / REGION_SIZE)
    };
    const center = positionKey(this.actorCenter);
    if (center === this.lastCenter) return;
    this.lastCenter = center;
    this.wanted = new Map(surroundingRegions(position).map(p => [positionKey(p), p]));
    for (const key of this.cache.keys()) if (!this.wanted.has(key)) this.cache.delete(key);
    this.pump();
  }

  hold(item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.Hold, 4, encodeHold(item)));
  }

  equip(slot: EquipmentSlot, item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.Equip, 4, encodeEquip(slot, item)));
  }

  drop(item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    if (item === 0) throw new Error('Invalid item');
    this.socket.write(frame(Opcode.Drop, 4, encodeHold(item)));
  }

  respawn(): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.Respawn, 4));
  }

  attack(target: CombatTarget): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.Attack, 4, encodeCombatTarget(target)));
  }

  respawnReady(): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.RespawnReady, 4));
  }

  hit(position: Position, item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.Hit, 4, encodeHit({ x: position.x, y: position.y, z: position.z, item })));
  }

  place(position: Position, item: number, target: Position): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.Place, 4, encodePlace({ x: position.x, y: position.y, z: position.z, item, target })));
  }

  use(position: Position): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.Use, 4, encodePosition(position)));
  }

  placeSign(item: number, sign: { x: number; y: number; z: number; face: number; width: number; height: number; text: string }): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.PlaceSign, 4, encodePlaceSign({ x: sign.x, y: sign.y, z: sign.z, face: sign.face, width: sign.width, height: sign.height, text: sign.text, item })));
  }

  talkNpc(npc: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.TalkNpc, 4, encodeHold(npc)));
  }

  endTalk(npc: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.EndTalk, 4, encodeHold(npc)));
  }

  takeNpcItem(npc: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.TakeNpcItem, 4, encodeHold(npc)));
  }

  buyNpcItem(npc: number, item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.BuyNpcItem, 4, encodeNpcPurchase(npc, item)));
  }

  giveNpcItem(npc: number, item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.GiveNpcItem, 4, encodeNpcGive(npc, item)));
  }

  chestPut(chest: Position, item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.ChestPut, 4, encodeChestMove({ ...chest, item })));
  }

  chestTake(chest: Position, item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.ChestTake, 4, encodeChestMove({ ...chest, item })));
  }

  selectQuest(id: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.SelectQuest, 4, encodeSelectQuest(id)));
  }

  hitSign(id: number, item: number): void {
    if (!this.ready || !this.socket) throw new Error('Not connected');
    this.socket.write(frame(Opcode.HitSign, 4, encodeHitSign({ id, item })));
  }

  // Mined blocks update the cached region, which is then sent to the view like any loaded region.
  private applyBlockChange(change: Position & { type: number }): void {
    const key = positionKey({ x: Math.floor(change.x / REGION_SIZE), y: Math.floor(change.y / REGION_SIZE), z: Math.floor(change.z / REGION_SIZE) });
    const region = this.cache.get(key);
    if (!region) return;
    const mod = (v: number) => ((v % REGION_SIZE) + REGION_SIZE) % REGION_SIZE;
    region.blocks[mod(change.x) + REGION_SIZE * (mod(change.y) + REGION_SIZE * mod(change.z))] = change.type;
    this.emit('region', region);
  }

  private pump(): void {
    if (!this.ready || !this.socket) return;
    const inFlight = new Set([...this.pending.values()].map(request => request.key));
    for (const [key, p] of this.wanted) {
      if (this.pending.size >= MAX_IN_FLIGHT) break;
      if (this.cache.has(key) || inFlight.has(key)) continue;
      const id = this.nextId++;
      if (this.nextId > 0xffffffff) this.nextId = 5;
      const timer = setTimeout(() => this.socket?.destroy(new Error('Region request timed out')), REQUEST_TIMEOUT);
      this.pending.set(id, { key, timer });
      this.socket.write(frame(Opcode.GetRegion, id, encodePosition(p)));
    }
  }

  private requestActors(): void {
    if (!this.ready || !this.socket || !this.actorCenter || this.actorRequest) return;
    this.actorRequest = setTimeout(() => this.socket?.destroy(new Error('Actor request timed out')), REQUEST_TIMEOUT);
    this.socket.write(frame(Opcode.GetActors, 4, encodePosition(this.actorCenter)));
  }

  disconnect(): void { this.socket?.destroy(); }
}
