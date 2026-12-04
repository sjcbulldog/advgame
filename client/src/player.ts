import * as THREE from 'three';

export const PLAYER_HEIGHT = 1.8;
export const PLAYER_RADIUS = 0.35;
export const SMALL_HUMAN_HEIGHT = 1;

const up = new THREE.Vector3(0, 1, 0);

function poseTube(mesh: THREE.Mesh, start: THREE.Vector3, end: THREE.Vector3): void {
  const direction = end.clone().sub(start);
  mesh.scale.y = direction.length();
  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(up, direction.normalize());
}

interface Limbs {
  side: number;
  upperArm: THREE.Mesh;
  forearm: THREE.Mesh;
  thigh: THREE.Mesh;
  shin: THREE.Mesh;
  foot: THREE.Mesh;
}

export interface PlayerMaterials {
  head: THREE.Material;
  arms: THREE.Material;
  body: THREE.Material;
  legs: THREE.Material;
}

export class PlayerView extends THREE.Group {
  private readonly limbs: Limbs[] = [];
  private phase = 0;
  private walkingBlend = 0;
  private attackTime = 0;
  private readonly originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();

  constructor() {
    super();
    this.name = 'player';
    const skin = new THREE.MeshStandardMaterial({ color: 0xf0c6a0, roughness: 0.8 });
    const shirt = new THREE.MeshStandardMaterial({ color: 0x4488ee, roughness: 0.8 });
    const trousers = new THREE.MeshStandardMaterial({ color: 0x263855, roughness: 0.9 });
    const shoes = new THREE.MeshStandardMaterial({ color: 0x202530, roughness: 0.9 });

    const tube = (name: string, from: number[], to: number[], radius: number, material: THREE.Material): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 1, 12), material);
      mesh.name = name;
      poseTube(mesh, new THREE.Vector3().fromArray(from), new THREE.Vector3().fromArray(to));
      this.add(mesh);
      return mesh;
    };

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 12), skin);
    head.name = 'head';
    head.position.y = PLAYER_HEIGHT - 0.2;
    // The face is centered at pixel 14 of the 32-pixel head panel; forward is -Z.
    head.rotation.y = 2 * Math.PI * (0.75 - 14 / 32);
    this.add(head);
    tube('neck', [0, 1.3, 0], [0, 1.47, 0], 0.06, skin);
    tube('body', [0, 0.78, 0], [0, 1.3, 0], 0.09, shirt);
    tube('shoulders', [-0.24, 1.3, 0], [0.24, 1.3, 0], 0.055, shirt);
    tube('hips', [-0.13, 0.78, 0], [0.13, 0.78, 0], 0.065, trousers);
    for (const side of [-1, 1]) {
      const name = side === -1 ? 'left' : 'right';
      this.limbs.push({
        side,
        upperArm: tube(`${name}-upper-arm`, [0, 0, 0], [0, 1, 0], 0.045, shirt),
        forearm: tube(`${name}-forearm`, [0, 0, 0], [0, 1, 0], 0.045, skin),
        thigh: tube(`${name}-thigh`, [0, 0, 0], [0, 1, 0], 0.055, trousers),
        shin: tube(`${name}-shin`, [0, 0, 0], [0, 1, 0], 0.055, trousers),
        foot: tube(`${name}-foot`, [0, 0, 0], [0, 1, 0], 0.05, shoes)
      });
    }
    this.resetWalking();
    for (const child of this.children) {
      if (child instanceof THREE.Mesh) this.originalMaterials.set(child, child.material);
    }
  }

  applyMaterials(materials: PlayerMaterials): void {
    for (const mesh of this.originalMaterials.keys()) {
      if (mesh.name === 'head' || mesh.name === 'neck') mesh.material = materials.head;
      else if (mesh.name.includes('arm') || mesh.name.includes('forearm')) mesh.material = materials.arms;
      else if (mesh.name === 'body' || mesh.name === 'shoulders') mesh.material = materials.body;
      else mesh.material = materials.legs;
    }
  }

  dispose(): void {
    const materials = new Set<THREE.Material>();
    for (const [mesh, original] of this.originalMaterials) {
      mesh.geometry.dispose();
      for (const material of Array.isArray(original) ? original : [original]) materials.add(material);
    }
    for (const material of materials) material.dispose();
  }

  clearMaterials(): void {
    for (const [mesh, material] of this.originalMaterials) mesh.material = material;
  }

  resetWalking(): void {
    this.phase = this.walkingBlend = this.attackTime = 0;
    this.pose();
  }

  attack(): void {
    this.attackTime = 0.35;
    this.pose();
  }

  updateWalking(distance: number, dt: number, grounded: boolean): void {
    this.attackTime = Math.max(0, this.attackTime - dt);
    const walking = grounded && distance > 1e-6;
    this.walkingBlend = THREE.MathUtils.lerp(this.walkingBlend, walking ? 1 : 0, 1 - Math.exp(-12 * dt));
    if (walking) {
      this.phase = (this.phase + Math.min(distance, dt * 4) * Math.PI * 2 / 1.8) % (Math.PI * 2);
    } else if (this.walkingBlend < 1e-4) {
      this.phase = this.walkingBlend = 0;
    }
    this.pose();
  }

  private pose(): void {
    for (const limb of this.limbs) {
      const phase = this.phase + (limb.side === 1 ? Math.PI : 0);
      const swing = Math.cos(phase) * this.walkingBlend;
      const shoulder = new THREE.Vector3(limb.side * 0.24, 1.3, 0);
      const attack = limb.side === 1 ? Math.sin(this.attackTime / 0.35 * Math.PI) : 0;
      const armRotation = new THREE.Euler(-swing * 0.6 - attack * 1.4, 0, 0);
      const elbow = new THREE.Vector3(limb.side * 0.06, -0.25, 0).applyEuler(armRotation).add(shoulder);
      const hand = new THREE.Vector3(limb.side * 0.04, -0.47, 0).applyEuler(armRotation).add(shoulder);
      poseTube(limb.upperArm, shoulder, elbow);
      poseTube(limb.forearm, elbow, hand);

      const hip = new THREE.Vector3(limb.side * 0.13, 0.78, 0);
      const lift = Math.max(0, Math.sin(phase)) * 0.14 * this.walkingBlend;
      const ankle = new THREE.Vector3(limb.side * 0.13, 0.05 + lift, -swing * 0.18);
      const direction = ankle.clone().sub(hip);
      // Two equal-length leg bones bend the knee forward while keeping the foot level.
      const bend = Math.sqrt(Math.max(0, 0.4 ** 2 - direction.lengthSq() / 4));
      const knee = hip.clone().add(ankle).multiplyScalar(0.5)
        .add(new THREE.Vector3(0, -direction.z, direction.y).normalize().multiplyScalar(bend));
      poseTube(limb.thigh, hip, knee);
      poseTube(limb.shin, knee, ankle);
      poseTube(limb.foot, ankle.clone().add(new THREE.Vector3(0, 0, -0.15)),
        ankle.clone().add(new THREE.Vector3(0, 0, 0.08)));
    }
  }
}

export function createPlayerView(type: 'human' | 'small-human' = 'human'): PlayerView {
  const view = new PlayerView();
  if (type === 'small-human') view.scale.setScalar(SMALL_HUMAN_HEIGHT / PLAYER_HEIGHT);
  return view;
}
