import { EMPTY, MAX_COORD, REGION_SIZE, type Position } from '@adv/protocol';

export type LoadedBlock = (position: Position) => number | undefined;

const MAX_TRACE = 64;
const MAX_WORLD = (MAX_COORD + 3) * REGION_SIZE;

// Unknown terrain is treated as an obstacle; tracing must never generate regions.
export function clearCombatSight(from: Position, to: Position, getBlock: LoadedBlock,
  isSolid: (type: number) => boolean = type => type !== EMPTY): boolean {
  const delta = [to.x - from.x, to.y - from.y, to.z - from.z];
  if (![from.x, from.y, from.z, to.x, to.y, to.z].every(value => Number.isFinite(value) && Math.abs(value) <= MAX_WORLD) ||
      Math.hypot(...delta) > MAX_TRACE) return false;
  const origin = [from.x, from.y, from.z];
  const cell = origin.map(Math.floor);
  const end = [to.x, to.y, to.z].map(Math.floor);
  const step = delta.map(Math.sign);
  const increment = delta.map(d => d === 0 ? Infinity : 1 / Math.abs(d));
  const next = delta.map((d, i) => d === 0 ? Infinity :
    ((d > 0 ? cell[i] + 1 : cell[i]) - origin[i]) / d);
  const passable = (coords: number[]) => {
    const type = getBlock({ x: coords[0], y: coords[1], z: coords[2] });
    return type !== undefined && !isSolid(type);
  };
  if (!passable(cell)) return false;
  while (cell.some((value, i) => value !== end[i])) {
    const boundary = Math.min(...next.map((value, i) => cell[i] === end[i] ? Infinity : value));
    if (!Number.isFinite(boundary) || boundary > 1) return false;
    const axes = [0, 1, 2].filter(i => cell[i] !== end[i] && Math.abs(next[i] - boundary) < 1e-10);
    // At a shared edge or corner, inspect every cell touched by the ray.
    for (let mask = 1; mask < 1 << axes.length; mask++) {
      const touched = [...cell];
      axes.forEach((axis, i) => { if (mask & (1 << i)) touched[axis] += step[axis]; });
      if (!passable(touched)) return false;
    }
    for (const axis of axes) { cell[axis] += step[axis]; next[axis] += increment[axis]; }
  }
  return true;
}

export interface GroundCell { x: number; y: number; z: number }

// Returns a bounded four-neighbour route on already-loaded ground.
export function combatPath(start: GroundCell, goal: GroundCell, getBlock: LoadedBlock,
  isSolid: (type: number) => boolean = type => type !== EMPTY, maxNodes = 512, radius = 0.3): GroundCell[] | undefined {
  if (![start.x, start.y, start.z, goal.x, goal.y, goal.z].every(value => Number.isSafeInteger(value) && Math.abs(value) <= MAX_WORLD - 64) ||
      !Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 4096 ||
      !Number.isFinite(radius) || radius < 0 || radius > 1.5 ||
      Math.abs(goal.x - start.x) + Math.abs(goal.y - start.y) + Math.abs(goal.z - start.z) > 64) return undefined;
  const key = (p: GroundCell) => `${p.x},${p.y},${p.z}`;
  const empty = (p: GroundCell) => {
    const type = getBlock(p);
    return type !== undefined && !isSolid(type);
  };
  const cellsAt = (p: GroundCell, y: number, predicate: (p: GroundCell) => boolean) => {
    for (let x = Math.floor(p.x + 0.5 - radius); x <= Math.floor(p.x + 0.5 + radius); x++) {
      for (let z = Math.floor(p.z + 0.5 - radius); z <= Math.floor(p.z + 0.5 + radius); z++) {
        if (!predicate({ x, y, z })) return false;
      }
    }
    return true;
  };
  const standable = (p: GroundCell) =>
    cellsAt(p, p.y - 1, cell => { const below = getBlock(cell); return below !== undefined && isSolid(below); }) &&
    cellsAt(p, p.y, empty) && cellsAt(p, p.y + 1, empty);
  if (!standable(start) || !standable(goal)) return undefined;
  const queue = [start];
  const parents = new Map<string, GroundCell | undefined>([[key(start), undefined]]);
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (key(current) === key(goal)) {
      const path: GroundCell[] = [];
      let node: GroundCell | undefined = current;
      while (node && key(node) !== key(start)) {
        path.push(node);
        node = parents.get(key(node));
      }
      return path.reverse();
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, 1, -1]) {
        const next = { x: current.x + dx, y: current.y + dy, z: current.z + dz };
        if (parents.has(key(next)) || !standable(next)) continue;
        // A step up needs room above the starting cell; a step down needs room above the destination.
        if (dy > 0 && !cellsAt(current, current.y + 2, empty)) continue;
        if (dy < 0 && !cellsAt(next, next.y + 2, empty)) continue;
        if (queue.length >= maxNodes) continue;
        parents.set(key(next), current);
        queue.push(next);
      }
    }
  }
  return undefined;
}
