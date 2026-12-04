export type CaveSize = 'small' | 'medium' | 'large';
export interface CaveSite {
  x: number; z: number; ground: number; size: CaveSize;
  radius: number; height: number; centerX: number; floor: number;
}

export const CAVE_CELL = 64;
const TUNNEL_LENGTH = 8;
const ROOM_OFFSET_X = 22;
const ROOM_OFFSET_Z = 15;
const ROOM_RADIUS = 7;
const ROOM_HEIGHT = 6;
const DEEP_X = 64;
const DEEP_Z = -33;
const DEEP_SPACING = 24;
const DEEP_COLUMNS = 4;
const DEEP_ROWS = 5;
const DEEP_RADIUS = 10;
const DEEP_HEIGHT = 8;
const DEEP_DROP = 24;
const RAMP_START = 28;
const RAMP_END = DEEP_X - DEEP_RADIUS;
const sizes: Record<CaveSize, { radius: number; height: number }> = {
  small: { radius: 3, height: 3 },
  medium: { radius: 5, height: 4 },
  large: { radius: 8, height: 5 }
};
export const CAVE_MAX_X_OFFSET = 23 + TUNNEL_LENGTH + sizes.large.radius + DEEP_X + (DEEP_COLUMNS - 1) * DEEP_SPACING + DEEP_RADIUS;
export const CAVE_MIN_Z_OFFSET = 16 + DEEP_Z - DEEP_RADIUS;
export const CAVE_MAX_Z_OFFSET = 47 + DEEP_Z + (DEEP_ROWS - 1) * DEEP_SPACING + DEEP_RADIUS;

