import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { CombatEffects, damageDirection } from '../dist/combat-effects.js';

function mockCanvas(t, text = []) {
  const previous = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 0, height: 0,
    getContext: () => ({ strokeText() {}, fillText(value) { text.push(value); } }) }) };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
}

test('impacts highlight only the struck model, show damage and expire without disposing shared creature assets', t => {
  const text = [];
  mockCanvas(t, text);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.6, 3);
  const material = new THREE.MeshStandardMaterial(), geometry = new THREE.BoxGeometry(1, 1, 1);
  const model = new THREE.Mesh(geometry, material), other = new THREE.Mesh(geometry, material);
  model.position.y = other.position.y = 0.5;
  other.position.x = 2;
  scene.add(model, other);
  const effects = new CombatEffects(scene);
  let geometryDisposed = false, materialDisposed = false;
  geometry.addEventListener('dispose', () => { geometryDisposed = true; });
  material.addEventListener('dispose', () => { materialDisposed = true; });
  effects.hit(model, 0, false, camera);
  assert.equal(scene.getObjectByName('combat-impact'), undefined);
  effects.hit(model, 3, false, camera);
  const flash = model.getObjectByName('combat-hit-flash');
  assert.ok(flash.material.isMeshBasicMaterial && flash.material.opacity > 0);
  assert.equal(flash.geometry, geometry);
  assert.equal(other.children.length, 0);
  assert.equal(model.material, material);
  const impact = scene.getObjectByName('combat-impact'), label = impact.getObjectByName('combat-damage-number');
  assert.equal(impact.children.filter(part => part.isMesh).length, 8);
  assert.equal(label.material.depthTest, true, 'damage numbers cannot show through walls');
  assert.ok(label.position.y < 1, 'numbers start beside the creature, not far above a small target');
  assert.deepEqual(text, ['-3']);
  const y = label.position.y;
  const particle = impact.children.find(part => part.isMesh), start = particle.position.clone();
  effects.update(0.25);
  assert.equal(model.children.length, 0, 'flash is brief');
  assert.ok(label.position.y > y && !particle.position.equals(start));
  let labelDisposed = false;
  label.material.map.addEventListener('dispose', () => { labelDisposed = true; });
  effects.update(0.65);
  assert.equal(scene.getObjectByName('combat-impact'), undefined);
  assert.equal(labelDisposed, true);
  assert.equal(geometryDisposed, false);
  assert.equal(materialDisposed, false);
  effects.hit(model, 5, true, camera);
  assert.equal(text.at(-1), 'CRIT -5');
  assert.equal(scene.getObjectByName('combat-impact').children.filter(part => part.isMesh).length, 12);
  effects.dispose();
  assert.equal(model.children.length, 0);
  assert.equal(scene.children.length, 2);
  geometry.dispose(); material.dispose();
});

test('reduced motion keeps readable static damage and limits simultaneous effects', t => {
  mockCanvas(t);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const material = new THREE.MeshBasicMaterial(), geometry = new THREE.BoxGeometry();
  const model = new THREE.Mesh(geometry, material);
  scene.add(model);
  const effects = new CombatEffects(scene, () => true);
  effects.hit(model, 1, false, camera);
  const impact = scene.getObjectByName('combat-impact'), label = impact.getObjectByName('combat-damage-number');
  const position = label.position.clone();
  effects.update(0.1);
  assert.ok(label.position.equals(position));
  assert.equal(impact.children.filter(part => part.isMesh).length, 0);
  assert.equal(model.getObjectByName('combat-hit-flash').material.opacity, 0.5);
  for (let i = 0; i < 25; i++) effects.hit(model, 1, false, camera);
  assert.equal(scene.children.filter(part => part.name === 'combat-impact').length, 16);
  assert.equal(model.children.length, 1, 'repeated hits never accumulate nested flashes');
  effects.clear();
  assert.equal(model.children.length, 0);
  assert.equal(scene.children.length, 1);
  effects.dispose();
  geometry.dispose(); material.dispose();
});

test('incoming direction is relative to the view, including attacks from behind', () => {
  const player = { x: 0, y: 0, z: 0 };
  for (const [x, z, label] of [[0, -2, 'FRONT'], [2, 0, 'RIGHT'], [-2, 0, 'LEFT'], [0, 2, 'BEHIND']]) {
    assert.equal(damageDirection(player, 0, { x, y: 0, z }).label, label);
  }
  assert.equal(damageDirection(player, Math.PI / 2, { x: -2, y: 0, z: 0 }).label, 'FRONT');
  assert.equal(damageDirection(player, -Math.PI / 2, { x: 0, y: 0, z: -2 }).label, 'LEFT');
});
