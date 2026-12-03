import * as THREE from 'three';
import { createRegionView, disposeRegionView, regionIsNearby, regionKey } from './region-view.js';
import { cameraRelativeMovement } from './movement.js';
import { createPlayerView, type PlayerMaterials } from './player.js';
import { turnWithMouse, lookUpWithMouse, targetFace, updateFirstPersonCamera } from './first-person.js';
import { GroundedPlayer } from './grounded-player.js';
import { Terrain, EMPTY } from './terrain.js';
import { VampireViews } from './vampires.js';
import { createTextureAtlas, disposeTextureAtlas, createPlayerMaterials, disposePlayerMaterials, type TextureAtlas } from './textures.js';
import type { WorldPosition, ObjectData, InventoryData, NpcData, EntityTextureData, StatsData } from './bridge.js';
import { Sky, DAY_SECONDS } from './sky.js';
import { pickNpc } from './npc-pick.js';
import { ObjectViews, loadObjectIcons, loadBlockIcons, disposeObjectIcons, BLOCK_DEF, type ObjectIcon } from './objects.js';
import { HeldItemView } from './held-item.js';
import { isDoor } from './doors.js';
import { DoorViews } from './door-views.js';
import { SignViews, pickSign } from './signs.js';

const REACH = 5;
const SWING_MS = 350;
const container = document.getElementById('scene');
const form = document.querySelector<HTMLFormElement>('#login-form');
const loginInput = document.querySelector<HTMLInputElement>('#login');
const passwordInput = document.querySelector<HTMLInputElement>('#password');
const submit = document.querySelector<HTMLButtonElement>('#connect');
const disconnect = document.querySelector<HTMLButtonElement>('#disconnect');
const status = document.getElementById('status');
const coordinates = document.getElementById('coordinates');
const crosshair = document.getElementById('crosshair');
const statsBox = document.getElementById('stats');
const deathScreen = document.getElementById('death');
const underwater = document.getElementById('underwater');
const inventoryPanel = document.getElementById('inventory');
const characterPanel = document.getElementById('character');
const characterStats = document.getElementById('character-stats');
const inventoryList = document.getElementById('inventory-list');
const inventoryEmpty = document.getElementById('inventory-empty');
const signForm = document.querySelector<HTMLFormElement>('#sign-form');
const signWidth = document.querySelector<HTMLInputElement>('#sign-width');
const signHeight = document.querySelector<HTMLInputElement>('#sign-height');
const signText = document.querySelector<HTMLTextAreaElement>('#sign-text');
const signError = document.getElementById('sign-error');
const npcDialog = document.getElementById('npc-dialog');
const npcText = document.getElementById('npc-text');
const npcYes = document.getElementById('npc-yes');
const npcNo = document.getElementById('npc-no');
if (!npcDialog || !npcText || !npcYes || !npcNo) throw new Error('Missing NPC dialog elements');
const signCancel = document.getElementById('sign-cancel');
if (!signForm || !signWidth || !signHeight || !signText || !signError || !signCancel) throw new Error('Missing sign dialog elements');
if (!container || !form || !loginInput || !passwordInput || !submit || !disconnect || !status || !coordinates || !crosshair || !underwater ||
  !inventoryPanel || !inventoryList || !inventoryEmpty) {
  throw new Error('Missing world viewer elements');
}

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x10182b, 65, 110);
const heldScene = new THREE.Scene();
heldScene.name = 'held-item-overlay';
heldScene.add(new THREE.AmbientLight(0xffffff, 1.1));
const heldLight = new THREE.DirectionalLight(0xffffff, 2.2);
heldLight.position.set(3, 5, 6);
heldScene.add(heldLight);
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 180);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
container.appendChild(renderer.domElement);

