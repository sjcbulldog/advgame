import { createServer, type Socket, type Server } from 'node:net';
import { TORCH_BASE, TORCH_TYPES, isTorch, torchNormal, isBed, bedType, bedPartner, isChest, chestType, blockTools, matchesTool, encodeChestContents, decodeChestMove, positionKey, decodeEquip, encodeEquipment, encodeMobDefeated, type EquipmentSlot } from '@adv/protocol';
import { Decoder, Opcode, frame, decodeLogin, decodePosition, decodePlayerState, encodePlayerState, encodeRegion, encodeTextures,
  encodeEntities, encodeActors, encodeNpcs, encodeSigns, decodePlaceSign, decodeHitSign, MAX_SIGNS_SENT, signCells, encodeWelcome, encodeWorldObjects, encodeInventory, encodeObjectDefs, decodeHit, decodePlace, encodeBlockChange, decodeHold, encodeHold, encodeTime, encodeStats, encodeObjectLabels, encodeNpcSay, encodeNpcInventory, decodeNpcPurchase, decodeNpcGive, encodeQuests, decodeSelectQuest, MAX_INVENTORY, BLOCK_DEF,
  HITS_TO_BREAK, EMPTY, isDoor, doorType, doorParts, abilityModifier, CombatTargetKind, decodeCombatTarget, encodeCombatResult, encodeCombatEvent, encodeCombatHealth, encodeGoldDrops, encodeProgression, type CombatHealth, type CombatTarget, type CombatResult, type Position, type PlayerState, type Actor, type BlockTexture,
  type EntityTexture } from '@adv/protocol';
import type { User } from './database.js';
import { GRASS, SAND, SNOW, WATER, terrainHeight, type NpcHome, type WorldStore } from './world.js';
import { npcCombatKey, type Npcs } from './npcs.js';
import type { PlayerStatsStore } from './stats.js';
import type { QuestProgress } from './quest-progress.js';
import type { ObjectStore } from './objects.js';
import { dropPosition } from './drop.js';
import { forestBears, forestBearCandidates, grassSnakes, grassSnakeCandidates, desertScorpions, desertScorpionCandidates } from './bears.js';
import type { BearSpawnStore } from './bear-spawns.js';
import type { GoldStore } from './gold.js';
import { BearCombat, bearCanStand, moveBear, planBear } from './bear-combat.js';
import { findRespawn } from './respawn.js';
import { spawnPoint } from './buildings.js';
import type { CombatJournal } from './combat-journal.js';
import { clearCombatSight } from './combat-geometry.js';
import { CombatRecovery, FISTS, resolveAttack, splitXp } from './combat.js';
import type { CombatObjectTexture } from './resources.js';
import type { CombatEntity } from './combat.js';
import type { EntityCombatStore } from './combat-state.js';
import { dropNpcItems, restoreNpcStock } from './combat-inventory.js';
import { dropMobItem, rollNpcGold } from './combat-loot.js';

const REACH = 7;
const PLAYER_RADIUS = 0.35, PLAYER_HEIGHT = 1.8;
const HIT_MEMORY_MS = 5000;

interface Options {
  world: WorldStore;
  authenticate(login: string, password: string): Promise<User | null>;
  positions?: {
    load(userId: string): Promise<PlayerState | null>;
    save(userId: string, state: PlayerState): Promise<void>;
    get?(userId: string): PlayerState | undefined;
  };
  objects?: ObjectStore;
  npcs?: Npcs;
  stats?: PlayerStatsStore;
  questProgress?: QuestProgress;
  clock?: { now(): number };
  random?: () => number;
  lootRandom?: () => number;
  journal?: CombatJournal;
  combat?: EntityCombatStore;
  bearSpawns?: BearSpawnStore;
  snakeSpawns?: BearSpawnStore;
  scorpionSpawns?: BearSpawnStore;
  gold?: GoldStore;
  // Column new and respawning players are placed near; defaults to the world-generation spawn point.
  spawn?: { x: number; z: number };
  saveWorld?: () => Promise<void>;
  port?: number;
  textures: { blocks: BlockTexture[]; entities: (EntityTexture & { combat?: CombatEntity })[]; objects?: CombatObjectTexture[] };
}

interface Player { userId: string; login: string; state?: PlayerState; unsaved: boolean; moveOrder: number }

