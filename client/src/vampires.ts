import * as THREE from 'three';
import { createPlayerView, PLAYER_HEIGHT, PLAYER_RADIUS, SMALL_HUMAN_HEIGHT, type PlayerView, type PlayerMaterials } from './player.js';
import type { ActorData } from './bridge.js';

interface View {
  model: PlayerView;
  from: THREE.Vector3;
  fromHeading: number;
  target: ActorData;
  elapsed: number;
  hit: number;
}

export class VampireViews {
  private readonly views = new Map<number, View>();

  constructor(private readonly scene: THREE.Scene, private readonly materials: PlayerMaterials,
    private readonly options: { name?: string; vampire?: boolean; smoothing?: number; smallHuman?: boolean } = {}) {}

  get size(): number { return this.views.size; }

  positions(): { id: number; x: number; y: number; z: number; height: number; radius: number }[] {
    const height = this.options.smallHuman ? SMALL_HUMAN_HEIGHT : PLAYER_HEIGHT;
    return [...this.views].map(([id, view]) => ({ id, x: view.model.position.x, y: view.model.position.y, z: view.model.position.z,
      height, radius: PLAYER_RADIUS * height / PLAYER_HEIGHT }));
  }

  snapshot(actors: ActorData[]): void {
    const wanted = new Set(actors.map(actor => actor.id));
    for (const [id, view] of this.views) {
      if (!wanted.has(id)) {
        this.scene.remove(view.model);
        view.model.dispose();
        this.views.delete(id);
      }
    }
    for (const actor of actors) {
      let view = this.views.get(actor.id);
      if (!view) {
        const model = createPlayerView(this.options.smallHuman ? 'small-human' : 'human');
        model.name = `${this.options.name ?? 'vampire'}-${actor.id}`;
        model.applyMaterials(this.materials);
        // The vampire face is centered in its head panel, unlike the player's.
        if (this.options.vampire ?? true) model.getObjectByName('head')!.rotation.y = Math.PI / 2;
        model.position.set(actor.x, actor.y, actor.z);
        model.rotation.y = actor.heading;
        this.scene.add(model);
        view = { model, from: model.position.clone(), fromHeading: actor.heading, target: actor, elapsed: 0, hit: 0 };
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
    this.views.get(id)?.model.attack();
  }

  update(dt: number): void {
    for (const view of this.views.values()) {
      view.elapsed += dt;
      const alpha = Math.min(view.elapsed / (this.options.smoothing ?? 0.5), 1);
      const oldX = view.model.position.x;
      const oldZ = view.model.position.z;
      view.model.position.set(
        THREE.MathUtils.lerp(view.from.x, view.target.x, alpha),
        THREE.MathUtils.lerp(view.from.y, view.target.y, alpha),
        THREE.MathUtils.lerp(view.from.z, view.target.z, alpha)
      );
      const turn = Math.atan2(Math.sin(view.target.heading - view.fromHeading), Math.cos(view.target.heading - view.fromHeading));
      view.model.rotation.y = view.fromHeading + turn * alpha;
      view.hit = Math.max(0, view.hit - dt);
      view.model.rotation.z = Math.sin(view.hit / 0.3 * Math.PI) * 0.2;
      view.model.updateWalking(Math.hypot(view.model.position.x - oldX, view.model.position.z - oldZ), dt, true);
    }
  }

  dispose(): void { this.snapshot([]); }
}
