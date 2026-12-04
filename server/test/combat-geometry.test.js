import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { EMPTY } from '@adv/protocol';
import { clearCombatSight, combatPath } from '../dist/combat-geometry.js';
import { findRespawn } from '../dist/respawn.js';
import { BearCombat, bearCanStand, planBear, moveBear } from '../dist/bear-combat.js';

const key = ({ x, y, z }) => `${x},${y},${z}`;

test('respawn avoids enclosed, obstructed and submerged cells and rejects unavailable terrain', () => {
  const walls = new Set(['1,1,0', '-1,1,0', '0,1,1', '0,1,-1', '1,2,0', '-1,2,0', '0,2,1', '0,2,-1']);
  const block = p => p.y === 0 || walls.has(key(p)) ? 2 : EMPTY;
  const solid = type => type !== EMPTY && type !== 5;
  const result = findRespawn(block, solid, () => 0);
  assert.ok(result);
  assert.notDeepEqual([result.x, result.y, result.z], [0.5, 1, 0.5]);
  assert.equal(findRespawn(() => undefined, solid, () => 0), undefined);
  assert.equal(findRespawn(p => p.y === 0 ? 2 : 5, solid, () => 0), undefined);
});

test('combat sight is blocked by walls, unloaded cells and diagonal corner grazing', () => {
  const blocks = new Map();
  const block = p => blocks.get(key(p)) ?? EMPTY;
  const start = { x: 0.5, y: 1.5, z: 0.5 }, end = { x: 2.5, y: 1.5, z: 2.5 };
  assert.equal(clearCombatSight(start, end, block), true);
  blocks.set('1,1,0', 2);
  assert.equal(clearCombatSight(start, end, block), false);
  blocks.clear();
  blocks.set('1,1,1', 2);
  assert.equal(clearCombatSight(start, end, block), false);
  assert.equal(clearCombatSight(start, end, p => p.x === 1 ? undefined : EMPTY), false);
  assert.equal(clearCombatSight(start, { x: 100, y: 1.5, z: 0.5 }, block), false);
  assert.equal(clearCombatSight({ x: 1e100, y: 0, z: 0 }, { x: 1e100, y: 0, z: 0 }, block), false);
  assert.equal(clearCombatSight({ x: -0.5, y: 1.5, z: -0.5 }, { x: -2.5, y: 1.5, z: -0.5 }, block), true);
  assert.equal(clearCombatSight({ x: 1.5, y: 1.5, z: 0.5 }, { x: 1, y: 1.5, z: 1 }, () => EMPTY), true);
});

test('bounded combat paths go around obstructions and do not enter unloaded terrain', () => {
  const blocked = new Set(['1,1,0', '1,2,0']);
  const block = p => Math.abs(p.x) > 4 || Math.abs(p.z) > 4 ? undefined :
    p.y === 0 || blocked.has(key(p)) ? 2 : EMPTY;
  const start = { x: 0, y: 1, z: 0 }, goal = { x: 2, y: 1, z: 0 };
  const route = combatPath(start, goal, block);
  assert.ok(route);
  assert.deepEqual(route.at(-1), goal);
  assert.ok(route.length > 2);
  assert.ok(route.every(p => !blocked.has(key(p))));
  assert.equal(combatPath(start, goal, block, undefined, 1), undefined);
  assert.equal(combatPath(start, { x: 5, y: 1, z: 0 }, block), undefined);
  assert.equal(combatPath(start, goal, block, undefined, 512, 0.75), undefined);
});

test('combat paths can step up and down but cannot pass a low ceiling', () => {
  const solids = new Set(['0,0,0', '1,0,0', '1,1,0', '2,0,0']);
  const block = p => p.z !== 0 || p.x < 0 || p.x > 2 || p.y < 0 || p.y > 4 ? undefined : solids.has(key(p)) ? 2 : EMPTY;
  const start = { x: 0, y: 1, z: 0 }, goal = { x: 2, y: 1, z: 0 };
  assert.deepEqual(combatPath(start, goal, block), [{ x: 1, y: 2, z: 0 }, goal]);
  solids.add('0,3,0');
  assert.equal(combatPath(start, goal, block), undefined);
});

