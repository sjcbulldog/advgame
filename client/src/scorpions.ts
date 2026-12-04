import * as THREE from 'three';
import type { ActorData } from './bridge.js';

export const SCORPION_HEIGHT = 0.75;
export const SCORPION_RADIUS = 0.75;
export interface ScorpionMaterials {
  shell: THREE.MeshStandardMaterial;
  legs: THREE.MeshStandardMaterial;
  claws: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial;
}

interface ScorpionView {
  model: THREE.Group;
  legs: THREE.Group[];
  claws: THREE.Group[];
  tail: THREE.Group;
  from: THREE.Vector3;
  fromHeading: number;
  target: ActorData;
  elapsed: number;
  phase: number;
  hit: number;
  attack: number;
}

export class ScorpionViews {
  private readonly views = new Map<number, ScorpionView>();
  private readonly eyes = new THREE.MeshStandardMaterial({ color: 0x171009 });

  constructor(private readonly scene: THREE.Scene, private readonly materials: ScorpionMaterials) {}
  get size(): number { return this.views.size; }

  positions(): { id: number; x: number; y: number; z: number; height: number; radius: number }[] {
    return [...this.views].map(([id, view]) => ({ id, x: view.model.position.x, y: view.model.position.y,
      z: view.model.position.z, height: SCORPION_HEIGHT, radius: SCORPION_RADIUS }));
  }

  private create(actor: ActorData): ScorpionView {
    const model = new THREE.Group();
    model.name = `scorpion-${actor.id}`;
    model.position.set(actor.x, actor.y, actor.z);
    model.rotation.y = actor.heading;
    const box = (parent: THREE.Group, name: string, size: [number, number, number],
      at: [number, number, number], material: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
      mesh.name = name;
      mesh.position.set(...at);
      parent.add(mesh);
      return mesh;
    };
    const link = (parent: THREE.Group, name: string, from: number[], to: number[], radius: number, material: THREE.Material) => {
      const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to), direction = b.clone().sub(a);
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, direction.length(), 6), material);
      mesh.name = name;
      mesh.position.copy(a).add(b).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
      parent.add(mesh);
    };
    const { materials } = this;
    box(model, 'head', [0.23, 0.13, 0.18], [0, 0.17, -0.15], materials.shell);
    for (let i = 0; i < 4; i++) {
      box(model, `shell-${i}`, [0.26 - i * 0.025, 0.12, 0.085], [0, 0.16, -0.015 + i * 0.075], materials.shell);
    }
    const legs: THREE.Group[] = [], claws: THREE.Group[] = [];
    for (const side of [-1, 1]) {
      box(model, 'eye', [0.025, 0.025, 0.025], [side * 0.055, 0.242, -0.19], this.eyes);
      for (let i = 0; i < 4; i++) {
        const leg = new THREE.Group();
        leg.name = `leg-${legs.length}`;
        leg.position.set(side * 0.1, 0.13, -0.12 + i * 0.1);
        const spread = (i - 1.5) * 0.06;
        link(leg, 'upper-leg', [0, 0, 0], [side * 0.2, 0.01, spread], 0.025, materials.legs);
        link(leg, 'lower-leg', [side * 0.2, 0.01, spread], [side * 0.32, -0.105, spread * 1.5], 0.018, materials.legs);
        model.add(leg);
        legs.push(leg);
      }
      const claw = new THREE.Group();
      claw.name = `claw-${claws.length}`;
      claw.position.set(side * 0.13, 0.15, -0.2);
      link(claw, 'arm', [0, 0, 0], [side * 0.15, 0, -0.14], 0.04, materials.claws);
      box(claw, 'palm', [0.12, 0.09, 0.14], [side * 0.17, 0, -0.2], materials.claws);
      for (const finger of [-1, 1]) {
        const tip = box(claw, 'pincer', [0.035, 0.06, 0.14],
          [side * 0.17 + finger * 0.04, 0, -0.32], materials.claws);
        tip.rotation.y = -finger * 0.2;
      }
      model.add(claw);
      claws.push(claw);
    }
    const tail = new THREE.Group();
    tail.name = 'tail';
    tail.position.set(0, 0.16, 0.2);
    const points = [[0, 0, 0], [0, 0.09, 0.12], [0, 0.24, 0.2], [0, 0.39, 0.19], [0, 0.47, 0.09], [0, 0.43, -0.03]];
    for (let i = 1; i < points.length; i++) {
      link(tail, `tail-${i}`, points[i - 1], points[i], 0.052 - i * 0.005, materials.tail);
    }
    const stinger = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.14, 6), materials.claws);
    stinger.name = 'stinger';
    stinger.position.set(0, 0.37, -0.065);
    stinger.rotation.x = -Math.PI * 0.8;
    tail.add(stinger);
    model.add(tail);
    this.scene.add(model);
    return { model, legs, claws, tail, from: model.position.clone(), fromHeading: actor.heading,
      target: actor, elapsed: 0, phase: actor.id, hit: 0, attack: 0 };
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
    if (view) view.attack = 0.4;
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
      view.phase += Math.hypot(view.model.position.x - oldX, view.model.position.z - oldZ) * 14;
      view.legs.forEach((leg, index) => {
        const step = Math.sin(view.phase + (index % 2) * Math.PI + Math.floor(index / 4) * Math.PI);
        leg.rotation.y = step * 0.25;
        leg.position.y = 0.13 + Math.max(0, step) * 0.025;
      });
      view.hit = Math.max(0, view.hit - dt);
      view.attack = Math.max(0, view.attack - dt);
      const strike = Math.sin(view.attack / 0.4 * Math.PI);
      view.tail.rotation.x = -strike * 0.65;
      view.claws.forEach((claw, index) => { claw.rotation.y = (index ? -1 : 1) * strike * 0.25; });
      view.model.rotation.z = Math.sin(view.hit / 0.3 * Math.PI) * 0.08;
    }
  }

  dispose(): void {
    this.snapshot([]);
    this.eyes.dispose();
  }
}
