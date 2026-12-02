import * as THREE from 'three';
import type { EntityTextureData, ObjectData } from './bridge.js';

const SIZE = 0.7;
const BOB_AMPLITUDE = 0.125;
const BOB_SPEED = 2.5;

export interface ObjectIcon { name: string; bitmap: ImageBitmap }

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

export function disposeObjectIcons(icons: ObjectIcon[]): void {
  for (const icon of icons) icon.bitmap.close();
}

// Objects in the world float in their block, bobbing up and down by a quarter of a block.
export class ObjectViews {
  private readonly materials: THREE.SpriteMaterial[];
  private readonly sprites = new Map<number, { sprite: THREE.Sprite; phase: number; baseY: number }>();
  private time = 0;

  constructor(private readonly scene: THREE.Scene, icons: ObjectIcon[]) {
    this.materials = icons.map(icon => {
      const texture = new THREE.Texture(icon.bitmap);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.needsUpdate = true;
      return new THREE.SpriteMaterial({ map: texture, transparent: true, alphaTest: 0.1 });
    });
  }

  setObjects(objects: ObjectData[]): void {
    const seen = new Set<number>();
    for (const object of objects) {
      const material = this.materials[object.def];
      if (!material) continue;
      seen.add(object.id);
      let entry = this.sprites.get(object.id);
      if (!entry) {
        const sprite = new THREE.Sprite(material);
        sprite.scale.set(SIZE, SIZE, 1);
        this.scene.add(sprite);
        entry = { sprite, phase: (object.id * 1.7) % (Math.PI * 2), baseY: 0 };
        this.sprites.set(object.id, entry);
      }
      entry.baseY = object.y + 0.5;
      entry.sprite.position.set(object.x + 0.5, entry.baseY, object.z + 0.5);
    }
    for (const [id, entry] of this.sprites) {
      if (seen.has(id)) continue;
      this.scene.remove(entry.sprite);
      this.sprites.delete(id);
    }
  }

  update(dt: number): void {
    this.time += dt;
    for (const entry of this.sprites.values()) {
      entry.sprite.position.y = entry.baseY + Math.sin(this.time * BOB_SPEED + entry.phase) * BOB_AMPLITUDE;
    }
  }

  dispose(): void {
    for (const entry of this.sprites.values()) this.scene.remove(entry.sprite);
    this.sprites.clear();
    for (const material of this.materials) { material.map?.dispose(); material.dispose(); }
  }
}
