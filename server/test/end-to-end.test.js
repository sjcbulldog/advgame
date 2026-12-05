import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../dist/database.js';
import { WorldStore } from '../dist/world.js';
import { EMPTY, MAX_INVENTORY } from '@adv/protocol';

async function eventually(fn, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for integration test condition');
}

async function unusedPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('addinv console command validates syntax and grants persistent blocks and objects by login', {
  skip: !process.env.ADV_DB_PASSWORD,
  timeout: 30000
}, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-addinv-console-'));
  const serverDirectory = path.join(directory, 'server');
  await mkdir(serverDirectory);
  const database = await openDatabase();
  const login = `inv-${randomUUID()}`;
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    await database.pool.execute('DELETE FROM users WHERE login = ?', [login]);
    await database.pool.end();
    await rm(directory, { recursive: true, force: true });
  });
  await database.addUser(login, randomUUID(), 'Inventory test');
  const user = await database.findUser(login);
  child = spawn(process.execPath, [fileURLToPath(new URL('../dist/main.js', import.meta.url)), '--seed', '24'], {
    cwd: serverDirectory, env: { ...process.env, ADV_PORT: String(await unusedPort()) }, stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', data => output += data);
  child.stderr.on('data', data => output += data);
  const wait = text => eventually(() => {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`advserve exited: ${output}`);
    return output.includes(text);
  });
  await wait('advserve listening');
  child.stdin.write(`addinv object ${login}\n`);
  await wait('Usage: addinv');
  child.stdin.write(`addinv object ${login} 999\n`);
  await wait('Unknown block or object ID');
  child.stdin.write(`addinv block missing-${randomUUID()} 0\n`);
  await wait('Unknown player');
  child.stdin.write(`addinv object ${login} 8 0\n`);
  await wait('Quantity must be a positive integer');
  child.stdin.write(`addinv block ${login} 0\n`);
  await wait(`Added block 0 to "${login}"`);
  child.stdin.write(`addinv object ${login} 8 3\n`);
  await wait(`Added object 8 to "${login}" (quantity 3)`);
  child.stdin.write(`addinv block ${login} 0 2\n`);
  await wait(`Added block 0 to "${login}" (quantity 2)`);
  child.stdin.write(`addinv object ${login} 8 ${MAX_INVENTORY}\n`);
  await wait('not have enough space');
  const saved = JSON.parse(await readFile(path.join(directory, 'world', 'objects.json'), 'utf8'));
  const items = saved.objects.filter(item => item.userId === user.id);
  assert.equal(items.length, 6);
  assert.equal(items.filter(item => item.block === 0).length, 3);
  assert.equal(items.filter(item => item.name === 'Torch').length, 3);
  child.stdin.write(`addgold ${login}\n`);
  await wait('Usage: addgold');
  child.stdin.write(`addgold missing-${randomUUID()} 5\n`);
  await wait('Add gold failed: Unknown player');
  child.stdin.write(`addgold ${login} 25\n`);
  await wait(`Added 25 gold to "${login}" (now 25)`);
  child.stdin.write(`addgold ${login} 5\n`);
  await wait(`Added 5 gold to "${login}" (now 30)`);
  const exit = once(child, 'exit');
  child.stdin.write('quit\n');
  await exit;
  assert.equal(child.exitCode, 0, output);
});

