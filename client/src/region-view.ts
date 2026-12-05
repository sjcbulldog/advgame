import * as THREE from 'three';
import { isTorch, torchNormal, isBed } from '@adv/world';
import type { RegionData, WorldPosition } from './bridge.js';
import type { TextureAtlas } from './textures.js';
import { isDoor } from './doors.js';

const EMPTY = 65535;
const WATER = 5;
const WINDOW = 7;
const BUSH_STEM = 8;
const BUSH_LEAVES = 9;
const BERRIES = 10;
const BUSH_BASE = 0.4;
// A snowcap is a thin layer lying on the block below it.
const SNOW = 30;
const AMETHYST = 31, CRYSTAL = 32;
const SNOW_THICKNESS = 0.15;
// Window panes fill the block's height and width but are only an eighth of a block thick.
const PANE = 0.125;
const colors = [new THREE.Color(0x61a653), new THREE.Color(0x795238), new THREE.Color(0x929ba5)];
const fallback = new THREE.Color(0xff00ff);
const white = new THREE.Color(0xffffff);
const faces = [
  { normal: [1, 0, 0], corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
  { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { normal: [0, 1, 0], corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { normal: [0, 0, -1], corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] }
];

export function regionKey(p: WorldPosition): string { return `${p.x},${p.y},${p.z}`; }

export function regionIsNearby(region: WorldPosition, position: WorldPosition, size: number, radius: number): boolean {
  return Math.abs(region.x - Math.floor(position.x / size)) <= radius &&
    Math.abs(region.y - Math.floor(position.y / size)) <= radius &&
    Math.abs(region.z - Math.floor(position.z / size)) <= radius;
}

interface Buffers { positions: number[]; normals: number[]; colors: number[]; uvs: number[] }

const isBushFoliage = (type: number | undefined): boolean => type === BUSH_LEAVES || type === BERRIES;

export function bushesCrossBorder(a: RegionData, b: RegionData, size: number): boolean {
  const dx = b.x - a.x, dz = b.z - a.z;
  if (a.y !== b.y || Math.abs(dx) + Math.abs(dz) !== 1) return false;
  for (let y = 0; y < size; y++) for (let i = 0; i < size; i++) {
    const ax = dx ? (dx > 0 ? size - 1 : 0) : i;
    const az = dz ? (dz > 0 ? size - 1 : 0) : i;
    const bx = dx ? (dx > 0 ? 0 : size - 1) : i;
    const bz = dz ? (dz > 0 ? 0 : size - 1) : i;
    const left = a.blocks[ax + size * (y + size * az)];
    const right = b.blocks[bx + size * (y + size * bz)];
    if ((left === BUSH_STEM && isBushFoliage(right)) || (right === BUSH_STEM && isBushFoliage(left))) return true;
  }
  return false;
}

function buildGeometry(buffers: Buffers, withUvs: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(buffers.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(buffers.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(buffers.colors, 3));
  if (withUvs) geometry.setAttribute('uv', new THREE.Float32BufferAttribute(buffers.uvs, 2));
  geometry.computeBoundingSphere();
  return geometry;
}

// Frees the region's geometry, including its water child mesh.
export function disposeRegionView(mesh: THREE.Mesh): void {
  mesh.geometry.dispose();
  for (const child of mesh.children) if (child instanceof THREE.Mesh) child.geometry.dispose();
}

// Water is drawn as a separate translucent child mesh so the blocks beneath it stay visible.
export function createRegionView(region: RegionData, size: number, material: THREE.Material, atlas?: TextureAtlas,
  getBlock?: (x: number, y: number, z: number) => number | undefined): THREE.Mesh {
  if (region.blocks.length !== size ** 3) throw new Error('Invalid region block count');
  const solid: Buffers = { positions: [], normals: [], colors: [], uvs: [] };
  const water: Buffers = { positions: [], normals: [], colors: [], uvs: [] };
  const glass: Buffers = { positions: [], normals: [], colors: [], uvs: [] };
  const minerals: Buffers = { positions: [], normals: [], colors: [], uvs: [] };
  const waterMaterial = atlas?.water;
  const glassMaterial = atlas?.window;
  const faceTiles = [2, 3, 0, 1, 4, 5];
  const uvCorners = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const inside = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < size && y < size && z < size;
  const at = (x: number, y: number, z: number) => inside(x, y, z) ? region.blocks[x + size * (y + size * z)] : EMPTY;
  const bushAt = (x: number, y: number, z: number) => inside(x, y, z) ? at(x, y, z) :
    getBlock?.(region.x * size + x, region.y * size + y, region.z * size + z);
  const bushBottom = (x: number, y: number, z: number) => isBushFoliage(bushAt(x, y, z)) &&
    (bushAt(x - 1, y, z) === BUSH_STEM || bushAt(x + 1, y, z) === BUSH_STEM ||
      bushAt(x, y, z - 1) === BUSH_STEM || bushAt(x, y, z + 1) === BUSH_STEM);
  const wallAt = (x: number, y: number, z: number) => { const t = at(x, y, z); return t !== EMPTY && t !== WINDOW && t !== WATER; };
  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const type = at(x, y, z);
        if (type === EMPTY || isDoor(type) || isBed(type)) continue;
        const isWater = waterMaterial !== undefined && type === WATER;
        const isGlass = glassMaterial !== undefined && type === WINDOW;
        const isSnow = type === SNOW;
        const torch = isTorch(type) ? torchNormal(type) : undefined;
        const isBushBottom = bushBottom(x, y, z);
        const target = isWater ? water : isGlass ? glass : atlas?.minerals && (torch || type === AMETHYST || type === CRYSTAL) ? minerals : solid;
        const color = colors[type] ?? (atlas ? white : fallback);
        // A window is a thin pane in the middle of its block, parallel to the wall it sits in.
        const thinX = isGlass && (wallAt(x, y, z - 1) || wallAt(x, y, z + 1));
        for (const [faceIndex, face] of faces.entries()) {
          const [dx, dy, dz] = face.normal;
          const neighbor = at(x + dx, y + dy, z + dz);
          if (isSnow && (dy === -1 || neighbor === SNOW)) continue;
          if (isWater) {
            // Only the surface (and anything facing air) is drawn; borders with other regions are left open.
            if (neighbor !== EMPTY || (!inside(x + dx, y + dy, z + dz) && dy !== 1)) continue;
          } else if (!torch && !isGlass && neighbor !== EMPTY && !isDoor(neighbor) && !isTorch(neighbor) && !isBed(neighbor) && !(waterMaterial && neighbor === WATER) &&
              !(glassMaterial && neighbor === WINDOW) && (neighbor !== SNOW || isSnow) &&
              !(isBushBottom && dy === -1) && (isBushBottom || !bushBottom(x + dx, y + dy, z + dz))) continue;
          for (const index of [0, 1, 2, 0, 2, 3]) {
            const corner = face.corners[index];
            // The surface sits slightly below the top of the block, like a real water level.
            const lowered = isWater && corner[1] === 1 ? 0.1 : 0;
            const px = thinX ? 0.5 + (corner[0] ? 1 : -1) * PANE / 2 : corner[0];
            const pz = isGlass && !thinX ? 0.5 + (corner[2] ? 1 : -1) * PANE / 2 : corner[2];
            const py = isBushBottom ? BUSH_BASE + corner[1] * (1 - BUSH_BASE) : corner[1] * (isSnow ? SNOW_THICKNESS : 1);
            target.positions.push(
              x + (torch ? 0.5 - torch.x * 0.35 + torch.x * corner[1] * 0.17 + (corner[0] - 0.5) * 0.14 : px),
              y + (torch ? 0.18 + corner[1] * 0.7 : py - lowered),
              z + (torch ? 0.5 - torch.z * 0.35 + torch.z * corner[1] * 0.17 + (corner[2] - 0.5) * 0.14 : pz));
            target.normals.push(dx, dy, dz);
            target.colors.push(color.r, color.g, color.b);
            if (atlas) {
              const row = atlas.rows.get(type) ?? 0;
              const [u, v] = uvCorners[index];
              const tile = faceTiles[faceIndex];
              const textureV = isBushBottom && dy === 0 ? BUSH_BASE + v * (1 - BUSH_BASE) :
                v * (isSnow && dy === 0 ? SNOW_THICKNESS : 1);
              target.uvs.push((tile * 32 + 0.5 + u * 31) / 192,
                1 - (row * 32 + 31.5 - textureV * 31) / atlas.height);
            }
          }
        }
      }
    }
  }
  const mesh = new THREE.Mesh(buildGeometry(solid, atlas !== undefined), material);
  if (waterMaterial && water.positions.length) {
    const surface = new THREE.Mesh(buildGeometry(water, true), waterMaterial);
    surface.renderOrder = 1;
    mesh.add(surface);
  }
  if (glassMaterial && glass.positions.length) {
    const panes = new THREE.Mesh(buildGeometry(glass, true), glassMaterial);
    panes.renderOrder = 2;
    mesh.add(panes);
  }
  if (atlas?.minerals && minerals.positions.length) mesh.add(new THREE.Mesh(buildGeometry(minerals, true), atlas.minerals));
  mesh.position.set(region.x * size, region.y * size, region.z * size);
  return mesh;
}

