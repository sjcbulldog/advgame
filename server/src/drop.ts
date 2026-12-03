import { EMPTY, MAX_COORD, REGION_SIZE, type PlayerState, type Position } from '@adv/protocol';
import { ATTRACT_RANGE } from './objects.js';

// Keep dropped items outside pickup range, favoring the direction the player faces.
export function dropPosition(state: PlayerState, getBlock: (p: Position) => number,
  isSolid: (type: number) => boolean): Position | undefined {
  const limit = MAX_COORD * REGION_SIZE;
  for (const turn of [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, Math.PI, 3 * Math.PI / 4, -3 * Math.PI / 4]) {
    const x = Math.floor(state.x - Math.sin(state.heading + turn) * 3);
    const z = Math.floor(state.z - Math.cos(state.heading + turn) * 3);
    if (Math.abs(x) >= limit || Math.abs(z) >= limit || Math.hypot(x + 0.5 - state.x, z + 0.5 - state.z) <= ATTRACT_RANGE + 0.25) continue;
    for (const offset of [0, -1, 1, -2, 2]) {
      const y = Math.floor(state.y) + offset;
      if (Math.abs(y) >= limit || getBlock({ x, y, z }) !== EMPTY || !isSolid(getBlock({ x, y: y - 1, z }))) continue;
      let clear = true;
      for (let i = 1; i <= 16; i++) {
        const t = i / 16;
        const p = {
          x: Math.floor(state.x + (x + 0.5 - state.x) * t),
          y: Math.floor(state.y + 1.6 + (y + 0.5 - state.y - 1.6) * t),
          z: Math.floor(state.z + (z + 0.5 - state.z) * t)
        };
        if (isSolid(getBlock(p))) { clear = false; break; }
      }
      if (clear) return { x, y, z };
    }
  }
  return undefined;
}
