import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm, copyFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadTextures } from '../dist/resources.js';

test('loads the configured block PNGs using world type IDs', async () => {
  const { blocks, entities, objects } = await loadTextures();
  assert.deepEqual(blocks.map(texture => texture.id), [0, 1, 2, 3, 4]);
  for (const texture of blocks) {
    assert.equal(Buffer.from(texture.png).readUInt32BE(16), 192);
    assert.equal(Buffer.from(texture.png).readUInt32BE(20), 32);
  }
  assert.deepEqual(entities.map(({ name, type }) => ({ name, type })),
    [{ name: 'player', type: 'human' }, { name: 'vampire', type: 'human' }]);
  assert.deepEqual(objects.map(({ type }) => type), ['sword', 'axe', 'shovel', 'pickaxe']);
  assert.equal(Buffer.from(objects[0].png).readUInt32BE(16), 32);
  for (const entity of entities) {
    assert.equal(Buffer.from(entity.png).readUInt32BE(16), 128);
    assert.equal(Buffer.from(entity.png).readUInt32BE(20), 32);
  }
});

test('rejects invalid manifest IDs, paths, dimensions and corrupt images', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-textures-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = path.join(directory, 'adv.json');
  const source = new URL('../../resources/grass.png', import.meta.url);
  await copyFile(source, path.join(directory, 'grass.png'));
  await copyFile(new URL('../../resources/player.png', import.meta.url), path.join(directory, 'player.png'));
  const player = { name: 'player', type: 'human', image: 'player.png' };
  const writeManifest = (blocks, entities = [player], extra = {}) =>
    writeFile(manifest, JSON.stringify({ version: '1.0', worlddir: 'world', blocks, entities, ...extra }));
  const block = id => ({ id, name: ['grass', 'dirt', 'stone', 'log', 'leaves'][id], image: 'grass.png' });
  await writeManifest([block(0), block(1), block(2), block(3), block(4)]);
  assert.equal((await loadTextures(manifest)).worldDir, path.resolve('world'));
  await writeManifest([block(0), block(1), block(2), block(3), block(4)], [player], { version: '2.0' });
  await assert.rejects(() => loadTextures(manifest), /version/);
  await writeManifest([block(0), block(1), block(2), block(3), block(4)], [player], { version: undefined });
  await assert.rejects(() => loadTextures(manifest), /version/);
  await writeManifest([block(0), block(1), block(2), block(3), block(4)], [player], { worlddir: undefined });
  await assert.rejects(() => loadTextures(manifest), /worlddir/);
  await writeManifest([block(0), block(0), block(2)]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest([{ id: 0, name: 'bad', image: '../grass.png' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest([{ ...block(0), name: 'stone' }, block(1), block(2), block(3), block(4)]);
  await assert.rejects(() => loadTextures(manifest));
  const valid = [block(0), block(1), block(2), block(3), block(4)];
  await writeManifest(valid, [player, player]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid, [{ ...player, image: '../player.png' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid, [{ ...player, image: 'grass.png' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid, [{ ...player, type: 'animal' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest([block(0), block(1), block(2), block(3), block(4)]);
  const broken = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(broken);
  broken.write('IHDR', 12);
  broken.writeUInt32BE(193, 16);
  broken.writeUInt32BE(32, 20);
  await writeFile(path.join(directory, 'grass.png'), broken);
  await assert.rejects(() => loadTextures(manifest));
  broken.writeUInt32BE(192, 16);
  await writeFile(path.join(directory, 'grass.png'), broken);
  await assert.rejects(() => loadTextures(manifest));
});
