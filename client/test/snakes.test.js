import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { SnakeViews, SNAKE_HEIGHT, SNAKE_RADIUS } from '../dist/snakes.js';
import { pickNpc } from '../dist/npc-pick.js';

test('snakes stay low, slither along the ground, react to combat and dispose their geometry', () => {
  const scene = new THREE.Scene();
  const materials = Object.fromEntries(['head', 'body', 'belly', 'tail'].map(name =>
    [name, new THREE.MeshStandardMaterial({ map: new THREE.Texture() })]));
  const views = new SnakeViews(scene, materials);
  const actor = { id: 1, x: 0.5, y: 4, z: -2, heading: 0, walking: false };
  views.snapshot([actor]);
  const model = scene.getObjectByName('snake-1');
  const bounds = new THREE.Box3();
  for (let heading = 0; heading < Math.PI * 2; heading += Math.PI / 8) {
    model.rotation.y = heading;
    bounds.setFromObject(model);
    assert.ok(bounds.min.y >= 4 && bounds.max.y <= 4 + SNAKE_HEIGHT);
    assert.ok(bounds.min.x >= actor.x - SNAKE_RADIUS && bounds.max.x <= actor.x + SNAKE_RADIUS);
    assert.ok(bounds.min.z >= actor.z - SNAKE_RADIUS && bounds.max.z <= actor.z + SNAKE_RADIUS);
  }
  model.rotation.y = 0;
  assert.equal(model.children.filter(child => child.name.startsWith('segment-')).length, 10);
  assert.equal(model.getObjectByName('segment-0').material, materials.body);
  assert.equal(model.getObjectByName('segment-9').material, materials.tail);
  const player = { x: 0.5, y: 4, z: 0 };
  assert.equal(pickNpc(player, 0, 0, 5, views.positions()), undefined, 'cannot hit empty space above the snake');
  assert.equal(pickNpc(player, 0, -0.62, 5, views.positions())?.id, 1);
  const segment = model.getObjectByName('segment-4'), previousX = segment.position.x;
  views.snapshot([{ ...actor, x: 1.5, heading: Math.PI / 2, walking: true }]);
  views.update(0.25);
  assert.equal(model.position.x, 1);
  assert.equal(model.position.y, 4, 'slithering never makes the snake float');
  assert.notEqual(segment.position.x, previousX);
  assert.ok(Math.abs(model.rotation.y - Math.PI / 4) < 1e-6);
  views.hit(1);
  views.attack(1);
  views.update(0.15);
  assert.ok(model.rotation.z > 0);
  assert.ok(model.getObjectByName('head').position.z < -0.34);
  views.update(0.3);
  assert.equal(model.rotation.z, 0);
  assert.equal(model.getObjectByName('head').position.z, -0.34);
  let geometryDisposed = false, sharedDisposed = false;
  segment.geometry.addEventListener('dispose', () => { geometryDisposed = true; });
  materials.body.addEventListener('dispose', () => { sharedDisposed = true; });
  views.snapshot([]);
  assert.equal(views.size, 0);
  assert.equal(scene.children.length, 0);
  assert.equal(geometryDisposed, true);
  assert.equal(sharedDisposed, false);
  views.dispose();
  for (const material of Object.values(materials)) { material.map.dispose(); material.dispose(); }
});
