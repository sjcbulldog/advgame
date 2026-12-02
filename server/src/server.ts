import { createServer, type Socket, type Server } from 'node:net';
import { Decoder, Opcode, frame, decodeLogin, decodePosition, decodePlayerState, encodeRegion, encodeTextures,
  encodeEntities, encodeActors, encodeWelcome, encodeWorldObjects, encodeInventory, encodeObjectDefs, decodeHit, encodeBlockChange, decodeHold, encodeHold,
  HITS_TO_BREAK, EMPTY, type Position, type PlayerState, type Actor, type BlockTexture,
  type EntityTexture } from '@adv/protocol';
import { Vampires } from './vampires.js';
import type { User } from './database.js';
import type { WorldStore } from './world.js';
import { BLOCK_TOOLS, type ObjectStore } from './objects.js';

const REACH = 7;
const HIT_MEMORY_MS = 5000;

interface Options {
  world: WorldStore;
  authenticate(login: string, password: string): Promise<User | null>;
  positions?: {
    load(userId: string): Promise<PlayerState | null>;
    save(userId: string, state: PlayerState): Promise<void>;
  };
  objects?: ObjectStore;
  port?: number;
  textures: { blocks: BlockTexture[]; entities: EntityTexture[]; objects?: EntityTexture[] };
}

interface Player { userId: string; state?: PlayerState; unsaved: boolean }

export async function startServer(options: Options): Promise<{
  server: Server;
  port: number;
  close(): Promise<void>;
}> {
  const sockets = new Set<Socket>();
  const authentications = new Set<Promise<void>>();
  const saves = new Set<Promise<void>>();
  const players = new Map<Socket, Player>();
  const ready = new Map<Socket, (actors: Actor[]) => void>();
  const objectSenders = new Map<Socket, () => void>();
  const nonSolid = new Set(options.textures.blocks.filter(block => block.solid === false).map(block => block.id));
  const objectDefs = options.textures.objects ?? [];
  const objectDefBody = objectDefs.length ? encodeObjectDefs(objectDefs) : undefined;
  const hits = new Map<string, { count: number; last: number }>();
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
  const vampires = new Vampires(options.world.seed);
  const hasVampires = options.textures.entities.some(entity => entity.name === 'vampire' && entity.type === 'human');
  const viewers = new Map<Socket, { center: Position; updated: number }>();
  const server = createServer(socket => {
    if (sockets.size >= 64) { socket.destroy(); return; }
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    const decoder = new Decoder();
    let state: 'login' | 'authenticating' | 'ready' | 'closed' = 'login';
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
                players.set(socket, { userId: user.id, state: saved ?? undefined, unsaved: false });
                let lastSent = '';
                ready.set(socket, actors => {
                  const body = encodeActors(actors);
                  const key = actors.length ? body.toString('base64') : '';
                  if (key === lastSent) return;
                  lastSent = key;
                  send(Opcode.Players, 1, body);
                });
                playersChanged = true;
                send(Opcode.Welcome, message.id, encodeWelcome(user.displayName, saved ?? undefined));
                if (options.objects && objectDefBody) {
                  const objects = options.objects;
                  send(Opcode.ObjectDefs, 1, objectDefBody);
                  let lastWorld = '', lastInventory = '', lastHeld = -1;
                  objectSenders.set(socket, () => {
                    const player = players.get(socket);
                    if (!player) return;
                    const inventory = encodeInventory(objects.inventory(player.userId)).toString('base64');
                    if (inventory !== lastInventory) { lastInventory = inventory; send(Opcode.Inventory, 1, Buffer.from(inventory, 'base64')); }
                    const held = objects.heldBy(player.userId);
                    if (held !== lastHeld) { lastHeld = held; send(Opcode.Hold, 1, encodeHold(held)); }
                    if (!player.state) return;
                    const center = { x: Math.floor(player.state.x / 16), y: Math.floor(player.state.y / 16), z: Math.floor(player.state.z / 16) };
                    const world = encodeWorldObjects(objects.near(center, 2)).toString('base64');
                    if (world !== lastWorld) { lastWorld = world; send(Opcode.WorldObjects, 1, Buffer.from(world, 'base64')); }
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
          } else if (state === 'ready' && message.opcode === Opcode.GetTextures && message.body.length === 0) {
            send(Opcode.Textures, message.id, textureBody);
          } else if (state === 'ready' && message.opcode === Opcode.GetEntities && message.body.length === 0) {
            send(Opcode.Entities, message.id, entityBody);
          } else if (state === 'ready' && message.opcode === Opcode.GetActors) {
            const center = decodePosition(message.body);
            if (hasVampires) viewers.set(socket, { center, updated: Date.now() });
            vampires.update([...viewers.values()].map(viewer => viewer.center), 0);
            send(Opcode.Actors, message.id, encodeActors(vampires.snapshot(center)));
          } else if (state === 'ready' && message.opcode === Opcode.Move) {
            const player = players.get(socket);
            if (!player) throw new Error('Missing player');
            const previous = player.state;
            player.state = decodePlayerState(message.body);
            player.unsaved = true;
            playersChanged = true;
            options.objects?.pickup(player.userId, player.state, previous);
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.Hold) {
            const player = players.get(socket);
            if (player) options.objects?.setHeld(player.userId, decodeHold(message.body));
            objectRevision = -1;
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
            options.world.setBlock(hit, EMPTY);
            const land = (x: number, y: number, z: number) => {
              for (let i = 0; i < 256; i++) {
                const below = options.world.getBlock({ x, y: y - 1, z });
                if (below !== EMPTY && !nonSolid.has(below)) break;
                y--;
              }
              return y;
            };
            objects.settleAbove(hit, land);
            objects.addBlock(type, { x: hit.x, y: land(hit.x, hit.y, hit.z), z: hit.z });
            const change = frame(Opcode.BlockChange, 1, encodeBlockChange({ x: hit.x, y: hit.y, z: hit.z, type: EMPTY }));
            for (const other of players.keys()) if (!other.destroyed && other.writableLength <= 1024 * 1024) other.write(change);
            objectRevision = -1;
          } else if (state === 'ready' && message.opcode === Opcode.GetRegion) {
            const p = decodePosition(message.body);
            try {
              const region = options.world.getRegion(p);
              options.objects?.populate(region, options.world.seed, type => !nonSolid.has(type));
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
      state = 'closed'; clearTimeout(timer); sockets.delete(socket); viewers.delete(socket); ready.delete(socket); objectSenders.delete(socket);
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
  let previousTick = Date.now();
  let lastBroadcast = 0;
  let lastSave = 0;
  const simulation = setInterval(() => {
    const now = Date.now();
    for (const [socket, viewer] of viewers) if (now - viewer.updated > 5000) viewers.delete(socket);
    vampires.update([...viewers.values()].map(viewer => viewer.center), Math.min((now - previousTick) / 1000, 0.1));
    previousTick = now;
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