let atlas: TextureAtlas | undefined;
let playerMaterials: PlayerMaterials | undefined;
let vampireMaterials: PlayerMaterials | undefined;
let vampires: VampireViews | undefined;
let otherPlayers: VampireViews | undefined;
// Server-controlled characters (shopkeepers and the like), one set of views per entity skin.
const npcGroups = new Map<number, { materials: PlayerMaterials; views: VampireViews }>();
const npcLoading = new Set<number>();
let entityTextures: EntityTextureData[] = [];
let latestNpcs: NpcData[] = [];

function applyNpcs(): void {
  const byEntity = new Map<number, NpcData[]>();
  for (const npc of latestNpcs) byEntity.set(npc.entity, [...byEntity.get(npc.entity) ?? [], npc]);
  for (const [entity, group] of npcGroups) group.views.snapshot(byEntity.get(entity) ?? []);
  for (const entity of byEntity.keys()) if (!npcGroups.has(entity) && !npcLoading.has(entity)) void loadNpcGroup(entity);
}

async function loadNpcGroup(entity: number): Promise<void> {
  const texture = entityTextures[entity];
  if (!texture) return;
  npcLoading.add(entity);
  const generation = connectionGeneration;
  try {
    const materials = await createPlayerMaterials(texture);
    if (!connected || generation !== connectionGeneration) { disposePlayerMaterials(materials); return; }
    npcGroups.set(entity, { materials, views: new VampireViews(scene, materials, { name: texture.name, vampire: false, smoothing: 0.25 }) });
    applyNpcs();
  } catch { /* The NPC stays invisible if its skin cannot be loaded. */ } finally { npcLoading.delete(entity); }
}

function clearNpcs(): void {
  for (const group of npcGroups.values()) { group.views.dispose(); disposePlayerMaterials(group.materials); }
  npcGroups.clear();
  latestNpcs = [];
  entityTextures = [];
}
let savedY: number | undefined;
let objectViews: ObjectViews | undefined;
let heldView: HeldItemView | undefined;
let doorViews: DoorViews | undefined;
let signViews: SignViews | undefined;
let signDefs = new Set<number>();
// Where the sign being composed will go: the empty cell clicked (its bottom-left corner) and the wall face it covers.
let pendingSign: { item: number; x: number; y: number; z: number; face: number } | undefined;
let objectIcons = new Map<number, ObjectIcon>();
let objectLabels = new Map<number, string>();
// The NPC being talked to and when its spoken line should disappear again.
let talkingTo: number | undefined;
let sayTimer: ReturnType<typeof setTimeout> | undefined;
let worldObjects: ObjectData[] = [];
let inventory: InventoryData[] = [];
let nonSolid = new Set<number>();
// Doors and snowcaps are placed against a block face with the held item.
let placeableDefs = new Set<number>();
let walking = false;
const regions = new Map<string, { position: WorldPosition; mesh: THREE.Mesh }>();
const position = { x: 0.5, y: 12, z: 0.5 };
const streamedPosition = { ...position };
const keys = new Set<string>();
let connected = false;
let regionSize = 16;
let radius = 2;
let lastMove = 0;
let previousTime = 0;
let movePending = false;
let connectionGeneration = 0;
let heading = 0;
let pitch = 0;
let lastSwing = 0;
let inventoryTab: 'objects' | 'blocks' = 'objects';
const cameraOffset = new THREE.Vector3(0, 0, 1);
const playerView = createPlayerView();
playerView.visible = false;
scene.add(playerView);
let terrain = new Terrain(regionSize);
const isSolid = (type: number) => !nonSolid.has(type);
let player = new GroundedPlayer(position, (x, y, z) => terrain.getBlock(x, y, z), isSolid);

const tabObjects = document.getElementById('tab-objects');
const tabBlocks = document.getElementById('tab-blocks');
if (!tabObjects || !tabBlocks) throw new Error('Missing inventory tabs');
let heldId: number | undefined;

const drawIcon = (icon: ObjectIcon): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.width = icon.bitmap.width;
  canvas.height = icon.bitmap.height;
  canvas.getContext('2d')?.drawImage(icon.bitmap, 0, 0);
  return canvas;
};

const renderHand = (): void => {
  const held = inventory.find(item => item.id === heldId);
  heldView?.setItem(held?.def);
};

