import { createServer, type Socket, type Server } from 'node:net';
import { Decoder, Opcode, frame, decodeLogin, decodePosition, decodePlayerState, encodeRegion, encodeTextures,
  encodeEntities, encodeActors, encodeNpcs, encodeSigns, decodePlaceSign, decodeHitSign, MAX_SIGNS_SENT, signCells, encodeWelcome, encodeWorldObjects, encodeInventory, encodeObjectDefs, decodeHit, decodePlace, encodeBlockChange, decodeHold, encodeHold, encodeTime, encodeStats, encodeObjectLabels, encodeNpcSay, encodeNpcInventory, decodeNpcPurchase, decodeNpcGive, encodeQuests, decodeSelectQuest, MAX_INVENTORY, BLOCK_DEF,
  HITS_TO_BREAK, EMPTY, isDoor, doorType, doorParts, type Position, type PlayerState, type Actor, type BlockTexture,
  type EntityTexture } from '@adv/protocol';
import type { User } from './database.js';
import { SNOW, type WorldStore } from './world.js';
import type { Npcs } from './npcs.js';
import type { PlayerStatsStore } from './stats.js';
import type { QuestProgress } from './quest-progress.js';
import { BLOCK_TOOLS, type ObjectStore } from './objects.js';
import { dropPosition } from './drop.js';
import { forestBears } from './bears.js';

const REACH = 7;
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
  port?: number;
  textures: { blocks: BlockTexture[]; entities: EntityTexture[]; objects?: EntityTexture[] };
}

interface Player { userId: string; login: string; state?: PlayerState; unsaved: boolean }

