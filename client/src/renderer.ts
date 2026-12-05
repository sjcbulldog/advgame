import * as THREE from 'three';
import { bushesCrossBorder, createRegionView, disposeRegionView, regionIsNearby, regionKey } from './region-view.js';
import { cameraRelativeMovement } from './movement.js';
import { createPlayerView, type PlayerMaterials } from './player.js';
import { turnWithMouse, lookUpWithMouse, targetFace, updateFirstPersonCamera } from './first-person.js';
import { GroundedPlayer } from './grounded-player.js';
import { Terrain, EMPTY } from './terrain.js';
import { VampireViews } from './vampires.js';
import { BearViews, type BearMaterials } from './bears.js';
import { SnakeViews, type SnakeMaterials } from './snakes.js';
import { createSnakeMaterials, disposeSnakeMaterials } from './textures.js';
import { ScorpionViews, type ScorpionMaterials } from './scorpions.js';
import { createScorpionMaterials, disposeScorpionMaterials } from './textures.js';
import { createTextureAtlas, disposeTextureAtlas, createPlayerMaterials, disposePlayerMaterials, createBearMaterials, disposeBearMaterials, type TextureAtlas } from './textures.js';
import type { WorldPosition, RegionData, ObjectData, InventoryData, NpcData, NpcInventoryData, ChestData, QuestData, EntityTextureData, StatsData, ActorData, GoldData, ProgressionData, CombatResultData, CombatTargetData, CombatHealthData } from './bridge.js';
import { Sky, DAY_SECONDS } from './sky.js';
import { CaveLighting } from './cave-lighting.js';
import { TorchLighting } from './torch-lighting.js';
import { isTorch, isChest, EQUIPMENT_SLOTS, emptyEquipment, blockTools, matchesTool } from '@adv/world';
import { BlockParticles } from './block-particles.js';
import { pickBear, pickNpc } from './npc-pick.js';
import { ObjectViews, loadObjectIcons, loadBlockIcons, disposeObjectIcons, BLOCK_DEF, type ObjectIcon } from './objects.js';
import { HeldItemView } from './held-item.js';
import { isDoor } from './doors.js';
import { DoorViews } from './door-views.js';
import { BedViews } from './bed-views.js';
import { ChestLids } from './chest-lid.js';
import { SignViews, pickSign } from './signs.js';
import { FootstepCadence, GameAudio, footstepSurface } from './audio.js';
import { GoldViews } from './gold.js';
import { CombatEffects, damageDirection } from './combat-effects.js';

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
const combatResult = document.getElementById('combat-result');
const combatMessage = document.getElementById('combat-message');
const targetHealth = document.querySelector<HTMLProgressElement>('#target-health');
const damageFlash = document.getElementById('damage-flash');
const incomingDamage = document.getElementById('incoming-damage');
const incomingMessage = document.getElementById('incoming-message');
const incomingSource = document.getElementById('incoming-source');
const incomingArrow = document.getElementById('incoming-arrow');
const statsText = document.getElementById('stats-text');
const playerHealth = document.querySelector<HTMLProgressElement>('#player-health');
let incomingTimer: ReturnType<typeof setTimeout> | undefined;
let lastDamageHealth: number | undefined;
let damageSource: CombatTargetData | undefined;
const hitConfirmation = document.getElementById('hit-confirmation');
const hitDamage = document.getElementById('hit-damage');
let hitConfirmationTimer: ReturnType<typeof setTimeout> | undefined;
let combatResultTimer: ReturnType<typeof setTimeout> | undefined;
let combatFeedbackUntil = 0;
let lastTargetUpdate = 0;
const combatHealth = new Map<string, CombatHealthData>();
let latestPlayers: ActorData[] = [];
const deathScreen = document.getElementById('death');
const respawnButton = document.querySelector<HTMLButtonElement>('#respawn');
const respawnError = document.getElementById('respawn-error');
const underwater = document.getElementById('underwater');
const inventoryPanel = document.getElementById('inventory');
const characterPanel = document.getElementById('character');
const characterStats = document.getElementById('character-stats');
const questPanel = document.getElementById('quests');
const questList = document.getElementById('quest-list');
const questStep = document.getElementById('quest-step');
const questDirection = document.getElementById('quest-direction');
const questArrow = document.getElementById('quest-arrow');
const questDistance = document.getElementById('quest-distance');
const questCelebration = document.getElementById('quest-celebration');
const questCelebrationTitle = document.getElementById('quest-celebration-title');
const questCelebrationSteps = document.getElementById('quest-celebration-steps');
const helpOverlay = document.getElementById('help-overlay');
const helpClose = document.querySelector<HTMLButtonElement>('#help-close');
const inventoryList = document.getElementById('inventory-list');
const inventoryEmpty = document.getElementById('inventory-empty');
const signForm = document.querySelector<HTMLFormElement>('#sign-form');
const signWidth = document.querySelector<HTMLInputElement>('#sign-width');
const signHeight = document.querySelector<HTMLInputElement>('#sign-height');
const signText = document.querySelector<HTMLTextAreaElement>('#sign-text');
const signError = document.getElementById('sign-error');
const npcDialog = document.getElementById('npc-dialog');
const npcText = document.getElementById('npc-text');
const npcItems = document.getElementById('npc-items');
const npcGiveItems = document.getElementById('npc-give-items');
const npcTabBuy = document.getElementById('npc-tab-buy');
const npcTabGive = document.getElementById('npc-tab-give');
const npcClose = document.getElementById('npc-close');
if (!npcDialog || !npcText || !npcItems || !npcGiveItems || !npcTabBuy || !npcTabGive || !npcClose) throw new Error('Missing NPC dialog elements');
const chestDialog = document.getElementById('chest-dialog');
const chestItems = document.getElementById('chest-items');
const chestInventory = document.getElementById('chest-inventory');
const chestClose = document.getElementById('chest-close');
if (!chestDialog || !chestItems || !chestInventory || !chestClose) throw new Error('Missing chest dialog elements');
if (!questPanel || !questList || !questStep || !questDirection || !questArrow || !questDistance || !questCelebration ||
    !questCelebrationTitle || !questCelebrationSteps) throw new Error('Missing quest elements');
