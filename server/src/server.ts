import { createServer, type Socket, type Server } from 'node:net';
import { Decoder, Opcode, frame, decodeLogin, decodePosition, encodeRegion, encodeTextures, encodeEntities,
  encodeActors, type Position, type BlockTexture, type EntityTexture } from '@adv/protocol';
import { Vampires } from './vampires.js';
import type { User } from './database.js';
import type { WorldStore } from './world.js';

interface Options {
  world: WorldStore;
  authenticate(login: string, password: string): Promise<User | null>;
  port?: number;
  textures: { blocks: BlockTexture[]; entities: EntityTexture[] };
}

export async function startServer(options: Options): Promise<{
  server: Server;
  port: number;
  close(): Promise<void>;
}> {
  const sockets = new Set<Socket>();
  const authentications = new Set<Promise<void>>();
  let authenticating = 0;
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
                state = 'ready';
                send(Opcode.Welcome, message.id, Buffer.from(user.displayName));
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
          } else if (state === 'ready' && message.opcode === Opcode.GetRegion) {
            const p = decodePosition(message.body);
            try {
              send(Opcode.Region, message.id, encodeRegion(options.world.getRegion(p)));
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
    socket.on('close', () => { state = 'closed'; clearTimeout(timer); sockets.delete(socket); viewers.delete(socket); });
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
  const simulation = setInterval(() => {
    const now = Date.now();
    for (const [socket, viewer] of viewers) if (now - viewer.updated > 5000) viewers.delete(socket);
    vampires.update([...viewers.values()].map(viewer => viewer.center), Math.min((now - previousTick) / 1000, 0.1));
    previousTick = now;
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
    }
  };
}
