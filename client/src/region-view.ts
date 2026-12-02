import * as THREE from 'three';
import type { RegionData, WorldPosition } from './bridge.js';
import type { TextureAtlas } from './textures.js';

const EMPTY = 65535;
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

export function createRegionView(region: RegionData, size: number, material: THREE.Material, atlas?: TextureAtlas): THREE.Mesh {
  if (region.blocks.length !== size ** 3) throw new Error('Invalid region block count');
  const positions: number[] = [];
  const normals: number[] = [];
  const vertexColors: number[] = [];
  const uvs: number[] = [];
  const faceTiles = [2, 3, 0, 1, 4, 5];
  const uvCorners = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const at = (x: number, y: number, z: number) =>
    x < 0 || y < 0 || z < 0 || x >= size || y >= size || z >= size
      ? EMPTY : region.blocks[x + size * (y + size * z)];
  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const type = at(x, y, z);
        if (type === EMPTY) continue;
        const color = colors[type] ?? (atlas ? white : fallback);
        for (const [faceIndex, face] of faces.entries()) {
          const [dx, dy, dz] = face.normal;
          if (at(x + dx, y + dy, z + dz) !== EMPTY) continue;
          for (const index of [0, 1, 2, 0, 2, 3]) {
            const corner = face.corners[index];
            positions.push(x + corner[0], y + corner[1], z + corner[2]);
            normals.push(dx, dy, dz);
            vertexColors.push(color.r, color.g, color.b);
            if (atlas) {
              const row = atlas.rows.get(type) ?? 0;
              const [u, v] = uvCorners[index];
              const tile = faceTiles[faceIndex];
              uvs.push((tile * 32 + 0.5 + u * 31) / 192,
                1 - (row * 32 + 31.5 - v * 31) / atlas.height);
            }
          }
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(vertexColors, 3));
  if (atlas) geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(region.x * size, region.y * size, region.z * size);
  return mesh;
}