const signCancel = document.getElementById('sign-cancel');
if (!signForm || !signWidth || !signHeight || !signText || !signError || !signCancel) throw new Error('Missing sign dialog elements');
if (!container || !form || !loginInput || !passwordInput || !submit || !disconnect || !status || !coordinates || !crosshair || !underwater || !respawnButton || !respawnError || !helpOverlay || !helpClose ||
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
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const combatEffects = new CombatEffects(scene, () => motionPreference.matches);
const blockParticles = new BlockParticles(scene, () => motionPreference.matches);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
container.appendChild(renderer.domElement);

let atlas: TextureAtlas | undefined;
let playerMaterials: PlayerMaterials | undefined;
let vampireMaterials: PlayerMaterials | undefined;
let bearMaterials: BearMaterials | undefined;
let goblinMaterials: PlayerMaterials | undefined;
let vampires: VampireViews | undefined;
let bears: BearViews | VampireViews | undefined;
let snakes: SnakeViews | undefined;
let snakeMaterials: SnakeMaterials | undefined;
let scorpions: ScorpionViews | undefined;
let scorpionMaterials: ScorpionMaterials | undefined;
let forestName = 'goblins';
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
    npcGroups.set(entity, { materials, views: new VampireViews(scene, materials,
      { name: texture.name, vampire: false, smoothing: 0.25, smallHuman: texture.type === 'small-human' }) });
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
let goldViews: GoldViews | undefined;
let heldView: HeldItemView | undefined;
let doorViews: DoorViews | undefined;
let chestLids: ChestLids | undefined;
const bedViews = new BedViews(scene);
let signViews: SignViews | undefined;
let signDefs = new Set<number>();
// Where the sign being composed will go: the empty cell clicked (its bottom-left corner) and the wall face it covers.
let pendingSign: { item: number; x: number; y: number; z: number; face: number } | undefined;
let objectIcons = new Map<number, ObjectIcon>();
let objectLabels = new Map<number, string>();
// The NPC being talked to and when its spoken line should disappear again.
let talkingTo: number | undefined;
let sayTimer: ReturnType<typeof setTimeout> | undefined;
let shop: NpcInventoryData | undefined;
let purchasePending = false;
// The chest whose panel is showing, and the one just right-clicked whose contents are awaited.
let openChest: ChestData | undefined;
let chestRequested: string | undefined;
let chestPending = false;
let npcTab: 'buy' | 'give' = 'buy';
let questData: QuestData[] = [];
let questSnapshotReceived = false;
let celebrationTimer: ReturnType<typeof setTimeout> | undefined;
const celebrations: { completed: boolean; steps: string[] }[] = [];
const mobCelebration = document.getElementById('mob-celebration')!;
const mobCelebrationTitle = document.getElementById('mob-celebration-title')!;
const mobCelebrationGold = document.getElementById('mob-celebration-gold')!;
const mobCelebrations: { name: string; gold: number }[] = [];
let mobCelebrationTimer: ReturnType<typeof setTimeout> | undefined;

function showMobCelebration(): void {
  const defeat = mobCelebrations.shift();
  if (!defeat) { mobCelebrationTimer = undefined; mobCelebration.hidden = true; return; }
  mobCelebrationTitle.textContent = `${defeat.name[0].toUpperCase()}${defeat.name.slice(1)} defeated!`;
  mobCelebrationGold.textContent = `${defeat.gold} gold dropped`;
  mobCelebration.hidden = false;
  mobCelebration.classList.remove('celebrating');
  void mobCelebration.offsetWidth;
  mobCelebration.classList.add('celebrating');
  mobCelebrationTimer = setTimeout(showMobCelebration, 4000);
}

function clearCelebrations(): void {
  clearTimeout(celebrationTimer);
  celebrationTimer = undefined;
  celebrations.length = 0;
  questCelebration!.hidden = true;
  clearTimeout(mobCelebrationTimer);
  mobCelebrationTimer = undefined;
  mobCelebrations.length = 0;
  mobCelebration.hidden = true;
}

function showCelebration(): void {
  const celebration = celebrations.shift();
  if (!celebration) { celebrationTimer = undefined; questCelebration!.hidden = true; return; }
  questCelebrationTitle!.textContent = celebration.completed ? 'Quest Completed' : 'Quest step completed!';
  questCelebrationSteps!.textContent = celebration.steps.join('\n');
  questCelebration!.hidden = false;
  questCelebration!.classList.remove('celebrating');
  void questCelebration!.offsetWidth;
  questCelebration!.classList.add('celebrating');
  celebrationTimer = setTimeout(showCelebration, 4000);
}
let worldObjects: ObjectData[] = [];
let goldDrops: GoldData[] = [];
let inventory: InventoryData[] = [];
let nonSolid = new Set<number>();
// Doors and snowcaps are placed against a block face with the held item.
let placeableDefs = new Set<number>();
let toolDefs = new Map<number, string>();
let miningTools = new Map<number, string | undefined>();
let torchDefs = new Set<number>();
let walking = false;
const regions = new Map<string, { position: WorldPosition; data: RegionData; mesh: THREE.Mesh }>();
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
let pendingRespawn: (WorldPosition & { heading: number }) | undefined;
let respawnY: number | undefined;
let heading = 0;
let pitch = 0;
let lastSwing = 0;
let inventoryTab: 'objects' | 'blocks' | 'equipped' = 'objects';
let equipment = emptyEquipment();
const cameraOffset = new THREE.Vector3(0, 0, 1);
const playerView = createPlayerView();
const audio = new GameAudio();
const footsteps = new FootstepCadence();
playerView.visible = false;
scene.add(playerView);
let terrain = new Terrain(regionSize);
const isSolid = (type: number) => !nonSolid.has(type);
let player = new GroundedPlayer(position, (x, y, z) => terrain.getBlock(x, y, z), isSolid);

const tabObjects = document.getElementById('tab-objects');
const tabBlocks = document.getElementById('tab-blocks');
const tabEquipped = document.getElementById('tab-equipped');
if (!tabObjects || !tabBlocks || !tabEquipped) throw new Error('Missing inventory tabs');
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
  heldView?.setItem(held?.def, held !== undefined && torchDefs.has(held.def));
};

let currentStats: StatsData | undefined;
let currentProgression: ProgressionData | undefined;
const renderCharacter = (): void => {
  if (!characterStats) return;
  const s = currentStats;
  const rows: [string, string][] = s ? [
    ['Health', `${s.health} / ${s.maxHealth}`], ['Gold', String(s.gold)],
    ['Level', String(currentProgression?.level ?? 1)], ['XP', String(currentProgression?.xp ?? 0)],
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
    inventoryPanel.hidden = true;
    questPanel.hidden = true;
    closeNpcDialog();
    closeSignForm();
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
    if (characterPanel) characterPanel.hidden = true;
    questPanel.hidden = true;
    closeNpcDialog();
    closeSignForm();
    document.exitPointerLock();
  } else if (connected && player.spawned) {
    void renderer.domElement.requestPointerLock().catch(() => undefined);
  }
};

function renderQuests(): void {
  questList!.replaceChildren();
  for (const quest of questData) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = quest.name + (quest.completed ? ' (completed)' : quest.active ? ' (current)' : '');
    button.disabled = quest.completed;
    button.classList.toggle('active', quest.active);
    button.addEventListener('click', () => {
      if (quest.completed) return;
      void window.adv.selectQuest(quest.id).catch(error => { status!.textContent = (error as Error).message; });
      setQuestOpen(false);
    });
    row.append(button);
    questList!.append(row);
  }
  if (!questData.length) questList!.textContent = 'No quests available.';
  const active = questData.find(quest => quest.active);
  questStep!.textContent = active?.step ?? '';
  questStep!.hidden = !connected || !active || deathScreen?.hidden === false;
}

function setQuestOpen(open: boolean): void {
  questPanel!.hidden = !open;
  keys.clear();
  if (open) {
    inventoryPanel!.hidden = true;
    if (characterPanel) characterPanel.hidden = true;
    closeNpcDialog();
    closeSignForm();
    renderQuests();
    document.exitPointerLock();
  } else recaptureMouse();
}

