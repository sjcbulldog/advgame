import { EYE_HEIGHT } from './first-person.js';
import type { WorldPosition } from './bridge.js';

const NPC_RADIUS = 0.4;
const NPC_HEIGHT = 1.9;
interface ActorBounds extends WorldPosition { id: number; height?: number; radius?: number }

// The nearest NPC (a box around its feet position) the view ray hits within `reach`.
export function pickNpc(position: WorldPosition, heading: number, pitch: number, reach: number, npcs: Iterable<ActorBounds>): { id: number; distance: number } | undefined {
  return pickActor(position, heading, pitch, reach, npcs, NPC_RADIUS, NPC_HEIGHT);
}

export function pickBear(position: WorldPosition, heading: number, pitch: number, reach: number, bears: Iterable<ActorBounds>): { id: number; distance: number } | undefined {
  return pickActor(position, heading, pitch, reach, bears, 1.3, 1.45);
}

function pickActor(position: WorldPosition, heading: number, pitch: number, reach: number,
  actors: Iterable<ActorBounds>, radius: number, height: number): { id: number; distance: number } | undefined {
  const origin = [position.x, position.y + EYE_HEIGHT, position.z];
  const dir = [-Math.sin(heading) * Math.cos(pitch), Math.sin(pitch), -Math.cos(heading) * Math.cos(pitch)];
  let best: { id: number; distance: number } | undefined;
  for (const npc of actors) {
    const actorRadius = npc.radius ?? radius;
    const min = [npc.x - actorRadius, npc.y, npc.z - actorRadius];
    const max = [npc.x + actorRadius, npc.y + (npc.height ?? height), npc.z + actorRadius];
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