let currentStats: StatsData | undefined;
const renderCharacter = (): void => {
  if (!characterStats) return;
  const s = currentStats;
  const rows: [string, string][] = s ? [
    ['Health', `${s.health} / ${s.maxHealth}`], ['Gold', String(s.gold)],
    ['Strength', String(s.strength)], ['Dexterity', String(s.dexterity)], ['Constitution', String(s.constitution)],
    ['Intelligence', String(s.intelligence)], ['Wisdom', String(s.wisdom)], ['Charisma', String(s.charisma)]
  ] : [['Health', '-']];
  characterStats.replaceChildren(...rows.flatMap(([name, value]) => {
    const dt = document.createElement('dt');
    dt.textContent = name;
    const dd = document.createElement('dd');
    dd.textContent = value;
    return [dt, dd];
  }));
};
const setCharacterOpen = (open: boolean): void => {
  if (!characterPanel) return;
  characterPanel.hidden = !open;
  keys.clear();
  if (open) {
    renderCharacter();
    document.exitPointerLock();
  } else if (connected && player.spawned && deathScreen?.hidden !== false) {
    void renderer.domElement.requestPointerLock().catch(() => undefined);
  }
};

const setInventoryOpen = (open: boolean): void => {
  inventoryPanel.hidden = !open;
  keys.clear();
  if (open) {
    document.exitPointerLock();
  } else if (connected && player.spawned) {
    void renderer.domElement.requestPointerLock().catch(() => undefined);
  }
};

const renderInventory = (): void => {
  inventoryList.replaceChildren();
  if (heldId !== undefined && !inventory.some(item => item.id === heldId)) heldId = undefined;
  const counts = new Map<string, number>();
  const firstOf = new Map<string, number>();
  const defOf = new Map<string, number>();
  const groupOf = (item: InventoryData) => `${item.def}|${objectLabels.get(item.id) ?? ''}`;
  for (const item of inventory) {
    const group = groupOf(item);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    defOf.set(group, item.def);
    if (!firstOf.has(group)) firstOf.set(group, item.id);
  }
  const heldItem = inventory.find(item => item.id === heldId);
  const heldGroup = heldItem && groupOf(heldItem);
  for (const [group, count] of counts) {
    const def = defOf.get(group)!;
    const icon = objectIcons.get(def);
    if (!icon || Boolean(def & BLOCK_DEF) !== (inventoryTab === 'blocks')) continue;
    const row = document.createElement('li');
    if (group === heldGroup) row.className = 'held';
    row.addEventListener('click', () => {
      heldId = group === heldGroup ? undefined : firstOf.get(group);
      void window.adv.hold(heldId ?? 0).catch(() => undefined);
      renderInventory();
    });
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      const item = firstOf.get(group);
      if (!connected || !player.spawned || item === undefined) return;
      void updateStream().then(() => window.adv.drop(item)).catch(error => {
        status.textContent = (error as Error).message;
      });
    });
    const name = objectLabels.get(firstOf.get(group)!) ?? icon.name;
    row.append(drawIcon(icon), count > 1 ? `${name} x${count}` : name);
    inventoryList.append(row);
  }
  inventoryEmpty.hidden = inventoryList.childElementCount > 0;
  tabObjects.classList.toggle('active', inventoryTab === 'objects');
  tabBlocks.classList.toggle('active', inventoryTab === 'blocks');
  renderHand();
}

const ambient = new THREE.AmbientLight(0xffffff, 1.1);
scene.add(ambient);
const light = new THREE.DirectionalLight(0xffffff, 2.2);
light.position.set(3, 5, 6);
scene.add(light);
const sky = new Sky(scene, ambient, light);
// The server sends the world time; the clock runs locally between updates (one game day per real hour).
let timeBase = DAY_SECONDS / 3;
let timeAt = performance.now();
window.adv.onTime(seconds => { timeBase = seconds; timeAt = performance.now(); });

