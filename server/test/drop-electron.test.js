import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { EMPTY } from '@adv/protocol';
import { startServer } from '../dist/server.js';
import { WorldStore } from '../dist/world.js';
import { ObjectStore } from '../dist/objects.js';
import { loadTextures } from '../dist/resources.js';

async function eventually(fn) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for inventory drop');
}

test('held 3D items appear in Electron and disappear when dropped from inventory', {
  skip: !process.env.ADV_ELECTRON_TEST, timeout: 60000
}, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-drop-electron-'));
  let electron;
  let ws;
  let service;
  t.after(async () => {
    ws?.close();
    if (electron && electron.exitCode === null && electron.signalCode === null) {
      const exited = once(electron, 'exit');
      electron.kill();
      await exited;
    }
    await service?.close();
    await rm(directory, { recursive: true, force: true });
  });
  const textures = await loadTextures();
  textures.objects = textures.objects.filter(def => def.type === 'hammer');
  const hammer = textures.objects[0].name;
  await writeFile(path.join(directory, 'objects.json'), JSON.stringify({
    nextId: 3, held: { '1': 1 }, objects: [
      { id: 1, name: hammer, userId: '1' }, { id: 2, name: hammer, userId: '1' }
    ]
  }));
  const objects = await ObjectStore.open(directory, [hammer], ['hammer']);
  const world = new WorldStore(7);
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
    for (let y = 39; y <= 44; y++) world.setBlock({ x, y, z }, y === 39 ? 2 : EMPTY);
  }
  service = await startServer({
    world, objects, textures, port: 0,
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
    const originalBitmap = window.createImageBitmap;
    window.createImageBitmap = async function(blob, ...args) {
      if (blob.size === ${textures.blocks.find(block => block.id === 28).png.length} && !window.__sandTexture) {
        window.__sandTexture = Array.from(new Uint8Array(await blob.arrayBuffer()));
      }
      return originalBitmap.call(this, blob, ...args);
    };
    window.__heldFrames = 0;
    const { HeldItemView } = await import('../dist/held-item.js');
    const originalUpdate = HeldItemView.prototype.update;
    HeldItemView.prototype.update = function(camera, dt) {
      originalUpdate.call(this, camera, dt);
      window.__heldFrames++;
      const mesh = this.root.getObjectByName('held-item');
      window.__heldMesh = !!mesh && mesh.isMesh && mesh.geometry.getAttribute('position').count > 0;
    };
    window.adv.onWorldObjects(items => window.__droppedObjects = items);
    document.querySelector('#login').value = 'drop';
    document.querySelector('#password').value = 'test';
    document.querySelector('#login-form').requestSubmit(); return true; })()`);
  await eventually(() => evaluate(`document.querySelector('#coordinates').textContent.includes('Grounded') &&
    document.querySelector('#inventory-list').textContent.includes('x2')`));
  assert.deepEqual(Buffer.from(await evaluate('window.__sandTexture')), Buffer.from(textures.blocks.find(block => block.id === 28).png));
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI' })); true`);
  assert.equal(await evaluate('document.querySelector("#inventory").hidden'), false);
  assert.equal(await evaluate('document.querySelector("#hand") === null'), true);
  await eventually(() => evaluate('window.__heldFrames > 0 && window.__heldMesh'));
  assert.equal(await evaluate('document.querySelector("#inventory-list li").classList.contains("held")'), true);
  assert.equal(await evaluate(`!document.querySelector('#inventory-list li').dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))`), true);
  await eventually(() => objects.inventory('1').length === 1);
  await eventually(() => evaluate(`window.__droppedObjects.length === 1 &&
    !document.querySelector('#inventory-list').textContent.includes('x2') &&
    !document.querySelector('#inventory-list li').classList.contains('held')`));
  assert.equal(objects.heldBy('1'), 0);
  assert.equal(await evaluate('window.__droppedObjects[0].id'), 1);
  const heldFrames = await evaluate('window.__heldFrames');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await evaluate('window.__heldFrames'), heldFrames, 'held model must disappear after dropping it');
  assert.equal(objects.inventory('1').length, 1, 'drop must not be immediately collected');
  assert.deepEqual(exceptions, []);
});