const renderInventory = (): void => {
  inventoryList.replaceChildren();
  if (heldId !== undefined && !inventory.some(item => item.id === heldId)) heldId = undefined;
  const counts = new Map<string, number>();
  const firstOf = new Map<string, number>();
  const defOf = new Map<string, number>();
  const groupOf = (item: InventoryData) => `${item.def}|${objectLabels.get(item.id) ?? ''}`;
  const equippedIds = new Set(Object.values(equipment));
  for (const item of inventory) {
    if (equippedIds.has(item.id)) continue;
    const group = groupOf(item);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    defOf.set(group, item.def);
    if (!firstOf.has(group)) firstOf.set(group, item.id);
  }
  for (const [group, count] of inventoryTab === 'equipped' ? [] : counts) {
    const def = defOf.get(group)!;
    const icon = objectIcons.get(def);
    if (!icon || Boolean(def & BLOCK_DEF) !== (inventoryTab === 'blocks')) continue;
    const row = document.createElement('li');
    row.addEventListener('click', () => {
      const item = firstOf.get(group);
      if (item !== undefined) void window.adv.equip(icon.equip ?? 'hands', item).catch(error => {
        status.textContent = (error as Error).message;
      });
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
  if (inventoryTab === 'equipped') for (const slot of EQUIPMENT_SLOTS) {
    const row = document.createElement('li');
    row.dataset.slot = slot;
    const label = document.createElement('strong');
    label.textContent = `${slot[0].toUpperCase()}${slot.slice(1)}: `;
    row.append(label);
    const item = inventory.find(item => item.id === equipment[slot]);
    const icon = item && objectIcons.get(item.def);
    if (item && icon) {
      row.className = 'equipped';
      row.append(drawIcon(icon), objectLabels.get(item.id) ?? icon.name);
      row.title = 'Left-click to unequip; right-click to drop';
      row.addEventListener('click', () => {
        void window.adv.equip(slot, 0).catch(error => { status.textContent = (error as Error).message; });
      });
      row.addEventListener('contextmenu', event => {
        event.preventDefault();
        if (!connected || !player.spawned) return;
        void updateStream().then(() => window.adv.drop(item.id)).catch(error => {
          status.textContent = (error as Error).message;
        });
      });
    } else {
      row.append('Empty');
      row.className = 'empty-slot';
    }
    inventoryList.append(row);
  }
  inventoryEmpty.hidden = inventoryList.childElementCount > 0;
  tabObjects.classList.toggle('active', inventoryTab === 'objects');
  tabBlocks.classList.toggle('active', inventoryTab === 'blocks');
  tabEquipped.classList.toggle('active', inventoryTab === 'equipped');
  for (const [tab, name] of [[tabObjects, 'objects'], [tabBlocks, 'blocks'], [tabEquipped, 'equipped']] as const) {
    tab.setAttribute('aria-selected', String(inventoryTab === name));
  }
  renderHand();
}

const ambient = new THREE.AmbientLight(0xffffff, 1.1);
scene.add(ambient);
const light = new THREE.DirectionalLight(0xffffff, 2.2);
light.position.set(3, 5, 6);
scene.add(light);
const sky = new Sky(scene, ambient, light);
const caveLighting = new CaveLighting(scene, ambient, light);
const torchLighting = new TorchLighting(scene);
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
  bedViews.reset();
  terrain.clear();
  caveLighting.reset();
  torchLighting.clear();
}

function drawRegion(data: RegionData): void {
  if (!atlas) return;
  const key = regionKey(data);
  const old = regions.get(key);
  if (old) { scene.remove(old.mesh); disposeRegionView(old.mesh); }
  const mesh = createRegionView(data, regionSize, atlas.material, atlas, (x, y, z) => terrain.getBlock(x, y, z));
  scene.add(mesh);
  regions.set(key, { position: { x: data.x, y: data.y, z: data.z }, data, mesh });
}

function refreshBushNeighbors(data: RegionData, previous?: RegionData): void {
  for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const neighbor = regions.get(regionKey({ x: data.x + dx, y: data.y, z: data.z + dz }));
    if (neighbor && (bushesCrossBorder(data, neighbor.data, regionSize) ||
        (previous && bushesCrossBorder(previous, neighbor.data, regionSize)))) drawRegion(neighbor.data);
  }
}

function updateStream(): Promise<void> {
  Object.assign(streamedPosition, position);
  for (const [key, region] of regions) {
    if (!regionIsNearby(region.position, streamedPosition, regionSize, radius)) {
      scene.remove(region.mesh);
      disposeRegionView(region.mesh);
      doorViews?.removeRegion(key);
      bedViews.removeRegion(key);
      regions.delete(key);
      terrain.deleteRegion(region.position);
      torchLighting.removeRegion(key);
      caveLighting.invalidate();
      refreshBushNeighbors(region.data);
    }
  }
  return window.adv.move({ ...streamedPosition, heading, walking, report: player.spawned });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  audio.start();
  const generation = ++connectionGeneration;
  submit.disabled = true;
  status.textContent = 'Connecting...';
  try {
    const result = await window.adv.login(loginInput.value, passwordInput.value);
    passwordInput.value = '';
    const loadedAtlas = await createTextureAtlas(result.textures);
    let loadedPlayer: PlayerMaterials;
    let loadedVampire: PlayerMaterials | undefined;
    let loadedBear: BearMaterials | undefined;
    let loadedGoblin: PlayerMaterials | undefined;
    let loadedSnake: SnakeMaterials | undefined;
    let loadedScorpion: ScorpionMaterials | undefined;
    try {
      const entity = result.entities.find(item => item.name === 'player' && item.type === 'human');
      if (!entity) throw new Error('Missing human player texture');
      loadedPlayer = await createPlayerMaterials(entity);
      try {
        const vampire = result.entities.find(item => item.name === 'vampire' && item.type === 'human');
        if (vampire) loadedVampire = await createPlayerMaterials(vampire);
        const goblin = result.entities.find(item => item.name === 'goblin' && item.type === 'small-human');
        const bear = result.entities.find(item => item.name === 'bear' && item.type === 'bear');
        if (goblin) loadedGoblin = await createPlayerMaterials(goblin);
        else if (bear) loadedBear = await createBearMaterials(bear);
        const snake = result.entities.find(item => item.name === 'snake' && item.type === 'snake');
        if (snake) loadedSnake = await createSnakeMaterials(snake);
        const scorpion = result.entities.find(item => item.name === 'scorpion' && item.type === 'scorpion');
        if (scorpion) loadedScorpion = await createScorpionMaterials(scorpion);
      } catch (error) {
        disposePlayerMaterials(loadedPlayer);
        if (loadedVampire) disposePlayerMaterials(loadedVampire);
        if (loadedBear) disposeBearMaterials(loadedBear);
        if (loadedGoblin) disposePlayerMaterials(loadedGoblin);
        if (loadedSnake) disposeSnakeMaterials(loadedSnake);
        if (loadedScorpion) disposeScorpionMaterials(loadedScorpion);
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
      if (loadedBear) disposeBearMaterials(loadedBear);
      if (loadedGoblin) disposePlayerMaterials(loadedGoblin);
      if (loadedSnake) disposeSnakeMaterials(loadedSnake);
      if (loadedScorpion) disposeScorpionMaterials(loadedScorpion);
      return;
    }
    const loadedIcons = new Map<number, ObjectIcon>();
    try {
      (await loadObjectIcons(result.objects)).forEach((icon, id) => loadedIcons.set(id, icon));
      for (const [def, icon] of await loadBlockIcons(result.textures)) loadedIcons.set(def, icon);
    } catch (error) {
      disposeObjectIcons(loadedIcons.values());
      disposeTextureAtlas(loadedAtlas);
      disposePlayerMaterials(loadedPlayer);
      if (loadedVampire) disposePlayerMaterials(loadedVampire);
      if (loadedBear) disposeBearMaterials(loadedBear);
      if (loadedGoblin) disposePlayerMaterials(loadedGoblin);
      if (loadedSnake) disposeSnakeMaterials(loadedSnake);
      if (loadedScorpion) disposeScorpionMaterials(loadedScorpion);
      throw error;
    }
    if (generation !== connectionGeneration) {
      disposeObjectIcons(loadedIcons.values());
      disposeTextureAtlas(loadedAtlas);
      disposePlayerMaterials(loadedPlayer);
      if (loadedVampire) disposePlayerMaterials(loadedVampire);
      if (loadedBear) disposeBearMaterials(loadedBear);
      if (loadedGoblin) disposePlayerMaterials(loadedGoblin);
      if (loadedSnake) disposeSnakeMaterials(loadedSnake);
      if (loadedScorpion) disposeScorpionMaterials(loadedScorpion);
      return;
    }
    atlas = loadedAtlas;
    doorViews?.dispose();
    doorViews = new DoorViews(scene, loadedAtlas);
    chestLids?.dispose();
    chestLids = new ChestLids(scene, loadedAtlas);
    signViews?.dispose();
    signViews = new SignViews(scene);
    objectIcons = loadedIcons;
    objectViews = new ObjectViews(scene, loadedIcons);
    goldViews = new GoldViews(scene);
    goldViews.snapshot(goldDrops);
    heldView = new HeldItemView(heldScene, objectViews, loadedPlayer.arms, () => motionPreference.matches);
    objectViews.setObjects(worldObjects);
    torchDefs = new Set(result.objects.flatMap(object => object.type === 'torch' ? [object.id] : []));
    renderInventory();
    nonSolid = new Set(result.textures.filter(texture => texture.solid === false).map(texture => texture.id));
    placeableDefs = new Set(result.objects.flatMap(object => object.type === 'door' || object.type === 'snowcap' || object.type === 'torch' || object.type === 'bed' || object.type === 'chest' ? [object.id] : []));
    signDefs = new Set(result.objects.flatMap(object => object.type === 'sign' ? [object.id] : []));
    toolDefs = new Map(result.objects.map(object => [object.id, object.type] as [number, string]));
    miningTools = new Map(result.textures.map(block => [block.id, blockTools(block.id, result.textures, result.objects)]));
    playerMaterials = loadedPlayer;
    vampireMaterials = loadedVampire;
    bearMaterials = loadedBear;
    goblinMaterials = loadedGoblin;
    snakeMaterials = loadedSnake;
    scorpionMaterials = loadedScorpion;
    entityTextures = result.entities;
    if (loadedVampire) vampires = new VampireViews(scene, loadedVampire);
    if (loadedBear) bears = new BearViews(scene, loadedBear);
    if (loadedGoblin) bears = new VampireViews(scene, loadedGoblin, { name: 'goblin', vampire: false, smallHuman: true });
    forestName = loadedGoblin ? 'goblins' : 'bears';
    if (loadedSnake) snakes = new SnakeViews(scene, loadedSnake);
    if (loadedScorpion) scorpions = new ScorpionViews(scene, loadedScorpion);
    otherPlayers = new VampireViews(scene, loadedPlayer, { name: 'player', vampire: false, smoothing: 0.25 });
    playerView.applyMaterials(loadedPlayer);
    connected = true;
    applyNpcs();
    renderQuests();
    regionSize = result.regionSize;
    radius = result.radius;
    position.x = result.position?.x ?? 0.5;
    position.y = result.position?.y ?? 12;
    position.z = result.position?.z ?? 0.5;
    savedY = result.position?.y;
    respawnY = undefined;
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
    if (pendingRespawn) applyRespawn(pendingRespawn);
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
respawnButton.addEventListener('click', () => {
  respawnButton.disabled = true;
  respawnError.hidden = true;
  void window.adv.respawn().catch(error => {
    respawnButton.disabled = false;
    respawnError.textContent = `Respawn failed: ${(error as Error).message}`;
    respawnError.hidden = false;
  });
});
function applyRespawn(next: WorldPosition & { heading: number }): void {
  if (!connected) { pendingRespawn = next; return; }
  clearCombatPresentation();
  pendingRespawn = undefined;
  keys.clear();
  Object.assign(position, { x: next.x, y: next.y, z: next.z });
  Object.assign(streamedPosition, position);
  heading = next.heading;
  pitch = 0;
  walking = false;
  savedY = next.y;
  respawnY = next.y;
  player = new GroundedPlayer(position, (x, y, z) => terrain.getBlock(x, y, z), isSolid);
  if (player.spawnAt(next.y)) respawnY = undefined;
  playerView.resetWalking();
  if (deathScreen) deathScreen.hidden = true;
  respawnButton!.disabled = false;
  renderQuests();
  void updateStream().then(() => window.adv.respawnReady()).catch(error => {
    if (status) status.textContent = `Respawn failed: ${(error as Error).message}`;
    void window.adv.disconnect();
  });
}
window.adv.onRespawn(applyRespawn);
window.adv.onRespawnFailed(message => {
  respawnButton.disabled = false;
  respawnError.textContent = message;
  respawnError.hidden = false;
});
window.adv.onStats(stats => {
  if (!statsBox || !deathScreen) return;
  if (connected && currentStats && stats.health < currentStats.health) {
    showIncomingDamage(currentStats.health - stats.health, stats.health);
  }
  if (currentStats && stats.health > currentStats.health) lastDamageHealth = undefined;
  currentStats = stats;
  renderShop();
  if (characterPanel?.hidden === false) renderCharacter();
  statsBox.hidden = false;
  if (statsText) statsText.textContent = `YOU  HP ${stats.health}/${stats.maxHealth}  Gold ${stats.gold}`;
  if (playerHealth) { playerHealth.max = stats.maxHealth; playerHealth.value = stats.health; }
  statsBox.title = `STR ${stats.strength} DEX ${stats.dexterity} CON ${stats.constitution} INT ${stats.intelligence} WIS ${stats.wisdom} CHA ${stats.charisma}`;
  if (stats.health === 0 && deathScreen.hidden) {
    deathScreen.hidden = false;
    setHelpOpen(false);
    keys.clear();
    inventoryPanel.hidden = true;
    if (characterPanel) characterPanel.hidden = true;
    questPanel.hidden = true;
    questStep.hidden = true;
    questDirection.hidden = true;
    clearCelebrations();
    clearCombatPresentation();
    closeNpcDialog();
    closeSignForm();
    document.exitPointerLock();
  }
});
window.adv.onStatus(message => {
  status.textContent = message;
  if (message === 'Disconnected') {
    connectionGeneration++;
    connected = false;
    setHelpOpen(false);
    audio.stop();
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
    questPanel.hidden = true;
    questStep.hidden = true;
    questDirection.hidden = true;
    clearCelebrations();
    clearCombatPresentation();
    questData = [];
    questSnapshotReceived = false;
    currentStats = undefined;
    currentProgression = undefined;
    latestPlayers = [];
    clearTimeout(combatResultTimer);
    combatFeedbackUntil = 0;
    combatHealth.clear();
    if (combatResult) combatResult.hidden = true;
    pendingRespawn = undefined;
    respawnY = undefined;
    respawnButton.disabled = false;
    respawnError.hidden = true;
    if (deathScreen) deathScreen.hidden = true;
    document.exitPointerLock();
    blockParticles.clear();
  if (atlas) { disposeTextureAtlas(atlas); atlas = undefined; }
    doorViews?.dispose();
    doorViews = undefined;
    chestLids?.dispose();
    chestLids = undefined;
    bedViews.reset();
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
    bears?.dispose();
    bears = undefined;
    snakes?.dispose();
    snakes = undefined;
    if (snakeMaterials) { disposeSnakeMaterials(snakeMaterials); snakeMaterials = undefined; }
    scorpions?.dispose();
    scorpions = undefined;
    if (scorpionMaterials) { disposeScorpionMaterials(scorpionMaterials); scorpionMaterials = undefined; }
    if (bearMaterials) { disposeBearMaterials(bearMaterials); bearMaterials = undefined; }
    if (goblinMaterials) { disposePlayerMaterials(goblinMaterials); goblinMaterials = undefined; }
    otherPlayers?.dispose();
    otherPlayers = undefined;
    clearNpcs();
    objectViews?.dispose();
    objectViews = undefined;
    goldViews?.dispose();
    goldViews = undefined;
    goldDrops = [];
    disposeObjectIcons(objectIcons.values());
    objectIcons = new Map();
    worldObjects = [];
    inventory = [];
    equipment = emptyEquipment();
    heldId = undefined;
    renderHand();
    inventoryPanel.hidden = true;
    if (vampireMaterials) { disposePlayerMaterials(vampireMaterials); vampireMaterials = undefined; }
  }
});
window.adv.onActors(actors => {
  if (connected) vampires?.snapshot(actors);
});
window.adv.onBears(actors => {
  if (connected) bears?.snapshot(actors);
});
window.adv.onSnakes(actors => {
  if (connected) snakes?.snapshot(actors);
});
window.adv.onScorpions(actors => {
  if (connected) scorpions?.snapshot(actors);
});
window.adv.onQuests(quests => {
  if (questSnapshotReceived) {
    for (const quest of quests) {
      if (quest.recentSteps?.length && deathScreen?.hidden !== false) {
        celebrations.push({ completed: quest.completed, steps: quest.recentSteps });
      }
    }
    if (celebrations.length && !celebrationTimer) showCelebration();
  }
  questSnapshotReceived = true;
  questData = quests;
  renderQuests();
});
window.adv.onWorldObjects(objects => {
  worldObjects = objects;
  objectViews?.setObjects(objects);
});
window.adv.onGold(drops => {
  goldDrops = drops;
  goldViews?.snapshot(drops);
});
window.adv.onProgression(progression => {
  currentProgression = progression;
  if (characterPanel?.hidden === false) renderCharacter();
});
window.adv.onObjectLabels(labels => {
  objectLabels = new Map(labels.map(label => [label.id, label.text]));
  objectViews?.setLabels(labels);
  renderInventory();
  renderShop();
  renderChest();
});
window.adv.onNpcSay(say => {
  if (!connected || say.npc !== talkingTo) return;
  clearTimeout(sayTimer);
  purchasePending = false;
  renderShop();
  npcText.textContent = say.text;
  inventoryPanel.hidden = true;
  if (characterPanel) characterPanel.hidden = true;
  questPanel.hidden = true;
  closeSignForm();
  keys.clear();
  npcDialog.hidden = false;
  npcClose.hidden = false;
  document.exitPointerLock();
});
window.adv.onEndTalk(npc => {
  if (talkingTo !== npc) return;
  closeNpcDialog();
  recaptureMouse();
});
window.adv.onNpcInventory(data => {
  if (!connected || data.npc !== talkingTo) return;
  shop = data;
  purchasePending = false;
  renderShop();
});
window.adv.onHeld(item => {
  heldId = item || undefined;
  equipment.hands = item;
  renderInventory();
});
window.adv.onEquipment(slots => {
  equipment = slots;
  heldId = slots.hands || undefined;
  renderInventory();
});
window.adv.onInventory(items => {
  inventory = items;
  renderInventory();
  renderShop();
  renderChest();
});
window.adv.onSigns(signs => {
  if (connected) signViews?.setSigns(signs);
});
window.adv.onNpcs(npcs => {
  latestNpcs = npcs;
  if (talkingTo !== undefined && !npcDialog.hidden && !npcs.some(npc => npc.id === talkingTo)) {
    closeNpcDialog();
    recaptureMouse();
  }
  if (connected) applyNpcs();
});
window.adv.onPlayers(players => {
  if (connected) { latestPlayers = players; otherPlayers?.snapshot(players); }
});
const animateCombatant = (target: CombatTargetData, action: 'hit' | 'attack') => {
  if (target.kind === 3) bears?.[action](target.id);
  else if (target.kind === 4) snakes?.[action](target.id);
  else if (target.kind === 5) scorpions?.[action](target.id);
  else if (target.kind === 1) otherPlayers?.[action](target.id);
  else if (target.kind === 2) for (const group of npcGroups.values()) group.views[action](target.id);
};
function combatant(target: CombatTargetData): { name: string; model?: THREE.Object3D } {
  const npc = target.kind === 2 ? latestNpcs.find(npc => npc.id === target.id) : undefined;
  const skin = target.kind === 1 ? 'player' : target.kind === 2 ? entityTextures[npc?.entity ?? -1]?.name :
    target.kind === 3 ? (forestName === 'goblins' ? 'goblin' : 'bear') : target.kind === 4 ? 'snake' : 'scorpion';
  return { name: (skin ?? 'opponent').replace(/[_-]/g, ' ').replace(/^./, c => c.toUpperCase()),
    model: skin ? scene.getObjectByName(`${skin}-${target.id}`) : undefined };
}
function updateDamageDirection(): void {
  if (!damageSource || !incomingSource || !incomingArrow) return;
  const source = combatant(damageSource);
  if (!source.model) { incomingSource.textContent = source.name; incomingArrow.hidden = true; return; }
  const direction = damageDirection(position, heading, source.model.position);
  incomingSource.textContent = `${source.name} - ${direction.label}`;
  incomingArrow.hidden = false;
  incomingArrow.style.transform = `rotate(${direction.angle}rad)`;
}
function hideIncomingDamage(): void {
  clearTimeout(incomingTimer);
  incomingTimer = undefined;
  if (incomingDamage) incomingDamage.hidden = true;
  if (incomingArrow) incomingArrow.hidden = true;
  damageFlash?.classList.remove('active');
  statsBox?.classList.remove('hurt');
  damageSource = undefined;
}
function showIncomingDamage(damage: number, health: number, source?: CombatTargetData): void {
  if (damage <= 0 || deathScreen?.hidden === false || !incomingDamage || !incomingMessage) return;
  if (lastDamageHealth !== health) {
    hideIncomingDamage();
    lastDamageHealth = health;
    audio.hurt();
    incomingMessage.textContent = `YOU TOOK ${damage} DAMAGE`;
    if (incomingSource) incomingSource.textContent = '';
    incomingDamage.classList.remove('miss');
    incomingDamage.hidden = false;
    if (damageFlash) {
      void damageFlash.offsetWidth;
      damageFlash.classList.add('active');
    }
    statsBox?.classList.add('hurt');
    incomingTimer = setTimeout(hideIncomingDamage, 1200);
  }
  if (source) { damageSource = source; updateDamageDirection(); }
}
function clearCombatPresentation(): void {
  clearHitConfirmation();
  hideIncomingDamage();
  lastDamageHealth = undefined;
  combatEffects.clear();
  clearTimeout(combatResultTimer);
  combatFeedbackUntil = 0;
  if (combatResult) combatResult.hidden = true;
}
function showOpponentImpact(result: CombatResultData): void {
  if (!result.hit || result.damage <= 0) return;
  animateCombatant(result, 'hit');
  const model = combatant(result).model;
  if (model) combatEffects.hit(model, result.damage, result.critical, camera);
}
function clearHitConfirmation(): void {
  clearTimeout(hitConfirmationTimer);
  hitConfirmationTimer = undefined;
  if (hitConfirmation) {
    hitConfirmation.hidden = true;
    hitConfirmation.classList.remove('active', 'critical');
  }
}
function showHitConfirmation(result: CombatResultData): void {
  clearHitConfirmation();
  if (!result.hit || result.damage <= 0 || !hitConfirmation || !hitDamage || deathScreen?.hidden === false) return;
  hitDamage.textContent = `${result.critical ? 'CRITICAL HIT!' : 'YOU HIT!'} ${result.damage} damage`;
  hitConfirmation.classList.toggle('critical', result.critical);
  hitConfirmation.hidden = false;
  void hitConfirmation.offsetWidth;
  hitConfirmation.classList.add('active');
  hitConfirmationTimer = setTimeout(clearHitConfirmation, 700);
}
const showCombatResult = (result: CombatResultData) => {
  if (!connected || !combatResult || !combatMessage || !targetHealth) return;
  combatMessage.textContent = `${combatant(result).name} - ${result.hit ? `${result.critical ? 'Critical hit' : 'Hit'}: ${result.damage}` : 'You missed'}  HP ${result.health}/${result.maxHealth}`;
  targetHealth.max = result.maxHealth;
  targetHealth.value = result.health;
  combatResult.hidden = false;
  combatFeedbackUntil = performance.now() + 2500;
  clearTimeout(combatResultTimer);
  combatResultTimer = setTimeout(() => { combatResult.hidden = true; }, 2500);
};
window.adv.onCombatResult(result => {
  if (!connected || deathScreen?.hidden === false) return;
  combatHealth.set(`${result.kind}:${result.id}`, result);
  showCombatResult(result);
  showHitConfirmation(result);
  audio.combat(result.hit);
  showOpponentImpact(result);
});
window.adv.onCombatEvent(event => {
  if (!connected || deathScreen?.hidden === false) return;
  combatHealth.set(`${event.result.kind}:${event.result.id}`, event.result);
  animateCombatant(event.attacker, 'attack');
  if (event.role !== 2) showOpponentImpact(event.result);
  if (event.role === 1) {
    heldView?.swing();
    showCombatResult(event.result);
    showHitConfirmation(event.result);
    audio.combat(event.result.hit);
  } else if (event.role === 2) {
    if (event.result.hit) showIncomingDamage(event.result.damage, event.result.health, event.attacker);
    else if (incomingDamage?.hidden && incomingMessage) {
      hideIncomingDamage();
      incomingMessage.textContent = 'ATTACK MISSED YOU';
      incomingDamage.classList.add('miss');
      incomingDamage.hidden = false;
      damageSource = event.attacker;
      updateDamageDirection();
      incomingTimer = setTimeout(hideIncomingDamage, 900);
    }
  }
});
window.adv.onCombatHealth(entries => {
  combatHealth.clear();
  for (const entry of entries) combatHealth.set(`${entry.kind}:${entry.id}`, entry);
});
window.adv.onMobDefeated(defeat => {
  if (!connected) return;
  if (mobCelebrations.length < 32) mobCelebrations.push(defeat);
  if (!mobCelebrationTimer) showMobCelebration();
});

function updateTargetHealth(): void {
  if (!combatResult || !combatMessage || !targetHealth || !player.spawned ||
      performance.now() < combatFeedbackUntil) return;
  const aim = (x: number, y: number, z: number) => {
    const type = terrain.getBlock(x, y, z);
    return type === 5 ? EMPTY : type;
  };
  const targets = [
    { kind: 2, hit: pickNpc(position, heading, pitch, REACH, [...npcGroups.values()].flatMap(group => group.views.positions())) },
    { kind: 1, hit: pickNpc(position, heading, pitch, REACH, latestPlayers) },
    { kind: 3, hit: pickBear(position, heading, pitch, REACH, bears?.positions() ?? []) },
    { kind: 4, hit: pickNpc(position, heading, pitch, REACH, snakes?.positions() ?? []) },
    { kind: 5, hit: pickNpc(position, heading, pitch, REACH, scorpions?.positions() ?? []) }
  ].filter(entry => entry.hit).sort((a, b) => a.hit!.distance - b.hit!.distance);
  const nearest = targets[0];
  const face = targetFace(position, heading, pitch, REACH, aim, EMPTY);
  const sign = pickSign(position, heading, pitch, REACH, signViews?.signs ?? []);
  const health = nearest && (!face || nearest.hit!.distance <= face.distance) &&
    (!sign || nearest.hit!.distance <= sign.distance) ? combatHealth.get(`${nearest.kind}:${nearest.hit!.id}`) : undefined;
  if (!health) { combatResult.hidden = true; return; }
  combatMessage.textContent = `${combatant({ kind: nearest.kind as CombatTargetData['kind'], id: nearest.hit!.id }).name} - Target HP ${health.health}/${health.maxHealth}`;
  targetHealth.max = health.maxHealth;
  targetHealth.value = health.health;
  combatResult.hidden = false;
}
window.adv.onRegion(region => {
  if (!connected || !atlas || !regionIsNearby(region, streamedPosition, regionSize, radius)) return;
  const key = regionKey(region);
  const old = regions.get(key);
  terrain.setRegion(region);
  torchLighting.setRegion(key, region, regionSize);
  caveLighting.invalidate();
  drawRegion(region);
  refreshBushNeighbors(region, old?.data);
  doorViews?.setRegion(key, region, regionSize);
  bedViews.setRegion(key, region, regionSize);
  if (!player.spawned) {
    if (respawnY !== undefined) {
      if (player.spawnAt(respawnY)) respawnY = undefined;
    } else {
      const centerY = Math.floor(streamedPosition.y / regionSize);
      player.spawn((centerY - radius) * regionSize, (centerY + radius + 1) * regionSize, savedY);
    }
  }
});

renderer.domElement.addEventListener('click', () => {
  if (!connected || !player.spawned || deathScreen?.hidden === false || document.pointerLockElement || !inventoryPanel.hidden || !questPanel.hidden || characterPanel?.hidden === false ||   !signForm.hidden || (!npcDialog.hidden && !npcClose.hidden) || !chestDialog.hidden) return;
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
tabEquipped.addEventListener('click', () => { inventoryTab = 'equipped'; renderInventory(); });
function pickGroundMob(): ({ id: number; distance: number; kind: 3 | 4 | 5 }) | undefined {
  let nearest: { id: number; distance: number; kind: 3 | 4 | 5 } | undefined;
  const populations = [
    { kind: 3 as const, hit: pickBear(position, heading, pitch, REACH, bears?.positions() ?? []) },
    { kind: 4 as const, hit: pickNpc(position, heading, pitch, REACH, snakes?.positions() ?? []) },
    { kind: 5 as const, hit: pickNpc(position, heading, pitch, REACH, scorpions?.positions() ?? []) }
  ];
  for (const { kind, hit } of populations) {
    if (hit && (!nearest || hit.distance < nearest.distance)) nearest = { ...hit, kind };
  }
  return nearest;
}

renderer.domElement.addEventListener('mousedown', event => {
  if (event.button !== 0 && event.button !== 2) return;
  if (!connected || !player.spawned || document.pointerLockElement !== renderer.domElement) return;
  audio.start();
  const aim = (x: number, y: number, z: number) => {
    const type = terrain.getBlock(x, y, z);
    return type === 5 ? EMPTY : type;
  };
  const held = inventory.find(item => item.id === heldId);
  const isPlaceableHeld = held !== undefined && placeableDefs.has(held.def);
  const npcFace = targetFace(position, heading, pitch, REACH, aim, EMPTY);
  const npc = pickNpc(position, heading, pitch, REACH, [...npcGroups.values()].flatMap(group => group.views.positions()));
  const other = pickNpc(position, heading, pitch, REACH, latestPlayers);
  const bear = pickGroundMob();
  const sign = pickSign(position, heading, pitch, REACH, signViews?.signs ?? []);
  if (event.button === 2) {
    if (npc && (!other || npc.distance <= other.distance) && (!bear || npc.distance <= bear.distance) &&
        (!sign || npc.distance <= sign.distance) && (!npcFace || npc.distance <= npcFace.distance)) {
      talkingTo = npc.id;
      void window.adv.talkNpc(npc.id).catch(() => undefined);
      return;
    }
    const face = npcFace;
    if (face) {
      const type = terrain.getBlock(face.block.x, face.block.y, face.block.z) ?? EMPTY;
      if (isDoor(type) || isTorch(type)) void window.adv.use(face.block).catch(() => undefined);
      else if (isChest(type)) {
        chestRequested = `${face.block.x},${face.block.y},${face.block.z}`;
        void window.adv.use(face.block).catch(() => { chestRequested = undefined; });
      } else if (held && heldId !== undefined && (held.def & BLOCK_DEF) && face.before) {
        heldView?.swing();
        void window.adv.place(face.before, heldId, face.block).catch(() => undefined);
      }
    }
    return;
  }
  if (event.button !== 0) return;
  const now = performance.now();
  if (now - lastSwing < SWING_MS) return;
  lastSwing = now;
  heldView?.swing();
  if (npc && (!other || npc.distance <= other.distance) && (!bear || npc.distance <= bear.distance) &&
      (!sign || npc.distance <= sign.distance) && (!npcFace || npc.distance <= npcFace.distance)) {
    void window.adv.attack({ kind: 2, id: npc.id }).catch(() => undefined);
    return;
  }
  if (other && (!npc || other.distance < npc.distance) && (!bear || other.distance <= bear.distance) &&
      (!sign || other.distance <= sign.distance) && (!npcFace || other.distance <= npcFace.distance)) {
    void window.adv.attack({ kind: 1, id: other.id }).catch(() => undefined);
    return;
  }
  if (bear && (!npc || bear.distance < npc.distance) && (!other || bear.distance < other.distance) &&
      (!sign || bear.distance <= sign.distance) && (!npcFace || bear.distance <= npcFace.distance)) {
    void window.adv.attack({ kind: bear.kind, id: bear.id }).catch(() => undefined);
    return;
  }
  if (event.shiftKey) return;
  // Water does not stop the targeting ray, so blocks on the lake bed can still be mined.
  const face = targetFace(position, heading, pitch, REACH, aim, EMPTY);
  if (heldId === undefined) return;
  if (held && signDefs.has(held.def)) {
    if (face?.before) openSignForm(held.id, face.block, face.before);
    return;
  }
  if (sign && (!face || sign.distance <= face.distance + 0.05)) {
    void window.adv.hitSign(sign.sign.id, heldId).catch(() => undefined);
    return;
  }
  if (!face) return;
  if (isPlaceableHeld) {
    if (face.before) void window.adv.place(face.before, heldId, face.block).catch(() => undefined);
  } else {
    const type = terrain.getBlock(face.block.x, face.block.y, face.block.z) ?? EMPTY;
    if (held && matchesTool(miningTools.get(type), toolDefs.get(held.def))) {
      const normal = face.before ? { x: face.before.x - face.block.x, y: face.before.y - face.block.y, z: face.before.z - face.block.z } :
        { x: 0, y: 1, z: 0 };
      blockParticles.burst(face.block, normal, atlas?.palettes?.get(type));
    }
    void window.adv.hit(face.block, heldId).catch(() => undefined);
  }
});
renderer.domElement.addEventListener('contextmenu', event => event.preventDefault());
let lastSpace = -Infinity;
window.addEventListener('keydown', event => {
  if (!helpOverlay.hidden) {
    if ((event.key === '?' && !event.ctrlKey && !event.altKey && !event.metaKey) || event.key === 'Escape') {
      event.preventDefault();
      if (!event.repeat) setHelpOpen(false);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      helpClose.focus();
    }
    return;
  }
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  if (event.key === '?' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    if (!event.repeat) setHelpOpen(true);
    return;
  }
  if (!connected) return;
  if (event.code === 'KeyI') {
    if (!event.repeat) setInventoryOpen(inventoryPanel.hidden);
    return;
  }
  if (event.code === 'KeyH') {
    if (!event.repeat) setCharacterOpen(!!characterPanel?.hidden);
    return;
  }
  if (event.code === 'KeyQ') {
    if (!event.repeat) setQuestOpen(questPanel.hidden);
    return;
  }
  if (!inventoryPanel.hidden || !questPanel.hidden || characterPanel?.hidden === false || !signForm.hidden || (!npcDialog.hidden && !npcClose.hidden) || !chestDialog.hidden) return;
  if (event.code === 'KeyM') {
    if (!event.repeat) status.textContent = `Music ${audio.toggleMusic() ? 'on' : 'off'}`;
    return;
  }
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

let helpHadPointerLock = false;
let helpPreviousFocus: HTMLElement | null = null;
function setHelpOpen(open: boolean): void {
  if (helpOverlay!.hidden === !open) return;
  helpOverlay!.hidden = !open;
  keys.clear();
  if (open) {
    helpHadPointerLock = document.pointerLockElement === renderer.domElement;
    helpPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.exitPointerLock();
    helpClose!.focus();
  } else {
    helpPreviousFocus?.focus();
    helpPreviousFocus = null;
    if (helpHadPointerLock) recaptureMouse();
    helpHadPointerLock = false;
  }
}
helpClose.addEventListener('click', () => setHelpOpen(false));

function closeNpcDialog(): void {
  // Opening any other panel (the callers of this) also closes an open chest.
  closeChestDialog();
  clearTimeout(sayTimer);
  if (talkingTo !== undefined && connected) void window.adv.endTalk(talkingTo).catch(() => undefined);
  npcDialog!.hidden = true;
  npcItems!.replaceChildren();
  npcGiveItems!.replaceChildren();
  shop = undefined;
  purchasePending = false;
  npcTab = 'buy';
  talkingTo = undefined;
}

function recaptureMouse(): void {
  if (connected && player.spawned && helpOverlay!.hidden && inventoryPanel!.hidden && questPanel!.hidden && characterPanel?.hidden !== false && signForm!.hidden && chestDialog!.hidden && deathScreen?.hidden !== false)
    void renderer.domElement.requestPointerLock().catch(() => undefined);
}

function closeChestDialog(): void {
  chestLids?.close();
  chestDialog!.hidden = true;
  chestItems!.replaceChildren();
  chestInventory!.replaceChildren();
  openChest = undefined;
  chestRequested = undefined;
  chestPending = false;
}

chestClose.addEventListener('click', () => {
  closeChestDialog();
  recaptureMouse();
});

function renderChest(): void {
  const chest = openChest;
  if (!chest) return;
  const list = (target: HTMLElement, items: { id: number; def: number; label?: string }[], empty: string, move: (item: number) => Promise<void>) => {
    target.replaceChildren();
    for (const item of items) {
      const row = document.createElement('li');
      const button = document.createElement('button');
      const icon = objectIcons.get(item.def);
      button.type = 'button';
      button.disabled = chestPending;
      if (icon) button.append(drawIcon(icon));
      button.append(document.createTextNode(item.label ?? objectLabels.get(item.id) ?? icon?.name ?? 'Unknown object'));
      button.addEventListener('click', () => {
        if (button.disabled || openChest !== chest) return;
        chestPending = true;
        renderChest();
        void move(item.id).catch(error => {
          chestPending = false;
          status!.textContent = (error as Error).message;
          renderChest();
        });
      });
      row.append(button);
      target.append(row);
    }
    if (!items.length) target.textContent = empty;
  };
  list(chestItems!, chest.items, 'The chest is empty.', item => window.adv.chestTake(chest, item));
  list(chestInventory!, inventory, 'Nothing to put in.', item => window.adv.chestPut(chest, item));
}

window.adv.onChestContents(data => {
  if (!connected) return;
  const key = `${data.x},${data.y},${data.z}`;
  const showing = openChest !== undefined && `${openChest.x},${openChest.y},${openChest.z}` === key;
  if (!data.open) {
    chestLids?.removeAt(data.x, data.y, data.z);
    if (showing || chestRequested === key) { closeChestDialog(); recaptureMouse(); }
    return;
  }
  if (!showing) {
    // Contents only open the panel in answer to this player's own right-click on the chest.
    if (chestRequested !== key || deathScreen?.hidden === false) return;
    inventoryPanel!.hidden = true;
    questPanel!.hidden = true;
    if (characterPanel) characterPanel.hidden = true;
    closeNpcDialog();
    closeSignForm();
    keys.clear();
    chestDialog!.hidden = false;
    document.exitPointerLock();
    chestLids?.open(data.x, data.y, data.z, terrain.getBlock(data.x, data.y, data.z) ?? EMPTY);
  }
  chestRequested = undefined;
  openChest = data;
  chestPending = false;
  renderChest();
});

npcClose.addEventListener('click', () => {
  closeNpcDialog();
  recaptureMouse();
});
npcTabBuy.addEventListener('click', () => { npcTab = 'buy'; renderShop(); });
npcTabGive.addEventListener('click', () => { npcTab = 'give'; renderShop(); });

function renderShop(): void {
  npcItems!.replaceChildren();
  npcGiveItems!.replaceChildren();
  npcItems!.hidden = npcTab !== 'buy';
  npcGiveItems!.hidden = npcTab !== 'give';
  npcTabBuy!.classList.toggle('active', npcTab === 'buy');
  npcTabGive!.classList.toggle('active', npcTab === 'give');
  npcTabBuy!.setAttribute('aria-selected', String(npcTab === 'buy'));
  npcTabGive!.setAttribute('aria-selected', String(npcTab === 'give'));
  for (const item of inventory) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    const icon = objectIcons.get(item.def);
    button.type = 'button';
    button.disabled = purchasePending || talkingTo === undefined;
    if (icon) button.append(drawIcon(icon));
    button.append(document.createTextNode(objectLabels.get(item.id) ?? icon?.name ?? 'Unknown object'));
    button.addEventListener('click', () => {
      if (talkingTo === undefined || button.disabled) return;
      purchasePending = true;
      renderShop();
      void window.adv.giveNpcItem(talkingTo, item.id).catch(error => {
        purchasePending = false;
        status!.textContent = (error as Error).message;
        renderShop();
      });
    });
    row.append(button);
    npcGiveItems!.append(row);
  }
  if (!inventory.length) npcGiveItems!.textContent = 'Nothing to give.';
  if (!shop) return;
  for (const item of shop.items) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = purchasePending || (item.cost > 0 && (currentStats === undefined || item.cost > currentStats.gold));
    const icon = objectIcons.get(item.def);
    if (icon) button.append(drawIcon(icon));
    button.append(document.createTextNode(`${item.name} — ${item.cost} gold`));
    button.addEventListener('click', () => {
      if (!shop || button.disabled) return;
      purchasePending = true;
      renderShop();
      void window.adv.buyNpcItem(shop.npc, item.id).catch(error => {
        purchasePending = false;
        status!.textContent = (error as Error).message;
        renderShop();
      });
    });
    row.append(button);
    npcItems!.append(row);
  }
  if (!shop.items.length) npcItems!.textContent = 'No items available.';
}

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
  inventoryPanel!.hidden = true;
  questPanel!.hidden = true;
  if (characterPanel) characterPanel.hidden = true;
  closeNpcDialog();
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
    if (time - lastTargetUpdate >= 150) { lastTargetUpdate = time; updateTargetHealth(); }
    vampires?.update(dt);
    bears?.update(dt);
    snakes?.update(dt);
    scorpions?.update(dt);
    otherPlayers?.update(dt);
    for (const group of npcGroups.values()) group.views.update(dt);
    doorViews?.update(dt);
    chestLids?.update(dt);
    bedViews.update();
    objectViews?.update(dt, { x: position.x, y: position.y + 0.9, z: position.z });
    goldViews?.update(dt);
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
    if (deathScreen?.hidden !== false) player.update(dx, dz, dt, Number(keys.has('Space')) - Number(keys.has('ShiftLeft')));
    const moved = Math.hypot(position.x - oldX, position.z - oldZ);
    walking = moved > 1e-4;
    playerView.updateWalking(moved, dt, player.grounded);
    if (footsteps.update(moved, player.grounded && !player.flying)) {
      const surface = footstepSurface(position, (x, y, z) => terrain.getBlock(x, y, z));
      if (surface) audio.footstep(surface);
    }
    // Hide the local avatar so the eye-level camera cannot see inside its head.
    playerView.visible = false;
    playerView.position.set(position.x, position.y, position.z);
    playerView.rotation.y = heading;
    const activeQuest = questData.find(quest => quest.active);
    const target = activeQuest?.target;
    questDirection.hidden = !activeQuest || deathScreen?.hidden === false;
    if (activeQuest && target) {
      const dx = target.x - position.x, dz = target.z - position.z;
      questArrow.hidden = false;
      questArrow.style.transform = `rotate(${Math.atan2(dx, -dz) + heading}rad)`;
      questDistance.textContent = `${Math.round(Math.hypot(dx, dz))} blocks`;
    } else {
      questArrow.hidden = true;
      questDistance.textContent = activeQuest ? 'Location unavailable' : '';
    }
    if (time - lastMove > 200 && !movePending) {
      lastMove = time;
      movePending = true;
      void updateStream().catch(error => {
        if (status) status.textContent = (error as Error).message;
      }).finally(() => { movePending = false; });
    }
  }
  updateFirstPersonCamera(camera, position, heading, pitch);
  if (connected) {
    combatEffects.update(dt);
    blockParticles.update(dt);
    updateDamageDirection();
  }
  const worldTime = (timeBase + (time - timeAt) / 1000) % DAY_SECONDS;
  sky.update(worldTime, camera.position);
  if (connected && player.spawned) {
    caveLighting.update(camera.position, (x, y, z) => terrain.getBlock(x, y, z), isSolid, time, worldTime, dt);
    const held = inventory.find(item => item.id === heldId);
    torchLighting.update(camera, currentStats?.health !== 0 && held !== undefined && torchDefs.has(held.def),
      (x, y, z) => terrain.getBlock(x, y, z), isSolid, time);
  }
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
  coordinates.textContent = `X ${position.x.toFixed(1)}  Y ${position.y.toFixed(1)}  Z ${position.z.toFixed(1)} | ${regions.size} regions | ${movement} | ${vampires?.size ?? 0} vampires | ${bears?.size ?? 0} ${forestName} | ${snakes?.size ?? 0} snakes | ${scorpions?.size ?? 0} scorpions`;
  renderer.render(scene, camera);
  if (connected && player.spawned && heldView?.visible) {
    heldView.update(camera, dt);
    renderer.clearDepth();
    renderer.autoClear = false;
    renderer.render(heldScene, camera);
    renderer.autoClear = true;
  }
});