function clearRegions(): void {
  for (const { mesh } of regions.values()) {
    scene.remove(mesh);
    disposeRegionView(mesh);
  }
  regions.clear();
  doorViews?.dispose();
  terrain.clear();
}

function updateStream(): Promise<void> {
  Object.assign(streamedPosition, position);
  for (const [key, region] of regions) {
    if (!regionIsNearby(region.position, streamedPosition, regionSize, radius)) {
      scene.remove(region.mesh);
      disposeRegionView(region.mesh);
      doorViews?.removeRegion(key);
      regions.delete(key);
      terrain.deleteRegion(region.position);
    }
  }
  return window.adv.move({ ...streamedPosition, heading, walking, report: player.spawned });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const generation = ++connectionGeneration;
  submit.disabled = true;
  status.textContent = 'Connecting...';
  try {
    const result = await window.adv.login(loginInput.value, passwordInput.value);
    passwordInput.value = '';
    const loadedAtlas = await createTextureAtlas(result.textures);
    let loadedPlayer: PlayerMaterials;
    let loadedVampire: PlayerMaterials | undefined;
    try {
      const entity = result.entities.find(item => item.name === 'player' && item.type === 'human');
      if (!entity) throw new Error('Missing human player texture');
      loadedPlayer = await createPlayerMaterials(entity);
      try {
        const vampire = result.entities.find(item => item.name === 'vampire' && item.type === 'human');
        if (vampire) loadedVampire = await createPlayerMaterials(vampire);
      } catch (error) {
        disposePlayerMaterials(loadedPlayer);
        throw error;
      }
    } catch (error) {
      disposeTextureAtlas(loadedAtlas);
      throw error;
    }
    if (generation !== connectionGeneration) {
      disposeTextureAtlas(loadedAtlas);
      disposePlayerMaterials(loadedPlayer);
      if (loadedVampire) disposePlayerMaterials(loadedVampire);
      return;
    }
    const loadedIcons = new Map<number, ObjectIcon>();
    try {
      (await loadObjectIcons(result.objects)).forEach((icon, index) => loadedIcons.set(index, icon));
      for (const [def, icon] of await loadBlockIcons(result.textures)) loadedIcons.set(def, icon);
    } catch (error) {
      disposeObjectIcons(loadedIcons.values());
      disposeTextureAtlas(loadedAtlas);
      disposePlayerMaterials(loadedPlayer);
      if (loadedVampire) disposePlayerMaterials(loadedVampire);
      throw error;
    }
    if (generation !== connectionGeneration) {
      disposeObjectIcons(loadedIcons.values());
      disposeTextureAtlas(loadedAtlas);
      disposePlayerMaterials(loadedPlayer);
      if (loadedVampire) disposePlayerMaterials(loadedVampire);
      return;
    }
    atlas = loadedAtlas;
    doorViews?.dispose();
    doorViews = new DoorViews(scene, loadedAtlas);
    signViews?.dispose();
    signViews = new SignViews(scene);
    objectIcons = loadedIcons;
    objectViews = new ObjectViews(scene, loadedIcons);
    heldView = new HeldItemView(heldScene, objectViews, loadedPlayer.arms);
    objectViews.setObjects(worldObjects);
    renderInventory();
    nonSolid = new Set(result.textures.filter(texture => texture.solid === false).map(texture => texture.id));
    placeableDefs = new Set(result.objects.flatMap((object, index) => object.type === 'door' || object.type === 'snowcap' ? [index] : []));
    signDefs = new Set(result.objects.flatMap((object, index) => object.type === 'sign' ? [index] : []));
    playerMaterials = loadedPlayer;
    vampireMaterials = loadedVampire;
    entityTextures = result.entities;
    if (loadedVampire) vampires = new VampireViews(scene, loadedVampire);
    otherPlayers = new VampireViews(scene, loadedPlayer, { name: 'player', vampire: false, smoothing: 0.25 });
    playerView.applyMaterials(loadedPlayer);
    connected = true;
    regionSize = result.regionSize;
    radius = result.radius;
    position.x = result.position?.x ?? 0.5;
    position.y = result.position?.y ?? 12;
    position.z = result.position?.z ?? 0.5;
    savedY = result.position?.y;
    heading = result.position?.heading ?? 0;
    pitch = 0;
    walking = false;
    clearRegions();
    terrain = new Terrain(regionSize);
    player = new GroundedPlayer(position, (x, y, z) => terrain.getBlock(x, y, z), isSolid);
    playerView.resetWalking();
    playerView.visible = false;
    crosshair.hidden = false;
    loginInput.blur();
    passwordInput.blur();
    form.hidden = true;
    disconnect.hidden = false;
    container.classList.add('online');
    status.textContent = `Connected as ${result.displayName}`;
    await updateStream();
  } catch (error) {
    if (generation !== connectionGeneration) return;
    submit.disabled = false;
    form.hidden = false;
    loginInput.focus();
    await window.adv.disconnect();
    status.textContent = (error as Error).message;
  } finally {
    passwordInput.value = '';
  }
});

