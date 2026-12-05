import * as THREE from 'three';
import type { BlockTextureData, EntityTextureData } from './bridge.js';
import type { PlayerMaterials } from './player.js';
import type { BearMaterials } from './bears.js';
import type { SnakeMaterials } from './snakes.js';
import type { ScorpionMaterials } from './scorpions.js';
import { samplePalette } from './block-particles.js';

export interface TextureAtlas {
  material: THREE.MeshStandardMaterial;
  // Translucent material for water blocks, sharing the atlas texture.
  water?: THREE.MeshStandardMaterial;
  // Material for window blocks: an opaque frame around see-through panes.
  window?: THREE.MeshStandardMaterial;
  minerals?: THREE.MeshStandardMaterial;
  rows: Map<number, number>;
  // Representative colours of each block type, for hit particles.
  palettes?: Map<number, number[]>;
  height: number;
}

export async function createTextureAtlas(textures: BlockTextureData[]): Promise<TextureAtlas> {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = (textures.length + 1) * 32;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create texture atlas');
  context.fillStyle = '#ff00ff';
  context.fillRect(0, 0, canvas.width, 32);
  const rows = new Map<number, number>();
  const palettes = new Map<number, number[]>();
  for (const [index, texture] of textures.entries()) {
    if (rows.has(texture.id)) throw new Error('Duplicate block texture');
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(texture.png)], { type: 'image/png' }));
    try {
      if (bitmap.width !== 192 || bitmap.height !== 32) throw new Error('Invalid block texture dimensions');
      context.drawImage(bitmap, 0, (index + 1) * 32);
      rows.set(texture.id, index + 1);
      palettes.set(texture.id, samplePalette(context.getImageData(0, (index + 1) * 32, 32, 32).data, 32));
    } finally { bitmap.close(); }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.NearestFilter;
  map.minFilter = THREE.NearestFilter;
  map.generateMipmaps = false;
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.9 });
  const water = new THREE.MeshStandardMaterial({ map, roughness: 0.3, transparent: true, opacity: 0.55, depthWrite: false });
  const window = new THREE.MeshStandardMaterial({ map, roughness: 0.2, transparent: true, alphaTest: 0.02, depthWrite: false });
  const minerals = new THREE.MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.45, roughness: 0.4 });
  return { material, water, window, minerals, rows, palettes, height: canvas.height };
}

export function disposeTextureAtlas(atlas: TextureAtlas): void {
  atlas.material.map?.dispose();
  atlas.material.dispose();
  atlas.water?.dispose();
  atlas.window?.dispose();
  atlas.minerals?.dispose();
}

async function createEntityMaterials(entity: EntityTextureData): Promise<THREE.MeshStandardMaterial[]> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(entity.png)], { type: 'image/png' }));
  const materials: THREE.MeshStandardMaterial[] = [];
  try {
    if (bitmap.width !== 128 || bitmap.height !== 32) throw new Error('Invalid entity texture dimensions');
    for (let i = 0; i < 4; i++) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not create player texture');
      context.drawImage(bitmap, i * 32, 0, 32, 32, 0, 0, 32, 32);
      const map = new THREE.CanvasTexture(canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      map.magFilter = THREE.NearestFilter;
      map.minFilter = THREE.NearestFilter;
      map.generateMipmaps = false;
      materials.push(new THREE.MeshStandardMaterial({ map, roughness: 0.8 }));
    }
    return materials;
  } catch (error) {
    for (const material of materials) { material.map?.dispose(); material.dispose(); }
    throw error;
  } finally { bitmap.close(); }
}

export async function createPlayerMaterials(entity: EntityTextureData): Promise<PlayerMaterials> {
  const [head, arms, body, legs] = await createEntityMaterials(entity);
  return { head, arms, body, legs };
}

export async function createBearMaterials(entity: EntityTextureData): Promise<BearMaterials> {
  const [head, body, legs, muzzle] = await createEntityMaterials(entity);
  return { head, body, legs, muzzle };
}

export async function createSnakeMaterials(entity: EntityTextureData): Promise<SnakeMaterials> {
  const [head, body, belly, tail] = await createEntityMaterials(entity);
  return { head, body, belly, tail };
}

export function disposeSnakeMaterials(materials: SnakeMaterials): void {
  for (const material of Object.values(materials)) {
    material.map?.dispose();
    material.dispose();
  }
}

export async function createScorpionMaterials(entity: EntityTextureData): Promise<ScorpionMaterials> {
  const [shell, legs, claws, tail] = await createEntityMaterials(entity);
  return { shell, legs, claws, tail };
}

export function disposeScorpionMaterials(materials: ScorpionMaterials): void {
  for (const material of Object.values(materials)) {
    material.map?.dispose();
    material.dispose();
  }
}

export function disposeBearMaterials(materials: BearMaterials): void {
  for (const material of Object.values(materials)) {
    material.map?.dispose();
    material.dispose();
  }
}

export function disposePlayerMaterials(materials: PlayerMaterials): void {
  for (const material of Object.values(materials)) {
    if (material instanceof THREE.MeshStandardMaterial) material.map?.dispose();
    material.dispose();
  }
}