export async function startServer(options: Options): Promise<{
  server: Server;
  port: number;
  syncTime(): void;
  damage(login: string, amount: number): Promise<number | undefined>;
  addInventory(userId: string, kind: 'block' | 'object', id: number, quantity?: number): Promise<void>;
  addGold(userId: string, amount: number): Promise<number>;
  close(): Promise<void>;
}> {
  const sockets = new Set<Socket>();
  const authentications = new Set<Promise<void>>();
  const saves = new Set<Promise<void>>();
  const players = new Map<Socket, Player>();
  const ready = new Map<Socket, (actors: Actor[]) => void>();
  const npcSenders = new Map<Socket, () => void>();
  const objectSenders = new Map<Socket, () => void>();
  const timeSenders = new Map<Socket, () => void>();
  const signSenders = new Map<Socket, () => void>();
  const statsSenders = new Map<Socket, () => void>();
  const goldSenders = new Map<Socket, () => void>();
  const shopSenders = new Map<Socket, (npc: number) => void>();
  // Re-sends a chest's contents to a client that has that chest (by position key) open.
  const chestSenders = new Map<Socket, (key: string) => void>();
  const questSenders = new Map<Socket, () => void>();
  const talkEnders = new Map<Socket, () => void>();
  const npcTalkEnders = new Map<Socket, (npcId: number) => void>();
  const respawnSenders = new Map<Socket, (state: PlayerState) => void>();
  const awaitingRespawnReady = new Set<Socket>();
  const transitions = new Set<Promise<void>>();
  let transitioning = false;
  let failed = false;
  let closing = false;
  // A dead player (health zero) can no longer act: the game is over for them.
  const ACTIONS = new Set([Opcode.Move, Opcode.Hit, Opcode.Place, Opcode.PlaceSign, Opcode.HitSign, Opcode.Use, Opcode.Drop, Opcode.Hold, Opcode.Equip, Opcode.TalkNpc, Opcode.TakeNpcItem, Opcode.BuyNpcItem, Opcode.GiveNpcItem, Opcode.Attack, Opcode.ChestPut, Opcode.ChestTake]);
  const nonSolid = new Set(options.textures.blocks.filter(block => block.solid === false).map(block => block.id));
  const objectDefs = (options.textures.objects ?? []).map((object, index) => ({ ...object, id: object.id ?? index }));
  const objectsById = new Map(objectDefs.map(object => [object.id, object]));
  const slotFor = (def: number): EquipmentSlot => (def & BLOCK_DEF
    ? options.textures.blocks.find(block => block.id === (def & ~BLOCK_DEF))?.equip
    : objectsById.get(def)?.equip) ?? 'hands';
  options.objects?.validateEquipment(slotFor);
  const objectDefBody = objectDefs.length ? encodeObjectDefs(objectDefs) : undefined;
  const hits = new Map<string, { count: number; last: number }>();
  const attackTimes = new Map<string, number>();
  const recovery = new CombatRecovery();
  if ((options.bearSpawns || options.snakeSpawns || options.scorpionSpawns) && !options.journal) throw new Error('Ground mob spawns require coordinated persistence');
  if (options.gold && (!options.journal || !options.stats)) throw new Error('Gold requires coordinated persistence and player stats');
  // Keep the existing forest actor channel and spawn file compatible with older worlds.
  const forestEntity = options.textures.entities.find(entity => entity.name === 'goblin' && entity.type === 'small-human') ??
    options.textures.entities.find(entity => entity.name === 'bear' && entity.type === 'bear');
  const smallHuman = forestEntity?.type === 'small-human';
  const groundMobs = [
    { kind: CombatTargetKind.Bear, opcode: Opcode.Bears, entity: forestEntity, spawns: options.bearSpawns,
      compact: smallHuman, eyeHeight: smallHuman ? 0.5 : 0.9, wander: true, surface: GRASS,
      candidates: (center: Position) => forestBearCandidates(options.world, center, 2, smallHuman),
      fallback: (center: Position) => forestBears(options.world, center, 2, smallHuman) },
    { kind: CombatTargetKind.Snake, opcode: Opcode.Snakes,
      entity: options.textures.entities.find(entity => entity.name === 'snake' && entity.type === 'snake'),
      spawns: options.snakeSpawns, compact: true, eyeHeight: 0.15, wander: true, surface: GRASS,
      candidates: (center: Position) => grassSnakeCandidates(options.world, center),
      fallback: (center: Position) => grassSnakes(options.world, center) },
    { kind: CombatTargetKind.Scorpion, opcode: Opcode.Scorpions,
      entity: options.textures.entities.find(entity => entity.name === 'scorpion' && entity.type === 'scorpion'),
      spawns: options.scorpionSpawns, compact: true, eyeHeight: 0.2, wander: true, surface: SAND,
      candidates: (center: Position) => desertScorpionCandidates(options.world, center),
      fallback: (center: Position) => desertScorpions(options.world, center) }
  ].map(population => ({
    ...population, definition: population.entity?.combat, pending: new Set<string>(),
    simulation: options.combat && population.spawns && options.gold && options.stats && options.journal && population.entity?.combat?.mob
      ? new BearCombat(population.compact) : undefined,
    key: (rx: number, rz: number) => `${population.entity?.name}:${rx}:${rz}`
  }));
  const npcTargets = new Map<number, { userId: string; lastSeen: number; lastPlan: number; nextAttack: number }>();
  const npcCombat = new Map<number, { key: string; definition: CombatEntity; maxHealth: number }>();
  const npcGoldInitializations: { home: NpcHome; gold: number }[] = [];
  if (options.combat && options.npcs) {
    if (!options.objects || !options.saveWorld || !options.journal) throw new Error('NPC combat requires coordinated world and object persistence');
    const keys = new Set<string>();
    for (const npc of options.npcs.all()) {
      const definition = options.textures.entities.find(entity => entity.name === npc.home.entity)?.combat;
      if (!definition) continue;
      const key = npcCombatKey(npc.home);
      if (keys.has(key)) throw new Error('Duplicate NPC combat identity');
      keys.add(key);
      const maxHealth = Math.max(1, Math.min(65535, definition.maxHealth + 2 *
        (abilityModifier((npc.home.abilities ?? definition.abilities).constitution) - abilityModifier(definition.abilities.constitution))));
      npcCombat.set(npc.id, { key, definition, maxHealth });
      const state = options.combat.ensure(key, maxHealth);
      if (state.health === 0) options.npcs.setAlive(npc.id, false);
      if (options.gold && npc.home.gold === undefined) {
        npcGoldInitializations.push({ home: npc.home, gold: state.health ? rollNpcGold(options.lootRandom) : 0 });
      }
    }
  }
  if (npcGoldInitializations.length) {
    let saved: Promise<void> = Promise.resolve();
    await options.journal!.transaction(() => {
      for (const { home, gold } of npcGoldInitializations) home.gold = gold;
      saved = options.saveWorld!();
      void saved.catch(() => {});
    });
    await saved;
  }
  const solid = (type: number) => type !== EMPTY && !nonSolid.has(type);
  const playerTarget = (player: Player): CombatTarget | undefined => {
    const id = Number(player.userId);
    return Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff ? { kind: CombatTargetKind.Player, id } : undefined;
  };
  const broadcastCombat = (attacker: CombatTarget | undefined, result: CombatResult, at: Position, exclude?: Socket) => {
    if (!attacker) return;
    for (const [socket, player] of players) {
      if (socket === exclude || socket.destroyed || !player.state ||
          Math.hypot(player.state.x - at.x, player.state.y - at.y, player.state.z - at.z) > 48) continue;
      const id = Number(player.userId);
      const role = attacker.kind === CombatTargetKind.Player && attacker.id === id ? 1 :
        result.kind === CombatTargetKind.Player && result.id === id ? 2 : 0;
      const data = frame(Opcode.CombatEvent, 1, encodeCombatEvent({ attacker, result, role }));
      if (socket.writableLength > 1024 * 1024) socket.destroy();
      else socket.write(data);
    }
  };
  const notifyMobDefeated = (target: CombatTarget, name: string, gold: number, contributors: ReadonlyMap<string, number>) => {
    const data = frame(Opcode.MobDefeated, 1, encodeMobDefeated({ ...target, name, gold }));
    for (const [socket, player] of players) {
      if (!contributors.has(player.userId) || socket.destroyed) continue;
      if (socket.writableLength > 1024 * 1024) socket.destroy();
      else socket.write(data);
    }
  };
  const spawnColumn = options.spawn ?? spawnPoint();
  const spawn = () => findRespawn(p => options.world.getBlock(p), solid,
    (x, z) => terrainHeight(x, z, options.world.seed), spawnColumn);
  // An object released at (x, y, z) falls until something solid is below it.
  const land = (x: number, y: number, z: number) => {
    for (let i = 0; i < 256; i++) {
      if (solid(options.world.getBlock({ x, y: y - 1, z }))) break;
      y--;
    }
    return y;
  };
  let signsChanged = true;
  // Signs that lost the wall behind a corner come off as floating sign items.
  const dropFallenSigns = () => {
    for (const sign of options.world.collapseSigns(solid)) {
      options.objects?.addItem('sign', { x: sign.x, y: land(sign.x, sign.y, sign.z), z: sign.z });
      signsChanged = true;
    }
  };
  const samePosition = (a: Position, b: Position) => a.x === b.x && a.y === b.y && a.z === b.z;
  const setBlock = (p: Position, type: number) => {
    const previous = options.world.getLoadedBlock(p);
    options.world.setBlock(p, type);
    const change = frame(Opcode.BlockChange, 1, encodeBlockChange({ x: p.x, y: p.y, z: p.z, type }));
    for (const other of players.keys()) if (!other.destroyed && other.writableLength <= 1024 * 1024) other.write(change);
    // Removing half of a bed removes the other half too.
    if (previous !== undefined && isBed(previous) && !isBed(type)) {
      const partner = bedPartner(previous, p);
      const other = options.world.getLoadedBlock(partner);
      if (other !== undefined && isBed(other) && samePosition(bedPartner(other, partner), p)) setBlock(partner, EMPTY);
    }
    // A chest that goes away spills what it held into its cell and closes for anyone looking in.
    if (previous !== undefined && isChest(previous) && !isChest(type)) {
      if (options.objects?.spillChest(p, { ...p, y: land(p.x, p.y, p.z) })) objectRevision = -1;
      for (const update of chestSenders.values()) update(positionKey(p));
    }
    if (!solid(type)) {
      for (let face = 0; face < TORCH_TYPES; face++) {
        const normal = torchNormal(TORCH_BASE + face);
        const at = { x: p.x + normal.x, y: p.y, z: p.z + normal.z };
        if (options.world.getLoadedBlock(at) !== TORCH_BASE + face) continue;
        setBlock(at, EMPTY);
        options.objects?.addItem('torch', { ...at, y: land(at.x, at.y, at.z) });
      }
      // A bed that loses the floor under either half falls off as a bed item.
      const above = { x: p.x, y: p.y + 1, z: p.z };
      if (isBed(options.world.getLoadedBlock(above) ?? EMPTY)) {
        setBlock(above, EMPTY);
        options.objects?.addItem('bed', { ...above, y: land(above.x, above.y, above.z) });
      }
    }
  };
  let playersChanged = false;
  let moveOrder = 0;
  let objectRevision = -1;
  let authenticating = 0;
  const transition = (update: (save: (operation: Promise<void>) => void) => void, committed?: () => void): Promise<void> => {
    if (transitioning || failed) return Promise.reject(new Error('Combat transition unavailable'));
    transitioning = true;
    for (const socket of sockets) socket.pause();
    const writes: Promise<void>[] = [];
    const save = (operation: Promise<void>) => { writes.push(operation); void operation.catch(() => {}); };
    const operation = (async () => {
      try {
        if (options.journal) await options.journal.transaction(() => update(save));
        else update(save);
        await Promise.all(writes);
        committed?.();
      } catch (error) {
        failed = true;
        for (const socket of sockets) socket.destroy();
        if (server.listenerCount('error')) server.emit('error', error instanceof Error ? error : new Error('Combat transition failed'));
        throw error;
      } finally {
        transitioning = false;
        if (!failed && !closing) for (const socket of sockets) socket.resume();
      }
    })();
    transitions.add(operation);
    void operation.then(() => transitions.delete(operation), () => transitions.delete(operation));
    return operation;
  };
  const clearTalk = (userId: string) => {
    for (const [socket, player] of players) if (player.userId === userId) talkEnders.get(socket)?.();
  };
  const damagePlayer = async (account: Player, amount: number): Promise<number> => {
    const stats = options.stats!;
    const player = [...players.values()].filter(p => p.userId === account.userId)
      .reduce((latest, candidate) => candidate.moveOrder > latest.moveOrder ? candidate : latest, account);
    const current = stats.get(player.userId);
    if (!Number.isSafeInteger(amount) || amount < 0 || current.health === 0) return current.health;
    if (amount > 0) recovery.damaged(player.userId, Date.now());
    let health = current.health;
    let at: Position | undefined;
    let deathState: PlayerState | undefined;
    if (amount >= current.health) {
      const previous = player.state ?? options.positions?.get?.(player.userId) ?? spawn();
      if (!previous) throw new Error('Cannot locate player inventory');
      at = { x: Math.floor(previous.x), y: Math.floor(previous.y), z: Math.floor(previous.z) };
      deathState = { ...previous, walking: false };
    }
    await transition(save => {
      health = stats.damage(player.userId, amount);
      if (at) {
        options.objects?.dropPlayerInventory(player.userId, at);
        stats.addGold(player.userId, -current.gold);
        if (options.objects) save(options.objects.save());
        if (options.positions && deathState) save(options.positions.save(player.userId, deathState));
        if (options.saveWorld) save(options.saveWorld());
        for (const other of players.values()) if (other.userId === player.userId) {
          other.state = deathState && { ...deathState };
          other.unsaved = false;
        }
        clearTalk(player.userId);
        attackTimes.delete(player.userId);
        playersChanged = true;
        objectRevision = -1;
      }
      save(stats.save());
    });
    return health;
  };
  const savePlayer = (player: Player) => {
    if (!options.positions || !player.state || !player.unsaved) return;
    player.unsaved = false;
    const operation = options.positions.save(player.userId, player.state).catch(() => { player.unsaved = true; });
    saves.add(operation);
    void operation.finally(() => saves.delete(operation));
  };
  const textureBody = encodeTextures(options.textures.blocks);
  const entityBody = encodeEntities(options.textures.entities);
  const server = createServer(socket => {
    if (failed || closing || sockets.size >= 64) { socket.destroy(); return; }
    sockets.add(socket);
    if (transitioning) socket.pause();
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    const decoder = new Decoder();
    let state: 'login' | 'authenticating' | 'ready' | 'closed' = 'login';
    // The NPC this player is being offered an item by; it stands still until the offer is answered.
    let talkingTo: number | undefined;
    const endTalk = () => { if (talkingTo !== undefined) options.npcs?.setTalking(talkingTo, false); talkingTo = undefined; };
    talkEnders.set(socket, endTalk);
    let credits = 256;
    let lastRefill = Date.now();
    const timer = setTimeout(() => socket.destroy(), 10000);
    const send = (opcode: Opcode, id: number, body: Buffer) => {
      if (socket.destroyed || socket.writableEnded) return;
      if (socket.writableLength > 1024 * 1024) { socket.destroy(); return; }
      socket.write(frame(opcode, id, body));
    };
    npcTalkEnders.set(socket, npcId => {
      if (talkingTo !== npcId) return;
      endTalk();
      send(Opcode.EndTalk, 1, encodeHold(npcId));
    });
    const deny = (id: number, message: string) => {
      state = 'closed';
      socket.end(frame(Opcode.Error, id, Buffer.from(message)));
      // Do not allow a peer that stops reading to keep this connection alive.
      timer.refresh();
    };
    respawnSenders.set(socket, next => {
      awaitingRespawnReady.add(socket);
      send(Opcode.Respawned, 1, encodePlayerState(next));
    });
    const sendShop = (npcId: number) => {
      if (talkingTo !== npcId) return;
      const npc = options.npcs?.find(npcId);
      if (!npc) return;
      const stock = npc.home.gives ? [{ id: 1, ...npc.home.gives }] : npc.home.stock ?? [];
      const home = options.world.npcHomes.indexOf(npc.home) + 1;
      const gifts = options.objects?.npcInventory(home) ?? [];
      send(Opcode.NpcInventory, 1, encodeNpcInventory({ npc: npcId, items: [...stock.map(item => ({
        id: item.id, def: item.object, cost: item.cost ?? 0,
        name: item.label ?? objectsById.get(item.object)?.name ?? 'Unknown object'
      })), ...gifts.map(item => ({ id: item.id, def: item.def, cost: 0,
        name: item.label ?? ((item.def & BLOCK_DEF) ? `Block ${item.def & ~BLOCK_DEF}` : objectsById.get(item.def)?.name ?? 'Unknown object') }))] }));
    };
    shopSenders.set(socket, sendShop);
    let openChest: Position | undefined;
    const sendChest = (key: string) => {
      if (!openChest || positionKey(openChest) !== key) return;
      const at = openChest;
      const open = isChest(options.world.getLoadedBlock(at) ?? EMPTY);
      if (!open) openChest = undefined;
      const items = open ? options.objects?.chestItems(at) ?? [] : [];
      send(Opcode.ChestContents, 1, encodeChestContents({ ...at, open, items }));
    };
    chestSenders.set(socket, sendChest);
    socket.on('data', data => {
      if (closing || failed) return;
      try {
        const messages = decoder.push(data);
        for (const message of messages) {
          if (failed) break;
          const now = Date.now();
          credits = Math.min(256, credits + (now - lastRefill) * 0.064);
          lastRefill = now;
          if (--credits < 0) { socket.destroy(); break; }
          if (transitioning && ![Opcode.GetRegion, Opcode.GetActors, Opcode.GetTextures, Opcode.GetEntities].includes(message.opcode)) continue;
          if (state === 'login' && message.opcode === Opcode.Login) {
            const credentials = decodeLogin(message.body);
            if (authenticating >= 8) { deny(message.id, 'Server busy'); break; }
            state = 'authenticating';
            authenticating++;
            const operation = (async () => {
              try {
                const user = await options.authenticate(credentials.login, credentials.password);
                if (socket.destroyed || state !== 'authenticating') return;
                if (!user) { deny(message.id, 'Login failed'); return; }
                clearTimeout(timer);
                let saved: PlayerState | null = null;
                try { saved = await options.positions?.load(user.id) ?? null; } catch { /* Start at the default position. */ }
                await Promise.all(transitions);
                if (socket.destroyed || state !== 'authenticating' || failed || closing) return;
                // A respawn could have changed the position while authentication was waiting.
                saved = options.positions?.get?.(user.id) ?? saved;
                // A player without a saved position starts on safe ground near the spawn point.
                if (!saved) try { saved = spawn() ?? null; } catch { /* The client finds ground near the origin. */ }
                state = 'ready';
                players.set(socket, { userId: user.id, login: credentials.login, state: saved ?? undefined, unsaved: false, moveOrder: 0 });
                recovery.connected(user.id, Date.now());
                let lastSent = '', lastSigns = '';
                ready.set(socket, actors => {
                  const body = encodeActors(actors);
                  const key = actors.length ? body.toString('base64') : '';
                  if (key === lastSent) return;
                  lastSent = key;
                  send(Opcode.Players, 1, body);
                });
                if (options.npcs) {
                  const npcs = options.npcs;
                  let lastNpcs = '';
                  npcSenders.set(socket, () => {
                    const body = encodeNpcs(npcs.actors());
                    const key = body.toString('base64');
                    if (key === lastNpcs) return;
                    lastNpcs = key;
                    send(Opcode.Npcs, 1, body);
                  });
                }
                signSenders.set(socket, () => {
                  const player = players.get(socket);
                  if (!player?.state) return;
                  const center = { x: Math.floor(player.state.x / 16), y: Math.floor(player.state.y / 16), z: Math.floor(player.state.z / 16) };
                  const body = encodeSigns(options.world.signsNear(center, 2).slice(0, MAX_SIGNS_SENT)).toString('base64');
                  if (body === lastSigns) return;
                  lastSigns = body;
                  send(Opcode.Signs, 1, Buffer.from(body, 'base64'));
                });
                signsChanged = true;
                playersChanged = true;
                send(Opcode.Welcome, message.id, encodeWelcome(user.displayName, saved ?? undefined));
                if (options.questProgress) {
                  let lastQuests = '';
                  let previousProgress: Map<number, number> | undefined;
                  const sendQuests = () => {
                    const player = players.get(socket);
                    if (!player) return;
                    options.questProgress!.update(player.userId, player.state, undefined, options.world, options.objects);
                    const quests = options.questProgress!.snapshot(player.userId, step => {
                      if (step.type === 'find') {
                        const town = options.world.getTown(step.target);
                        if (town) return { x: town.x + town.width / 2, z: town.z + town.length / 2 };
                        const cave = options.world.getCave(step.target);
                        return cave ? { x: cave.x + 0.5, z: cave.z + 0.5 } : undefined;
                      }
                      if (step.type === 'give-object') {
                        const npc = options.npcs?.questBuildingLocation(step.target);
                        return npc ? { x: Math.round(npc.x * 10) / 10, z: Math.round(npc.z * 10) / 10 } : undefined;
                      }
                      const location = options.objects?.questItemLocation(step.target);
                      if (location && 'userId' in location) {
                        const owner = [...players.values()].find(p => p.userId === location.userId && p.state);
                        const pos = owner?.state ?? options.positions?.get?.(location.userId);
                        return pos ? { x: Math.round(pos.x * 10) / 10, z: Math.round(pos.z * 10) / 10 } : undefined;
                      }
                      if (location && 'npcHome' in location) return options.npcs?.homeLocation(location.npcHome);
                      const pos = location ?? options.npcs?.questItemLocation(step.target);
                      return pos ? { x: Math.round(pos.x * 10) / 10, z: Math.round(pos.z * 10) / 10 } : undefined;
                    });
                    const body = encodeQuests(quests);
                    const key = body.toString('base64');
                    if (key !== lastQuests) {
                      lastQuests = key;
                      const changes = previousProgress ? quests.filter(q => previousProgress!.has(q.id) && q.progress > previousProgress!.get(q.id)!) : [];
                      if (changes.length) {
                        for (const change of changes) {
                          const recentSteps = options.questProgress!.definitions[change.id].steps
                            .slice(previousProgress!.get(change.id)!, change.progress).map(step => step.text);
                          send(Opcode.Quests, 1, encodeQuests(quests.map(q => q.id === change.id ? { ...q, recentSteps } : q)));
                        }
                      } else send(Opcode.Quests, 1, body);
                    }
                    previousProgress = new Map(quests.map(q => [q.id, q.progress]));
                  };
                  questSenders.set(socket, sendQuests);
                  sendQuests();
                }
                if (options.clock) {
                  const clock = options.clock;
                  const sendTime = () => send(Opcode.Time, 1, encodeTime(clock.now()));
                  timeSenders.set(socket, sendTime);
                  sendTime();
                }
                if (options.stats) {
                  const stats = options.stats;
                  let lastStats = '', lastProgression = '';
                  const sendStats = () => {
                    const body = encodeStats(stats.get(user.id));
                    const text = body.toString('base64');
                    if (text !== lastStats) { lastStats = text; send(Opcode.Stats, 1, body); }
                    const progression = encodeProgression(stats.progression(user.id));
                    const progressText = progression.toString('base64');
                    if (progressText !== lastProgression) { lastProgression = progressText; send(Opcode.Progression, 1, progression); }
                  };
                  statsSenders.set(socket, sendStats);
                  sendStats();
                }
                if (options.gold) {
                  const gold = options.gold;
                  let lastGold = '';
                  goldSenders.set(socket, () => {
                    const player = players.get(socket);
                    if (!player?.state) return;
                    const center = { x: Math.floor(player.state.x / 16), y: Math.floor(player.state.y / 16), z: Math.floor(player.state.z / 16) };
                    const body = encodeGoldDrops(gold.near(center));
                    const text = body.toString('base64');
                    if (text !== lastGold) { lastGold = text; send(Opcode.GoldDrops, 1, body); }
                  });
                }
                if (options.objects && objectDefBody) {
                  const objects = options.objects;
                  send(Opcode.ObjectDefs, 1, objectDefBody);
                  let lastWorld = '', lastInventory = '', lastHeld = -1, lastLabels = '', lastEquipment = '';
                  objectSenders.set(socket, () => {
                    const player = players.get(socket);
                    if (!player) return;
                    const items = objects.inventory(player.userId);
                    const inventory = encodeInventory(items).toString('base64');
                    if (inventory !== lastInventory) { lastInventory = inventory; send(Opcode.Inventory, 1, Buffer.from(inventory, 'base64')); }
                    const held = objects.heldBy(player.userId);
                    if (held !== lastHeld) { lastHeld = held; send(Opcode.Hold, 1, encodeHold(held)); }
                    const equipment = encodeEquipment(objects.equipment(player.userId)).toString('base64');
                    if (equipment !== lastEquipment) { lastEquipment = equipment; send(Opcode.Equipment, 1, Buffer.from(equipment, 'base64')); }
                    if (!player.state) return;
                    const center = { x: Math.floor(player.state.x / 16), y: Math.floor(player.state.y / 16), z: Math.floor(player.state.z / 16) };
                    const nearby = objects.near(center, 2);
                    const world = encodeWorldObjects(nearby).toString('base64');
                    if (world !== lastWorld) { lastWorld = world; send(Opcode.WorldObjects, 1, Buffer.from(world, 'base64')); }
                    const labels = encodeObjectLabels(objects.labels([...items, ...nearby].map(o => o.id))).toString('base64');
                    if (labels !== lastLabels) { lastLabels = labels; send(Opcode.ObjectLabels, 1, Buffer.from(labels, 'base64')); }
                  });
                  objectRevision = -1;
                }
              } catch {
                deny(message.id, 'Login unavailable');
              } finally {
                credentials.password = '';
                authenticating--;
              }
            })();
            authentications.add(operation);
            void operation.finally(() => authentications.delete(operation));
          } else if (state === 'ready' && message.opcode === Opcode.RespawnReady && message.body.length === 0) {
            awaitingRespawnReady.delete(socket);
          } else if (state === 'ready' && message.opcode === Opcode.Respawn && message.body.length === 0) {
            const player = players.get(socket);
            if (!player || !options.stats?.isDead(player.userId) || transitioning || awaitingRespawnReady.has(socket)) continue;
            let next: PlayerState | undefined;
            try { next = spawn(); } catch { /* Leave the player dead if terrain is unavailable. */ }
            if (!next) { send(Opcode.RespawnFailed, 1, Buffer.from('No safe spawn is available.')); continue; }
            const target = next;
            const previous = player.state ?? options.positions?.get?.(player.userId) ?? target;
            const at = { x: Math.floor(previous.x), y: Math.floor(previous.y), z: Math.floor(previous.z) };
            const operation = transition(save => {
              options.objects?.dropPlayerInventory(player.userId, at);
              if (!options.stats!.respawn(player.userId)) throw new Error('Player is not dead');
              save(options.stats!.save());
              if (options.objects) save(options.objects.save());
              if (options.positions) save(options.positions.save(player.userId, target));
              if (options.saveWorld) save(options.saveWorld());
              for (const other of players.values()) if (other.userId === player.userId) {
                other.state = { ...target }; other.unsaved = false;
              }
              clearTalk(player.userId);
              recovery.damaged(player.userId, Date.now());
              playersChanged = true;
              objectRevision = -1;
            }, () => {
              for (const [otherSocket, other] of players) if (other.userId === player.userId) respawnSenders.get(otherSocket)?.(target);
              for (const [otherSocket, other] of players) if (other.userId === player.userId) statsSenders.get(otherSocket)?.();
            });
            void operation.catch(() => {});
            continue;
          } else if (state === 'ready' && ACTIONS.has(message.opcode) && (awaitingRespawnReady.has(socket) || options.stats?.isDead(players.get(socket)?.userId ?? ''))) {
            continue;
          } else if (state === 'ready' && message.opcode === Opcode.GetTextures && message.body.length === 0) {
            send(Opcode.Textures, message.id, textureBody);
          } else if (state === 'ready' && message.opcode === Opcode.GetEntities && message.body.length === 0) {
            send(Opcode.Entities, message.id, entityBody);
          } else if (state === 'ready' && message.opcode === Opcode.GetActors) {
            const center = decodePosition(message.body);
            send(Opcode.Actors, message.id, encodeActors([]));
            const snapshots = groundMobs.map(population => ({ population, actors: [] as Actor[] }));
            const sendHealth = () => {
              if (!options.stats || !options.combat || transitioning) return;
              const entries: CombatHealth[] = [];
              const near = (p: Position) => Math.abs(Math.floor(p.x / 16) - center.x) <= 2 &&
                Math.abs(Math.floor(p.y / 16) - center.y) <= 2 && Math.abs(Math.floor(p.z / 16) - center.z) <= 2;
              const seen = new Set<number>();
              for (const player of players.values()) {
                const actor = playerTarget(player);
                if (!actor || seen.has(actor.id) || !player.state || !near(player.state)) continue;
                seen.add(actor.id);
                const { health, maxHealth } = options.stats.get(player.userId);
                entries.push({ ...actor, health, maxHealth });
              }
              for (const npc of options.npcs?.all() ?? []) {
                const config = npcCombat.get(npc.id);
                if (!config || !options.npcs?.find(npc.id) || !near(npc)) continue;
                const { health, maxHealth } = options.combat.ensure(config.key, config.maxHealth);
                if (health) entries.push({ kind: CombatTargetKind.Npc, id: npc.id, health, maxHealth });
                if (entries.length >= 256) break;
              }
              for (const { population, actors } of snapshots) {
                for (const actor of actors) {
                  if (entries.length >= 256 || !population.spawns || !population.definition) break;
                  const spawn = population.spawns.find(actor.id);
                  if (!spawn) continue;
                  const { health, maxHealth } = options.combat.ensure(population.key(spawn.rx, spawn.rz), population.definition.maxHealth);
                  if (health) entries.push({ kind: population.kind, id: actor.id, health, maxHealth });
                }
              }
              send(Opcode.CombatHealth, 1, encodeCombatHealth(entries));
            };
            const sendMobs = () => {
              for (const snapshot of snapshots) {
                const { population } = snapshot;
                const { entity, spawns, simulation, definition, pending, key } = population;
                snapshot.actors = !entity ? [] : !spawns ? population.fallback(center) :
                  spawns.near(center).filter(spawn => !pending.has(`${spawn.rx},${spawn.rz}`)).flatMap(spawn => {
                    if (!simulation || !options.combat || !definition) return [spawn];
                    const mob = simulation.visit(spawn, Date.now());
                    if (!mob || !options.combat.ensure(key(spawn.rx, spawn.rz), definition.maxHealth).health) return [];
                    return [{ ...mob.actor }];
                  });
                send(population.opcode, 1, encodeActors(snapshot.actors));
              }
              sendHealth();
            };
            const missing = groundMobs.flatMap(population =>
              population.entity && population.spawns?.canAdd && !transitioning ? population.candidates(center)
                .filter(candidate => !population.spawns!.get(candidate.rx, candidate.rz))
                .map(candidate => ({ population, candidate })) : []);
            if (!missing.length) { sendMobs(); continue; }
            for (const { population, candidate } of missing) population.pending.add(`${candidate.rx},${candidate.rz}`);
            const operation = transition(save => {
              for (const { population, candidate } of missing) population.spawns!.ensure(candidate);
              for (const population of new Set(missing.map(entry => entry.population))) save(population.spawns!.save());
            }, () => {
              for (const { population, candidate } of missing) population.pending.delete(`${candidate.rx},${candidate.rz}`);
              sendMobs();
            });
            void operation.catch(() => {});
          } else if (state === 'ready' && message.opcode === Opcode.Move) {
            const player = players.get(socket);
            if (!player) throw new Error('Missing player');
            const previous = player.state;
            player.state = decodePlayerState(message.body);
            player.moveOrder = ++moveOrder;
            player.unsaved = true;
            playersChanged = true;
            options.objects?.pickup(player.userId, player.state, previous);
            options.questProgress?.update(player.userId, player.state, previous, options.world, options.objects);
            questSenders.get(socket)?.();
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.SelectQuest) {
            const id = decodeSelectQuest(message.body);
            const player = players.get(socket);
            if (player && options.questProgress) {
              options.questProgress.select(player.userId, id);
              questSenders.get(socket)?.();
            }
          } else if (state === 'ready' && message.opcode === Opcode.Hold) {
            const player = players.get(socket);
            const item = decodeHold(message.body);
            const owned = player && options.objects?.inventory(player.userId).find(entry => entry.id === item);
            if (player && (!item || (owned && slotFor(owned.def) === 'hands'))) options.objects?.setHeld(player.userId, item);
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.Equip) {
            const player = players.get(socket), objects = options.objects;
            const { slot, item } = decodeEquip(message.body);
            if (!player || !objects) continue;
            const owned = objects.inventory(player.userId).find(entry => entry.id === item);
            if (item && (!owned || slotFor(owned.def) !== slot)) continue;
            objects.setEquipped(player.userId, slot, item);
            void objects.save().catch(() => {});
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.Attack) {
            const target = decodeCombatTarget(message.body);
            const attacker = players.get(socket);
            const stats = options.stats;
            if (!attacker?.state || !stats || !options.objects) continue;
            const held = options.objects.heldBy(attacker.userId);
            const item = held ? options.objects.inventory(attacker.userId).find(entry => entry.id === held) : undefined;
            const weapon = held ? (item && !(item.def & BLOCK_DEF) ? objectsById.get(item.def)?.weapon : undefined) : FISTS;
            if (!weapon || now - (attackTimes.get(attacker.userId) ?? -Infinity) < weapon.cooldownMs) continue;
            const from = { x: attacker.state.x, y: attacker.state.y + 1.6, z: attacker.state.z };
            const population = groundMobs.find(population => population.kind === target.kind);
            if (population) {
              const { simulation: bearCombat, definition, key: bearKey } = population;
              const bear = bearCombat?.get(target.id);
              const combat = options.combat, gold = options.gold;
              if (!bear || !combat || !gold || !definition || (definition.gold > 0 && !gold.canAdd)) continue;
              const key = bearKey(bear.spawn.rx, bear.spawn.rz);
              const before = combat.ensure(key, definition.maxHealth);
              if (!before.health) continue;
              const to = { x: bear.actor.x, y: bear.actor.y + population.eyeHeight, z: bear.actor.z };
              if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > weapon.reach ||
                  !clearCombatSight(from, to, p => options.world.getLoadedBlock(p), solid)) continue;
              attackTimes.set(attacker.userId, now);
              const result = resolveAttack(stats.get(attacker.userId), definition.abilities,
                weapon, stats.progression(attacker.userId).level, options.random);
              const report = (health: number) => {
                const outcome = { ...target, hit: result.hit, critical: result.critical,
                  damage: result.hit ? before.health - health : 0, health, maxHealth: before.maxHealth };
                send(Opcode.CombatResult, 1, encodeCombatResult(outcome));
                broadcastCombat(playerTarget(attacker), outcome, to, socket);
              };
              if (!result.hit) { report(before.health); continue; }
              recovery.damaged(attacker.userId, now);
              let health = before.health;
              let contributors: Map<string, number> | undefined;
              const operation = transition(save => {
                const damage = combat.damage(key, result.damage, attacker.userId, now, definition.respawnMs);
                if (!damage) throw new Error('Bear combat state changed during attack');
                health -= damage.damage;
                if (damage.killed) {
                  contributors = damage.contributions;
                  bear.path = [];
                  bear.segment = undefined;
                  bear.actor.walking = false;
                  const at = { x: Math.floor(bear.actor.x), y: Math.floor(bear.actor.y), z: Math.floor(bear.actor.z) };
                  if (definition.gold && !gold.add(at, definition.gold)) {
                    throw new Error('Cannot create bear gold drop');
                  }
                  if (dropMobItem(options.objects!, objectDefs, at, options.lootRandom)) {
                    save(options.objects!.save());
                    objectRevision = -1;
                  }
                  for (const [userId, xp] of splitXp(definition.xp, damage.contributions)) {
                    const amount = Math.min(xp, 0xffffffff - stats.progression(userId).xp);
                    if (!stats.addXp(userId, amount)) throw new Error('Cannot award bear XP');
                  }
                  save(gold.save());
                  save(stats.save());
                }
                save(combat.save());
              }, () => {
                report(health);
                if (contributors) notifyMobDefeated(target, population.entity!.name, definition.gold, contributors);
              });
              void operation.catch(() => {});
              continue;
            }
            if (target.kind === CombatTargetKind.Npc) {
              const npc = options.npcs?.find(target.id);
              const config = npcCombat.get(target.id);
              const combat = options.combat;
              if (!npc || !config || !combat) continue;
              const goldAmount = Math.min(0xffffffff, (npc.home.gold ?? 0) + (config.definition.mob ? config.definition.gold : 0));
              if (goldAmount > 0 && !options.gold?.canAdd) continue;
              const before = combat.ensure(config.key, config.maxHealth);
              if (!before.health) continue;
              const to = { x: npc.x, y: npc.y + 1, z: npc.z };
              if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > weapon.reach ||
                  !clearCombatSight(from, to, p => options.world.getLoadedBlock(p), solid)) continue;
              attackTimes.set(attacker.userId, now);
              const result = resolveAttack(stats.get(attacker.userId), npc.home.abilities ?? config.definition.abilities,
                weapon, stats.progression(attacker.userId).level, options.random);
              const prior = npcTargets.get(target.id);
              npcTargets.set(target.id, { userId: attacker.userId, lastSeen: now, lastPlan: 0, nextAttack: prior?.nextAttack ?? now });
              for (const end of npcTalkEnders.values()) end(target.id);
              const report = (health: number) => {
                const outcome = { ...target, hit: result.hit, critical: result.critical,
                  damage: result.hit ? before.health - health : 0, health, maxHealth: before.maxHealth };
                send(Opcode.CombatResult, 1, encodeCombatResult(outcome));
                broadcastCombat(playerTarget(attacker), outcome, to, socket);
              };
              if (!result.hit) { report(before.health); continue; }
              recovery.damaged(attacker.userId, now);
              let health = before.health;
              let contributors: Map<string, number> | undefined;
              const operation = transition(save => {
                const damage = combat.damage(config.key, result.damage, attacker.userId, now, config.definition.respawnMs);
                if (!damage) throw new Error('NPC combat state changed during attack');
                health -= damage.damage;
                if (damage.killed) {
                  const at = { x: Math.floor(npc.x), y: Math.floor(npc.y), z: Math.floor(npc.z) };
                  dropNpcItems(options.world, options.objects!, npc.home, at);
                  if (goldAmount) {
                    if (!options.gold!.add(at, goldAmount)) throw new Error('Cannot create NPC gold drop');
                    save(options.gold!.save());
                  }
                  if (npc.home.gold !== undefined) npc.home.gold = 0;
                  options.npcs!.setAlive(target.id, false);
                  npcTargets.delete(target.id);
                  if (config.definition.mob) {
                    contributors = damage.contributions;
                    dropMobItem(options.objects!, objectDefs, at, options.lootRandom);
                    for (const [userId, xp] of splitXp(config.definition.xp, damage.contributions)) {
                      const amount = Math.min(xp, 0xffffffff - stats.progression(userId).xp);
                      if (!stats.addXp(userId, amount)) throw new Error('Cannot award mob XP');
                    }
                    save(stats.save());
                  }
                  save(options.objects!.save());
                  save(options.saveWorld!());
                  objectRevision = -1;
                }
                save(combat.save());
              }, () => {
                if (!health) for (const end of npcTalkEnders.values()) end(target.id);
                report(health);
                if (contributors) notifyMobDefeated(target, npc.home.entity, goldAmount, contributors);
              });
              void operation.catch(() => {});
              continue;
            }
            if (target.kind !== CombatTargetKind.Player) continue;
            const candidates = [...players.entries()].filter(([peer, player]) =>
              Number(player.userId) === target.id && player.userId !== attacker.userId &&
              player.state && !awaitingRespawnReady.has(peer));
            const defender = candidates.reduce<Player | undefined>((latest, [, candidate]) =>
              !latest || candidate.moveOrder > latest.moveOrder ? candidate : latest, undefined);
            if (!defender?.state || stats.isDead(defender.userId)) continue;
            const to = { x: defender.state.x, y: defender.state.y + 1, z: defender.state.z };
            if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > weapon.reach ||
                !clearCombatSight(from, to, p => options.world.getLoadedBlock(p), solid)) continue;
            attackTimes.set(attacker.userId, now);
            const result = resolveAttack(stats.get(attacker.userId), stats.get(defender.userId), weapon,
              stats.progression(attacker.userId).level, options.random);
            const before = stats.get(defender.userId);
            const report = (health: number) => {
              const outcome = { ...target, hit: result.hit, critical: result.critical,
                damage: result.hit ? before.health - health : 0, health, maxHealth: before.maxHealth };
              send(Opcode.CombatResult, 1, encodeCombatResult(outcome));
              broadcastCombat(playerTarget(attacker), outcome, to, socket);
            };
            if (result.hit) {
              recovery.damaged(attacker.userId, now);
              void damagePlayer(defender, result.damage).then(report).catch(() => {});
            }
            else report(before.health);
          } else if (state === 'ready' && message.opcode === Opcode.Drop) {
            const item = decodeHold(message.body);
            const player = players.get(socket);
            const objects = options.objects;
            if (!player?.state || !objects?.inventory(player.userId).some(object => object.id === item)) continue;
            let at: Position | undefined;
            try {
              at = dropPosition(player.state, p => options.world.getBlock(p), type => type !== EMPTY && !nonSolid.has(type));
            } catch { /* Leave the item carried if nearby terrain is unavailable. */ }
            if (at && objects.drop(player.userId, item, at)) objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.Hit) {
            const hit = decodeHit(message.body);
            const player = players.get(socket);
            const objects = options.objects;
            if (!player?.state || !objects) continue;
            const tool = objects.toolOf(player.userId, hit.item);
            const dx = hit.x + 0.5 - player.state.x, dy = hit.y + 0.5 - (player.state.y + 1.6), dz = hit.z + 0.5 - player.state.z;
            if (!tool || Math.hypot(dx, dy, dz) > REACH) continue;
            const type = options.world.getBlock(hit);
            if (!matchesTool(blockTools(type, options.textures.blocks, objectDefs), tool)) continue;
            const heldDef = objects.inventory(player.userId).find(item => item.id === hit.item)?.def;
            const strength = heldDef === undefined ? HITS_TO_BREAK : objectsById.get(heldDef)?.strength ?? HITS_TO_BREAK;
            const now = Date.now();
            const key = `${hit.x},${hit.y},${hit.z}:${type}:${player.userId}:${hit.item}`;
            for (const [k, v] of hits) if (now - v.last > HIT_MEMORY_MS) hits.delete(k);
            const entry = hits.get(key) ?? { count: 0, last: now };
            entry.count++;
            entry.last = now;
            hits.set(key, entry);
            if (entry.count < strength) continue;
            hits.delete(key);
            if (isChest(type)) {
              setBlock(hit, EMPTY);
              objects.settleAbove(hit, land);
              objects.addItem('chest', { x: hit.x, y: land(hit.x, hit.y, hit.z), z: hit.z });
              dropFallenSigns();
              objectRevision = -1;
              continue;
            }
            if (isBed(type)) {
              setBlock(hit, EMPTY);
              objects.addItem('bed', { x: hit.x, y: land(hit.x, hit.y, hit.z), z: hit.z });
              objectRevision = -1;
              continue;
            }
            if (isDoor(type)) {
              const bottom = { x: hit.x, y: doorParts(type).top ? hit.y - 1 : hit.y, z: hit.z };
              for (const y of [bottom.y, bottom.y + 1]) setBlock({ x: bottom.x, y, z: bottom.z }, EMPTY);
              objects.settleAbove({ ...bottom, y: bottom.y + 1 }, land);
              objects.addItem('door', { x: bottom.x, y: land(bottom.x, bottom.y, bottom.z), z: bottom.z });
              dropFallenSigns();
              objectRevision = -1;
              continue;
            }
            setBlock(hit, EMPTY);
            objects.settleAbove(hit, land);
            if (type === SNOW) objects.addItem('snowcap', { x: hit.x, y: land(hit.x, hit.y, hit.z), z: hit.z });
            else objects.addBlock(type, { x: hit.x, y: land(hit.x, hit.y, hit.z), z: hit.z });
            dropFallenSigns();
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.Place) {
            const place = decodePlace(message.body);
            const player = players.get(socket);
            const objects = options.objects;
            const kind = player?.state && objects ? objects.toolOf(player.userId, place.item) : undefined;
            const blockType = player?.state && objects ? objects.blockOf(player.userId, place.item) : undefined;
            if (player?.state && objects && blockType !== undefined) {
              // A block fills the empty (or water) cell on the face of the block aimed at, never inside a player.
              const dx = place.x + 0.5 - player.state.x, dy = place.y + 0.5 - (player.state.y + 1.6), dz = place.z + 0.5 - player.state.z;
              if (Math.hypot(dx, dy, dz) > REACH) continue;
              if (Math.abs(place.x - place.target.x) + Math.abs(place.y - place.target.y) + Math.abs(place.z - place.target.z) !== 1) continue;
              const cell = options.world.getLoadedBlock(place), target = options.world.getLoadedBlock(place.target);
              if ((cell !== EMPTY && cell !== WATER) || target === undefined || target === EMPTY || target === WATER) continue;
              const occupied = [...players.values()].some(other => other.state &&
                other.state.x + PLAYER_RADIUS > place.x && other.state.x - PLAYER_RADIUS < place.x + 1 &&
                other.state.z + PLAYER_RADIUS > place.z && other.state.z - PLAYER_RADIUS < place.z + 1 &&
                other.state.y + PLAYER_HEIGHT > place.y && other.state.y < place.y + 1);
              if (occupied || !objects.consumeBlock(player.userId, place.item)) continue;
              setBlock(place, blockType);
              // Keep building: the next carried block of the same type goes into the hand.
              const next = objects.inventory(player.userId).find(entry => entry.def === (BLOCK_DEF | blockType));
              if (next) objects.setHeld(player.userId, next.id);
              objectRevision = -1;
              continue;
            }
            if (!player?.state || !objects || (kind !== 'door' && kind !== 'snowcap' && kind !== 'torch' && kind !== 'bed' && kind !== 'chest')) continue;
            const dx = place.x + 0.5 - player.state.x, dy = place.y + 1 - (player.state.y + 1.6), dz = place.z + 0.5 - player.state.z;
            if (Math.hypot(dx, dy, dz) > REACH) continue;
            if (kind === 'chest') {
              // A chest fills the empty cell next to the block aimed at, its front turned toward the player.
              if (Math.abs(place.x - place.target.x) + Math.abs(place.y - place.target.y) + Math.abs(place.z - place.target.z) !== 1 ||
                  options.world.getLoadedBlock(place) !== EMPTY || !solid(options.world.getLoadedBlock(place.target) ?? EMPTY)) continue;
              const feet = Math.floor(player.state.y + 1e-6);
              if (Math.floor(player.state.x) === place.x && Math.floor(player.state.z) === place.z && place.y >= feet && place.y <= feet + 1) continue;
              const backX = Math.sin(player.state.heading), backZ = Math.cos(player.state.heading);
              const face = Math.abs(backX) > Math.abs(backZ) ? (backX > 0 ? 0 : 1) : (backZ > 0 ? 2 : 3);
              if (!objects.consume(player.userId, place.item)) continue;
              setBlock(place, chestType(face));
              objectRevision = -1;
              continue;
            }
            if (kind === 'torch') {
              const nx = place.x - place.target.x, nz = place.z - place.target.z;
              if (place.y !== place.target.y || Math.abs(nx) + Math.abs(nz) !== 1 ||
                  options.world.getLoadedBlock(place) !== EMPTY) continue;
              const backing = options.world.getLoadedBlock(place.target);
              if (backing === undefined || !solid(backing) || backing === 7 ||
                  !clearCombatSight({ x: player.state.x, y: player.state.y + 1.6, z: player.state.z },
                    { x: place.x + 0.5, y: place.y + 0.5, z: place.z + 0.5 },
                    p => options.world.getLoadedBlock(p), solid)) continue;
              const face = nx === 1 ? 0 : nx === -1 ? 1 : nz === 1 ? 2 : 3;
              const operation = transition(save => {
                if (!objects.consume(player.userId, place.item)) throw new Error('Torch is no longer carried');
                setBlock(place, TORCH_BASE + face);
                objectRevision = -1;
                save(objects.save());
                if (options.saveWorld) save(options.saveWorld());
              });
              void operation.catch(() => {});
              continue;
            }
            if (kind === 'bed') {
              // A bed lies on the floor block that was aimed at, its head one cell further along the player's facing.
              const under = { x: place.x, y: place.y - 1, z: place.z };
              if (place.target.x !== under.x || place.target.y !== under.y || place.target.z !== under.z) continue;
              const forwardX = -Math.sin(player.state.heading), forwardZ = -Math.cos(player.state.heading);
              const axis = Math.abs(forwardX) > Math.abs(forwardZ) ? 0 : 1;
              const headPositive = (axis === 0 ? forwardX : forwardZ) > 0;
              const step = headPositive ? 1 : -1;
              const head = { x: place.x + (axis === 0 ? step : 0), y: place.y, z: place.z + (axis === 1 ? step : 0) };
              const floorOk = (p: Position) => {
                const below = options.world.getLoadedBlock({ x: p.x, y: p.y - 1, z: p.z });
                return options.world.getLoadedBlock(p) === EMPTY && below !== undefined && solid(below);
              };
              if (!floorOk(place) || !floorOk(head)) continue;
              if (!objects.consume(player.userId, place.item)) continue;
              setBlock(place, bedType(false, axis, headPositive));
              setBlock(head, bedType(true, axis, headPositive));
              objectRevision = -1;
              continue;
            }
            if (kind === 'snowcap') {
              // A snowcap sits in the empty cell on top of the solid block that was aimed at.
              const under = { x: place.x, y: place.y - 1, z: place.z };
              if (place.target.x !== under.x || place.target.y !== under.y || place.target.z !== under.z) continue;
              if (options.world.getBlock(place) !== EMPTY || !solid(options.world.getBlock(under))) continue;
              if (!objects.consume(player.userId, place.item)) continue;
              setBlock(place, SNOW);
              objectRevision = -1;
              continue;
            }
            const upper = { x: place.x, y: place.y + 1, z: place.z };
            const below = options.world.getBlock({ x: place.x, y: place.y - 1, z: place.z });
            if (options.world.getBlock(place) !== EMPTY || options.world.getBlock(upper) !== EMPTY ||
              below === EMPTY || nonSolid.has(below)) continue;
            // Placing a door must not entomb the player who places it.
            if (Math.floor(player.state.x) === place.x && Math.floor(player.state.z) === place.z &&
              Math.floor(player.state.y) + 1 >= place.y && Math.floor(player.state.y) <= upper.y) continue;
            // The door spans the screen's horizontal direction: across x when facing mostly along z.
            const axis = Math.abs(Math.sin(player.state.heading)) > Math.abs(Math.cos(player.state.heading)) ? 1 : 0;
            // The door sits flush against the block that was aimed at; failing that, on the far side from the player.
            const thin = axis === 0 ? 'z' : 'x';
            const toward = place.target[thin] - place[thin];
            const facing = axis === 0 ? -Math.cos(player.state.heading) : -Math.sin(player.state.heading);
            const edge = toward !== 0 ? Number(toward > 0) : Number(facing > 0);
            if (!objects.consume(player.userId, place.item)) continue;
            setBlock(place, doorType(false, axis, false, edge));
            setBlock(upper, doorType(true, axis, false, edge));
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.PlaceSign) {
            const place = decodePlaceSign(message.body);
            const player = players.get(socket);
            const objects = options.objects;
            if (!player?.state || !objects || objects.toolOf(player.userId, place.item) !== 'sign') continue;
            const dx = place.x + 0.5 - player.state.x, dy = place.y + 0.5 - (player.state.y + 1.6), dz = place.z + 0.5 - player.state.z;
            if (Math.hypot(dx, dy, dz) > REACH || !options.world.signFits(place, solid)) continue;
            if (!objects.consume(player.userId, place.item)) continue;
            options.world.addSign(place, place.text);
            signsChanged = true;
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.HitSign) {
            const hit = decodeHitSign(message.body);
            const player = players.get(socket);
            const objects = options.objects;
            const sign = options.world.getSign(hit.id);
            if (!player?.state || !objects || !sign) continue;
            const tool = objects.toolOf(player.userId, hit.item);
            if (!matchesTool(objectDefs.find(object => object.type === 'sign')?.tools, tool)) continue;
            const heldDef = objects.inventory(player.userId).find(item => item.id === hit.item)?.def;
            const strength = heldDef === undefined ? HITS_TO_BREAK : objectsById.get(heldDef)?.strength ?? HITS_TO_BREAK;
            const cells = signCells(sign);
            const near = cells.some(c => Math.hypot(c.x + 0.5 - player.state!.x, c.y + 0.5 - (player.state!.y + 1.6), c.z + 0.5 - player.state!.z) <= REACH);
            if (!near) continue;
            const now = Date.now();
            const key = `sign:${sign.id}:${player.userId}:${hit.item}`;
            for (const [k, v] of hits) if (now - v.last > HIT_MEMORY_MS) hits.delete(k);
            const entry = hits.get(key) ?? { count: 0, last: now };
            entry.count++;
            entry.last = now;
            hits.set(key, entry);
            if (entry.count < strength) continue;
            hits.delete(key);
            options.world.removeSign(sign.id);
            objects.addItem('sign', { x: sign.x, y: land(sign.x, sign.y, sign.z), z: sign.z });
            signsChanged = true;
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.EndTalk) {
            if (talkingTo === decodeHold(message.body)) endTalk();
          } else if (state === 'ready' && (message.opcode === Opcode.TalkNpc || message.opcode === Opcode.TakeNpcItem || message.opcode === Opcode.BuyNpcItem || message.opcode === Opcode.GiveNpcItem)) {
            const purchase = message.opcode === Opcode.BuyNpcItem ? decodeNpcPurchase(message.body) : undefined;
            const gift = message.opcode === Opcode.GiveNpcItem ? decodeNpcGive(message.body) : undefined;
            const npcId = purchase?.npc ?? gift?.npc ?? decodeHold(message.body);
            const player = players.get(socket);
            const npc = options.npcs?.find(npcId);
            if (!player?.state || !npc || npcTargets.has(npcId)) continue;
            if (Math.hypot(npc.x - player.state.x, npc.y + 1 - player.state.y, npc.z - player.state.z) > REACH) {
              if (talkingTo === npcId) send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: true, text: 'You are too far away.' }));
              continue;
            }
            const stock = npc.home.gives ? [{ id: 1, ...npc.home.gives }] : npc.home.stock ?? [];
            const home = options.world.npcHomes.indexOf(npc.home) + 1;
            const gifts = options.objects?.npcInventory(home) ?? [];
            if (message.opcode === Opcode.TalkNpc) {
              const text = stock.length ? `Hello, traveller! Would you like the ${stock[0].label ?? objectsById.get(stock[0].object)?.name ?? 'object'}?` : 'Hello, traveller!';
              if (talkingTo !== npcId) endTalk();
              if (talkingTo !== npcId) { talkingTo = npcId; options.npcs!.setTalking(npcId, true); }
              send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: !!(stock.length || gifts.length), text }));
              sendShop(npcId);
              continue;
            }
            if (talkingTo !== npcId) continue;
            if (gift) {
              const received = options.objects?.giveNpc(player.userId, gift.item, home, stock.map(item => item.id));
              if (!received) {
                send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: true, text: 'I cannot take that item.' }));
                continue;
              }
              options.questProgress?.give(player.userId, npc.home.questRef, received.questRef);
              questSenders.get(socket)?.();
              objectRevision = -1;
              send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: true, text: 'Thank you!' }));
              for (const update of shopSenders.values()) update(npcId);
              continue;
            }
            const gives = stock.find(item => item.id === (purchase?.item ?? 1));
            const returned = gifts.find(item => item.id === (purchase?.item ?? 1));
            const what = gives?.label ?? objectsById.get(gives?.object ?? -1)?.name ?? 'object';
            const objects = options.objects;
            if (!gives && !returned) { sendShop(npcId); continue; }
            if (!objects || objects.inventory(player.userId).length >= MAX_INVENTORY) {
              send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: true, text: 'Your hands are full.' }));
              continue;
            }
            if (returned) {
              if (!objects.takeNpc(player.userId, home, returned.id)) { sendShop(npcId); continue; }
              objectRevision = -1;
              send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: false, text: 'Here you go!' }));
              for (const update of shopSenders.values()) update(npcId);
              continue;
            }
            if (!gives) continue;
            const cost = gives.cost ?? 0;
            if (cost && (!options.stats || options.stats.get(player.userId).gold < cost)) {
              send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: true, text: 'You do not have enough gold.' }));
              continue;
            }
            if (!objects.createItem(gives.object, { userId: player.userId }, gives.label, gives.questRef)) {
              send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: true, text: 'That item is unavailable.' }));
              continue;
            }
            if (cost) options.stats!.addGold(player.userId, -cost);
            if (npc.home.gives) options.world.takeNpcGift(npc.home);
            else npc.home.stock = npc.home.stock?.filter(item => item.id !== gives.id);
            objectRevision = -1;
            send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: false, text: `Here you go, the ${what} is yours!` }));
            statsSenders.get(socket)?.();
            for (const update of shopSenders.values()) update(npcId);
          } else if (state === 'ready' && (message.opcode === Opcode.ChestPut || message.opcode === Opcode.ChestTake)) {
            const move = decodeChestMove(message.body);
            const player = players.get(socket);
            const objects = options.objects;
            const key = positionKey(move);
            if (!player?.state || !objects || !openChest || positionKey(openChest) !== key) continue;
            const dx = move.x + 0.5 - player.state.x, dy = move.y + 0.5 - (player.state.y + 1.6), dz = move.z + 0.5 - player.state.z;
            const moved = Math.hypot(dx, dy, dz) <= REACH && isChest(options.world.getLoadedBlock(move) ?? EMPTY) &&
              (message.opcode === Opcode.ChestPut ? objects.putInChest(player.userId, move.item, move) : objects.takeFromChest(player.userId, move.item, move));
            if (moved) objectRevision = -1;
            // Every viewer (including this one, even when nothing moved) gets the current contents.
            for (const [other, update] of chestSenders) if (moved || other === socket) update(key);
          } else if (state === 'ready' && message.opcode === Opcode.Use) {
            const use = decodePosition(message.body);
            const player = players.get(socket);
            if (!player?.state) continue;
            const dx = use.x + 0.5 - player.state.x, dy = use.y + 0.5 - (player.state.y + 1.6), dz = use.z + 0.5 - player.state.z;
            const type = options.world.getBlock(use);
            if (isTorch(type) && options.objects && Math.hypot(dx, dy, dz) <= REACH &&
                clearCombatSight({ x: player.state.x, y: player.state.y + 1.6, z: player.state.z },
                  { x: use.x + 0.5, y: use.y + 0.5, z: use.z + 0.5 }, p => options.world.getLoadedBlock(p), solid)) {
              const operation = transition(save => {
                if (!options.objects!.addItem('torch', { x: use.x, y: land(use.x, use.y, use.z), z: use.z })) {
                  throw new Error('Torch definition unavailable');
                }
                setBlock(use, EMPTY);
                objectRevision = -1;
                save(options.objects!.save());
                if (options.saveWorld) save(options.saveWorld());
              });
              void operation.catch(() => {});
              continue;
            }
            if (isChest(type) && options.objects && Math.hypot(dx, dy, dz) <= REACH) {
              openChest = { x: use.x, y: use.y, z: use.z };
              sendChest(positionKey(use));
              continue;
            }
            if (!isDoor(type) || Math.hypot(dx, dy, dz) > REACH) continue;
            const parts = doorParts(type);
            const other = { x: use.x, y: use.y + (parts.top ? -1 : 1), z: use.z };
            const otherType = options.world.getBlock(other);
            if (!isDoor(otherType) || doorParts(otherType).top === parts.top) continue;
            setBlock(use, doorType(parts.top, parts.axis, !parts.open, parts.edge));
            setBlock(other, doorType(!parts.top, parts.axis, !parts.open, parts.edge));
          } else if (state === 'ready' && message.opcode === Opcode.GetRegion) {
            const p = decodePosition(message.body);
            try {
              const region = options.world.getRegion(p);
              send(Opcode.Region, message.id, encodeRegion(region));
            } catch {
              send(Opcode.Error, message.id, Buffer.from('Region unavailable'));
            }
          } else {
            deny(message.id, 'Unexpected message');
            break;
          }
        }
      } catch {
        socket.destroy();
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      state = 'closed'; endTalk(); clearTimeout(timer); sockets.delete(socket); ready.delete(socket); npcSenders.delete(socket); shopSenders.delete(socket); chestSenders.delete(socket); questSenders.delete(socket); signSenders.delete(socket); statsSenders.delete(socket); goldSenders.delete(socket); objectSenders.delete(socket); timeSenders.delete(socket); talkEnders.delete(socket); npcTalkEnders.delete(socket); respawnSenders.delete(socket); awaitingRespawnReady.delete(socket);
      const player = players.get(socket);
      if (player) {
        if (!failed) savePlayer(player);
        players.delete(socket);
        if (![...players.values()].some(other => other.userId === player.userId)) recovery.disconnected(player.userId);
        playersChanged = true;
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 3847, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing TCP address');
  let lastBroadcast = 0;
  let lastSave = 0;
  let lastTime = 0;
  const syncTime = () => {
    lastTime = Date.now();
    for (const send of timeSenders.values()) { try { send(); } catch { /* Skip. */ } }
  };
  let lastTick = Date.now();
  let lastNpcBroadcast = 0;
  let lastSignBroadcast = 0;
  let lastGoldBroadcast = 0;
  const simulation = setInterval(() => {
    if (transitioning || failed) return;
    const now = Date.now();
    if (options.combat && options.npcs && options.objects) {
      for (const npc of options.npcs.all()) {
        const config = npcCombat.get(npc.id);
        if (!config) continue;
        const state = options.combat.ensure(config.key, config.maxHealth);
        if (state.health || now < state.respawnAt) continue;
        const combat = options.combat;
        const operation = transition(save => {
          if (!combat.respawn(config.key, now)) throw new Error('NPC respawn state changed');
          restoreNpcStock(options.world, options.objects!, npc.home);
          if (options.gold) npc.home.gold = rollNpcGold(options.lootRandom);
          options.npcs!.setAlive(npc.id, true);
          save(combat.save());
          save(options.saveWorld!());
        });
        void operation.catch(() => {});
        return;
      }
    }
    for (const [userId, time] of attackTimes) if (now - time >= 60000) attackTimes.delete(userId);
    if (options.stats) for (const userId of new Set([...players.values()].map(player => player.userId))) {
      if (recovery.due(userId, now)) options.stats.heal(userId, 1);
    }
    if (options.gold && options.stats) {
      const gold = options.gold, stats = options.stats;
      for (const [socket, player] of players) {
        if (!player.state || awaitingRespawnReady.has(socket) || stats.isDead(player.userId)) continue;
        const p = player.state;
        const center = { x: Math.floor(p.x / 16), y: Math.floor(p.y / 16), z: Math.floor(p.z / 16) };
        const drop = gold.near(center, 1).find(item =>
          Math.hypot(item.x + 0.5 - p.x, item.y + 0.5 - (p.y + 0.9), item.z + 0.5 - p.z) <= 1.5);
        if (!drop) continue;
        const amount = Math.min(drop.amount, 0xffffffff - stats.get(player.userId).gold);
        if (!amount) continue;
        const operation = transition(save => {
          if (!gold.take(drop.id, amount) || !stats.addGold(player.userId, amount)) throw new Error('Gold pickup changed');
          save(gold.save());
          save(stats.save());
        });
        void operation.catch(() => {});
        return;
      }
    }
    for (const population of groundMobs) {
      const { simulation: bearCombat, definition: bearDefinition, key: bearKey, compact: smallHuman } = population;
      if (!bearCombat || !bearDefinition || !options.combat || !options.stats) continue;
      const combat = options.combat, stats = options.stats;
      const candidates = new Map<string, Player>();
      for (const [socket, player] of players) {
        if (!player.state || awaitingRespawnReady.has(socket) || stats.isDead(player.userId)) continue;
        const previous = candidates.get(player.userId);
        if (!previous || player.moveOrder > previous.moveOrder) candidates.set(player.userId, player);
      }
      bearCombat.sweep(now);
      let plans = 0;
      for (const bear of bearCombat.active()) {
        const key = bearKey(bear.spawn.rx, bear.spawn.rz);
        const state = combat.ensure(key, bearDefinition.maxHealth);
        if (!state.health) {
          const spawnCell = { x: Math.floor(bear.spawn.x), y: Math.floor(bear.spawn.y), z: Math.floor(bear.spawn.z) };
          if (now >= state.respawnAt && bearCanStand(spawnCell, p => options.world.getLoadedBlock(p), solid, smallHuman)) {
            const operation = transition(save => {
              if (!combat.respawn(key, now)) throw new Error('Bear respawn state changed');
              bearCombat.reset(bear);
              save(combat.save());
            });
            void operation.catch(() => {});
            return;
          }
          continue;
        }
        let target: Player | undefined;
        const stopMoving = () => {
          if (bear.segment) {
            bear.path = [bear.segment.to];
            moveBear(bear, bearDefinition.speed * Math.min((now - lastTick) / 1000, 0.5),
              p => options.world.getLoadedBlock(p), solid);
          } else {
            bear.path = [];
            bear.actor.walking = false;
          }
        };
        let nearest = bearDefinition.detectionRange;
        for (const player of candidates.values()) {
          const p = player.state!;
          const distance = Math.hypot(p.x - bear.actor.x, p.y - bear.actor.y, p.z - bear.actor.z);
          if (distance <= nearest && Math.hypot(p.x - bear.spawn.x, p.z - bear.spawn.z) <= 24) {
            nearest = distance;
            target = player;
          }
        }
        if (!target?.state) {
          if (population.wander) {
            if (!bear.path.length && !bear.segment && now >= (bear.nextWander ?? 0) && plans < 4) {
              // Mill about near the spawn: try a few varied points (trees often block one) and pause between strolls.
              const tick = Math.floor(now / 1000);
              const getBlock = (p: Position) => options.world.getLoadedBlock(p);
              bear.nextWander = now + 2500 + (bear.spawn.id * 7919 + tick * 104729) % 3500;
              for (let attempt = 0; attempt < 6; attempt++) {
                const phase = bear.spawn.id * 2.4 + tick * 1.7 + attempt * 2.1;
                const radius = 2 + (bear.spawn.id + tick + attempt) % 5;
                const x = Math.floor(bear.spawn.x + Math.cos(phase) * radius);
                const z = Math.floor(bear.spawn.z + Math.sin(phase) * radius);
                const y = [0, 1, -1].map(offset => Math.floor(bear.actor.y) + offset)
                  .find(y => getBlock({ x, y: y - 1, z }) === population.surface &&
                    bearCanStand({ x, y, z }, getBlock, solid, smallHuman));
                if (y === undefined) continue;
                plans++;
                planBear(bear, { x: x + 0.5, y, z: z + 0.5 }, getBlock, solid);
                if (bear.path.length) break;
                if (plans >= 4) break;
              }
            }
            moveBear(bear, bearDefinition.speed * Math.min((now - lastTick) / 1000, 0.5),
              p => options.world.getLoadedBlock(p), solid);
          } else stopMoving();
          continue;
        }
        const from = { x: bear.actor.x, y: bear.actor.y + population.eyeHeight, z: bear.actor.z };
        const to = { x: target.state.x, y: target.state.y + 1, z: target.state.z };
        const inRange = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) <= bearDefinition.attack.reach;
        const visible = clearCombatSight(from, to, p => options.world.getLoadedBlock(p), solid);
        if (inRange && visible) {
          stopMoving();
          if (now >= bear.nextAttack) {
            bear.nextAttack = now + bearDefinition.attack.cooldownMs;
            const result = resolveAttack(bearDefinition.abilities, stats.get(target.userId), bearDefinition.attack, 1, options.random);
            const before = stats.get(target.userId);
            const victim = playerTarget(target);
            const report = (health: number) => {
              if (!victim) return;
              broadcastCombat({ kind: population.kind, id: bear.actor.id }, {
                ...victim, hit: result.hit, critical: result.critical,
                damage: result.hit ? before.health - health : 0, health, maxHealth: before.maxHealth
              }, from);
            };
            if (result.hit) {
              void damagePlayer(target, result.damage).then(report).catch(() => {});
              return;
            } else report(before.health);
          }
        } else {
          if (!bear.segment && now - bear.lastPlan >= 750 && plans < 4) {
            bear.lastPlan = now;
            plans++;
            planBear(bear, target.state, p => options.world.getLoadedBlock(p), solid);
          }
          moveBear(bear, bearDefinition.speed * Math.min((now - lastTick) / 1000, 0.5),
            p => options.world.getLoadedBlock(p), solid);
        }
      }
    }
    if (options.npcs) {
      let plans = 0;
      if (options.stats) for (const npc of options.npcs.all()) {
        const config = npcCombat.get(npc.id);
        if (!config?.definition.mob || npcTargets.has(npc.id) || !options.npcs.find(npc.id)) continue;
        let target: Player | undefined;
        let nearest = config.definition.detectionRange;
        for (const [socket, candidate] of players) {
          if (!candidate.state || awaitingRespawnReady.has(socket) || options.stats.isDead(candidate.userId)) continue;
          const p = candidate.state;
          const distance = Math.hypot(p.x - npc.x, p.y - npc.y, p.z - npc.z);
          if (distance <= nearest && Math.hypot(p.x - npc.home.spawnX - 0.5, p.z - npc.home.spawnZ - 0.5) <= 20) {
            nearest = distance;
            target = candidate;
          }
        }
        if (target) {
          npcTargets.set(npc.id, { userId: target.userId, lastSeen: now, lastPlan: 0, nextAttack: now });
          for (const end of npcTalkEnders.values()) end(npc.id);
        }
      }
      for (const [id, pursuit] of npcTargets) {
        const npc = options.npcs.find(id);
        const config = npcCombat.get(id);
        const target = [...players.entries()].filter(([socket, player]) =>
          player.userId === pursuit.userId && player.state && !awaitingRespawnReady.has(socket))
          .reduce<Player | undefined>((latest, [, candidate]) =>
            !latest || candidate.moveOrder > latest.moveOrder ? candidate : latest, undefined);
        if (!npc || !config || !target?.state || !options.stats || options.stats.isDead(target.userId) ||
            Math.hypot(target.state.x - npc.home.spawnX - 0.5, target.state.z - npc.home.spawnZ - 0.5) > 20 ||
            Math.hypot(target.state.x - npc.x, target.state.z - npc.z) >
              (config.definition.mob ? Math.max(16, config.definition.detectionRange + 4) : 16)) {
          options.npcs.stopPursuit(id);
          npcTargets.delete(id);
          continue;
        }
        const from = { x: npc.x, y: npc.y + 1.6, z: npc.z };
        const to = { x: target.state.x, y: target.state.y + 1, z: target.state.z };
        const visible = clearCombatSight(from, to, p => options.world.getLoadedBlock(p), solid);
        if (visible) pursuit.lastSeen = now;
        if (now - pursuit.lastSeen > 10000) {
          options.npcs.stopPursuit(id);
          npcTargets.delete(id);
          continue;
        }
        const weapon = config.definition.mob ? config.definition.attack : FISTS;
        const inRange = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) <= weapon.reach;
        if (now - pursuit.lastPlan >= 500 && plans < 4) {
          pursuit.lastPlan = now;
          plans++;
          options.npcs.pursue(id, inRange && visible ? npc : target.state, config.definition.speed);
        }
        if (!inRange || !visible || now < pursuit.nextAttack) continue;
        pursuit.nextAttack = now + weapon.cooldownMs;
        const result = resolveAttack(npc.home.abilities ?? config.definition.abilities, options.stats.get(target.userId), weapon, 1, options.random);
        const before = options.stats.get(target.userId);
        const victim = playerTarget(target);
        const report = (health: number) => {
          if (!victim) return;
          broadcastCombat({ kind: CombatTargetKind.Npc, id }, {
            ...victim, hit: result.hit, critical: result.critical,
            damage: result.hit ? before.health - health : 0, health, maxHealth: before.maxHealth
          }, from);
        };
        if (result.hit) {
          void damagePlayer(target, result.damage).then(report).catch(() => {});
          return;
        } else report(before.health);
      }
      options.npcs.tick(Math.min((now - lastTick) / 1000, 0.5));
      if (now - lastNpcBroadcast >= 100) {
        lastNpcBroadcast = now;
        for (const send of npcSenders.values()) { try { send(); } catch { /* Skip. */ } }
      }
    }
    lastTick = now;
    if (signsChanged || now - lastSignBroadcast >= 1000) {
      signsChanged = false;
      lastSignBroadcast = now;
      for (const send of signSenders.values()) { try { send(); } catch { /* Skip. */ } }
    }
    if (now - lastTime >= 10000) syncTime();
    for (const send of statsSenders.values()) { try { send(); } catch { /* Skip. */ } }
    if (now - lastGoldBroadcast >= 250) {
      lastGoldBroadcast = now;
      for (const send of goldSenders.values()) { try { send(); } catch { /* Skip. */ } }
    }
    for (const send of questSenders.values()) { try { send(); } catch { /* Skip. */ } }
    if (playersChanged && now - lastBroadcast >= 100) {
      playersChanged = false;
      lastBroadcast = now;
      for (const [socket, deliver] of ready) {
        const self = players.get(socket)?.userId;
        const others = new Map<string, Actor>();
        for (const player of players.values()) {
          const id = Number(player.userId);
          if (player.userId === self || !player.state || !Number.isSafeInteger(id) || id <= 0 || id > 0xffffffff) continue;
          others.set(player.userId, { id, ...player.state });
        }
        try { deliver([...others.values()].slice(0, 128)); } catch { /* Skip invalid state. */ }
      }
    }
    if (options.objects) {
      for (const player of players.values()) {
        if (player.state && !options.stats?.isDead(player.userId)) options.objects.attract(player.userId, player.state, now);
      }
    }
    if (options.objects && (options.objects.revision !== objectRevision)) {
      objectRevision = options.objects.revision;
      for (const send of objectSenders.values()) { try { send(); } catch { /* Skip. */ } }
    }
    if (now - lastSave >= 5000) {
      lastSave = now;
      for (const player of players.values()) savePlayer(player);
      void options.objects?.save().catch(() => {});
    }
  }, 50);
  return {
    server,
    port: address.port,
    syncTime,
    async addInventory(userId, kind, id, quantity = 1) {
      const objects = options.objects;
      if (closing || failed) throw new Error('Server is shutting down or unavailable');
      if (!objects) throw new Error('Inventory is unavailable');
      if (!userId || !Number.isSafeInteger(id) || id < 0 ||
          (kind === 'block' ? id >= BLOCK_DEF || !options.textures.blocks.some(block => block.id === id) :
            kind !== 'object' || !objectsById.has(id))) {
        throw new Error('Unknown block or object ID');
      }
      if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error('Quantity must be a positive integer');
      if (quantity > MAX_INVENTORY - objects.inventory(userId).length) {
        throw new Error('Inventory is full or does not have enough space');
      }
      await transition(save => {
        for (let i = 0; i < quantity; i++) {
          const added = kind === 'block' ? objects.createBlock(id, userId) : objects.createItem(id, { userId });
          if (!added) throw new Error('Could not add inventory item');
        }
        objectRevision = -1;
        save(objects.save());
      }, () => {
        for (const [socket, player] of players) if (player.userId === userId) objectSenders.get(socket)?.();
      });
    },
    // Adds gold to a player (by user id), online or not, and refreshes their clients' stats.
    async addGold(userId, amount) {
      const stats = options.stats;
      if (closing || failed) throw new Error('Server is shutting down or unavailable');
      if (!stats) throw new Error('Player stats are unavailable');
      if (!userId) throw new Error('Unknown player');
      if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Quantity must be a positive integer');
      let total = 0;
      await transition(save => {
        if (!stats.addGold(userId, amount)) throw new Error('Gold would exceed the maximum of 4294967295');
        total = stats.get(userId).gold;
        save(stats.save());
      }, () => {
        for (const [socket, player] of players) if (player.userId === userId) statsSenders.get(socket)?.();
      });
      return total;
    },
    // Hurts an online player (by login); returns their remaining health, or undefined when not online.
    async damage(login: string, amount: number): Promise<number | undefined> {
      const account = [...players.values()].find(p => p.login === login);
      if (!account || !options.stats) return undefined;
      return damagePlayer(account, amount);
    },
    async close() {
      closing = true;
      clearInterval(simulation);
      for (const socket of sockets) socket.pause();
      await Promise.allSettled(transitions);
      if (!failed) for (const player of players.values()) savePlayer(player);
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      for (const socket of sockets) socket.destroy();
      await closed;
      await Promise.allSettled(authentications);
      await Promise.allSettled(saves);
      if (!failed) await options.objects?.save().catch(() => {});
    }
  };
}