disconnect.addEventListener('click', () => void window.adv.disconnect());
window.adv.onStats(stats => {
  if (!statsBox || !deathScreen) return;
  currentStats = stats;
  if (characterPanel?.hidden === false) renderCharacter();
  statsBox.hidden = false;
  statsBox.textContent = `HP ${stats.health}/${stats.maxHealth}  Gold ${stats.gold}`;
  statsBox.title = `STR ${stats.strength} DEX ${stats.dexterity} CON ${stats.constitution} INT ${stats.intelligence} WIS ${stats.wisdom} CHA ${stats.charisma}`;
  if (stats.health === 0 && deathScreen.hidden) {
    deathScreen.hidden = false;
    keys.clear();
    document.exitPointerLock();
  }
});
window.adv.onStatus(message => {
  status.textContent = message;
  if (message === 'Disconnected') {
    connectionGeneration++;
    connected = false;
    submit.disabled = false;
    form.hidden = false;
    loginInput.focus();
    disconnect.hidden = true;
    container.classList.remove('online');
    keys.clear();
    clearRegions();
    playerView.visible = false;
    crosshair.hidden = true;
    if (statsBox) statsBox.hidden = true;
    if (characterPanel) characterPanel.hidden = true;
    currentStats = undefined;
    if (deathScreen) deathScreen.hidden = true;
    document.exitPointerLock();
    if (atlas) { disposeTextureAtlas(atlas); atlas = undefined; }
    doorViews?.dispose();
    doorViews = undefined;
    signViews?.dispose();
    signViews = undefined;
    closeSignForm();
    closeNpcDialog();
    objectLabels = new Map();
    heldView?.dispose();
    heldView = undefined;
    playerView.clearMaterials();
    if (playerMaterials) { disposePlayerMaterials(playerMaterials); playerMaterials = undefined; }
    vampires?.dispose();
    vampires = undefined;
    otherPlayers?.dispose();
    otherPlayers = undefined;
    clearNpcs();
    objectViews?.dispose();
    objectViews = undefined;
    disposeObjectIcons(objectIcons.values());
    objectIcons = new Map();
    worldObjects = [];
    inventory = [];
    heldId = undefined;
    renderHand();
    inventoryPanel.hidden = true;
    if (vampireMaterials) { disposePlayerMaterials(vampireMaterials); vampireMaterials = undefined; }
  }
});
window.adv.onActors(actors => {
  if (connected) vampires?.snapshot(actors);
});
window.adv.onWorldObjects(objects => {
  worldObjects = objects;
  objectViews?.setObjects(objects);
});
window.adv.onObjectLabels(labels => {
  objectLabels = new Map(labels.map(label => [label.id, label.text]));
  objectViews?.setLabels(labels);
  renderInventory();
});
window.adv.onNpcSay(say => {
  if (!connected || say.npc !== talkingTo) return;
  clearTimeout(sayTimer);
  npcText.textContent = say.text;
  npcDialog.hidden = false;
  npcYes.hidden = npcNo.hidden = !say.offer;
  if (say.offer) {
    document.exitPointerLock();
  } else {
    // A plain remark fades on its own; the mouse stays captured.
    sayTimer = setTimeout(closeNpcDialog, 4000);
  }
});
window.adv.onHeld(item => {
  heldId = item || undefined;
  renderInventory();
});
window.adv.onInventory(items => {
  inventory = items;
  renderInventory();
});
window.adv.onSigns(signs => {
  if (connected) signViews?.setSigns(signs);
});
window.adv.onNpcs(npcs => {
  if (!connected) return;
  latestNpcs = npcs;
  applyNpcs();
});
window.adv.onPlayers(players => {
  if (connected) otherPlayers?.snapshot(players);
});
window.adv.onRegion(region => {
  if (!connected || !atlas || !regionIsNearby(region, streamedPosition, regionSize, radius)) return;
  const key = regionKey(region);
  const old = regions.get(key);
  if (old) { scene.remove(old.mesh); disposeRegionView(old.mesh); }
  const mesh = createRegionView(region, regionSize, atlas.material, atlas);
  scene.add(mesh);
  regions.set(key, { position: { x: region.x, y: region.y, z: region.z }, mesh });
  doorViews?.setRegion(key, region, regionSize);
  terrain.setRegion(region);
  if (!player.spawned) {
    const centerY = Math.floor(streamedPosition.y / regionSize);
    player.spawn((centerY - radius) * regionSize, (centerY + radius + 1) * regionSize, savedY);
  }
});

