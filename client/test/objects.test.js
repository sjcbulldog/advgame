import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as THREE from 'three';
import { ObjectViews, BLOCK_DEF, loadObjectIcons, loadBlockIcons, disposeObjectIcons } from '../dist/objects.js';
import { GoldViews } from '../dist/gold.js';

test('gold drops render, animate, and disappear when collected', () => {
  const scene = new THREE.Scene();
  const views = new GoldViews(scene);
  views.snapshot([{ id: 5, x: 2, y: 3, z: -1, amount: 4 }]);
  const coin = scene.getObjectByName('gold-5');
  assert.ok(coin?.isMesh);
  assert.deepEqual(coin.position.toArray(), [2.5, 3.5, -0.5]);
  views.update(0.5);
  assert.notEqual(coin.rotation.y, 0);
  assert.notEqual(coin.position.y, 3.5);
  views.snapshot([]);
  assert.equal(scene.getObjectByName('gold-5'), undefined);
  views.dispose();
});

test('object icons use explicit IDs regardless of catalog order or gaps', async t => {
  const previous = globalThis.createImageBitmap;
  t.after(() => { if (previous === undefined) delete globalThis.createImageBitmap; else globalThis.createImageBitmap = previous; });
  let closed = 0;
  globalThis.createImageBitmap = async () => ({ close() { closed++; } });
  const icons = await loadObjectIcons([
    { id: 1000, name: 'Hammer', type: 'hammer', png: new Uint8Array([1]) },
    { id: 7, name: 'Torch', type: 'torch', png: new Uint8Array([2]) }
  ]);
  assert.equal(icons.get(1000).type, 'hammer');
  assert.equal(icons.get(7).name, 'Torch');
  assert.equal(icons.has(0), false);
  disposeObjectIcons(icons.values());
  assert.equal(closed, 2);
});

test('sand and cave minerals have named inventory icons and six textured faces', async t => {
  const previous = globalThis.createImageBitmap;
  t.after(() => { if (previous === undefined) delete globalThis.createImageBitmap; else globalThis.createImageBitmap = previous; });
  let closed = 0;
  globalThis.createImageBitmap = async () => ({ close() { closed++; } });
  const icons = await loadBlockIcons([28, 31, 32].map(id => ({ id, png: new Uint8Array([1]) })));
  const sand = icons.get(BLOCK_DEF | 28);
  assert.equal(sand.name, 'Sand');
  assert.equal(sand.faces.length, 6);
  assert.equal(icons.get(BLOCK_DEF | 31).name, 'Amethyst');
  assert.equal(icons.get(BLOCK_DEF | 32).name, 'Crystal');
  disposeObjectIcons(icons.values());
  assert.equal(closed, 21);
});

test('floating objects have textured depth, rotate and bob, and keep pickup animation', t => {
  const previous = globalThis.document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  const pixels = new Uint8ClampedArray(2 * 2 * 4);
  pixels[3] = 255;
  pixels[7] = 255;
  globalThis.document = { createElement: () => ({
    width: 0, height: 0,
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: pixels }), measureText: text => ({ width: text.length * 8 }), fillRect() {}, fillText() {} })
  }) };
  const bitmap = { width: 2, height: 2 };
  const scene = new THREE.Scene();
  const icons = new Map([
    [0, { name: 'tool', bitmap }],
    [1, { name: 'hammer', type: 'hammer', bitmap }],
    [BLOCK_DEF, { name: 'block', bitmap, faces: Array(6).fill(bitmap) }]
  ]);
  const views = new ObjectViews(scene, icons);
  const hammer = views.createMesh(1);
  const vertices = hammer.geometry.getAttribute('position');
  const head = [], handle = [];
  for (let i = 0; i < vertices.count; i++) {
    const point = new THREE.Vector3().fromBufferAttribute(vertices, i);
    if (point.y > 0.16) head.push(point);
    if (point.y < 0.1) handle.push(point);
  }
  const headBox = new THREE.Box3().setFromPoints(head), handleBox = new THREE.Box3().setFromPoints(handle);
  assert.ok(headBox.max.x - headBox.min.x > 0.6, 'hammer has a broad transverse striking head');
  assert.ok(headBox.max.z - headBox.min.z > 0.25, 'hammer head is solid, not a flat icon');
  assert.ok(handleBox.max.x - handleBox.min.x < 0.1 && handleBox.min.y < -0.3, 'a long narrow handle extends below the head');
  views.setObjects([{ id: 1, def: 0, x: 0, y: 0, z: 0 }, { id: 2, def: BLOCK_DEF, x: 3, y: 0, z: 0 }]);
  const [tool, block] = scene.children.filter(child => child.isMesh);
  assert.ok(tool && block, 'both objects should be 3D meshes');
  const names = scene.children.filter(child => child.isSprite);
  assert.equal(names.length, 2, 'each floating object shows its name');
  views.setLabels([{ id: 1, text: 'Sir Lancelot Sword' }]);
  assert.equal(scene.children.filter(child => child.isSprite).length, 2);
  assert.ok(tool.material.map.isCanvasTexture, 'the tool must retain its texture');
  assert.equal(tool.geometry.getAttribute('position').count, 48, 'only exposed silhouette edges are extruded');
  const normal = tool.geometry.getAttribute('normal');
  assert.equal(normal.getZ(0), 1);
  assert.equal(normal.getZ(6), -1);
  const sideUV = tool.geometry.getAttribute('uv');
  assert.equal(sideUV.getX(12), 0.25);
  assert.equal(sideUV.getY(12), 0.75);
  tool.geometry.computeBoundingBox();
  assert.ok(tool.geometry.boundingBox.max.z - tool.geometry.boundingBox.min.z > 0.07);
  views.update(0.1);
  const toolAngle = tool.rotation.y;
  const blockAngle = block.rotation.y;
  const oldY = tool.position.y;
  views.update(0.2);
  assert.ok(tool.rotation.y > toolAngle && block.rotation.y > blockAngle);
  assert.notEqual(tool.position.y, oldY);
  const oldX = tool.position.x;
  views.update(0.05, { x: 1.5, y: 0.5, z: 0.5 });
  assert.ok(tool.position.x > oldX, 'nearby objects still move toward the player');
  let geometryDisposed = false;
  let textureDisposed = false;
  tool.geometry.addEventListener('dispose', () => { geometryDisposed = true; });
  tool.material.map.addEventListener('dispose', () => { textureDisposed = true; });
  views.setObjects([]);
  assert.equal(scene.children.length, 0);
  views.dispose();
  assert.ok(geometryDisposed && textureDisposed);
});