function hash(x: number, z: number, seed: number, salt: number): number {
  let value = (Math.imul(x, 668265263) ^ Math.imul(z, 374761393) ^ Math.imul(seed, 1274126177) ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 1103515245) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

function inChamber(site: CaveSite, x: number, z: number): boolean {
  const dx = x - site.centerX, dz = z - site.z;
  return dx * dx + dz * dz <= site.radius * site.radius;
}

export function caveBounds(site: CaveSite): { minX: number; maxX: number; minZ: number; maxZ: number; minY: number; maxY: number } {
  return {
    minX: site.x, maxX: site.centerX + (site.size === 'large' ? DEEP_X + (DEEP_COLUMNS - 1) * DEEP_SPACING + DEEP_RADIUS : site.radius),
    minZ: site.z + (site.size === 'large' ? DEEP_Z - DEEP_RADIUS : -site.radius),
    maxZ: site.z + (site.size === 'large' ? DEEP_Z + (DEEP_ROWS - 1) * DEEP_SPACING + DEEP_RADIUS : site.radius),
    minY: site.floor - (site.size === 'large' ? DEEP_DROP + 2 : 1),
    maxY: site.floor + (site.size === 'large' ? ROOM_HEIGHT : site.height)
  };
}

function roomOffset(site: CaveSite, x: number, z: number): number | undefined {
  for (const sign of [-1, 1]) {
    const dx = x - site.centerX - ROOM_OFFSET_X, dz = z - site.z - sign * ROOM_OFFSET_Z;
    if (dx * dx + dz * dz <= ROOM_RADIUS * ROOM_RADIUS) return sign;
  }
  return undefined;
}

function inPassage(site: CaveSite, x: number, z: number): boolean {
  const dx = x - site.centerX, dz = z - site.z;
  for (const sign of [-1, 1]) {
    const t = (dx * ROOM_OFFSET_X + dz * sign * ROOM_OFFSET_Z) / (ROOM_OFFSET_X ** 2 + ROOM_OFFSET_Z ** 2);
    if (t >= 0 && t <= 1 && (dx - t * ROOM_OFFSET_X) ** 2 + (dz - t * sign * ROOM_OFFSET_Z) ** 2 <= 2.25) return true;
  }
  return false;
}

function chamberHeight(site: CaveSite, x: number, z: number): number {
  if (site.size === 'large' && roomOffset(site, x, z) !== undefined) return ROOM_HEIGHT;
  if (inChamber(site, x, z)) return site.height;
  return site.size === 'large' && inPassage(site, x, z) ? 4 : 0;
}

interface DeepColumn { dx: number; dz: number; room: boolean; passage: boolean }
function deepColumn(site: CaveSite, x: number, z: number): DeepColumn | undefined {
  const rx = x - site.centerX - DEEP_X, rz = z - site.z - DEEP_Z;
  const column = Math.max(0, Math.min(DEEP_COLUMNS - 1, Math.round(rx / DEEP_SPACING)));
  const row = Math.max(0, Math.min(DEEP_ROWS - 1, Math.round(rz / DEEP_SPACING)));
  const dx = rx - column * DEEP_SPACING, dz = rz - row * DEEP_SPACING;
  const room = dx * dx + dz * dz <= DEEP_RADIUS * DEEP_RADIUS;
  const passage = (Math.abs(dz) <= 1 && rx >= 0 && rx <= (DEEP_COLUMNS - 1) * DEEP_SPACING) ||
    (Math.abs(dx) <= 1 && rz >= 0 && rz <= (DEEP_ROWS - 1) * DEEP_SPACING);
  return room || passage ? { dx, dz, room, passage } : undefined;
}

function rampFloor(site: CaveSite, x: number, z: number): number | undefined {
  const dx = x - site.centerX;
  if (dx < RAMP_START || dx > RAMP_END || Math.abs(z - site.z - ROOM_OFFSET_Z) > 1) return undefined;
  return site.floor - Math.floor((dx - RAMP_START) * DEEP_DROP / (RAMP_END - RAMP_START));
}

// Cheap horizontal bounds let region generation ignore distant cave cells before checking terrain.
export function caveCellBounds(cx: number, cz: number, seed: number) {
  if (hash(cx, cz, seed, 0x746e6c) % 3 === 0) return undefined;
  const x = cx * CAVE_CELL + 8 + hash(cx, cz, seed, 1) % 16;
  const z = cz * CAVE_CELL + 16 + hash(cx, cz, seed, 2) % 32;
  const size: CaveSize = (['small', 'medium', 'large'] as const)[hash(cx, cz, seed, 3) % 3];
  if (size === 'large' && !largeCell(cx, cz)) return undefined;
  const { radius, height } = sizes[size];
  return caveBounds({ x, z, ground: 0, size, radius, height, centerX: x + TUNNEL_LENGTH + radius, floor: 0 });
}

// Large networks occupy several cells; spacing their origins prevents them overlapping each other.
function largeCell(cx: number, cz: number): boolean {
  return (cx + 1) % 4 === 0 && cz % 3 === 0;
}

export function caveSite(cx: number, cz: number, seed: number,
  groundAt: (x: number, z: number, seed: number) => number,
  nearBuilding: (x: number, z: number, seed: number) => boolean): CaveSite | undefined {
  const value = hash(cx, cz, seed, 0x746e6c);
  if (value % 3 === 0) return undefined;
  const x = cx * CAVE_CELL + 8 + hash(cx, cz, seed, 1) % 16;
  const z = cz * CAVE_CELL + 16 + hash(cx, cz, seed, 2) % 32;
  if (Math.abs(x) < 32 && Math.abs(z) < 32) return undefined;
  const size: CaveSize = (['small', 'medium', 'large'] as const)[hash(cx, cz, seed, 3) % 3];
  if (size === 'large' && !largeCell(cx, cz)) return undefined;
  const { radius, height } = sizes[size];
  const ground = groundAt(x, z, seed);
  const site: CaveSite = { x, z, ground, size, radius, height, centerX: x + TUNNEL_LENGTH + radius, floor: ground + 1 - TUNNEL_LENGTH };
  for (let dx = 0; dx <= TUNNEL_LENGTH; dx++) {
    const top = groundAt(x + dx, z, seed);
    if (top < 2 || nearBuilding(x + dx, z, seed) ||
        (dx >= 4 && top < ground + 1 - dx + 3)) return undefined;
  }
  const upperRadius = size === 'large' ? ROOM_OFFSET_Z + ROOM_RADIUS : radius;
  const upperMaxX = site.centerX + (size === 'large' ? ROOM_OFFSET_X + ROOM_RADIUS : radius);
  for (let wz = site.z - upperRadius; wz <= site.z + upperRadius; wz++) {
    for (let wx = site.x; wx <= upperMaxX; wx++) {
      const chamber = chamberHeight(site, wx, wz);
      if (!chamber) continue;
      if (nearBuilding(wx, wz, seed) || groundAt(wx, wz, seed) < Math.max(2, site.floor + chamber)) return undefined;
    }
  }
  if (size === 'large') {
    const bounds = caveBounds(site);
    for (let wz = bounds.minZ; wz <= bounds.maxZ; wz++) for (let wx = site.centerX + RAMP_START; wx <= bounds.maxX; wx++) {
      const deep = deepColumn(site, wx, wz);
      const ramp = rampFloor(site, wx, wz);
      if (deep && groundAt(wx, wz, seed) < site.floor - DEEP_DROP + (deep.room ? DEEP_HEIGHT : 5)) return undefined;
      if (ramp !== undefined && groundAt(wx, wz, seed) < ramp + 3) return undefined;
    }
  }
  return site;
}

export function caveAir(site: CaveSite, x: number, y: number, z: number): boolean {
  const dx = x - site.x;
  if (z === site.z && dx >= 0 && dx <= TUNNEL_LENGTH) {
    const floor = site.ground + 1 - dx;
    if (y >= floor && y < floor + 3) return true;
  }
  const height = chamberHeight(site, x, z);
  if (height > 0 && y >= site.floor && y < site.floor + height) return true;
  if (site.size !== 'large') return false;
  const ramp = rampFloor(site, x, z);
  if (ramp !== undefined && y >= ramp && y < ramp + 3) return true;
  const deep = deepColumn(site, x, z);
  const floor = site.floor - DEEP_DROP;
  return !!deep && y >= floor && y < floor + (deep.room ? DEEP_HEIGHT : 5);
}

// Each side chamber has a clear central route, a pool, and colored floor/ceiling formations.
export function caveFeature(site: CaveSite, x: number, y: number, z: number): 'amethyst' | 'crystal' | 'water' | undefined {
  if (site.size !== 'large') return undefined;
  const sign = roomOffset(site, x, z);
  const deep = deepColumn(site, x, z);
  const upper = sign !== undefined && !inPassage(site, x, z) && rampFloor(site, x, z) === undefined;
  if (!upper && (!deep?.room || deep.passage)) return undefined;
  const dx = upper ? x - site.centerX - ROOM_OFFSET_X : deep!.dx;
  const dz = upper ? (z - site.z) * sign! - ROOM_OFFSET_Z : deep!.dz;
  const floor = upper ? site.floor : site.floor - DEEP_DROP;
  const height = upper ? ROOM_HEIGHT : DEEP_HEIGHT;
  if ((dx - 2) ** 2 + (dz - 3) ** 2 <= 4 && y === floor - 1) return 'water';
  const formations = [
    { x: -3, z: 3, type: 'amethyst' as const, height: 3 },
    { x: 3, z: -3, type: 'crystal' as const, height: 4 },
    { x: 0, z: -4, type: 'amethyst' as const, height: 2 }
  ];
  for (const formation of formations) {
    const distance = Math.abs(dx - formation.x) + Math.abs(dz - formation.z);
    if (distance <= 1 && y >= floor && y < floor + formation.height - distance) return formation.type;
    if (distance === 0 && y >= floor + height - formation.height + 1 && y < floor + height) return formation.type;
  }
  return undefined;
}

export function caveEntrance(site: CaveSite, x: number, z: number): boolean {
  return z === site.z && x >= site.x && x <= site.x + 3;
}

export function caveLootLocations(site: CaveSite, seed: number): { x: number; y: number; z: number }[] {
  const locations: { x: number; y: number; z: number }[] = [];
  if (site.size === 'large') {
    for (let column = 0; column < DEEP_COLUMNS; column++) for (let row = 0; row < DEEP_ROWS; row++) {
      locations.push({ x: site.centerX + DEEP_X + column * DEEP_SPACING,
        y: site.floor - DEEP_DROP, z: site.z + DEEP_Z + row * DEEP_SPACING });
    }
  } else {
    for (let dx = 1; dx < site.radius; dx++) for (let dz = -site.radius; dz <= site.radius; dz++) {
      if (dx * dx + dz * dz <= (site.radius - 1) ** 2) {
        locations.push({ x: site.centerX + dx, y: site.floor, z: site.z + dz });
      }
    }
  }
  return locations.sort((a, b) => hash(a.x, a.z, seed, 0x6c6f6f74) - hash(b.x, b.z, seed, 0x6c6f6f74));
}
