import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { Decoder, Opcode, REGION_SIZE, MAX_COORD, frame, encodeLogin, encodePosition,
  decodeRegion, decodeTextures, decodeEntities, positionKey, type Position, type Region,
  type BlockTexture, type EntityTexture } from '@adv/protocol';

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
  private nextId = 4;
  private ready = false;
  private lastCenter = '';

  constructor(private readonly port = 3847) { super(); }

  get connected(): boolean { return this.ready; }

  async login(login: string, password: string): Promise<{
    displayName: string; textures: BlockTexture[]; entities: EntityTexture[]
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
      let failure: string | undefined;
      const timer = setTimeout(() => socket.destroy(new Error('Login timed out')), 10000);
      socket.on('connect', () => {
        socket.write(frame(Opcode.Login, 1, body), () => body.fill(0));
      });
      socket.on('data', data => {
        try {
          for (const message of decoder.push(data)) {
            if (!authenticated) {
              if (!welcomed) {
                if (message.id !== 1) throw new Error('Invalid login response');
                if (message.opcode === Opcode.Error) throw new Error(message.body.toString('utf8'));
                if (message.opcode !== Opcode.Welcome || message.body.length > 256) throw new Error('Invalid login response');
                displayName = message.body.toString('utf8');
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
                  clearTimeout(timer);
                  resolve({ displayName, textures, entities });
                }
              }
            } else {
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

  move(position: Position): void {
    const limit = (MAX_COORD - VIEW_RADIUS) * REGION_SIZE;
    if (!position || ![position.x, position.y, position.z].every(v => Number.isFinite(v) && Math.abs(v) <= limit)) {
      throw new Error('Invalid world position');
    }
    if (!this.ready) throw new Error('Not connected');
    const center = positionKey({
      x: Math.floor(position.x / REGION_SIZE),
      y: Math.floor(position.y / REGION_SIZE),
      z: Math.floor(position.z / REGION_SIZE)
    });
    if (center === this.lastCenter) return;
    this.lastCenter = center;
    this.wanted = new Map(surroundingRegions(position).map(p => [positionKey(p), p]));
    for (const key of this.cache.keys()) if (!this.wanted.has(key)) this.cache.delete(key);
    this.pump();
  }

  private pump(): void {
    if (!this.ready || !this.socket) return;
    const inFlight = new Set([...this.pending.values()].map(request => request.key));
    for (const [key, p] of this.wanted) {
      if (this.pending.size >= MAX_IN_FLIGHT) break;
      if (this.cache.has(key) || inFlight.has(key)) continue;
      const id = this.nextId++;
      if (this.nextId > 0xffffffff) this.nextId = 4;
      const timer = setTimeout(() => this.socket?.destroy(new Error('Region request timed out')), REQUEST_TIMEOUT);
      this.pending.set(id, { key, timer });
      this.socket.write(frame(Opcode.GetRegion, id, encodePosition(p)));
    }
  }

  disconnect(): void { this.socket?.destroy(); }
}
