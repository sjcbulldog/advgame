import * as THREE from 'three';
import type { BlockTextureData, ObjectTextureData, ObjectData, EquipmentSlot } from './bridge.js';

export const BLOCK_DEF = 0x8000;

const SIZE = 0.7;
const CUBE_SIZE = 1 / 4;
const ITEM_DEPTH = 0.08;
const BOB_AMPLITUDE = 0.125;
const BOB_SPEED = 2.5;
const ROTATION_SPEED = Math.PI / 4;
// Must match the server's ATTRACT_RANGE and ATTRACT_SPEED.
const ATTRACT_RANGE = 2;
const ATTRACT_SPEED = 6;
const LABEL_HEIGHT = 0.2;
const LABEL_LIFT = 0.55;

// A small name tag drawn on a canvas, shown as a sprite that always faces the camera.
function createLabel(text: string): THREE.Sprite {
  const font = 'bold 22px sans-serif';
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot draw object name');
  context.font = font;
  canvas.width = Math.ceil(context.measureText(text).width) + 12;
  canvas.height = 32;
  context.font = font;
  context.fillStyle = 'rgba(16, 24, 43, 0.6)';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'white';
  context.textBaseline = 'middle';
  context.fillText(text, 6, canvas.height / 2 + 1);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true }));
  sprite.scale.set(LABEL_HEIGHT * canvas.width / canvas.height, LABEL_HEIGHT, 1);
  return sprite;
}

function disposeLabel(sprite: THREE.Sprite): void {
  sprite.material.map?.dispose();
  sprite.material.dispose();
}

// Block icons also carry their six face images, in the order used by BoxGeometry materials.
export interface ObjectIcon { name: string; bitmap: ImageBitmap; faces?: ImageBitmap[]; type?: string; equip?: EquipmentSlot }

// Decodes the object sprites once; both the world view and the inventory panel use them.
export async function loadObjectIcons(defs: ObjectTextureData[]): Promise<Map<number, ObjectIcon>> {
  const icons = new Map<number, ObjectIcon>();
  try {
    for (const def of defs) {
      icons.set(def.id, { name: def.name, type: def.type, equip: def.equip, bitmap: await createImageBitmap(new Blob([new Uint8Array(def.png)], { type: 'image/png' })) });
    }
  } catch (error) {
    for (const icon of icons.values()) icon.bitmap.close();
    throw error;
  }
  return icons;
}

const BLOCK_NAMES = new Map([[0, 'Grass'], [1, 'Dirt'], [2, 'Stone'], [3, 'Log'], [4, 'Leaves'], [5, 'Water'], [6, 'Planks'], [7, 'Window'], [8, 'Bush stem'], [9, 'Bush leaves'], [10, 'Berries'], [11, 'Bricks'], [28, 'Sand'], [31, 'Amethyst'], [32, 'Crystal']]);

// Mined blocks are shown with the first 32x32 face of their texture strip.
export async function loadBlockIcons(textures: BlockTextureData[]): Promise<Map<number, ObjectIcon>> {
  const icons = new Map<number, ObjectIcon>();
  try {
    for (const texture of textures) {
      const blob = new Blob([new Uint8Array(texture.png)], { type: 'image/png' });
      const icon: ObjectIcon = { name: BLOCK_NAMES.get(texture.id) ?? `Block ${texture.id}`, equip: texture.equip, bitmap: await createImageBitmap(blob, 0, 0, 32, 32), faces: [] };
      icons.set(BLOCK_DEF | texture.id, icon);
      // The strip holds top, bottom, +x, -x, +z, -z.
      for (const tile of [2, 3, 0, 1, 4, 5]) icon.faces!.push(await createImageBitmap(blob, tile * 32, 0, 32, 32));
    }
  } catch (error) {
    disposeObjectIcons(icons.values());
    throw error;
  }
  return icons;
}

export function disposeObjectIcons(icons: Iterable<ObjectIcon>): void {
  for (const icon of icons) { icon.bitmap.close(); for (const face of icon.faces ?? []) face.close(); }
}

function hammerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [], uvs: number[] = [];
  const box = (size: [number, number, number], at: [number, number, number], tile: [number, number, number, number]) => {
    const part = new THREE.BoxGeometry(...size).toNonIndexed();
    part.translate(...at);
    positions.push(...part.getAttribute('position').array);
    const uv = part.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      uvs.push((tile[0] + uv.getX(i) * (tile[2] - tile[0])) / 32,
        1 - (tile[3] - uv.getY(i) * (tile[3] - tile[1])) / 32);
    }
    part.dispose();
  };
  box([0.09, 0.5, 0.09], [0, -0.1, 0], [15, 12, 17, 28]);
  box([0.48, 0.18, 0.22], [0, 0.24, 0], [6, 4, 25, 9]);
  for (const side of [-1, 1]) box([0.08, 0.22, 0.26], [side * 0.28, 0.24, 0], [2, 3, 5, 10]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geometry;
}

function extrudeIcon(bitmap: ImageBitmap, type?: string): { geometry: THREE.BufferGeometry; texture: THREE.CanvasTexture } {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot read object texture');
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  const positions: number[] = [];
  const uvs: number[] = [];
  type Vertex = [number, number, number];
  type UV = [number, number];
  const quad = (vertices: [Vertex, Vertex, Vertex, Vertex], texcoords: [UV, UV, UV, UV]) => {
    for (const index of [0, 1, 2, 0, 2, 3]) {
      positions.push(...vertices[index]);
      uvs.push(...texcoords[index]);
    }
  };
  const s = SIZE / 2;
  const d = ITEM_DEPTH / 2;
  quad([[-s, -s, d], [s, -s, d], [s, s, d], [-s, s, d]], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  quad([[s, -s, -d], [-s, -s, -d], [-s, s, -d], [s, s, -d]], [[1, 0], [0, 0], [0, 1], [1, 1]]);
  const opaque = (x: number, y: number) => x >= 0 && x < bitmap.width && y >= 0 && y < bitmap.height &&
    data[(y * bitmap.width + x) * 4 + 3] >= 26;
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      if (!opaque(x, y)) continue;
      const left = -s + SIZE * x / bitmap.width;
      const right = -s + SIZE * (x + 1) / bitmap.width;
      const top = s - SIZE * y / bitmap.height;
      const bottom = s - SIZE * (y + 1) / bitmap.height;
      const uv: UV = [(x + 0.5) / bitmap.width, 1 - (y + 0.5) / bitmap.height];
      const coords: [UV, UV, UV, UV] = [uv, uv, uv, uv];
      if (!opaque(x - 1, y)) quad([[left, bottom, -d], [left, bottom, d], [left, top, d], [left, top, -d]], coords);
      if (!opaque(x + 1, y)) quad([[right, bottom, d], [right, bottom, -d], [right, top, -d], [right, top, d]], coords);
      if (!opaque(x, y - 1)) quad([[left, top, d], [right, top, d], [right, top, -d], [left, top, -d]], coords);
      if (!opaque(x, y + 1)) quad([[left, bottom, -d], [right, bottom, -d], [right, bottom, d], [left, bottom, d]], coords);
    }
  }
  const geometry = type === 'hammer' ? hammerGeometry() : new THREE.BufferGeometry();
  if (type !== 'hammer') {
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  }
  geometry.computeVertexNormals();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  return { geometry, texture };
}

