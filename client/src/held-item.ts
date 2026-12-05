import * as THREE from 'three';
import { BLOCK_DEF, type ObjectViews } from './objects.js';

const SWING_SECONDS = 0.35;

export class HeldItemView {
  private readonly root = new THREE.Group();
  private readonly grip = new THREE.Group();
  private readonly arm: THREE.Mesh;
  private readonly hand: THREE.Mesh;
  private item?: THREE.Mesh;
  private def?: number;
  private torch = false;
  private swingTime = SWING_SECONDS;

  constructor(private readonly scene: THREE.Scene, private readonly objects: ObjectViews, armMaterial: THREE.Material,
    private readonly reducedMotion: () => boolean = () => false) {
    this.root.name = 'held-item-root';
    this.grip.position.set(0.25, -0.27, -0.62);
    this.root.add(this.grip);
    const start = new THREE.Vector3(0.32, -0.38, 0.48);
    const end = new THREE.Vector3();
    const direction = end.clone().sub(start);
    this.arm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, direction.length(), 12), armMaterial);
    this.arm.position.copy(start).add(end).multiplyScalar(0.5);
    this.arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
    this.hand = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), armMaterial);
    this.grip.add(this.arm, this.hand);
    this.root.visible = false;
    this.scene.add(this.root);
  }

  setItem(def?: number, torch = false): void {
    if (def === this.def && torch === this.torch && this.item) return;
    if (this.item) this.grip.remove(this.item);
    this.def = def;
    this.torch = torch;
    this.item = def === undefined ? undefined : this.objects.createMesh(def);
    this.root.visible = this.item !== undefined;
    this.swingTime = SWING_SECONDS;
    this.grip.rotation.set(0, 0, 0);
    if (!this.item) return;
    this.item.name = 'held-item';
    if (def! & BLOCK_DEF) {
      this.item.position.set(0, 0.1, -0.1);
    } else {
      this.item.position.set(0, 0.24, -0.17);
      this.item.rotation.set(torch ? -0.1 : -0.65, 0, torch ? -0.12 : Math.PI / 4);
    }
    this.grip.add(this.item);
  }

  swing(): void {
    if (!this.item && this.def !== undefined) return;
    this.swingTime = 0;
    this.root.visible = true;
  }

  update(camera: THREE.Camera, dt: number): void {
    this.root.position.copy(camera.position);
    this.root.quaternion.copy(camera.quaternion);
    this.swingTime = Math.min(SWING_SECONDS, this.swingTime + dt);
    this.root.visible = this.item !== undefined || this.swingTime < SWING_SECONDS;
    const swing = this.reducedMotion() ? 0 : Math.sin(Math.PI * this.swingTime / SWING_SECONDS);
    this.grip.position.set(0.25 - swing * 0.18, -0.27 + swing * 0.09, -0.62 - swing * 0.22);
    this.grip.rotation.set(-0.9 * swing, 0.35 * swing, -0.85 * swing);
  }

  get visible(): boolean { return this.root.visible; }

  dispose(): void {
    this.scene.remove(this.root);
    this.arm.geometry.dispose();
    this.hand.geometry.dispose();
  }
}