renderer.domElement.addEventListener('click', () => {
  if (!connected || !player.spawned || document.pointerLockElement || !inventoryPanel.hidden || characterPanel?.hidden === false || !signForm.hidden || (!npcDialog.hidden && !npcYes.hidden)) return;
  void renderer.domElement.requestPointerLock().catch(error => {
    status.textContent = `Mouse capture failed: ${(error as Error).message}`;
  });
});
document.addEventListener('pointerlockchange', () => {
  keys.clear();
  if (connected) {
    status.textContent = document.pointerLockElement === renderer.domElement
      ? 'Mouse captured. Escape releases it.'
      : 'Click the view to capture the mouse.';
  }
});
document.addEventListener('mousemove', event => {
  if (connected && document.pointerLockElement === renderer.domElement) {
    heading = turnWithMouse(heading, event.movementX);
    pitch = lookUpWithMouse(pitch, event.movementY);
  }
});
tabObjects.addEventListener('click', () => { inventoryTab = 'objects'; renderInventory(); });
tabBlocks.addEventListener('click', () => { inventoryTab = 'blocks'; renderInventory(); });
renderer.domElement.addEventListener('mousedown', event => {
  if (event.button !== 0 && event.button !== 2) return;
  if (!connected || !player.spawned || document.pointerLockElement !== renderer.domElement) return;
  const aim = (x: number, y: number, z: number) => {
    const type = terrain.getBlock(x, y, z);
    return type === 5 ? EMPTY : type;
  };
  const held = inventory.find(item => item.id === heldId);
  const isPlaceableHeld = held !== undefined && placeableDefs.has(held.def);
  if (event.button === 2) {
    const face = targetFace(position, heading, pitch, REACH, aim, EMPTY);
    const npc = pickNpc(position, heading, pitch, REACH, latestNpcs);
    if (npc && (!face || npc.distance <= face.distance)) {
      talkingTo = npc.id;
      void window.adv.talkNpc(npc.id).catch(() => undefined);
      return;
    }
    if (face && isDoor(terrain.getBlock(face.block.x, face.block.y, face.block.z) ?? EMPTY)) void window.adv.use(face.block).catch(() => undefined);
    return;
  }
  if (event.button !== 0) return;
  const now = performance.now();
  if (now - lastSwing < SWING_MS) return;
  lastSwing = now;
  heldView?.swing();
  // Water does not stop the targeting ray, so blocks on the lake bed can still be mined.
  const face = targetFace(position, heading, pitch, REACH, aim, EMPTY);
  if (heldId === undefined) return;
  if (held && signDefs.has(held.def)) {
    if (face?.before) openSignForm(held.id, face.block, face.before);
    return;
  }
  const sign = pickSign(position, heading, pitch, REACH, signViews?.signs ?? []);
  if (sign && (!face || sign.distance <= face.distance + 0.05)) {
    void window.adv.hitSign(sign.sign.id, heldId).catch(() => undefined);
    return;
  }
  if (!face) return;
  if (isPlaceableHeld) {
    if (face.before) void window.adv.place(face.before, heldId, face.block).catch(() => undefined);
  } else {
    void window.adv.hit(face.block, heldId).catch(() => undefined);
  }
});
renderer.domElement.addEventListener('contextmenu', event => event.preventDefault());
let lastSpace = -Infinity;
window.addEventListener('keydown', event => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || !connected) return;
  if (event.code === 'KeyI') {
    if (!event.repeat) setInventoryOpen(inventoryPanel.hidden);
    return;
  }
  if (event.code === 'KeyH') {
    if (!event.repeat) setCharacterOpen(!!characterPanel?.hidden);
    return;
  }
  if (!inventoryPanel.hidden || characterPanel?.hidden === false) return;
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft'].includes(event.code)) {
    event.preventDefault();
    if (event.code === 'Space' && !event.repeat && !keys.has('Space')) {
      // A quick second press toggles flying instead of jumping again.
      if (event.timeStamp - lastSpace < 300) { player.toggleFlying(); lastSpace = -Infinity; } else { lastSpace = event.timeStamp; player.jump(); }
    }
    keys.add(event.code);
  }
});
window.addEventListener('keyup', event => keys.delete(event.code));
window.addEventListener('blur', () => keys.clear());