test('small humans traverse one-block tunnels and ledges but stop at obstructions and unloaded terrain', () => {
  const solid = type => type !== EMPTY;
  const blocked = new Set();
  const block = ({ x, y, z }) => {
    if (x < 0 || x > 8 || z !== 0) return undefined;
    const floor = x >= 5 ? 1 : 0;
    if (y === floor || y === floor + 2 || blocked.has(`${x},${y}`)) return 2;
    return y === floor + 1 ? EMPTY : undefined;
  };
  const runtime = new BearCombat(true);
  const goblin = runtime.visit({ id: 1, rx: 0, rz: 0, x: 0.5, y: 1, z: 0.5, heading: 0, walking: false }, 0);
  assert.equal(bearCanStand({ x: 0, y: 1, z: 0 }, block, solid, true), true);
  assert.equal(bearCanStand({ x: 0, y: 1, z: 0 }, block, solid), false);
  planBear(goblin, { x: 4.5, y: 1, z: 0.5 }, block, solid);
  assert.equal(goblin.path.length, 4);
  blocked.add('2,1');
  moveBear(goblin, 1, block, solid);
  moveBear(goblin, 1, block, solid);
  assert.equal(goblin.actor.x, 1.5);
  assert.equal(goblin.actor.walking, false);
  blocked.clear();
  planBear(goblin, { x: 7.5, y: 2, z: 0.5 }, block, solid);
  assert.ok(!goblin.path.some(cell => cell.y === 2), 'a step up needs clearance above the lower cell');
  const openStep = p => p.x === 4 && p.y === 2 ? EMPTY : block(p);
  planBear(goblin, { x: 7.5, y: 2, z: 0.5 }, openStep, solid);
  assert.ok(goblin.path.some(cell => cell.y === 2));
  for (let i = 0; i < 80 && goblin.path.length; i++) moveBear(goblin, 0.2, openStep, solid);
  assert.equal(goblin.actor.y, 2);
  assert.equal(goblin.actor.x, 7.5);
  assert.equal(bearCanStand({ x: 9, y: 2, z: 0 }, block, solid, true), false);
});

test('bears route around obstructions, stop at changed terrain, and avoid unloaded cells', () => {
  const blocked = new Set(['3,1,0', '3,2,0']);
  const block = p => Math.abs(p.x) > 10 || Math.abs(p.z) > 10 ? undefined :
    p.y === 0 || blocked.has(key(p)) ? 2 : EMPTY;
  const solid = type => type !== EMPTY;
  const runtime = new BearCombat();
  const bear = runtime.visit({ id: 1, rx: 0, rz: 0, x: 0.5, y: 1, z: 0.5, heading: 0, walking: false }, 0);
  planBear(bear, { x: 6.5, y: 1, z: 0.5 }, block, solid);
  assert.ok(bear.path.length > 6);
  assert.ok(bear.path.some(cell => Math.abs(cell.z) >= 2));
  moveBear(bear, 1, block, solid);
  const next = bear.path[0];
  blocked.add(key({ x: next.x, y: next.y, z: next.z }));
  moveBear(bear, 1, block, solid);
  assert.equal(bear.path.length, 0);
  assert.equal(bear.actor.walking, false);
  assert.equal(bearCanStand({ x: 10, y: 1, z: 0 }, block, solid), false);
  runtime.sweep(5001);
  assert.equal(runtime.get(1), undefined);
});

test('bears cross one-block ledges without intersecting the raised ground or low ceilings', () => {
  let lowCeiling = false;
  const block = p => p.x < -1 || p.x > 8 || Math.abs(p.z) > 1 || p.y < 0 || p.y > 4 ? undefined :
    p.y === 0 || (p.x >= 2 && p.y === 1) || (lowCeiling && p.x === 1 && p.y === 3) ? 2 : EMPTY;
  const solid = type => type !== EMPTY;
  const bear = new BearCombat().visit({ id: 1, rx: 0, rz: 0, x: 0.5, y: 1, z: 0.5, heading: 0, walking: false }, 0);
  planBear(bear, { x: 6.5, y: 2, z: 0.5 }, block, solid);
  assert.ok(bear.path.some(cell => cell.y === 2));
  for (let i = 0; i < 80 && bear.path.length; i++) {
    moveBear(bear, 0.2, block, solid);
    for (let x = Math.floor(bear.actor.x - 0.85); x <= Math.floor(bear.actor.x + 0.85); x++) {
      for (let z = Math.floor(bear.actor.z - 0.85); z <= Math.floor(bear.actor.z + 0.85); z++) {
        assert.equal(block({ x, y: bear.actor.y, z }), EMPTY);
        assert.equal(block({ x, y: bear.actor.y + 1, z }), EMPTY);
      }
    }
  }
  assert.equal(bear.actor.y, 2);
  planBear(bear, { x: 0.5, y: 1, z: 0.5 }, block, solid);
  for (let i = 0; i < 80 && bear.path.length; i++) moveBear(bear, 0.2, block, solid);
  assert.equal(bear.actor.y, 1);
  lowCeiling = true;
  planBear(bear, { x: 6.5, y: 2, z: 0.5 }, block, solid);
  assert.equal(bear.path.some(cell => cell.y === 2), false);
});
