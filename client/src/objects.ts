import * as THREE from 'three';
import type { BlockTextureData, EntityTextureData, ObjectData } from './bridge.js';

export const BLOCK_DEF = 0x8000;

const SIZE = 0.7;
const CUBE_SIZE = 1 / 4;
const BOB_AMPLITUDE = 0.125;
const BOB_SPEED = 2.5;

// Block icons also carry their six face images, in the order used by BoxGeometry materials.
export interface ObjectIcon { name: string; bitmap: ImageBitmap; faces?: ImageBitmap[] }

// Decodes the object sprites once; both the world view and the inventory panel use them.
export async function loadObjectIcons(defs: EntityTextureData[]): Promise<ObjectIcon[]> {
  const icons: ObjectIcon[] = [];
  try {
    for (const def of defs) {
      icons.push({ name: def.name, bitmap: await createImageBitmap(new Blob([new Uint8Array(def.png)], { type: 'image/png' })) });
    }
  } catch (error) {
    for (const icon of icons) icon.bitmap.close();
    throw error;
  }
  return icons;
}

const BLOCK_NAMES = new Map([[0, 'Grass'], [1, 'Dirt'], [2, 'Stone'], [3, 'Log'], [4, 'Leaves']]);

// Mined blocks are shown with the first 32x32 face of their texture strip.
export async function loadBlockIcons(textures: BlockTextureData[]): Promise<Map<number, ObjectIcon>> {
  const icons = new Map<number, ObjectIcon>();
  try {
    for (const texture of textures) {
      const blob = new Blob([new Uint8Array(texture.png)], { type: 'image/png' });
      const icon: ObjectIcon = { name: BLOCK_NAMES.get(texture.id) ?? `Block ${texture.id}`, bitmap: await createImageBitmap(blob, 0, 0, 32, 32), faces: [] };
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

// Objects in the world float in their block, bobbing up and down by a quarter of a block.
// Mined blocks are drawn as small cubes; everything else is a sprite.
export class ObjectViews {
  private readonly materials = new Map<number, THREE.SpriteMaterial | THREE.MeshBasicMaterial[]>();
  private readonly cube = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE);
  private readonly views = new Map<number, { node: THREE.Object3D; phase: number; baseY: number }>();
  private time = 0;

  constructor(private readonly scene: THREE.Scene, icons: Map<number, ObjectIcon>) {
    for (const [def, icon] of icons) {
      const texture = (bitmap: ImageBitmap) => {
        const result = new THREE.Texture(bitmap);
        result.colorSpace = THREE.SRGBColorSpace;
        result.magFilter = THREE.NearestFilter;
        result.minFilter = THREE.NearestFilter;
        result.needsUpdate = true;
        return result;
      };
      this.materials.set(def, icon.faces
        ? icon.faces.map(face => new THREE.MeshBasicMaterial({ map: texture(face) }))
        : new THREE.SpriteMaterial({ map: texture(icon.bitmap), transparent: true, alphaTest: 0.1 }));
    }
  }

  setObjects(objects: ObjectData[]): void {
    const seen = new Set<number>();
    for (const object of objects) {
      const material = this.materials.get(object.def);
      if (!material) continue;
      seen.add(object.id);
      let entry = this.views.get(object.id);
      if (!entry) {
        let node: THREE.Object3D;
        if (Array.isArray(material)) {
          node = new THREE.Mesh(this.cube, material);
        } else {
          node = new THREE.Sprite(material);
          node.scale.set(SIZE, SIZE, 1);
        }
        this.scene.add(node);
        entry = { node, phase: (object.id * 1.7) % (Math.PI * 2), baseY: 0 };
        this.views.set(object.id, entry);
      }
      entry.baseY = object.y + 0.5;
      entry.node.position.set(object.x + 0.5, entry.baseY, object.z + 0.5);
    }
    for (const [id, entry] of this.views) {
      if (seen.has(id)) continue;
      this.scene.remove(entry.node);
      this.views.delete(id);
    }
  }

  update(dt: number): void {
    this.time += dt;
    for (const entry of this.views.values()) {
      entry.node.position.y = entry.baseY + Math.sin(this.time * BOB_SPEED + entry.phase) * BOB_AMPLITUDE;
    }
  }

  dispose(): void {
    for (const entry of this.views.values()) this.scene.remove(entry.node);
    this.views.clear();
    this.cube.dispose();
    for (const entry of this.materials.values()) {
      for (const material of Array.isArray(entry) ? entry : [entry]) { material.map?.dispose(); material.dispose(); }
    }
  }
}