import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { ScorpionViews, SCORPION_HEIGHT, SCORPION_RADIUS } from '../dist/scorpions.js';
import { pickNpc } from '../dist/npc-pick.js';

test('scorpions crawl on eight legs, have pincers and a raised stinger, and react to combat', () => {
  const scene = new THREE.Scene();
  const materials = Object.fromEntries(['shell', 'legs', 'claws', 'tail'].map(name =>
    [name, new THREE.MeshStandardMaterial({ map: new THREE.Texture() })]));
  const views = new ScorpionViews(scene, materials);
  const actor = { id: 1, x: 0.5, y: 4, z: -2, heading: 0, walking: false };
  views.snapshot([actor]);
  const model = scene.getObjectByName('scorpion-1');
  const bounds = new THREE.Box3();
  for (let heading = 0; heading < Math.PI * 2; heading += Math.PI / 8) {
    model.rotation.y = heading;
    bounds.setFromObject(model);
    assert.ok(bounds.min.y >= actor.y && bounds.max.y <= actor.y + SCORPION_HEIGHT);
    assert.ok(bounds.min.x >= actor.x - SCORPION_RADIUS && bounds.max.x <= actor.x + SCORPION_RADIUS);
    assert.ok(bounds.min.z >= actor.z - SCORPION_RADIUS && bounds.max.z <= actor.z + SCORPION_RADIUS);
  }
  model.rotation.y = 0;
  assert.equal(model.children.filter(child => child.name.startsWith('leg-')).length, 8);
  assert.equal(model.children.filter(child => child.name.startsWith('claw-')).length, 2);
  const tail = model.getObjectByName('tail');
  assert.equal(model.getObjectByName('stinger').parent, tail);
  assert.equal(model.getObjectByName('head').material, materials.shell);
  const player = { x: 0.5, y: 4, z: 0 };
  assert.equal(pickNpc(player, 0, 0, 5, views.positions()), undefined);
  assert.equal(pickNpc(player, 0, -0.6, 5, views.positions())?.id, 1);
  const leg = model.getObjectByName('leg-0');
  views.snapshot([{ ...actor, x: 1.5, heading: Math.PI / 2, walking: true }]);
  views.update(0.25);
  assert.equal(model.position.x, 1);
  assert.equal(model.position.y, actor.y);
  assert.notEqual(leg.rotation.y, 0);
  assert.ok(Math.abs(model.rotation.y - Math.PI / 4) < 1e-6);
  views.hit(1);
  views.attack(1);
  views.update(0.15);
  assert.ok(model.rotation.z > 0);
  assert.ok(tail.rotation.x < 0);
  assert.notEqual(model.getObjectByName('claw-0').rotation.y, 0);
  views.update(0.4);
  assert.equal(model.rotation.z, 0);
  assert.ok(Math.abs(tail.rotation.x) < 1e-10);
  let geometryDisposed = false, sharedDisposed = false, eyesDisposed = false;
  model.getObjectByName('head').geometry.addEventListener('dispose', () => { geometryDisposed = true; });
  materials.shell.addEventListener('dispose', () => { sharedDisposed = true; });
  model.getObjectByName('eye').material.addEventListener('dispose', () => { eyesDisposed = true; });
  views.snapshot([]);
  assert.equal(views.size, 0);
  assert.equal(scene.children.length, 0);
  assert.equal(geometryDisposed, true);
  assert.equal(sharedDisposed, false);
  views.dispose();
  assert.equal(eyesDisposed, true);
  for (const material of Object.values(materials)) { material.map.dispose(); material.dispose(); }
});
