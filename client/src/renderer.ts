import * as THREE from 'three';
import { createRegionView, regionIsNearby, regionKey } from './region-view.js';
import { cameraRelativeMovement } from './movement.js';
import { createPlayerView, type PlayerMaterials } from './player.js';
import { turnWithMouse, updateFirstPersonCamera } from './first-person.js';
import { GroundedPlayer } from './grounded-player.js';
import { Terrain } from './terrain.js';
import { VampireViews } from './vampires.js';
import { createTextureAtlas, disposeTextureAtlas, createPlayerMaterials, disposePlayerMaterials, type TextureAtlas } from './textures.js';
import type { WorldPosition } from './bridge.js';

const container = document.getElementById('scene');
const form = document.querySelector<HTMLFormElement>('#login-form');
const loginInput = document.querySelector<HTMLInputElement>('#login');
const passwordInput = document.querySelector<HTMLInputElement>('#password');
const submit = document.querySelector<HTMLButtonElement>('#connect');
const disconnect = document.querySelector<HTMLButtonElement>('#disconnect');
const status = document.getElementById('status');
const coordinates = document.getElementById('coordinates');
const crosshair = document.getElementById('crosshair');
if (!container || !form || !loginInput || !passwordInput || !submit || !disconnect || !status || !coordinates || !crosshair) {
  throw new Error('Missing world viewer elements');
}

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x10182b, 65, 110);
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 180);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
container.appendChild(renderer.domElement);

let atlas: TextureAtlas | undefined;
let playerMaterials: PlayerMaterials | undefined;
let vampireMaterials: PlayerMaterials | undefined;
let vampires: VampireViews | undefined;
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
const cameraOffset = new THREE.Vector3(0, 0, 1);
const playerView = createPlayerView();
playerView.visible = false;
scene.add(playerView);
let terrain = new Terrain(regionSize);
let player = new GroundedPlayer(position, (x, y, z) => terrain.getBlock(x, y, z));

scene.add(new THREE.AmbientLight(0xffffff, 1.1));
const light = new THREE.DirectionalLight(0xffffff, 2.2);
light.position.set(3, 5, 6);
scene.add(light);

function clearRegions(): void {
  for (const { mesh } of regions.values()) {
    scene.remove(mesh);
    mesh.geometry.dispose();
  }
  regions.clear();
  terrain.clear();
}

function updateStream(): Promise<void> {
  Object.assign(streamedPosition, position);
  for (const [key, region] of regions) {
    if (!regionIsNearby(region.position, streamedPosition, regionSize, radius)) {
      scene.remove(region.mesh);
      region.mesh.geometry.dispose();
      regions.delete(key);
      terrain.deleteRegion(region.position);
    }
  }
  return window.adv.move({ ...streamedPosition });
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
        if (!vampire) throw new Error('Missing human vampire texture');
        loadedVampire = await createPlayerMaterials(vampire);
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
    atlas = loadedAtlas;
    playerMaterials = loadedPlayer;
    vampireMaterials = loadedVampire;
    vampires = new VampireViews(scene, loadedVampire);
    playerView.applyMaterials(loadedPlayer);
    connected = true;
    regionSize = result.regionSize;
    radius = result.radius;
    position.x = 0.5; position.y = 12; position.z = 0.5;
    heading = 0;
    clearRegions();
    terrain = new Terrain(regionSize);
    player = new GroundedPlayer(position, (x, y, z) => terrain.getBlock(x, y, z));
    playerView.resetWalking();
    playerView.visible = false;
    crosshair.hidden = false;
    loginInput.blur();
    passwordInput.blur();
    form.hidden = true;
    disconnect.hidden = false;
    status.textContent = `Connected as ${result.displayName}`;
    await updateStream();
  } catch (error) {
    if (generation !== connectionGeneration) return;
    submit.disabled = false;
    form.hidden = false;
    await window.adv.disconnect();
    status.textContent = (error as Error).message;
  } finally {
    passwordInput.value = '';
  }
});

disconnect.addEventListener('click', () => void window.adv.disconnect());
window.adv.onStatus(message => {
  status.textContent = message;
  if (message === 'Disconnected') {
    connectionGeneration++;
    connected = false;
    submit.disabled = false;
    form.hidden = false;
    disconnect.hidden = true;
    keys.clear();
    clearRegions();
    playerView.visible = false;
    crosshair.hidden = true;
    document.exitPointerLock();
    if (atlas) { disposeTextureAtlas(atlas); atlas = undefined; }
    playerView.clearMaterials();
    if (playerMaterials) { disposePlayerMaterials(playerMaterials); playerMaterials = undefined; }
    vampires?.dispose();
    vampires = undefined;
    if (vampireMaterials) { disposePlayerMaterials(vampireMaterials); vampireMaterials = undefined; }
  }
});
window.adv.onActors(actors => {
  if (connected) vampires?.snapshot(actors);
});
window.adv.onRegion(region => {
  if (!connected || !atlas || !regionIsNearby(region, streamedPosition, regionSize, radius)) return;
  const key = regionKey(region);
  const old = regions.get(key);
  if (old) { scene.remove(old.mesh); old.mesh.geometry.dispose(); }
  const mesh = createRegionView(region, regionSize, atlas.material, atlas);
  scene.add(mesh);
  regions.set(key, { position: { x: region.x, y: region.y, z: region.z }, mesh });
  terrain.setRegion(region);
  if (!player.spawned) {
    const centerY = Math.floor(streamedPosition.y / regionSize);
    player.spawn((centerY - radius) * regionSize, (centerY + radius + 1) * regionSize);
  }
});

renderer.domElement.addEventListener('click', () => {
  if (!connected || !player.spawned || document.pointerLockElement) return;
  void renderer.domElement.requestPointerLock().catch(error => {
    status.textContent = `Mouse capture failed: ${(error as Error).message}`;
  });
});
document.addEventListener('pointerlockchange', () => {
  keys.clear();
  if (connected) {
    vampires?.update(dt);
    status.textContent = document.pointerLockElement === renderer.domElement
      ? 'Mouse captured. Escape releases it.'
      : 'Click the view to capture the mouse.';
  }
});
document.addEventListener('mousemove', event => {
  if (connected && document.pointerLockElement === renderer.domElement) {
    heading = turnWithMouse(heading, event.movementX);
  }
});
window.addEventListener('keydown', event => {
  if (event.target instanceof HTMLInputElement || !connected) return;
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) {
    event.preventDefault();
    if (event.code === 'Space' && !event.repeat && !keys.has('Space')) player.jump();
    keys.add(event.code);
  }
});
window.addEventListener('keyup', event => keys.delete(event.code));
window.addEventListener('blur', () => keys.clear());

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
renderer.setAnimationLoop((time) => {
  const dt = Math.min((time - previousTime) / 1000, 0.1);
  previousTime = time;
  if (connected) {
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
    player.update(dx, dz, dt);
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
  updateFirstPersonCamera(camera, position, heading);
  const movement = !player.spawned ? 'Loading ground' : player.stepping ? 'Stepping' :
    player.grounded ? 'Grounded' : player.rising ? 'Jumping' : 'Falling';
  coordinates.textContent = `X ${position.x.toFixed(1)}  Y ${position.y.toFixed(1)}  Z ${position.z.toFixed(1)} | ${regions.size} regions | ${movement} | ${vampires?.size ?? 0} vampires`;
  renderer.render(scene, camera);
});
