import { EYE_HEIGHT } from './first-person.js';
import type { WorldPosition } from './bridge.js';

const NPC_RADIUS = 0.4;
const NPC_HEIGHT = 1.9;

// The nearest NPC (a box around its feet position) the view ray hits within `reach`.
export function pickNpc(position: WorldPosition, heading: number, pitch: number, reach: number, npcs: Iterable<{ id: number } & WorldPosition>): { id: number; distance: number } | undefined {
  const origin = [position.x, position.y + EYE_HEIGHT, position.z];
  const dir = [-Math.sin(heading) * Math.cos(pitch), Math.sin(pitch), -Math.cos(heading) * Math.cos(pitch)];
  let best: { id: number; distance: number } | undefined;
  for (const npc of npcs) {
    const min = [npc.x - NPC_RADIUS, npc.y, npc.z - NPC_RADIUS];
    const max = [npc.x + NPC_RADIUS, npc.y + NPC_HEIGHT, npc.z + NPC_RADIUS];
    let near = 0, far = reach;
    for (let axis = 0; axis < 3 && near <= far; axis++) {
      if (Math.abs(dir[axis]) < 1e-9) {
        if (origin[axis] < min[axis] || origin[axis] > max[axis]) far = -1;
        continue;
      }
      const a = (min[axis] - origin[axis]) / dir[axis], b = (max[axis] - origin[axis]) / dir[axis];
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    if (near <= far && far >= 0 && (!best || near < best.distance)) best = { id: npc.id, distance: near };
  }
  return best;
}