export async function startServer(options: Options): Promise<{
  server: Server;
  port: number;
  syncTime(): void;
  damage(login: string, amount: number): number | undefined;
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
  const shopSenders = new Map<Socket, (npc: number) => void>();
  const questSenders = new Map<Socket, () => void>();
  // A dead player (health zero) can no longer act: the game is over for them.
  const ACTIONS = new Set([Opcode.Move, Opcode.Hit, Opcode.Place, Opcode.PlaceSign, Opcode.HitSign, Opcode.Use, Opcode.Drop, Opcode.Hold, Opcode.TalkNpc, Opcode.TakeNpcItem, Opcode.BuyNpcItem, Opcode.GiveNpcItem]);
  const nonSolid = new Set(options.textures.blocks.filter(block => block.solid === false).map(block => block.id));
  const objectDefs = options.textures.objects ?? [];
  const objectDefBody = objectDefs.length ? encodeObjectDefs(objectDefs) : undefined;
  const hits = new Map<string, { count: number; last: number }>();
  const solid = (type: number) => type !== EMPTY && !nonSolid.has(type);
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
  const setBlock = (p: Position, type: number) => {
    options.world.setBlock(p, type);
    const change = frame(Opcode.BlockChange, 1, encodeBlockChange({ x: p.x, y: p.y, z: p.z, type }));
    for (const other of players.keys()) if (!other.destroyed && other.writableLength <= 1024 * 1024) other.write(change);
  };
  let playersChanged = false;
  let objectRevision = -1;
  let authenticating = 0;
  const savePlayer = (player: Player) => {
    if (!options.positions || !player.state || !player.unsaved) return;
    player.unsaved = false;
    const operation = options.positions.save(player.userId, player.state).catch(() => { player.unsaved = true; });
    saves.add(operation);
    void operation.finally(() => saves.delete(operation));
  };
  const textureBody = encodeTextures(options.textures.blocks);
  const entityBody = encodeEntities(options.textures.entities);
  const bearsEnabled = options.textures.entities.some(entity => entity.name === 'bear' && entity.type === 'bear');
  const server = createServer(socket => {
    if (sockets.size >= 64) { socket.destroy(); return; }
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    const decoder = new Decoder();
    let state: 'login' | 'authenticating' | 'ready' | 'closed' = 'login';
    // The NPC this player is being offered an item by; it stands still until the offer is answered.
    let talkingTo: number | undefined;
    const endTalk = () => { if (talkingTo !== undefined) options.npcs?.setTalking(talkingTo, false); talkingTo = undefined; };
    let credits = 256;
    let lastRefill = Date.now();
    const timer = setTimeout(() => socket.destroy(), 10000);
    const send = (opcode: Opcode, id: number, body: Buffer) => {
      if (socket.destroyed || socket.writableEnded) return;
      if (socket.writableLength > 1024 * 1024) { socket.destroy(); return; }
      socket.write(frame(opcode, id, body));
    };
    const deny = (id: number, message: string) => {
      state = 'closed';
      socket.end(frame(Opcode.Error, id, Buffer.from(message)));
      // Do not allow a peer that stops reading to keep this connection alive.
      timer.refresh();
    };
    const sendShop = (npcId: number) => {
      if (talkingTo !== npcId) return;
      const npc = options.npcs?.find(npcId);
      if (!npc) return;
      const stock = npc.home.gives ? [{ id: 1, ...npc.home.gives }] : npc.home.stock ?? [];
      const home = options.world.npcHomes.indexOf(npc.home) + 1;
      const gifts = options.objects?.npcInventory(home) ?? [];
      send(Opcode.NpcInventory, 1, encodeNpcInventory({ npc: npcId, items: [...stock.map(item => ({
        id: item.id, def: item.object, cost: item.cost ?? 0,
        name: item.label ?? objectDefs[item.object]?.name ?? 'Unknown object'
      })), ...gifts.map(item => ({ id: item.id, def: item.def, cost: 0,
        name: item.label ?? ((item.def & BLOCK_DEF) ? `Block ${item.def & ~BLOCK_DEF}` : objectDefs[item.def]?.name ?? 'Unknown object') }))] }));
    };
    shopSenders.set(socket, sendShop);
    socket.on('data', data => {
      try {
        const messages = decoder.push(data);
        for (const message of messages) {
          const now = Date.now();
          credits = Math.min(256, credits + (now - lastRefill) * 0.064);
          lastRefill = now;
          if (--credits < 0) { socket.destroy(); break; }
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
                if (socket.destroyed || state !== 'authenticating') return;
                state = 'ready';
                players.set(socket, { userId: user.id, login: credentials.login, state: saved ?? undefined, unsaved: false });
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
                  let previousProgress: number[] | undefined;
                  const sendQuests = () => {
                    const player = players.get(socket);
                    if (!player) return;
                    options.questProgress!.update(player.userId, player.state, undefined, options.world, options.objects);
                    const quests = options.questProgress!.snapshot(player.userId, step => {
                      if (step.type === 'find-town') {
                        const town = options.world.getTown(step.target);
                        return town ? { x: town.x + town.width / 2, z: town.z + town.length / 2 } : undefined;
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
                      const changes = previousProgress ? quests.filter(q => q.progress > previousProgress![q.id]) : [];
                      if (changes.length) {
                        for (const change of changes) {
                          const recentSteps = options.questProgress!.definitions[change.id].steps
                            .slice(previousProgress![change.id], change.progress).map(step => step.text);
                          send(Opcode.Quests, 1, encodeQuests(quests.map(q => q.id === change.id ? { ...q, recentSteps } : q)));
                        }
                      } else send(Opcode.Quests, 1, body);
                    }
                    previousProgress = quests.map(q => q.progress);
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
                  let lastStats = '';
                  const sendStats = () => {
                    const body = encodeStats(stats.get(user.id));
                    const text = body.toString('base64');
                    if (text !== lastStats) { lastStats = text; send(Opcode.Stats, 1, body); }
                  };
                  statsSenders.set(socket, sendStats);
                  sendStats();
                }
                if (options.objects && objectDefBody) {
                  const objects = options.objects;
                  objects.ensureStarterItems(user.id, objectDefs);
                  send(Opcode.ObjectDefs, 1, objectDefBody);
                  let lastWorld = '', lastInventory = '', lastHeld = -1, lastLabels = '';
                  objectSenders.set(socket, () => {
                    const player = players.get(socket);
                    if (!player) return;
                    const items = objects.inventory(player.userId);
                    const inventory = encodeInventory(items).toString('base64');
                    if (inventory !== lastInventory) { lastInventory = inventory; send(Opcode.Inventory, 1, Buffer.from(inventory, 'base64')); }
                    const held = objects.heldBy(player.userId);
                    if (held !== lastHeld) { lastHeld = held; send(Opcode.Hold, 1, encodeHold(held)); }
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
          } else if (state === 'ready' && ACTIONS.has(message.opcode) && options.stats?.isDead(players.get(socket)?.userId ?? '')) {
            continue;
          } else if (state === 'ready' && message.opcode === Opcode.GetTextures && message.body.length === 0) {
            send(Opcode.Textures, message.id, textureBody);
          } else if (state === 'ready' && message.opcode === Opcode.GetEntities && message.body.length === 0) {
            send(Opcode.Entities, message.id, entityBody);
          } else if (state === 'ready' && message.opcode === Opcode.GetActors) {
            const center = decodePosition(message.body);
            send(Opcode.Actors, message.id, encodeActors([]));
            send(Opcode.Bears, 1, encodeActors(bearsEnabled ? forestBears(options.world, center) : []));
          } else if (state === 'ready' && message.opcode === Opcode.Move) {
            const player = players.get(socket);
            if (!player) throw new Error('Missing player');
            const previous = player.state;
            player.state = decodePlayerState(message.body);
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
            if (player) options.objects?.setHeld(player.userId, decodeHold(message.body));
            objectRevision = -1;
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
            if (BLOCK_TOOLS.get(type) !== tool) continue;
            const now = Date.now();
            const key = `${hit.x},${hit.y},${hit.z}`;
            for (const [k, v] of hits) if (now - v.last > HIT_MEMORY_MS) hits.delete(k);
            const entry = hits.get(key) ?? { count: 0, last: now };
            entry.count++;
            entry.last = now;
            hits.set(key, entry);
            if (entry.count < HITS_TO_BREAK) continue;
            hits.delete(key);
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
            if (!player?.state || !objects || (kind !== 'door' && kind !== 'snowcap')) continue;
            const dx = place.x + 0.5 - player.state.x, dy = place.y + 1 - (player.state.y + 1.6), dz = place.z + 0.5 - player.state.z;
            if (Math.hypot(dx, dy, dz) > REACH) continue;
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
            if (!player?.state || !objects || !sign || objects.toolOf(player.userId, hit.item) !== 'hammer') continue;
            const cells = signCells(sign);
            const near = cells.some(c => Math.hypot(c.x + 0.5 - player.state!.x, c.y + 0.5 - (player.state!.y + 1.6), c.z + 0.5 - player.state!.z) <= REACH);
            if (!near) continue;
            const now = Date.now();
            const key = `sign:${sign.id}`;
            for (const [k, v] of hits) if (now - v.last > HIT_MEMORY_MS) hits.delete(k);
            const entry = hits.get(key) ?? { count: 0, last: now };
            entry.count++;
            entry.last = now;
            hits.set(key, entry);
            if (entry.count < HITS_TO_BREAK) continue;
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
            if (!player?.state || !npc) continue;
            if (Math.hypot(npc.x - player.state.x, npc.home.y + 1 - player.state.y, npc.z - player.state.z) > REACH) {
              if (talkingTo === npcId) send(Opcode.NpcSay, 1, encodeNpcSay({ npc: npcId, offer: true, text: 'You are too far away.' }));
              continue;
            }
            const stock = npc.home.gives ? [{ id: 1, ...npc.home.gives }] : npc.home.stock ?? [];
            const home = options.world.npcHomes.indexOf(npc.home) + 1;
            const gifts = options.objects?.npcInventory(home) ?? [];
            if (message.opcode === Opcode.TalkNpc) {
              const text = stock.length ? `Hello, traveller! Would you like the ${stock[0].label ?? objectDefs[stock[0].object]?.name ?? 'object'}?` : 'Hello, traveller!';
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
            const what = gives?.label ?? objectDefs[gives?.object ?? -1]?.name ?? 'object';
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
          } else if (state === 'ready' && message.opcode === Opcode.Use) {
            const use = decodePosition(message.body);
            const player = players.get(socket);
            if (!player?.state) continue;
            const dx = use.x + 0.5 - player.state.x, dy = use.y + 0.5 - (player.state.y + 1.6), dz = use.z + 0.5 - player.state.z;
            const type = options.world.getBlock(use);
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
      state = 'closed'; endTalk(); clearTimeout(timer); sockets.delete(socket); ready.delete(socket); npcSenders.delete(socket); shopSenders.delete(socket); questSenders.delete(socket); signSenders.delete(socket); statsSenders.delete(socket); objectSenders.delete(socket); timeSenders.delete(socket);
      const player = players.get(socket);
      if (player) { savePlayer(player); players.delete(socket); playersChanged = true; }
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
  const simulation = setInterval(() => {
    const now = Date.now();
    if (options.npcs) {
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
      for (const player of players.values()) if (player.state) options.objects.attract(player.userId, player.state, now);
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
    // Hurts an online player (by login); returns their remaining health, or undefined when not online.
    damage(login: string, amount: number): number | undefined {
      const player = [...players.values()].find(p => p.login === login);
      return player && options.stats ? options.stats.damage(player.userId, amount) : undefined;
    },
    async close() {
      clearInterval(simulation);
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      for (const socket of sockets) socket.destroy();
      await closed;
      await Promise.allSettled(authentications);
      await Promise.allSettled(saves);
      await options.objects?.save().catch(() => {});
    }
  };
}
