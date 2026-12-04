import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { CaveLighting, sampleCaveLight } from '../dist/cave-lighting.js';
import { EMPTY } from '../dist/terrain.js';
import { DAY_SECONDS } from '../dist/sky.js';

const solid = type => type !== EMPTY && type !== 5;
const position = { x: 0.5, y: 1.5, z: 0.5 };

function cave({ opening = false, mineral = false, wall = false } = {}) {
  return (x, y, z) => {
    if (y <= 0) return 2;
    if (y >= 5) return y === 5 && !(opening && x === 3 && z === 0) ? 2 : EMPTY;
    if (x < -5 || x > 5 || z < -5 || z > 5) return 2;
    if (wall && x === 1) return 2;
    if (mineral && x === 2 && y === 2 && z === 0) return 32;
    return EMPTY;
  };
}

test('outdoor light stays natural and unloaded sky is not mistaken for an opening', () => {
  const outside = sampleCaveLight(position, () => EMPTY, solid);
  assert.equal(outside.underground, false);
  assert.deepEqual(outside.sources, []);
  const unknown = sampleCaveLight(position, (_x, y) => y >= 5 ? undefined : EMPTY, solid);
  assert.equal(unknown.underground, undefined);
  assert.deepEqual(unknown.sources, []);
  const house = sampleCaveLight(position, (_x, y) => y === 5 ? 6 : EMPTY, solid);
  assert.equal(house.underground, false);
});

test('cave lighting discovers accessible openings and exposed minerals, not sources behind walls', () => {
  const closed = sampleCaveLight(position, cave(), solid);
  assert.equal(closed.underground, true);
  assert.deepEqual(closed.sources, []);
  const lit = sampleCaveLight(position, cave({ opening: true, mineral: true }), solid);
  assert.equal(lit.underground, true);
  assert.ok(lit.sources.some(source => source.type === 'opening' && Math.floor(source.x) === 3));
  assert.ok(lit.sources.some(source => source.type === 'crystal'));
  const blocked = sampleCaveLight(position, cave({ opening: true, mineral: true, wall: true }), solid);
  assert.equal(blocked.underground, true);
  assert.deepEqual(blocked.sources, []);
});

test('cave lighting responds to day, mining, streaming and disconnect', () => {
  const scene = new THREE.Scene();
  const ambient = new THREE.AmbientLight(0xffffff, 1);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  const lighting = new CaveLighting(scene, ambient, sun);
  const lights = scene.children.filter(child => child.isPointLight);
  lighting.update(position, cave({ opening: true, mineral: true }), solid, 0, DAY_SECONDS / 2, 1);
  assert.ok(ambient.intensity < 0.1);
  assert.ok(sun.intensity < 0.2);
  const opening = lights.find(light => light.color.getHex() === 0xffe6bd && light.intensity > 0);
  const crystal = lights.find(light => light.color.getHex() === 0x56f5eb && light.intensity > 0);
  assert.ok(opening && crystal);
  const daytime = opening.intensity;
  ambient.intensity = 1; sun.intensity = 2;
  lighting.update(position, cave({ opening: true, mineral: true }), solid, 300, 0, 0.1);
  assert.ok(opening.intensity < daytime);
  assert.equal(crystal.intensity, 18);
  lighting.invalidate();
  ambient.intensity = 1; sun.intensity = 2;
  lighting.update(position, cave(), solid, 600, 0, 0.1);
  assert.ok(lights.every(light => light.intensity === 0));
  lighting.reset();
  ambient.intensity = 1; sun.intensity = 2;
  lighting.update(position, () => EMPTY, solid, 900, DAY_SECONDS / 2, 0.1);
  assert.equal(ambient.intensity, 1);
  assert.equal(sun.intensity, 2);
  lighting.dispose();
  assert.equal(scene.children.length, 0);
});
