import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { World } from '@adv/world';
import { createExampleWorld } from '../dist/example-world.js';
import { createWorldView } from '../dist/world-view.js';

test('example world renders blocks at their positions with type-specific materials', () => {
  const world = createExampleWorld();
  const { group, materials } = createWorldView(world, [0x00ff00, 0x664422, 0x888888]);
  assert.equal(group.children.length, world.size);
  const blocks = [...world];
  for (let i = 0; i < blocks.length; i++) {
    const { x, y, z, type } = blocks[i];
    const mesh = group.children[i];
    assert.deepEqual(mesh.position.toArray(), [x, y, z]);
    assert.equal(mesh.material, materials[type]);
  }
});

test('missing type display information is rejected', () => {
  assert.throws(() => createWorldView(new World().set(0, 0, 0, 1), [0xffffff]), RangeError);
});

test('the browser import map is allowed by the content security policy', () => {
  const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(map);
  const hash = createHash('sha256').update(map[1]).digest('base64');
  assert.ok(html.includes(`'sha256-${hash}'`));
});
