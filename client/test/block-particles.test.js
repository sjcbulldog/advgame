import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { BlockParticles, samplePalette } from '../dist/block-particles.js';

const chips = scene => scene.children.filter(child => child.name === 'block-hit-particles');

test('pickaxe hit chips fly out of the struck face, fall and expire', () => {
  const scene = new THREE.Scene();
  const particles = new BlockParticles(scene, () => false, () => 0.5);
  particles.burst({ x: 3, y: 10, z: -2 }, { x: 1, y: 0, z: 0 }, [0xff0000]);
  const [group] = chips(scene);
  assert.ok(group.children.length > 6);
  const start = group.children[0].position.clone();
  assert.ok(start.x > 3.9, 'chips start on the struck face');
  particles.update(0.1);
  assert.ok(group.children[0].position.x > start.x, 'chips move away from the block');
  assert.equal(group.children[0].material.color.getHex(), 0xff0000);
  particles.update(1);
  assert.equal(chips(scene).length, 0);
  assert.equal(particles.active, 0);
});

test('reduced motion shows fewer stationary chips and bursts are capped', () => {
  const scene = new THREE.Scene();
  const particles = new BlockParticles(scene, () => true);
  particles.burst({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
  const [group] = chips(scene);
  const start = group.children[0].position.clone();
  particles.update(0.2);
  assert.ok(group.children[0].position.equals(start));
  assert.ok(group.children.length <= 6);
  for (let i = 0; i < 30; i++) particles.burst({ x: i, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
  assert.ok(particles.active <= 12);
  particles.dispose();
  assert.equal(chips(scene).length, 0);
});

test('samplePalette reads opaque texture colours', () => {
  const pixels = new Uint8ClampedArray(32 * 32 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([0x12, 0x34, 0x56, 255], i);
  assert.deepEqual(samplePalette(pixels, 32, 2), [0x123456, 0x123456]);
  assert.deepEqual(samplePalette(new Uint8ClampedArray(32 * 32 * 4), 32), []);
});
