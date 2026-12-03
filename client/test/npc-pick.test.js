import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { pickNpc } from '../dist/npc-pick.js';

const npc = { id: 3, x: 0.5, y: 10, z: -4, heading: 0, walking: false };

test('a view ray picks the NPC it crosses and ignores NPCs aside, behind or out of reach', () => {
  // Heading 0 looks along -z from the player's eye.
  const player = { x: 0.5, y: 10, z: 0 };
  const hit = pickNpc(player, 0, 0, 7, [npc]);
  assert.equal(hit.id, 3);
  assert.ok(Math.abs(hit.distance - (4 - 0.4)) < 1e-6);
  assert.equal(pickNpc({ ...player, x: 3 }, 0, 0, 7, [npc]), undefined);
  assert.equal(pickNpc(player, Math.PI, 0, 7, [npc]), undefined);
  assert.equal(pickNpc({ ...player, z: 9 }, 0, 0, 7, [npc]), undefined);
});
