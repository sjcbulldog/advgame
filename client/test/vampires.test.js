import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { VampireViews } from '../dist/vampires.js';
import { BearViews } from '../dist/bears.js';

test('bear views show a four-legged bear, interpolate updates and dispose removed models', () => {
  const scene = new THREE.Scene();
  const materials = Object.fromEntries(['head', 'body', 'legs', 'muzzle'].map(name =>
    [name, new THREE.MeshStandardMaterial({ map: new THREE.Texture() })]));
  const views = new BearViews(scene, materials);
  const actor = { id: 8, x: 0, y: 4, z: 0, heading: 0, walking: false };
  views.snapshot([actor]);
  const model = scene.getObjectByName('bear-8');
  assert.ok(model.getObjectByName('muzzle'));
  assert.ok(model.getObjectByName('nose'));
  for (const name of ['head', 'body', 'leg', 'muzzle']) {
    const material = materials[name === 'leg' ? 'legs' : name];
    assert.equal(model.getObjectByName(name).material, material);
    assert.ok(material.map);
  }
  assert.equal(model.children.filter(child => child.getObjectByName('leg')).length, 4);
  const bounds = new THREE.Box3().setFromObject(model);
  assert.ok(Math.abs(bounds.min.y - 4) < 1e-6);
  for (let heading = 0; heading < Math.PI * 2; heading += Math.PI / 16) {
    model.rotation.y = heading;
    bounds.setFromObject(model);
    assert.ok(bounds.min.x >= -1.5 && bounds.max.x <= 1.5 && bounds.min.z >= -1.5 && bounds.max.z <= 1.5);
  }
  model.rotation.y = 0;
  views.snapshot([{ ...actor, x: 1, heading: Math.PI / 2, walking: true }]);
  views.update(0.25);
  assert.equal(model.position.x, 0.5);
  assert.ok(Math.abs(model.rotation.y - Math.PI / 4) < 1e-6);
  assert.notEqual(model.children.find(child => child.getObjectByName('leg')).rotation.x, 0);
  views.hit(8);
  views.attack(8);
  views.update(0.15);
  assert.ok(model.rotation.z > 0);
  assert.ok(model.rotation.x > 0);
  views.update(0.2);
  assert.equal(model.rotation.z, 0);
  assert.equal(model.rotation.x, 0);
  let disposed = false;
  model.getObjectByName('head').geometry.addEventListener('dispose', () => { disposed = true; });
  let sharedDisposed = false;
  materials.head.addEventListener('dispose', () => { sharedDisposed = true; });
  views.dispose();
  assert.equal(views.size, 0);
  assert.equal(scene.children.length, 0);
  assert.equal(disposed, true);
  assert.equal(sharedDisposed, false);
  for (const material of Object.values(materials)) { material.map.dispose(); material.dispose(); }
});

test('vampire views interpolate snapshots, animate walking and dispose disappearing models', () => {
  const scene = new THREE.Scene();
  const material = new THREE.MeshStandardMaterial();
  const views = new VampireViews(scene, { head: material, arms: material, body: material, legs: material });
  const actor = { id: 1, x: 0, y: 5, z: 0, heading: Math.PI * 2 - 0.1, walking: true };
  views.snapshot([actor]);
  const model = scene.children[0];
  assert.equal(model.getObjectByName('head').rotation.y, Math.PI / 2);
  const leg = model.getObjectByName('left-thigh');
  const idle = leg.quaternion.clone();
  views.snapshot([{ ...actor, x: 1, y: 6, heading: 0.1 }]);
  views.update(0.25);
  assert.equal(model.position.x, 0.5);
  assert.equal(model.position.y, 5.5);
  assert.ok(Math.abs(model.rotation.y - Math.PI * 2) < 1e-6);
  assert.notDeepEqual(leg.quaternion, idle);
  views.hit(1);
  const arm = model.getObjectByName('right-upper-arm');
  const beforeAttack = arm.quaternion.clone();
  views.attack(1);
  views.update(0.15);
  assert.ok(model.rotation.z > 0);
  assert.notDeepEqual(arm.quaternion, beforeAttack);
  views.update(0.25);
  assert.equal(model.rotation.z, 0);
  assert.equal(model.position.x, 1);
  assert.equal(model.position.y, 6);
  let disposed = false;
  leg.geometry.addEventListener('dispose', () => { disposed = true; });
  views.dispose();
  assert.equal(views.size, 0);
  assert.equal(scene.children.length, 0);
  assert.ok(disposed);
  material.dispose();
});

test('small-human goblins are one block tall with animated humanoid limbs and matching pick bounds', () => {
  const scene = new THREE.Scene();
  const material = new THREE.MeshStandardMaterial();
  const views = new VampireViews(scene, { head: material, arms: material, body: material, legs: material },
    { name: 'goblin', vampire: false, smallHuman: true });
  const actor = { id: 2, x: 0.5, y: 4, z: 0.5, heading: 0, walking: false };
  views.snapshot([actor]);
  const model = scene.getObjectByName('goblin-2');
  const bounds = new THREE.Box3().setFromObject(model);
  assert.ok(Math.abs(bounds.min.y - 4) < 1e-6);
  assert.ok(Math.abs(bounds.max.y - 5) < 1e-6);
  const pick = views.positions()[0];
  assert.equal(pick.height, 1);
  assert.ok(pick.radius < 0.25);
  const leg = model.getObjectByName('left-thigh'), arm = model.getObjectByName('right-upper-arm');
  const idleLeg = leg.quaternion.clone(), idleArm = arm.quaternion.clone();
  views.snapshot([{ ...actor, x: 1.5, walking: true }]);
  views.attack(2);
  views.update(0.15);
  assert.notDeepEqual(leg.quaternion, idleLeg);
  assert.notDeepEqual(arm.quaternion, idleArm);
  assert.ok(model.position.x > actor.x && model.position.x < 1.5);
  let disposed = false;
  leg.geometry.addEventListener('dispose', () => { disposed = true; });
  views.dispose();
  assert.equal(scene.children.length, 0);
  assert.equal(disposed, true);
  material.dispose();
});
