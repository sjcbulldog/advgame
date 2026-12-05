import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadTextures } from '../dist/resources.js';

test('loads the configured block PNGs using world type IDs', async () => {
  const { blocks, entities, objects } = await loadTextures();
  assert.deepEqual(blocks.map(texture => texture.id),   [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, ...Array.from({ length: 16 }, (_, i) => 12 + i), 28, 29, 30, 31, 32, 33, 34, 35, 36, ...  Array.from({ length: 8 }, (_, i) => 37 + i), 45, 46, 47, 48]);
    assert.ok(blocks.filter(texture => texture.id >= 37 && texture.id < 45).every(texture => texture.solid === false));
  assert.equal(blocks.find(texture => texture.id === 5).solid, false);
  assert.deepEqual(blocks.filter(texture => texture.id >= 12 && texture.id < 28).map(texture => texture.solid !== false), [true, true, true, true, false, false, false, false, true, true, true, true, false, false, false, false]);
  assert.notEqual(blocks.find(texture => texture.id === 28).solid, false);
  assert.equal(blocks.find(texture => texture.id === 30).solid, false);
  for (const texture of blocks) {
    assert.equal(Buffer.from(texture.png).readUInt32BE(16), 192);
    assert.equal(Buffer.from(texture.png).readUInt32BE(20), 32);
  }
  assert.deepEqual(entities.map(({ name, type }) => ({ name, type })),
    [{ name: 'player', type: 'human' }, { name: 'vampire', type: 'human' }, { name: 'shopkeeper', type: 'human' },
      { name: 'snake', type: 'snake' }, { name: 'goblin', type: 'small-human' }, { name: 'scorpion', type: 'scorpion' }]);
  assert.deepEqual(new Set(objects.map(({ type }) => type)), new Set(['sword', 'axe', 'shovel', 'pickaxe', 'hammer', 'door', 'sign', 'snowcap', 'torch', 'bed', 'chest']));
  for (let id = 45; id < 49; id++) assert.notEqual(blocks.find(texture => texture.id === id).solid, false, 'chests are solid blocks');
  assert.equal(entities.find(entity => entity.name === 'goblin').mob, true);
  assert.equal(entities.find(entity => entity.name === 'goblin').combat.maxHealth, 6);
  assert.equal(entities.find(entity => entity.name === 'goblin').combat.attack.sides, 2);
  assert.equal(entities.find(entity => entity.name === 'shopkeeper').mob, false);
  assert.deepEqual(['Simple Sword', 'Simple Axe', 'Simple Shovel', 'Simple Pick Axe', 'Simple Hammer']
    .map(name => objects.find(object => object.name === name).weapon.sides), [8, 6, 3, 4, 4]);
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
  await mkdir(path.join(directory, 'textures'));
  await copyFile(new URL('../../resources/textures/grass.png', import.meta.url), path.join(directory, 'textures', 'grass.png'));
  await copyFile(new URL('../../resources/textures/player.png', import.meta.url), path.join(directory, 'textures', 'player.png'));
  const player = { name: 'player', type: 'human', image: 'textures/player.png' };
  const writeManifest = (blocks, entities = [player], extra = {}) =>
    writeFile(manifest, JSON.stringify({ version: '1.0', worldDir: 'world', blocks, entities, ...extra }));
  const block = id => ({ id, name: ['grass', 'dirt', 'stone', 'log', 'leaves', 'water', 'planks', 'window', 'bush_stem', 'bush_leaves', 'berries', 'bricks'][id], image: 'textures/grass.png' });
  const valid = [block(0), block(1), block(2), block(3), block(4), block(5), block(6), block(7), block(8), block(9), block(10), block(11), { id: 30, name: 'snow', image: 'textures/grass.png' }, { id: 31, name: 'amethyst', image: 'textures/grass.png' }, { id: 32, name: 'crystal', image: 'textures/grass.png' }, { id: 28, name: 'sand', image: 'textures/grass.png' }];
  await writeManifest(valid);
  assert.equal((await loadTextures(manifest)).worldDir, path.resolve('world'));
  await copyFile(new URL('../../resources/textures/snowcap.png', import.meta.url), path.join(directory, 'textures', 'cap.png'));
  await writeManifest([{ ...valid[0], equip: 'head' }, ...valid.slice(1)], [player], {
    objects: [{ id: 0, name: 'Cap', type: 'snowcap', image: 'textures/cap.png', equip: 'feet' }]
  });
  const equippable = await loadTextures(manifest);
  assert.equal(equippable.blocks[0].equip, 'head');
  assert.equal(equippable.objects[0].equip, 'feet');
  assert.equal(equippable.blocks[1].equip, undefined);
  await writeManifest([{ ...valid[0], tools: ' shovel, axe,shovel ' }, ...valid.slice(1)], [player], {
    objects: [{ id: 0, name: 'Cap', type: 'snowcap', image: 'textures/cap.png', tools: 'axe,hammer', strength: 3 }]
  });
  const toolCatalog = await loadTextures(manifest);
  assert.equal(toolCatalog.blocks[0].tools, 'shovel,axe');
  assert.equal(toolCatalog.objects[0].tools, 'axe,hammer');
  assert.equal(toolCatalog.objects[0].strength, 3);
  assert.equal(toolCatalog.blocks[1].tools, undefined);
  for (const tools of [null, [], 1, 'unknown', 'axe,', ',shovel', 'axe,,shovel']) {
    await writeManifest([{ ...valid[0], tools }, ...valid.slice(1)]);
    await assert.rejects(() => loadTextures(manifest), /tools/);
    await writeManifest(valid, [player], { objects: [{ id: 0, name: 'Cap', type: 'snowcap', image: 'textures/cap.png', tools }] });
    await assert.rejects(() => loadTextures(manifest), /tools/);
  }
  for (const strength of [null, 0, -1, 1.5, '3', 0x100000000]) {
    await writeManifest(valid, [player], { objects: [{ id: 0, name: 'Cap', type: 'snowcap', image: 'textures/cap.png', strength }] });
    await assert.rejects(() => loadTextures(manifest), /strength/);
  }
  for (const equip of ['back', '', null, ['head'], 1]) {
    await writeManifest([{ ...valid[0], equip }, ...valid.slice(1)]);
    await assert.rejects(() => loadTextures(manifest), /equipment slot/);
    await writeManifest(valid, [player], { objects: [{ id: 0, name: 'Cap', type: 'snowcap', image: 'textures/cap.png', equip }] });
    await assert.rejects(() => loadTextures(manifest), /equipment slot/);
  }
  const building = { id: 0, type: 'house', name: 'House', base: { width: 6, length: 6, height: 3 }, materials: { sides: 'planks', floor: 'dirt', roof: 'stone' } };
  await writeManifest(valid, [player], { buildings: [building] });
  const loaded = (await loadTextures(manifest)).buildings;
  assert.deepEqual(loaded.map(({ width, length, height, sides, floor, roof }) => ({ width, length, height, sides, floor, roof })),
    [{ width: 6, length: 6, height: 3, sides: 6, floor: 1, roof: 2 }]);
  await writeFile(path.join(directory, 'quest.json'), JSON.stringify({ init: [
    { type: 'town', name: 'Test', roads: ['stone'], buildings: [{ building: 'House', name: 'Home' }] }
  ] }));
  await writeManifest(valid, [player], { buildings: [building], quests: ['quest.json'] });
  assert.equal((await loadTextures(manifest)).quests[0].name, 'Test');
  await writeManifest(valid, [player], { buildings: [building], quests: ['missing.json'] });
  await assert.rejects(() => loadTextures(manifest), /ENOENT/);
  await writeManifest(valid, [player], { buildings: [{ ...building, type: 'castle' }] });
  await assert.rejects(() => loadTextures(manifest), /building type/);
  await writeManifest(valid, [player], { buildings: [{ ...building, materials: { ...building.materials, roof: 'gold' } }] });
  await assert.rejects(() => loadTextures(manifest), /material/);
  await writeManifest(valid, [player], { version: '2.0' });
  await assert.rejects(() => loadTextures(manifest), /version/);
  await writeManifest(valid, [player], { version: undefined });
  await assert.rejects(() => loadTextures(manifest), /version/);
  await writeManifest(valid, [player], { worldDir: undefined });
  await assert.rejects(() => loadTextures(manifest), /worldDir/);
  await writeManifest(valid, [player], { worldDir: undefined, worlddir: 'legacy' });
  assert.equal((await loadTextures(manifest)).worldDir, path.resolve('legacy'));
  await writeManifest(valid, [player], { worlddir: 'legacy' });
  await assert.rejects(() => loadTextures(manifest), /both "worldDir" and "worlddir"/);
  await writeManifest(valid, [player]);
  assert.deepEqual((await loadTextures(manifest)).newPlayers, { gold: 10, spawn: { x: 0, z: 0 } });
  await writeManifest(valid, [player], { newPlayers: { gold: 0, spawn: { x: 40, z: -24 } } });
  assert.deepEqual((await loadTextures(manifest)).newPlayers, { gold: 0, spawn: { x: 40, z: -24 } });
  await writeManifest(valid, [player], { newplayers: { gold: 7 } });
  assert.deepEqual((await loadTextures(manifest)).newPlayers, { gold: 7, spawn: { x: 0, z: 0 } });
  await writeManifest(valid, [player], { newPlayers: { spawn: { x: 0, y: 0, z: 0 } } });
  await assert.rejects(() => loadTextures(manifest), /newPlayers.spawn/);
  await writeManifest(valid, [player], { newPlayers: { gold: -1 } });
  await assert.rejects(() => loadTextures(manifest), /newPlayers.gold/);
  const cap = { id: 0, name: 'Cap', type: 'snowcap', image: 'textures/cap.png' };
  await writeManifest(valid, [player], { objects: [{ ...cap, id: 1 }] });
  assert.equal((await loadTextures(manifest)).objects[0].id, 1);
  const sparseObjects = [{ ...cap, id: 1000 }, { ...cap, id: 7, name: 'Other cap' }];
  const sparseQuest = { init: [
    { type: 'object', object: 1000, qindex: 0 },
    { type: 'object', object: 'Other cap', qindex: 1 },
    { type: 'building', building: 'House', name: 'Home', contains: [{ object: 7 }, { object: 'Cap' }] },
    { type: 'cave', name: 'Cave', size: 'small', contains: { object: 1000 } }
  ], steps: [{ type: 'get-object', object: 0 }] };
  await writeFile(path.join(directory, 'ids.json'), JSON.stringify(sparseQuest));
  for (const objects of [sparseObjects, [...sparseObjects].reverse()]) {
    await writeManifest(valid, [player], { objects, quests: ['ids.json'],
      buildings: [{ ...building, contains: [{ object: 1000 }, { object: 'Other cap' }] }] });
    const catalog = await loadTextures(manifest);
    assert.deepEqual(catalog.objects.map(object => object.id), objects.map(object => object.id));
    assert.deepEqual(catalog.buildings[0].contains.map(item => item.object), [1000, 7]);
    assert.deepEqual(catalog.questObjects.map(item => item.object), [1000, 7]);
    assert.deepEqual(catalog.quests[0].buildings[0].contains.map(item => item.object), [7, 1000]);
    assert.equal(catalog.caves[0].contains.object, 1000);
    assert.equal(catalog.questDefinitions[0].steps[0].text, 'Get Cap');
  }
  await writeFile(path.join(directory, 'ids.json'), JSON.stringify({ init: [{ type: 'object', object: 0 }] }));
  await assert.rejects(() => loadTextures(manifest), /Unknown object 0/);
  await writeManifest(valid, [player], { objects: [cap, { ...cap, name: 'Another cap' }] });
  await assert.rejects(() => loadTextures(manifest), /Duplicate object id 0/);
  for (const id of [undefined, null, -1, 1.5, '1', 32768]) {
    await writeManifest(valid, [player], { objects: [{ ...cap, id }] });
    await assert.rejects(() => loadTextures(manifest), /Invalid object id/);
  }
  await writeManifest(valid, [player], { objects: [cap, { ...cap, id: 1 }] });
  await assert.rejects(() => loadTextures(manifest), /Duplicate object name "Cap"/);
  await writeManifest(valid, [player], { buildings: [building, { ...building, id: 1 }] });
  await assert.rejects(() => loadTextures(manifest), /Duplicate building name "House"/);
  await writeManifest([...valid, { id: 40, name: 'grass', image: 'textures/grass.png' }]);
  await assert.rejects(() => loadTextures(manifest), /Duplicate block name "grass"/);
  await writeManifest([block(0), block(0), block(2)]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest([{ id: 0, name: 'bad', image: '../grass.png' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest([{ ...block(0), name: 'stone' }, ...valid.slice(1)]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid.slice(0, -1));
  await assert.rejects(() => loadTextures(manifest), /Missing generated block type 28/);
  await writeManifest([...valid.slice(0, -1), { ...valid.at(-1), name: 'dune' }]);
  await assert.rejects(() => loadTextures(manifest), /Unexpected name/);
  await writeManifest(valid, [player, player]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid, [{ ...player, image: '../player.png' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid, [{ ...player, image: 'textures/grass.png' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid, [{ ...player, type: 'animal' }]);
  await assert.rejects(() => loadTextures(manifest));
  await writeManifest(valid, [{ ...player, mob: true }]);
  await assert.rejects(() => loadTextures(manifest), /Mob requires combat attributes/);
  await writeManifest(valid, [{ ...player, mob: 'true' }]);
  await assert.rejects(() => loadTextures(manifest), /mob/);
  await writeManifest(valid, [player], { objects: [{ id: 0, name: 'Bad sword', type: 'sword', image: 'textures/player.png',
    weapon: { dice: 1, sides: 0, ability: 'strength', reach: 2, cooldownMs: 1000 } }] });
  await assert.rejects(() => loadTextures(manifest), /combat weapon/);
  await copyFile(new URL('../../resources/textures/torch.png', import.meta.url), path.join(directory, 'textures', 'torch.png'));
  await writeManifest(valid, [player], { objects: [{ id: 0, name: 'Torch', type: 'torch', image: 'textures/torch.png' }] });
  await assert.rejects(() => loadTextures(manifest), /Missing torch block textures/);
  await writeManifest([...valid, { id: 33, name: 'torch_positive_x', image: 'textures/grass.png' }]);
  await assert.rejects(() => loadTextures(manifest), /Torch blocks.*non-solid/);
  await writeManifest(valid);
  const broken = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(broken);
  broken.write('IHDR', 12);
  broken.writeUInt32BE(193, 16);
  broken.writeUInt32BE(32, 20);
  await writeFile(path.join(directory, 'textures', 'grass.png'), broken);
  await assert.rejects(() => loadTextures(manifest));
  broken.writeUInt32BE(192, 16);
  await writeFile(path.join(directory, 'textures', 'grass.png'), broken);
  await assert.rejects(() => loadTextures(manifest));
});