test('Electron logs in through main, streams on movement, blocks renderer networking, and server restores its save', {
  skip: !process.env.ADV_ELECTRON_TEST || !process.env.ADV_DB_PASSWORD,
  timeout: 90000
}, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'adv-e2e-'));
  const worldFile = path.join(directory, 'world', 'world.adv.gz');
  const serverDirectory = path.join(directory, 'server');
  await mkdir(serverDirectory);
  const serverRoot = fileURLToPath(new URL('..', import.meta.url));
  const clientRoot = fileURLToPath(new URL('../../client/', import.meta.url));
  const requireClient = createRequire(new URL('../../client/package.json', import.meta.url));
  const port = await unusedPort();
  // Keep the movement test's spawn path walkable and outside nearby bear detection.
  const seed = 24;
  const database = await openDatabase();
  const login = `e2e-${randomUUID()}`;
  const password = randomUUID();
  const children = [];
  const outputs = new Map();
  const exited = child => child.exitCode !== null || child.signalCode !== null;
  t.after(async () => {
    for (const child of children) {
      if (!exited(child)) {
        const closed = once(child, 'exit');
        child.kill();
        await closed.catch(() => {});
      }
    }
    await database.pool.execute('DELETE FROM users WHERE login = ?', [login]);
    await database.pool.end();
    await rm(directory, { recursive: true, force: true });
  });
  async function boot() {
    const child = spawn(process.execPath, [path.join(serverRoot, 'dist', 'main.js'), '--seed', String(seed)], {
      cwd: serverDirectory,
      env: { ...process.env, ADV_PORT: String(port) },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    children.push(child);
    let output = '';
    outputs.set(child, () => output);
    child.stdout.on('data', data => output += data);
    child.stderr.on('data', data => output += data);
    await eventually(() => {
      if (exited(child)) throw new Error(`advserve exited: ${output}`);
      return output.includes('advserve listening');
    });
    return { child, output: () => output };
  }
  async function quit(child) {
    child.stdin.write('quit\n');
    try { await eventually(() => exited(child)); } catch {
      throw new Error(`advserve did not exit after quit: ${outputs.get(child)()}`);
    }
    assert.equal(child.exitCode, 0);
  }
  const fixture = new WorldStore(seed);
  for (let x = -4; x <= 32; x++) for (let z = -8; z <= 8; z++) for (let y = 6; y <= 16; y++) {
    fixture.setBlock({ x, y, z }, y === 6 ? 0 : EMPTY);
  }
  await fixture.save(worldFile);
  const service = await boot();
  service.child.stdin.write(`adduser ${login}\n`);
  await eventually(() => service.output().includes('Display Name: '));
  service.child.stdin.write('Integration test\n');
  await eventually(() => service.output().includes('Email: '));
  service.child.stdin.write('integration@example.invalid\n');
  await eventually(() => service.output().includes('Password: '));
  service.child.stdin.write(password + '\n');
  await eventually(() => service.output().includes('Confirmation Password: '));
  service.child.stdin.write('mismatched-password\n');
  await eventually(() => service.output().includes('Passwords do not match'));
  assert.equal(await database.authenticate(login, password), null);
  service.child.stdin.write(`adduser ${login}\n`);
  await eventually(() => service.output().split('Display Name: ').length === 3);
  service.child.stdin.write('Integration test\n');
  await eventually(() => service.output().split('Email: ').length === 3);
  service.child.stdin.write('integration@example.invalid\n');
  await eventually(() => service.output().split('Password: ').length === 4);
  service.child.stdin.write(password + '\n');
  await eventually(() => service.output().split('Confirmation Password: ').length === 3);
  service.child.stdin.write(password + '\n');
  await eventually(() => service.output().includes(`User "${login}" added.`));
  assert.ok(!service.output().includes(password));
  const electron = spawn(requireClient('electron'), [
    '--headless', '--disable-gpu', '--remote-debugging-port=0',
    `--user-data-dir=${path.join(directory, 'electron')}`, '.'
  ], {
    cwd: clientRoot, env: { ...process.env, ADV_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe']
  });
  children.push(electron);
  let diagnostics = '';
  electron.stdout.resume();
  electron.stderr.on('data', data => diagnostics += data);
  const endpoint = await eventually(() => {
    if (exited(electron)) throw new Error(`Electron exited: ${diagnostics}`);
    return /DevTools listening on (ws:\/\/[^\s]+)/.exec(diagnostics)?.[1];
  });
  const origin = endpoint.replace('ws:', 'http:').split('/devtools/')[0];
  const page = await eventually(async () => {
    const pages = await (await fetch(`${origin}/json`)).json();
    return pages.find(p => p.type === 'page' && p.url.includes('index.html'));
  });
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  t.after(() => ws.close());
  let nextId = 0;
  const pending = new Map();
  const exceptions = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else if (message.method === 'Runtime.exceptionThrown') {
      exceptions.push(message.params.exceptionDetails.text);
    }
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
    pending.set(id, message => { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  let evaluations = 0;
  const evaluate = async expression => {
    const number = ++evaluations;
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      .catch(error => { throw new Error(`Evaluation ${number}: ${error.message}`); });
    if (result.result.exceptionDetails) throw new Error(result.result.exceptionDetails.text);
    return result.result.result.value;
  };
  await call('Runtime.enable');
  await eventually(() => evaluate('!!window.adv && !!document.querySelector("#scene > canvas")'));
  const expected = await Promise.all(['grass.png', 'dirt.png', 'stone.png', 'player.png', 'vampire.png'].map(name =>
    readFile(new URL(`../../resources/textures/${name}`, import.meta.url))));
  await evaluate(`window.__receivedTextures = [];
    window.__actors = [];
    window.adv.onActors(actors => window.__actors.push(actors));
    window.__atlasDraws = 0;
    const originalBitmap = window.createImageBitmap;
    window.createImageBitmap = async function(blob) {
      if (${JSON.stringify(expected.map(bytes => bytes.length))}.includes(blob.size))
        window.__receivedTextures.push(Array.from(new Uint8Array(await blob.arrayBuffer())));
      return originalBitmap.call(window, blob);
    };
    const originalDraw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function(...args) {
      window.__atlasDraws++;
      return originalDraw.apply(this, args);
    }; true`);
  await evaluate(`document.querySelector('#login').value = ${JSON.stringify(login)};
    document.querySelector('#password').value = ${JSON.stringify(password)};
    document.querySelector('#login-form').requestSubmit(); true`);
  await eventually(() => evaluate('document.querySelector("#coordinates").textContent.includes("125 regions")'));
  await eventually(() => evaluate('document.querySelector("#coordinates").textContent.includes("Grounded")'));
  const received = await evaluate('window.__receivedTextures');
  const digest = bytes => createHash('sha256').update(Buffer.from(bytes)).digest('hex');
  const receivedDigests = new Set(received.map(digest));
  assert.ok(expected.every(texture => receivedDigests.has(digest(texture))));
  assert.ok(await evaluate('window.__atlasDraws') >= 11);
  assert.equal(await evaluate('document.querySelector("#status").textContent'), 'Connected as Integration test');
  assert.equal(await evaluate('typeof require'), 'undefined');
  assert.equal(await evaluate('fetch("https://example.invalid").then(() => false, () => true)'), true);
  const coordinates = await evaluate('document.querySelector("#coordinates").textContent.split(" | ")[0]');
  const beforeRotation = await call('Page.captureScreenshot');
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await new Promise(resolve => setTimeout(resolve, 500));
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  const afterRotation = await call('Page.captureScreenshot');
  assert.ok(afterRotation.result.data !== beforeRotation.result.data, 'Left arrow should rotate the view');
  assert.equal(await evaluate('document.querySelector("#coordinates").textContent.split(" | ")[0]'), coordinates);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await new Promise(resolve => setTimeout(resolve, 500));
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  const afterRightRotation = await call('Page.captureScreenshot');
  assert.ok(afterRightRotation.result.data !== afterRotation.result.data, 'Right arrow should rotate the view');
  assert.equal(await evaluate('document.querySelector("#crosshair").hidden'), false);
  const aim = await evaluate(`(() => {
    const scene = document.querySelector('#scene').getBoundingClientRect();
    const cross = document.querySelector('#crosshair').getBoundingClientRect();
    return { x: scene.x + scene.width / 2, y: scene.y + scene.height / 2,
      dx: Math.abs(cross.x + cross.width / 2 - scene.x - scene.width / 2),
      dy: Math.abs(cross.y + cross.height / 2 - scene.y - scene.height / 2) };
  })()`);
  assert.ok(aim.dx < 1 && aim.dy < 1);
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: aim.x, y: aim.y, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: aim.x, y: aim.y, button: 'left', clickCount: 1 });
  await eventually(() => evaluate('document.pointerLockElement === document.querySelector("#scene > canvas")'));
  const beforeMouse = await call('Page.captureScreenshot');
  await evaluate('document.dispatchEvent(new MouseEvent("mousemove", { movementX: 200 })); true');
  await new Promise(resolve => setTimeout(resolve, 100));
  const afterMouse = await call('Page.captureScreenshot');
  assert.ok(beforeMouse.result.data !== afterMouse.result.data, 'Captured mouse turns the view');
  await evaluate('document.dispatchEvent(new MouseEvent("mousemove", { movementX: -200 })); document.exitPointerLock(); true');
  await eventually(() => evaluate('document.pointerLockElement === null'));
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
  await new Promise(resolve => setTimeout(resolve, 300));
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 });
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await new Promise(resolve => setTimeout(resolve, 300));
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  assert.equal(await evaluate('document.querySelector("#coordinates").textContent.split(" | ")[0]'), coordinates);
  const initialY = await evaluate('Number(document.querySelector("#coordinates").textContent.match(/Y ([-\\d.]+)/)[1])');
  await evaluate(`window.__jumpHeights = [];
    window.__watchJump = setInterval(() => {
      window.__jumpHeights.push(Number(document.querySelector("#coordinates").textContent.match(/Y ([-\\d.]+)/)[1]));
    }, 10); true`);
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await eventually(() => evaluate('document.querySelector("#coordinates").textContent.includes("Jumping")'));
  try { await eventually(() => evaluate('document.querySelector("#coordinates").textContent.includes("Grounded")')); }
  catch (error) {
    throw new Error(`${error.message}: ${await evaluate('document.querySelector("#coordinates").textContent')}; death=${await evaluate('!document.querySelector("#death").hidden')}; exceptions=${exceptions.join(',')}`);
  }
  await new Promise(resolve => setTimeout(resolve, 200));
  const heights = await evaluate('clearInterval(window.__watchJump); window.__jumpHeights');
  assert.ok(Math.max(...heights) >= initialY + 1.4 && Math.max(...heights) <= initialY + 1.6);
  assert.equal(heights.at(-1), initialY);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68 });
  try { await eventually(() => evaluate('Number(document.querySelector("#coordinates").textContent.match(/X ([-\\d.]+)/)[1]) >= 18')); }
  catch (error) {
    throw new Error(`${error.message}: ${await evaluate('document.querySelector("#coordinates").textContent')}; death=${await evaluate('!document.querySelector("#death").hidden')}; exceptions=${exceptions.join(',')}`);
  }
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68 });
  await eventually(() => evaluate('document.querySelector("#coordinates").textContent.includes("125 regions")'));
  await eventually(() => evaluate('document.querySelector("#coordinates").textContent.includes("Grounded")'));
  await evaluate('document.querySelector("#disconnect").click(); true');
  await eventually(() => evaluate('!document.querySelector("#login-form").hidden'));
  assert.deepEqual(exceptions, []);
  electron.kill();
  await eventually(() => exited(electron));
  ws.close();
  await quit(service.child);
  const saved = await WorldStore.load(worldFile, 0);
  assert.equal(saved.seed, seed);
  assert.ok(saved.size >= 150);
  assert.equal(saved.hasQuestInit(JSON.stringify(['quests/q1.json', 1])), true);
  const savedObjects = JSON.parse(await readFile(path.join(directory, 'world', 'objects.json'), 'utf8'));
  const caveItems = savedObjects.objects.filter(item => item.questRef === JSON.stringify(['quests/q1.json', 1]));
  assert.equal(caveItems.length, 1);
  assert.equal(saved.getBlock(caveItems[0]), EMPTY);
  assert.notEqual(saved.getBlock({ ...caveItems[0], y: caveItems[0].y - 1 }), EMPTY);
  const restarted = await boot();
  assert.ok(restarted.output().includes(`${saved.size} regions restored`));
  await quit(restarted.child);
  assert.equal((await WorldStore.load(worldFile, 0)).size, saved.size);
});
