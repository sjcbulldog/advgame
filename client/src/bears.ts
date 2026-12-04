import * as THREE from 'three';
import type { ActorData } from './bridge.js';

export interface BearMaterials {
  head: THREE.MeshStandardMaterial;
  body: THREE.MeshStandardMaterial;
  legs: THREE.MeshStandardMaterial;
  muzzle: THREE.MeshStandardMaterial;
}

interface BearView {
  model: THREE.Group;
  detailMaterial: THREE.Material;
  legs: THREE.Group[];
  from: THREE.Vector3;
  fromHeading: number;
  target: ActorData;
  elapsed: number;
  stride: number;
  hit: number;
  attack: number;
}

function createBear(materials: BearMaterials): Pick<BearView, 'model' | 'detailMaterial' | 'legs'> {
  const model = new THREE.Group();
  // Keep the entire model inside the server's 3-by-3 spawn clearance at any heading.
  model.scale.setScalar(0.85);
  const dark = new THREE.MeshStandardMaterial({ color: 0x211710, roughness: 0.8 });
  const box = (name: string, size: [number, number, number], pos: [number, number, number], material: THREE.Material, parent: THREE.Object3D = model) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.name = name;
    mesh.position.set(...pos);
    parent.add(mesh);
  };
  box('body', [1.15, 0.76, 1.55], [0, 0.96, 0.1], materials.body);
  box('head', [0.85, 0.76, 0.75], [0, 1.12, -0.88], materials.head);
  box('muzzle', [0.54, 0.38, 0.4], [0, 0.95, -1.42], materials.muzzle);
  box('nose', [0.25, 0.15, 0.09], [0, 1.04, -1.665], dark);
  for (const side of [-1, 1]) {
    box('ear', [0.22, 0.24, 0.2], [side * 0.31, 1.57, -0.82], materials.head);
    box('eye', [0.10, 0.10, 0.05], [side * 0.25, 1.23, -1.28], dark);
  }
  const legs: THREE.Group[] = [];
  for (const z of [-0.48, 0.62]) for (const x of [-0.38, 0.38]) {
    const leg = new THREE.Group();
    leg.position.set(x, 0.68, z);
    model.add(leg);
    box('leg', [0.33, 0.68, 0.37], [0, -0.34, 0], materials.legs, leg);
    legs.push(leg);
  }
  return { model, detailMaterial: dark, legs };
}

export class BearViews {
  private readonly views = new Map<number, BearView>();
  constructor(private readonly scene: THREE.Scene, private readonly materials: BearMaterials) {}
  get size(): number { return this.views.size; }
  positions(): { id: number; x: number; y: number; z: number }[] {
    return [...this.views].map(([id, view]) => ({ id, x: view.model.position.x, y: view.model.position.y, z: view.model.position.z }));
  }

  snapshot(actors: ActorData[]): void {
    const wanted = new Set(actors.map(actor => actor.id));
    for (const [id, view] of this.views) if (!wanted.has(id)) {
      this.scene.remove(view.model);
      view.model.traverse(part => { if (part instanceof THREE.Mesh) part.geometry.dispose(); });
      view.detailMaterial.dispose();
      this.views.delete(id);
    }
    for (const actor of actors) {
      let view = this.views.get(actor.id);
      if (!view) {
        const bear = createBear(this.materials);
        bear.model.name = `bear-${actor.id}`;
        bear.model.position.set(actor.x, actor.y, actor.z);
        bear.model.rotation.y = actor.heading;
        this.scene.add(bear.model);
        view = { ...bear, from: bear.model.position.clone(), fromHeading: actor.heading, target: actor, elapsed: 0, stride: 0, hit: 0, attack: 0 };
        this.views.set(actor.id, view);
      }
      view.from.copy(view.model.position);
      view.fromHeading = view.model.rotation.y;
      view.target = actor;
      view.elapsed = 0;
    }
  }

  hit(id: number): void {
    const view = this.views.get(id);
    if (view) view.hit = 0.3;
  }

  attack(id: number): void {
    const view = this.views.get(id);
    if (view) view.attack = 0.35;
  }

  update(dt: number): void {
    for (const view of this.views.values()) {
      view.elapsed += dt;
      const alpha = Math.min(view.elapsed / 0.5, 1);
      const oldX = view.model.position.x, oldZ = view.model.position.z;
      view.model.position.set(THREE.MathUtils.lerp(view.from.x, view.target.x, alpha),
        THREE.MathUtils.lerp(view.from.y, view.target.y, alpha), THREE.MathUtils.lerp(view.from.z, view.target.z, alpha));
      const turn = Math.atan2(Math.sin(view.target.heading - view.fromHeading), Math.cos(view.target.heading - view.fromHeading));
      view.model.rotation.y = view.fromHeading + turn * alpha;
      view.hit = Math.max(0, view.hit - dt);
      view.model.rotation.z = Math.sin(view.hit / 0.3 * Math.PI) * 0.2;
      view.attack = Math.max(0, view.attack - dt);
      view.model.rotation.x = Math.sin(view.attack / 0.35 * Math.PI) * 0.25;
      const distance = Math.hypot(view.model.position.x - oldX, view.model.position.z - oldZ);
      if (distance > 1e-5) view.stride += distance * 5;
      const swing = distance > 1e-5 ? Math.sin(view.stride) * 0.45 : 0;
      view.legs.forEach((leg, index) => { leg.rotation.x = swing * (index === 0 || index === 3 ? 1 : -1); });
    }
  }

  dispose(): void { this.snapshot([]); }
}
