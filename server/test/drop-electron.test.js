import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { EMPTY } from '@adv/protocol';
import { startServer } from '../dist/server.js';
import { WorldStore } from '../dist/world.js';
import { ObjectStore } from '../dist/objects.js';
import { loadTextures } from '../dist/resources.js';
import { Npcs } from '../dist/npcs.js';
import { PlayerStatsStore } from '../dist/stats.js';
import { QuestProgress } from '../dist/quest-progress.js';
import { CombatJournal } from '../dist/combat-journal.js';
import { EntityCombatStore } from '../dist/combat-state.js';
import { BearSpawnStore } from '../dist/bear-spawns.js';
import { GoldStore } from '../dist/gold.js';

async function eventually(fn) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for inventory drop');
}

test('Electron inventory drops, NPC shopping, and combat dialogue closure', {
  skip: !process.env.ADV_ELECTRON_TEST, timeout: 60000
}, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-drop-electron-'));
  let electron;
  let ws;
  let service;
  let stats;
  t.after(async () => {
    ws?.close();
    if (electron && electron.exitCode === null && electron.signalCode === null) {
      const exited = once(electron, 'exit');
      electron.kill();
      await exited;
    }
    await service?.close();
    await stats?.save();
    await rm(directory, { recursive: true, force: true });
  });
  const textures = await loadTextures();
  textures.blocks.find(block => block.id === 0).equip = 'head';
  textures.objects = textures.objects.filter(def => def.type === 'hammer');
  const bearTexture = textures.entities.find(entity => entity.name === 'bear');
  bearTexture.combat = { ...bearTexture.combat, maxHealth: 1, speed: 0, detectionRange: 0, xp: 30, gold: 3 };
  const hammer = textures.objects[0].name;
  await writeFile(path.join(directory, 'objects.json'), JSON.stringify({
    nextId: 3, held: { '1': 1 }, objects: [
      { id: 1, name: hammer, userId: '1' }, { id: 2, name: hammer, userId: '1' }
    ]
  }));
  const journal = await CombatJournal.open(directory);
  const combat = await EntityCombatStore.open(directory, journal);
  const bearSpawns = await BearSpawnStore.open(directory, journal);
  const gold = await GoldStore.open(directory, journal);
  const testBear = bearSpawns.ensure({ rx: 0, rz: 0, x: 2.5, y: 40, z: 0.5, heading: 0 });
  await bearSpawns.save();
  const objects = await ObjectStore.open(directory, [hammer], ['hammer'], journal);
  const world = new WorldStore(7);
  world.useJournal(journal, path.join(directory, 'world.adv.gz'));
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
    for (let y = 39; y <= 44; y++) world.setBlock({ x, y, z }, y === 39 ? 2 : EMPTY);
  }
  world.addNpcHome({ entity: 'shopkeeper', questRef: 'test-building', y: 40, minX: 0, maxX: 0, minZ: -3, maxZ: -3, spawnX: 0, spawnZ: -3,
    stock: [{ id: 1, object: 0, label: 'Gift hammer', cost: 0, questRef: 'test-object' }, { id: 2, object: 0, label: 'Gold hammer', cost: 5 },
      { id: 3, object: 0, label: 'Costly hammer', cost: 50 }] });
  const npcs = new Npcs(world, name => textures.entities.findIndex(entity => entity.name === name));
  stats = await PlayerStatsStore.open(directory, Math.random, journal);
  world.addTown({ key: 'test-town', x: 10, z: 10, level: 39, width: 5, length: 5, height: 8 });
  const questProgress = await QuestProgress.open(directory, [
    { key: 'test', name: 'Test Quest', steps: [{ type: 'find', target: 'test-town', text: 'Find Test Town' },
      { type: 'get-object', target: 'test-object', text: 'Get Quest Hammer' },
      { type: 'give-object', target: 'test-building', object: 'test-object', text: 'Give Quest Hammer' }] },
    { key: 'other', name: 'Other Quest', steps: [{ type: 'get-object', target: 'other', text: 'Get Other Item' }] },
    { key: 'instant', name: 'Instant Quest', steps: [{ type: 'get-object', target: 'instant-item', text: 'Get Instant Item' }] }
  ], journal);
  let roll = 0;
  service = await startServer({
    world, objects, npcs, stats, questProgress, textures, journal, combat, bearSpawns, gold, saveWorld: () => world.save(path.join(directory, 'world.adv.gz')),
    random: () => roll, port: 0,
    authenticate: async () => ({ id: '1', displayName: 'Drop test' }),
    positions: {
      load: async () => ({ x: 0.5, y: 40, z: 0.5, heading: 0, walking: false }),
      save: async () => {}
    }
  });
  const requireClient = createRequire(new URL('../../client/package.json', import.meta.url));
  electron = spawn(requireClient('electron'), [
    '--headless', '--disable-gpu', '--remote-debugging-port=0',
    `--user-data-dir=${path.join(directory, 'electron')}`, '.'
  ], {
    cwd: fileURLToPath(new URL('../../client/', import.meta.url)),
    env: { ...process.env, ADV_PORT: String(service.port) }, stdio: ['ignore', 'pipe', 'pipe']
  });
  let diagnostics = '';
  electron.stdout.resume();
  electron.stderr.on('data', data => diagnostics += data);
  const endpoint = await eventually(() => {
    if (electron.exitCode !== null) throw new Error(diagnostics);
    return /DevTools listening on (ws:\/\/[^\s]+)/.exec(diagnostics)?.[1];
  });
  const origin = endpoint.replace('ws:', 'http:').split('/devtools/')[0];
  const page = await eventually(async () => {
    const pages = await (await fetch(`${origin}/json`)).json();
    return pages.find(page => page.type === 'page' && page.url.includes('index.html'));
  });
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  const exceptions = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else if (message.method === 'Runtime.exceptionThrown') {
      exceptions.push(message.params.exceptionDetails.text);
    }
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
    pending.set(id, message => {
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  await call('Runtime.enable');
  await eventually(() => evaluate('!!window.adv && !!document.querySelector("#scene canvas")'));
  await evaluate(`(async () => { window.__droppedObjects = [];
    window.__sandTexture = undefined;
    window.__bearTextures = [];
    const originalBitmap = window.createImageBitmap;
    window.createImageBitmap = async function(blob, ...args) {
      if (blob.size === ${textures.blocks.find(block => block.id === 28).png.length} && !window.__sandTexture) {
        window.__sandTexture = Array.from(new Uint8Array(await blob.arrayBuffer()));
      }
      if (blob.size === ${textures.entities.find(entity => entity.name === 'bear').png.length}) {
        window.__bearTextures.push(Array.from(new Uint8Array(await blob.arrayBuffer())));
      }
      return originalBitmap.call(this, blob, ...args);
    };
    window.__heldFrames = 0;
    const { BearViews } = await import('../dist/bears.js');
    const originalBearSnapshot = BearViews.prototype.snapshot;
    BearViews.prototype.snapshot = function(actors) {
      originalBearSnapshot.call(this, actors);
      const bear = actors.map(actor => this.scene.getObjectByName('bear-' + actor.id)).find(Boolean);
      if (bear) {
        const maps = ['head', 'body', 'leg', 'muzzle'].map(name => bear.getObjectByName(name)?.material.map);
        window.__bearRendered = maps.every(map => map?.isCanvasTexture);
        if (window.__bearRendered && !window.__bearPanels) window.__bearPanels = maps.map(map =>
          Array.from(map.image.getContext('2d').getImageData(0, 0, 32, 32).data));
      }
    };
    const { HeldItemView } = await import('../dist/held-item.js');
    const originalUpdate = HeldItemView.prototype.update;
    HeldItemView.prototype.update = function(camera, dt) {
      originalUpdate.call(this, camera, dt);
      window.__heldFrames++;
      const mesh = this.root.getObjectByName('held-item');
      window.__heldMesh = !!mesh && mesh.isMesh && mesh.geometry.getAttribute('position').count > 0;
    };
    window.adv.onWorldObjects(items => window.__droppedObjects = items);
    window.adv.onEquipment(equipment => window.__equipment = equipment);
    window.adv.onNpcs(items => window.__npcReady = items.length > 0);
    window.adv.onCombatResult(result => window.__combatResult = result);
    document.querySelector('#login').value = 'drop';
    document.querySelector('#password').value = 'test';
    document.querySelector('#login-form').requestSubmit(); return true; })()`);
  await eventually(() => evaluate(`document.querySelector('#coordinates').textContent.includes('Grounded') &&
    document.querySelector('#inventory-list').childElementCount === 1 &&
    !document.querySelector('#inventory-list').textContent.includes('x2')`));
  await eventually(() => evaluate('window.__bearRendered === true'));
  assert.ok((await evaluate('window.__bearTextures')).some(bytes =>
    Buffer.from(bytes).equals(Buffer.from(textures.entities.find(entity => entity.name === 'bear').png))));
  const bearPng = PNG.sync.read(Buffer.from(textures.entities.find(entity => entity.name === 'bear').png));
  const panels = await evaluate('window.__bearPanels');
  for (let panel = 0; panel < 4; panel++) for (let y = 0; y < 32; y++) {
    assert.deepEqual(Buffer.from(panels[panel].slice(y * 128, (y + 1) * 128)),
      bearPng.data.subarray((y * 128 + panel * 32) * 4, (y * 128 + (panel + 1) * 32) * 4));
  }
  assert.deepEqual(Buffer.from(await evaluate('window.__sandTexture')), Buffer.from(textures.blocks.find(block => block.id === 28).png));
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI' })); true`);
  assert.equal(await evaluate('document.querySelector("#inventory").hidden'), false);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true })); true`);
  assert.equal(await evaluate(`!document.querySelector('#help-overlay').hidden &&
    document.activeElement.id === 'help-close' && !document.querySelector('#inventory').hidden`), true);
  assert.equal(await evaluate(`(() => { const r = document.querySelector('#help').getBoundingClientRect();
    return Math.abs(r.left + r.width / 2 - innerWidth / 2) < 1 &&
      Math.abs(r.top + r.height / 2 - innerHeight / 2) < 1; })()`), true);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ' })); true`);
  assert.equal(await evaluate(`!document.querySelector('#inventory').hidden && document.querySelector('#quests').hidden`), true);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' })); true`);
  assert.equal(await evaluate(`document.querySelector('#help-overlay').hidden && !document.querySelector('#inventory').hidden`), true);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', code: 'Slash', shiftKey: true }));
    document.querySelector('#help-close').click(); true`);
  assert.equal(await evaluate(`document.querySelector('#help-overlay').hidden`), true);
  await evaluate(`document.querySelector('#sign-form').hidden = false; document.querySelector('#sign-text').focus();
    document.querySelector('#sign-text').dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    document.querySelector('#sign-form').hidden = true; true`);
  assert.equal(await evaluate(`document.querySelector('#help-overlay').hidden`), true);
  assert.equal(await evaluate('document.querySelector("#hand") === null'), true);
  await eventually(() => evaluate('window.__heldFrames > 0 && window.__heldMesh'));
  await evaluate(`document.querySelector('#tab-equipped').click(); true`);
  assert.equal(await evaluate(`document.querySelectorAll('#inventory-list li').length`), 5);
  assert.equal(await evaluate(`document.querySelector('[data-slot="hands"]').classList.contains('equipped')`), true);
  await evaluate(`document.querySelector('[data-slot="hands"]').click(); true`);
  await eventually(() => objects.heldBy('1') === 0);
  await evaluate(`document.querySelector('#tab-objects').click(); true`);
  await eventually(() => evaluate(`document.querySelector('#inventory-list').textContent.includes('x2')`));
  await evaluate(`document.querySelector('#inventory-list li').click(); true`);
  await eventually(() => objects.heldBy('1') === 1);
  await eventually(() => evaluate(`!document.querySelector('#inventory-list').textContent.includes('x2')`));
  await evaluate(`document.querySelector('#inventory-list li').click(); true`);
  await eventually(() => objects.heldBy('1') === 2);
  await eventually(() => evaluate('window.__equipment.hands === 2'));
  await evaluate(`document.querySelector('#inventory-list li').click(); true`);
  await eventually(() => objects.heldBy('1') === 1);
  await eventually(() => evaluate('window.__equipment.hands === 1'));
  await evaluate(`document.querySelector('#tab-equipped').click(); true`);
  assert.equal(await evaluate(`!document.querySelector('[data-slot="hands"]').dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))`), true);
  await eventually(() => objects.inventory('1').length === 1);
  await eventually(() => evaluate(`window.__droppedObjects.length === 1 &&
    document.querySelector('[data-slot="hands"]').textContent.includes('Empty')`));
  await evaluate(`document.querySelector('#tab-objects').click(); true`);
  assert.equal(objects.heldBy('1'), 0);
  assert.equal(await evaluate('window.__droppedObjects[0].id'), 1);
  const heldFrames = await evaluate('window.__heldFrames');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await evaluate('window.__heldFrames'), heldFrames, 'held model must disappear after dropping it');
  assert.equal(objects.inventory('1').length, 1, 'drop must not be immediately collected');
  await eventually(() => evaluate('window.__npcReady === true'));
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI' })); true`);
  assert.deepEqual(await evaluate(`(() => {
    const canvas = document.querySelector('#scene > canvas');
    let locked = true, exits = 0, requests = 0;
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked ? canvas : null });
    document.exitPointerLock = () => { exits++; locked = false; };
    canvas.requestPointerLock = () => { requests++; locked = true; return Promise.resolve(); };
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    const released = !locked && !document.querySelector('#help-overlay').hidden;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    const restored = locked && document.querySelector('#help-overlay').hidden;
    delete document.pointerLockElement;
    delete document.exitPointerLock;
    delete canvas.requestPointerLock;
    return { released, restored, exits, requests };
  })()`), { released: true, restored: true, exits: 1, requests: 1 });
  await evaluate(`
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => document.querySelector('#scene > canvas') });
    document.querySelector('#scene > canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    true`);
  assert.equal(await evaluate(`document.querySelector('#npc-dialog').hidden`), true);
  await evaluate(`document.querySelector('#scene > canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true })); true`);
  await eventually(() => evaluate(`!document.querySelector('#npc-dialog').hidden && document.querySelectorAll('#npc-items button').length === 3`));
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#npc-items button')).map(b => [b.textContent.trim(), b.disabled])`),
    [['Gift hammer — 0 gold', false], ['Gold hammer — 5 gold', false], ['Costly hammer — 50 gold', true]]);
  await evaluate(`document.querySelectorAll('#npc-items button')[1].click(); true`);
  await eventually(() => evaluate(`document.querySelectorAll('#npc-items button').length === 2`));
  assert.equal(stats.get('1').gold, 5);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH' })); true`);
  assert.equal(await evaluate(`document.querySelector('#npc-dialog').hidden && !document.querySelector('#character').hidden`), true);
  assert.equal(await evaluate(`Math.abs(document.querySelector('#character').getBoundingClientRect().right - document.querySelector('#scene').getBoundingClientRect().right + 16) < 1`), true);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI' })); true`);
  assert.equal(await evaluate(`document.querySelector('#character').hidden && !document.querySelector('#inventory').hidden`), true);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ' })); true`);
  assert.equal(await evaluate(`document.querySelector('#inventory').hidden && !document.querySelector('#quests').hidden`), true);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#quest-list button')).map(b => b.textContent)`), ['Test Quest', 'Other Quest', 'Instant Quest']);
  await evaluate(`document.querySelector('#quest-list button').click(); true`);
  await eventually(() => evaluate(`!document.querySelector('#quest-step').hidden && document.querySelector('#quest-step').textContent === 'Find Test Town'`));
  assert.equal(await evaluate(`document.querySelector('#quests').hidden`), true);
  await eventually(() => evaluate(`!document.querySelector('#quest-direction').hidden && !document.querySelector('#quest-arrow').hidden`));
  assert.equal(await evaluate(`document.querySelector('#quest-celebration').hidden`), true);
  assert.ok(Math.abs(await evaluate(`parseFloat(document.querySelector('#quest-arrow').style.transform.slice(7))`) - 3 * Math.PI / 4) < 0.01);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#quest-step')).fontSize`), '17px');
  await evaluate(`document.dispatchEvent(new MouseEvent('mousemove', { movementX: 160 })); true`);
  await eventually(() => evaluate(`Math.abs(parseFloat(document.querySelector('#quest-arrow').style.transform.slice(7)) - (3 * Math.PI / 4 - 0.4)) < 0.01`));
  await evaluate(`document.dispatchEvent(new MouseEvent('mousemove', { movementX: -160 })); true`);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ' })); document.querySelectorAll('#quest-list button')[1].click(); true`);
  await eventually(() => evaluate(`document.querySelector('#quest-step').textContent === 'Get Other Item' && document.querySelector('#quest-distance').textContent === 'Location unavailable'`));
  assert.equal(await evaluate(`document.querySelector('#quest-celebration').hidden`), true);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ' })); document.querySelector('#quest-list button').click(); true`);
  await eventually(() => evaluate(`document.querySelector('#quest-step').textContent === 'Find Test Town'`));
  assert.equal(await evaluate(`document.querySelector('#quest-celebration').hidden`), true);
  questProgress.update('1', { x: 11, y: 40, z: 11, heading: 0, walking: false }, undefined, world, objects);
  await eventually(() => evaluate(`document.querySelector('#quest-step').textContent === 'Get Quest Hammer'`));
  await eventually(() => evaluate(`!document.querySelector('#quest-celebration').hidden && document.querySelector('#quest-celebration-title').textContent === 'Quest step completed!' && document.querySelector('#quest-celebration-steps').textContent === 'Find Test Town'`));
  assert.equal(await evaluate(`document.querySelector('#quest-celebration-steps').getBoundingClientRect().top >= document.querySelector('#quest-celebration-title').getBoundingClientRect().bottom`), true);
  await eventually(() => evaluate(`Math.abs(parseFloat(document.querySelector('#quest-arrow').style.transform.slice(7))) < 0.01`));
  objects.createItem(0, { userId: '1' }, 'Quest hammer', 'test-object');
  await eventually(() => evaluate(`document.querySelector('#quest-step').textContent === 'Give Quest Hammer'`));
  await evaluate(`document.querySelector('#scene > canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true })); true`);
  await eventually(() => evaluate(`!document.querySelector('#npc-dialog').hidden && document.querySelectorAll('#npc-items button').length === 2`));
  await evaluate(`document.querySelector('#npc-tab-give').click(); true`);
  await eventually(() => evaluate(`Array.from(document.querySelectorAll('#npc-give-items button')).some(b => b.textContent === 'Quest hammer')`));
  await evaluate(`Array.from(document.querySelectorAll('#npc-give-items button')).find(b => b.textContent === 'Quest hammer').click(); true`);
  await eventually(() => evaluate(`document.querySelector('#quest-step').hidden`));
  await eventually(() => evaluate(`document.querySelector('#quest-direction').hidden`));
  await evaluate(`document.querySelector('#npc-tab-buy').click(); true`);
  await eventually(() => evaluate(`Array.from(document.querySelectorAll('#npc-items button')).some(b => b.textContent.includes('Quest hammer') && b.textContent.includes('0 gold'))`));
  await eventually(() => evaluate(`!document.querySelector('#quest-celebration').hidden && document.querySelector('#quest-celebration-title').textContent === 'Quest Completed' && document.querySelector('#quest-celebration-steps').textContent === 'Give Quest Hammer'`));
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ' })); true`);
  assert.equal(await evaluate(`document.querySelector('#quest-list button').disabled && document.querySelector('#quest-list button').textContent.includes('completed')`), true);
  objects.createItem(0, { userId: '1' }, 'Instant hammer', 'instant-item');
  await evaluate(`document.querySelectorAll('#quest-list button')[2].click(); true`);
  await eventually(() => evaluate(`document.querySelector('#quest-celebration-title').textContent === 'Quest Completed' && document.querySelector('#quest-celebration-steps').textContent === 'Get Instant Item'`));
  await evaluate(`document.querySelector('#scene > canvas').dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true })); true`);
  await eventually(() => evaluate(`!document.querySelector('#npc-dialog').hidden`));
  await evaluate(`(async () => {
    await window.adv.move({ x: 0.5, y: 40, z: -0.5, heading: 0, walking: false, report: true });
    document.querySelector('#scene > canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    return true;
  })()`);
  await eventually(() => evaluate(`document.querySelector('#npc-dialog').hidden && window.__combatResult?.kind === 2 &&
    window.__combatResult.hit === false`));
  npcs.setAlive(1, false);
  roll = 0.99;
  await new Promise(resolve => setTimeout(resolve, 1100));
  await evaluate(`document.dispatchEvent(new MouseEvent('mousemove', { movementX: 628, movementY: 100 })); true`);
  await eventually(() => evaluate(`!document.querySelector('#combat-result').hidden &&
    document.querySelector('#combat-message').textContent === 'Target HP 1/1'`));
  await evaluate(`document.querySelector('#scene > canvas').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })); true`);
  await eventually(() => combat.ensure(`bear:${testBear.rx}:${testBear.rz}`, 1).health === 0);
  await eventually(() => evaluate(`document.querySelector('#combat-result').textContent.includes('Critical hit') &&
    document.querySelector('#target-health').value === 0`));
  assert.equal(stats.progression('1').xp, 30);
  assert.equal(gold.near({ x: 0, y: 2, z: 0 })[0].amount, 3);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH' })); true`);
  await eventually(() => evaluate(`document.querySelector('#character-stats').textContent.includes('30')`));
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH' })); true`);
  await eventually(async () => {
    if (stats.get('1').gold === 8) return true;
    await evaluate(`window.adv.move({ x: 2.5, y: 40, z: 0.5, heading: 0, walking: false, report: true })`);
    return stats.get('1').gold === 8;
  });
  await eventually(() => evaluate(`document.querySelector('#stats').textContent.includes('Gold 8')`));
  await questProgress.save();
  const carried = objects.inventory('1').map(item => item.id);
  assert.ok(carried.length);
  assert.equal(await service.damage('drop', 1000), 0);
  await eventually(() => evaluate(`!document.querySelector('#death').hidden`));
  assert.equal(stats.get('1').gold, 0);
  assert.equal(objects.inventory('1').length, 0);
  await evaluate(`document.querySelector('#respawn').click(); true`);
  await eventually(() => evaluate(`document.querySelector('#death').hidden && document.querySelector('#stats').textContent.includes('Gold 0')`));
  await eventually(() => evaluate(`document.querySelector('#coordinates').textContent.includes('Grounded')`));
  assert.equal(stats.get('1').health, stats.get('1').maxHealth);
  assert.ok(carried.every(id => objects.near({ x: 0, y: 2, z: 0 }, 3).some(item => item.id === id)));
  await service.addInventory('1', 'block', 0);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI' }));
    document.querySelector('#tab-blocks').click(); true`);
  await eventually(() => evaluate(`document.querySelector('#inventory-list').textContent.includes('Grass')`));
  await evaluate(`document.querySelector('#inventory-list li').click(); true`);
  await eventually(() => objects.equipment('1').head > 0);
  await eventually(() => evaluate(`document.querySelector('#inventory-list').childElementCount === 0`));
  await evaluate(`document.querySelector('#tab-equipped').click(); true`);
  assert.equal(await evaluate(`document.querySelector('[data-slot="head"]').textContent.includes('Grass')`), true);
  await evaluate(`document.querySelector('[data-slot="head"]').click(); true`);
  await eventually(() => objects.equipment('1').head === 0);
  await evaluate(`document.querySelector('#tab-blocks').click(); true`);
  await eventually(() => evaluate(`document.querySelector('#inventory-list').textContent.includes('Grass')`));
  assert.deepEqual(exceptions, []);
});