function closeNpcDialog(): void {
  clearTimeout(sayTimer);
  npcDialog!.hidden = true;
  talkingTo = undefined;
}

// Answering is a click, which lets the view take the mouse back that the offer released.
function recaptureMouse(): void {
  if (connected && player.spawned) void renderer.domElement.requestPointerLock().catch(() => undefined);
}

npcYes.addEventListener('click', () => {
  const npc = talkingTo;
  npcYes.hidden = npcNo.hidden = true;
  recaptureMouse();
  if (npc !== undefined) void window.adv.takeNpcItem(npc).catch(() => undefined);
});
npcNo.addEventListener('click', () => {
  if (talkingTo !== undefined) void window.adv.endTalk(talkingTo).catch(() => undefined);
  closeNpcDialog();
  recaptureMouse();
});

function closeSignForm(): void {
  pendingSign = undefined;
  signForm!.hidden = true;
  signError!.textContent = '';
}

function openSignForm(item: number, block: WorldPosition, before: WorldPosition): void {
  // The sign's facing is the direction from the wall block to the empty cell; floors and ceilings cannot hold signs.
  const normal = { x: before.x - block.x, y: before.y - block.y, z: before.z - block.z };
  const face = normal.y === 0 ? [[0, 1], [1, 0], [0, -1], [-1, 0]].findIndex(([x, z]) => x === normal.x && z === normal.z) : -1;
  if (face < 0) { status!.textContent = 'A sign must be attached to the side of a wall.'; return; }
  pendingSign = { item, x: before.x, y: before.y, z: before.z, face };
  signWidth!.value = '1';
  signHeight!.value = '1';
  signText!.value = '';
  signError!.textContent = '';
  signForm!.hidden = false;
  document.exitPointerLock();
  signText!.focus();
}

signForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!pendingSign) return;
  const width = Number(signWidth.value), height = Number(signHeight.value), text = signText.value;
  if (![width, height].every(v => Number.isInteger(v) && v >= 1)) { signError.textContent = 'Width and height must be whole numbers of at least 1.'; return; }
  if (width * height > 16) { signError.textContent = 'A sign cannot cover more than 16 blocks.'; return; }
  if (Array.from(text).length > 256) { signError.textContent = 'The text cannot exceed 256 characters.'; return; }
  const { item, ...where } = pendingSign;
  closeSignForm();
  void window.adv.placeSign(item, { ...where, width, height, text }).catch(() => undefined);
});
signCancel.addEventListener('click', closeSignForm);
signForm.addEventListener('keydown', event => { if (event.code === 'Escape') closeSignForm(); });

function resize(): void {
  if (!container) return;
  const { width, height } = container.getBoundingClientRect();
  if (!width || !height) return;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

new ResizeObserver(resize).observe(container);
resize();
loginInput.focus();
renderer.setAnimationLoop((time) => {
  const dt = Math.min((time - previousTime) / 1000, 0.1);
  previousTime = time;
  if (connected) {
    vampires?.update(dt);
    otherPlayers?.update(dt);
    for (const group of npcGroups.values()) group.views.update(dt);
    doorViews?.update(dt);
    objectViews?.update(dt, { x: position.x, y: position.y + 0.9, z: position.z });
    heading += (Number(keys.has('ArrowLeft')) - Number(keys.has('ArrowRight'))) * dt * Math.PI / 2;
    const motion = cameraRelativeMovement(new THREE.Vector3(
      Number(keys.has('KeyD')) - Number(keys.has('KeyA')),
      0,
      Number(keys.has('KeyS')) - Number(keys.has('KeyW'))
    ), cameraOffset, heading).multiplyScalar(dt * 12);
    const limit = (65535 - radius) * regionSize;
    const dx = THREE.MathUtils.clamp(position.x + motion.x, -limit, limit) - position.x;
    const dz = THREE.MathUtils.clamp(position.z + motion.z, -limit, limit) - position.z;
    const oldX = position.x;
    const oldZ = position.z;
    player.update(dx, dz, dt, Number(keys.has('Space')) - Number(keys.has('ShiftLeft')));
    walking = Math.hypot(position.x - oldX, position.z - oldZ) > 1e-4;
    playerView.updateWalking(Math.hypot(position.x - oldX, position.z - oldZ), dt, player.grounded);
    // Hide the local avatar so the eye-level camera cannot see inside its head.
    playerView.visible = false;
    playerView.position.set(position.x, position.y, position.z);
    playerView.rotation.y = heading;
    if (time - lastMove > 200 && !movePending) {
      lastMove = time;
      movePending = true;
      void updateStream().catch(error => {
        if (status) status.textContent = (error as Error).message;
      }).finally(() => { movePending = false; });
    }
  }
  updateFirstPersonCamera(camera, position, heading, pitch);
  sky.update((timeBase + (time - timeAt) / 1000) % DAY_SECONDS, camera.position);
  // Submerged eyes get a blue tint overlay and denser blue fog, but the scene stays visible through it.
  const submerged = terrain.getBlock(Math.floor(camera.position.x), Math.floor(camera.position.y), Math.floor(camera.position.z)) === 5;
  underwater.hidden = !submerged;
  if (scene.fog instanceof THREE.Fog) {
    if (submerged) scene.fog.color.lerp(new THREE.Color(0x1d5a9a), 0.6);
    scene.fog.near = submerged ? 4 : 65;
    scene.fog.far = submerged ? 55 : 110;
  }
  const movement = !player.spawned ? 'Loading ground' : player.stepping ? 'Stepping' :
    player.grounded ? 'Grounded' : player.rising ? 'Jumping' : 'Falling';
  coordinates.textContent = `X ${position.x.toFixed(1)}  Y ${position.y.toFixed(1)}  Z ${position.z.toFixed(1)} | ${regions.size} regions | ${movement} | ${vampires?.size ?? 0} vampires`;
  renderer.render(scene, camera);
  if (connected && player.spawned && heldView?.visible) {
    heldView.update(camera, dt);
    renderer.clearDepth();
    renderer.autoClear = false;
    renderer.render(heldScene, camera);
    renderer.autoClear = true;
  }
});
