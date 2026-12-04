import * as THREE from 'three';
import type { GoldData } from './bridge.js';

export class GoldViews {
  private readonly geometry = new THREE.CylinderGeometry(0.2, 0.2, 0.07, 16);
  private readonly material = new THREE.MeshStandardMaterial({ color: 0xffc72c, metalness: 0.65, roughness: 0.35 });
  private readonly views = new Map<number, { mesh: THREE.Mesh; drop: GoldData }>();
  private time = 0;

  constructor(private readonly scene: THREE.Scene) {}

  snapshot(drops: GoldData[]): void {
    const ids = new Set(drops.map(drop => drop.id));
    for (const [id, view] of this.views) if (!ids.has(id)) {
      this.scene.remove(view.mesh);
      this.views.delete(id);
    }
    for (const drop of drops) {
      let view = this.views.get(drop.id);
      if (!view) {
        const mesh = new THREE.Mesh(this.geometry, this.material);
        mesh.name = `gold-${drop.id}`;
        mesh.rotation.z = Math.PI / 2;
        this.scene.add(mesh);
        view = { mesh, drop };
        this.views.set(drop.id, view);
      }
      view.drop = drop;
      view.mesh.position.set(drop.x + 0.5, drop.y + 0.5, drop.z + 0.5);
    }
  }

  update(dt: number): void {
    this.time += dt;
    for (const { mesh, drop } of this.views.values()) {
      mesh.rotation.y = this.time;
      mesh.position.y = drop.y + 0.5 + Math.sin(this.time * 2 + drop.id) * 0.1;
    }
  }

  dispose(): void {
    this.snapshot([]);
    this.geometry.dispose();
    this.material.dispose();
  }
}
