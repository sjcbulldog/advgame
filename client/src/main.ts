import { app, BrowserWindow, ipcMain, session, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGION_SIZE, encodeCombatTarget, encodeEquip, type EquipmentSlot, type CombatTarget, type Position } from '@adv/protocol';
import { WorldConnection, VIEW_RADIUS } from './connection.js';

function createWindow(): void {
  const port = Number(process.env.ADV_PORT ?? 3847);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ADV_PORT');
  const connection = new WorldConnection(port);
  const window = new BrowserWindow({
    width: 1000,
    height: 760,
    minWidth: 480,
    minHeight: 480,
    backgroundColor: '#0b1020',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(app.getAppPath(), 'dist', 'preload.cjs')
    }
  });

  window.loadFile(path.join(app.getAppPath(), 'src', 'index.html'));
  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('did-start-loading', () => connection.disconnect());
  const trusted = (event: IpcMainInvokeEvent) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Untrusted IPC sender');
    }
  };
  ipcMain.handle('adv:login', async (event, login: unknown, password: unknown) => {
    trusted(event);
    if (typeof login !== 'string' || typeof password !== 'string') throw new Error('Invalid credentials');
    const { displayName, position, textures, entities, objects } = await connection.login(login, password);
    return { displayName, position, textures, entities, objects, regionSize: REGION_SIZE, radius: VIEW_RADIUS };
  });
  ipcMain.handle('adv:move', (event, position) => { trusted(event); connection.move(position); });
  ipcMain.handle('adv:hit', (event, position, item: unknown) => {
    trusted(event);
    if (!position || ![position.x, position.y, position.z].every(Number.isInteger) || !Number.isInteger(item)) throw new Error('Invalid hit');
    connection.hit(position, item as number);
  });
  ipcMain.handle('adv:attack', (event, target: CombatTarget) => {
    trusted(event);
    encodeCombatTarget(target);
    connection.attack(target);
  });
  ipcMain.handle('adv:place', (event, position, item: unknown, target) => {
    trusted(event);
    const valid = (p: any) => p && [p.x, p.y, p.z].every(Number.isInteger);
    if (!valid(position) || !valid(target) || !Number.isInteger(item)) throw new Error('Invalid placement');
    connection.place(position, item as number, target);
  });
  ipcMain.handle('adv:use', (event, position) => {
    trusted(event);
    if (!position || ![position.x, position.y, position.z].every(Number.isInteger)) throw new Error('Invalid use');
    connection.use(position);
  });
  ipcMain.handle('adv:placesign', (event, item: unknown, sign: any) => {
    trusted(event);
    if (!Number.isInteger(item) || !sign || ![sign.x, sign.y, sign.z, sign.face, sign.width, sign.height].every(Number.isInteger) || typeof sign.text !== 'string') throw new Error('Invalid sign');
    connection.placeSign(item as number, sign);
  });
  ipcMain.handle('adv:hitsign', (event, id: unknown, item: unknown) => {
    trusted(event);
    if (!Number.isInteger(id) || !Number.isInteger(item)) throw new Error('Invalid sign hit');
    connection.hitSign(id as number, item as number);
  });
  for (const [channel, send] of [['adv:talknpc', (id: number) => connection.talkNpc(id)], ['adv:takenpcitem', (id: number) => connection.takeNpcItem(id)], ['adv:endtalk', (id: number) => connection.endTalk(id)]] as const) {
    ipcMain.handle(channel, (event, npc: unknown) => {
      trusted(event);
      if (!Number.isInteger(npc) || (npc as number) <= 0 || (npc as number) > 0xffffffff) throw new Error('Invalid NPC');
      send(npc as number);
    });
  }
  ipcMain.handle('adv:buynpcitem', (event, npc: unknown, item: unknown) => {
    trusted(event);
    if (!Number.isInteger(npc) || (npc as number) <= 0 || (npc as number) > 0xffffffff ||
        !Number.isInteger(item) || (item as number) <= 0 || (item as number) > 0xffff) throw new Error('Invalid NPC purchase');
    connection.buyNpcItem(npc as number, item as number);
  });
  ipcMain.handle('adv:givenpcitem', (event, npc: unknown, item: unknown) => {
    trusted(event);
    if (!Number.isInteger(npc) || (npc as number) <= 0 || (npc as number) > 0xffffffff ||
        !Number.isInteger(item) || (item as number) <= 0 || (item as number) > 0xffffffff) throw new Error('Invalid NPC gift');
    connection.giveNpcItem(npc as number, item as number);
  });
  for (const [channel, send] of [['adv:chestput', (chest: Position, item: number) => connection.chestPut(chest, item)],
    ['adv:chesttake', (chest: Position, item: number) => connection.chestTake(chest, item)]] as const) {
    ipcMain.handle(channel, (event, chest: any, item: unknown) => {
      trusted(event);
      if (!chest || ![chest.x, chest.y, chest.z].every(Number.isInteger) ||
          !Number.isInteger(item) || (item as number) <= 0 || (item as number) > 0xffffffff) throw new Error('Invalid chest move');
      send({ x: chest.x, y: chest.y, z: chest.z }, item as number);
    });
  }
  ipcMain.handle('adv:selectquest', (event, id: unknown) => {
    trusted(event);
    if (!Number.isInteger(id) || (id as number) < 0 || (id as number) >= 64) throw new Error('Invalid quest');
    connection.selectQuest(id as number);
  });
  ipcMain.handle('adv:hold', (event, item: unknown) => {
    trusted(event);
    if (!Number.isInteger(item)) throw new Error('Invalid item');
    connection.hold(item as number);
  });
  ipcMain.handle('adv:equip', (event, slot: EquipmentSlot, item: number) => {
    trusted(event);
    encodeEquip(slot, item);
    connection.equip(slot, item);
  });
  ipcMain.handle('adv:drop', (event, item: unknown) => {
    trusted(event);
    if (!Number.isInteger(item) || (item as number) <= 0 || (item as number) > 0xffffffff) throw new Error('Invalid item');
    connection.drop(item as number);
  });
  ipcMain.handle('adv:disconnect', event => { trusted(event); connection.disconnect(); });
  ipcMain.handle('adv:respawn', event => { trusted(event); connection.respawn(); });
  ipcMain.handle('adv:respawn-ready', event => { trusted(event); connection.respawnReady(); });
  connection.on('region', region => {
    if (!window.isDestroyed()) window.webContents.send('adv:region', region);
  });
  connection.on('actors', actors => {
    if (!window.isDestroyed()) window.webContents.send('adv:actors', actors);
  });
  connection.on('bears', actors => {
    if (!window.isDestroyed()) window.webContents.send('adv:bears', actors);
  });
  connection.on('snakes', actors => {
    if (!window.isDestroyed()) window.webContents.send('adv:snakes', actors);
  });
  connection.on('scorpions', actors => {
    if (!window.isDestroyed()) window.webContents.send('adv:scorpions', actors);
  });
  connection.on('players', players => {
    if (!window.isDestroyed()) window.webContents.send('adv:players', players);
  });
  connection.on('npcs', npcs => {
    if (!window.isDestroyed()) window.webContents.send('adv:npcs', npcs);
  });
  connection.on('signs', signs => {
    if (!window.isDestroyed()) window.webContents.send('adv:signs', signs);
  });
  connection.on('objectlabels', labels => {
    if (!window.isDestroyed()) window.webContents.send('adv:objectlabels', labels);
  });
  connection.on('npcsay', say => {
    if (!window.isDestroyed()) window.webContents.send('adv:npcsay', say);
  });
  connection.on('end-talk', npc => {
    if (!window.isDestroyed()) window.webContents.send('adv:end-talk', npc);
  });
  connection.on('npcinventory', inventory => {
    if (!window.isDestroyed()) window.webContents.send('adv:npcinventory', inventory);
  });
  connection.on('chestcontents', chest => {
    if (!window.isDestroyed()) window.webContents.send('adv:chestcontents', chest);
  });
  connection.on('quests', quests => {
    if (!window.isDestroyed()) window.webContents.send('adv:quests', quests);
  });
  connection.on('worldobjects', objects => {
    if (!window.isDestroyed()) window.webContents.send('adv:worldobjects', objects);
  });
  connection.on('held', item => {
    if (!window.isDestroyed()) window.webContents.send('adv:held', item);
  });
  connection.on('equipment', equipment => {
    if (!window.isDestroyed()) window.webContents.send('adv:equipment', equipment);
  });
  connection.on('inventory', items => {
    if (!window.isDestroyed()) window.webContents.send('adv:inventory', items);
  });
  connection.on('time', seconds => {
    if (!window.isDestroyed()) window.webContents.send('adv:time', seconds);
  });
  connection.on('stats', stats => {
    if (!window.isDestroyed()) window.webContents.send('adv:stats', stats);
  });
  connection.on('gold', drops => {
    if (!window.isDestroyed()) window.webContents.send('adv:gold', drops);
  });
  connection.on('progression', progression => {
    if (!window.isDestroyed()) window.webContents.send('adv:progression', progression);
  });
  connection.on('combat-result', result => {
    if (!window.isDestroyed()) window.webContents.send('adv:combat-result', result);
  });
  connection.on('combat-event', event => {
    if (!window.isDestroyed()) window.webContents.send('adv:combat-event', event);
  });
  connection.on('combat-health', health => {
    if (!window.isDestroyed()) window.webContents.send('adv:combat-health', health);
  });
  connection.on('mob-defeated', defeat => {
    if (!window.isDestroyed()) window.webContents.send('adv:mob-defeated', defeat);
  });
  connection.on('respawned', state => {
    if (!window.isDestroyed()) window.webContents.send('adv:respawned', state);
  });
  connection.on('respawn-failed', message => {
    if (!window.isDestroyed()) window.webContents.send('adv:respawn-failed', message);
  });
  connection.on('status', message => {
    if (!window.isDestroyed()) window.webContents.send('adv:status', message);
  });
  window.on('closed', () => {
    connection.disconnect();
    for (const channel of ['adv:login', 'adv:move', 'adv:hit', 'adv:attack', 'adv:place', 'adv:use', 'adv:placesign', 'adv:hitsign', 'adv:talknpc', 'adv:takenpcitem', 'adv:buynpcitem', 'adv:givenpcitem', 'adv:chestput', 'adv:chesttake', 'adv:selectquest', 'adv:endtalk', 'adv:hold', 'adv:equip', 'adv:drop', 'adv:respawn', 'adv:respawn-ready', 'adv:disconnect']) ipcMain.removeHandler(channel);
  });
}

app.whenReady().then(() => {
  const clientRoot = path.resolve(app.getAppPath()) + path.sep;
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      if (details.url.startsWith('file:')) {
        const filename = path.resolve(fileURLToPath(details.url));
        allowed = filename.startsWith(clientRoot);
      }
    } catch { /* Invalid and non-local URLs are blocked. */ }
    callback({ cancel: !allowed });
  });
  const trustedView = (contents: Electron.WebContents | null) => {
    if (!contents || contents.isDestroyed()) return false;
    try {
      return path.resolve(fileURLToPath(contents.getURL())) === path.join(app.getAppPath(), 'src', 'index.html');
    } catch { return false; }
  };
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(permission === 'pointerLock' && trustedView(contents));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission) => {
    return permission === 'pointerLock' && trustedView(contents);
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
