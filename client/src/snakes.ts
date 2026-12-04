import * as THREE from 'three';
import type { ActorData } from './bridge.js';

export const SNAKE_HEIGHT = 0.3;
export const SNAKE_RADIUS = 0.55;
export interface SnakeMaterials {
  head: THREE.MeshStandardMaterial;
  body: THREE.MeshStandardMaterial;
  belly: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial;
}

interface SnakeView {
  model: THREE.Group;
  head: THREE.Group;
  segments: THREE.Mesh[];
  from: THREE.Vector3;
  fromHeading: number;
  target: ActorData;
  elapsed: number;
  phase: number;
  hit: number;
  attack: number;
}

export class SnakeViews {
  private readonly views = new Map<number, SnakeView>();
  private readonly eyes = new THREE.MeshStandardMaterial({ color: 0xe7d36b });
  private readonly pupils = new THREE.MeshStandardMaterial({ color: 0x101408 });
  private readonly tongue = new THREE.MeshStandardMaterial({ color: 0xa62e37 });

  constructor(private readonly scene: THREE.Scene, private readonly materials: SnakeMaterials) {}
  get size(): number { return this.views.size; }

  positions(): { id: number; x: number; y: number; z: number; height: number; radius: number }[] {
    return [...this.views].map(([id, view]) => ({ id, x: view.model.position.x, y: view.model.position.y,
      z: view.model.position.z, height: SNAKE_HEIGHT, radius: SNAKE_RADIUS }));
  }

  private create(actor: ActorData): SnakeView {
    const model = new THREE.Group(), head = new THREE.Group();
    model.name = `snake-${actor.id}`;
    model.position.set(actor.x, actor.y, actor.z);
    model.rotation.y = actor.heading;
    head.name = 'head';
    model.add(head);
    const box = (name: string, size: [number, number, number], at: [number, number, number],
      material: THREE.Material | THREE.Material[]) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
      mesh.name = name;
      mesh.position.set(...at);
      head.add(mesh);
    };
    const { materials } = this;
    box('head-scales', [0.17, 0.1, 0.18], [0, 0, 0],
      [materials.head, materials.head, materials.head, materials.belly, materials.head, materials.head]);
    for (const side of [-1, 1]) {
      box('eye', [0.035, 0.035, 0.04], [side * 0.08, 0.035, -0.035], this.eyes);
      box('pupil', [0.012, 0.027, 0.018], [side * 0.097, 0.035, -0.045], this.pupils);
      box('tongue', [0.012, 0.01, 0.06], [side * 0.013, -0.015, -0.115], this.tongue);
    }
    const segments = Array.from({ length: 10 }, (_, index) => {
      const radius = 0.08 * (1 - index / 12);
      const segment = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), index >= 7 ? materials.tail : materials.body);
      segment.name = `segment-${index}`;
      segment.scale.set(radius, radius * 0.7, 0.08);
      segment.position.set(0, 0.015 + radius * 0.7, -0.26 + index * 0.075);
      model.add(segment);
      return segment;
    });
    this.scene.add(model);
    const view = { model, head, segments, from: model.position.clone(), fromHeading: actor.heading,
      target: actor, elapsed: 0, phase: actor.id, hit: 0, attack: 0 };
    this.pose(view);
    return view;
  }

  snapshot(actors: ActorData[]): void {
    const wanted = new Set(actors.map(actor => actor.id));
    for (const [id, view] of this.views) if (!wanted.has(id)) {
      this.scene.remove(view.model);
      view.model.traverse(part => { if (part instanceof THREE.Mesh) part.geometry.dispose(); });
      this.views.delete(id);
    }
    for (const actor of actors) {
      let view = this.views.get(actor.id);
      if (!view) { view = this.create(actor); this.views.set(actor.id, view); }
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

  private pose(view: SnakeView): void {
    view.segments.forEach((segment, index) => {
      segment.position.x = Math.sin(index * 0.8 - view.phase) * (0.035 + index * 0.005);
      segment.rotation.y = Math.cos(index * 0.8 - view.phase) * 0.35;
    });
    const lunge = Math.sin(view.attack / 0.35 * Math.PI);
    view.head.position.set(Math.sin(-view.phase) * 0.035, 0.12 + lunge * 0.08, -0.34 - lunge * 0.08);
    view.head.rotation.y = Math.cos(-view.phase) * 0.15;
    view.model.rotation.z = Math.sin(view.hit / 0.3 * Math.PI) * 0.15;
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
      view.phase += Math.hypot(view.model.position.x - oldX, view.model.position.z - oldZ) * 12;
      view.hit = Math.max(0, view.hit - dt);
      view.attack = Math.max(0, view.attack - dt);
      this.pose(view);
    }
  }

  dispose(): void {
    this.snapshot([]);
    this.eyes.dispose();
    this.pupils.dispose();
    this.tongue.dispose();
  }
}