// Objects float and rotate; block drops use cubes and other icons are extruded.
export class ObjectViews {
  private readonly materials = new Map<number, THREE.MeshBasicMaterial[] | THREE.MeshStandardMaterial>();
  private readonly itemGeometry = new Map<number, THREE.BufferGeometry>();
  private readonly cube = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE);
  private readonly views = new Map<number, { node: THREE.Object3D; phase: number; home: THREE.Vector3; offset: THREE.Vector3; def: number; label?: { text: string; sprite: THREE.Sprite } }>();
  private readonly names = new Map<number, string>();
  private labels = new Map<number, string>();
  private objects: ObjectData[] = [];
  private readonly goal = new THREE.Vector3();
  private time = 0;

  constructor(private readonly scene: THREE.Scene, icons: Map<number, ObjectIcon>) {
    for (const [def, icon] of icons) {
      this.names.set(def, icon.name);
      const texture = (bitmap: ImageBitmap) => {
        const result = new THREE.Texture(bitmap);
        result.colorSpace = THREE.SRGBColorSpace;
        result.magFilter = THREE.NearestFilter;
        result.minFilter = THREE.NearestFilter;
        result.needsUpdate = true;
        return result;
      };
      if (icon.faces) {
        this.materials.set(def, icon.faces.map(face => new THREE.MeshBasicMaterial({ map: texture(face), transparent: true, alphaTest: 0.02 })));
      } else {
        const item = extrudeIcon(icon.bitmap, icon.type);
        this.itemGeometry.set(def, item.geometry);
        this.materials.set(def, new THREE.MeshStandardMaterial({ map: item.texture, transparent: true, alphaTest: 0.1, roughness: 0.8,
          ...(icon.type === 'torch' ? { emissive: 0xffc078, emissiveMap: item.texture, emissiveIntensity: 0.8 } : {}) }));
      }
    }
  }

  createMesh(def: number): THREE.Mesh | undefined {
    const material = this.materials.get(def);
    if (!material) return undefined;
    return new THREE.Mesh(Array.isArray(material) ? this.cube : this.itemGeometry.get(def)!, material);
  }

  // Objects with a custom name (from a quest, say) show it instead of their definition's name.
  setLabels(labels: { id: number; text: string }[]): void {
    this.labels = new Map(labels.map(label => [label.id, label.text]));
    this.setObjects(this.objects);
  }

  private refreshLabel(id: number, entry: NonNullable<ReturnType<typeof this.views.get>>): void {
    const text = this.labels.get(id) ?? this.names.get(entry.def);
    if (entry.label?.text === text) return;
    if (entry.label) { this.scene.remove(entry.label.sprite); disposeLabel(entry.label.sprite); entry.label = undefined; }
    if (!text) return;
    entry.label = { text, sprite: createLabel(text) };
    this.scene.add(entry.label.sprite);
  }

  setObjects(objects: ObjectData[]): void {
    this.objects = objects;
    const seen = new Set<number>();
    for (const object of objects) {
      if (!this.materials.has(object.def)) continue;
      seen.add(object.id);
      let entry = this.views.get(object.id);
      if (!entry) {
        const node = this.createMesh(object.def)!;
        this.scene.add(node);
        entry = { node, phase: (object.id * 1.7) % (Math.PI * 2), home: new THREE.Vector3(), offset: new THREE.Vector3(), def: object.def };
        this.views.set(object.id, entry);
      }
      this.refreshLabel(object.id, entry);
      entry.home.set(object.x + 0.5, object.y + 0.5, object.z + 0.5);
      entry.node.position.copy(entry.home).add(entry.offset);
    }
    for (const [id, entry] of this.views) {
      if (seen.has(id)) continue;
      this.scene.remove(entry.node);
      if (entry.label) { this.scene.remove(entry.label.sprite); disposeLabel(entry.label.sprite); }
      this.views.delete(id);
    }
  }

  // Objects within ATTRACT_RANGE of the player (eye point `target`) fly toward them, matching the server's collection timing.
  update(dt: number, target?: { x: number; y: number; z: number }): void {
    this.time += dt;
    for (const entry of this.views.values()) {
      const near = target !== undefined && Math.hypot(entry.home.x - target.x, entry.home.y - target.y, entry.home.z - target.z) <= ATTRACT_RANGE;
      const home = entry.home;
      const bobbed = home.y + Math.sin(this.time * BOB_SPEED + entry.phase) * BOB_AMPLITUDE;
      const goal = near ? this.goal.set(target.x - home.x, target.y - home.y, target.z - home.z) : this.goal.set(0, 0, 0);
      const remaining = goal.sub(entry.offset);
      const length = remaining.length();
      if (length > 1e-6) entry.offset.addScaledVector(remaining, Math.min(1, ATTRACT_SPEED * dt / length));
      entry.node.position.set(home.x + entry.offset.x, (near ? home.y : bobbed) + entry.offset.y, home.z + entry.offset.z);
      entry.node.rotation.y = (this.time * ROTATION_SPEED + entry.phase) % (2 * Math.PI);
      entry.label?.sprite.position.set(entry.node.position.x, entry.node.position.y + LABEL_LIFT, entry.node.position.z);
    }
  }

  dispose(): void {
    for (const entry of this.views.values()) {
      this.scene.remove(entry.node);
      if (entry.label) { this.scene.remove(entry.label.sprite); disposeLabel(entry.label.sprite); }
    }
    this.views.clear();
    this.cube.dispose();
    for (const geometry of this.itemGeometry.values()) geometry.dispose();
    this.itemGeometry.clear();
    for (const entry of this.materials.values()) {
      for (const material of Array.isArray(entry) ? entry : [entry]) { material.map?.dispose(); material.dispose(); }
    }
  }
}