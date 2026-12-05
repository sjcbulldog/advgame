import * as THREE from 'three';
import type { WorldPosition } from './bridge.js';

interface Impact {
  model: THREE.Object3D;
  group: THREE.Group;
  flash: THREE.MeshBasicMaterial;
  overlays: THREE.Mesh[];
  sparks: THREE.MeshBasicMaterial;
  particles: { mesh: THREE.Mesh; velocity: THREE.Vector3 }[];
  label: THREE.Sprite;
  elapsed: number;
}

export function damageDirection(player: WorldPosition, heading: number, attacker: WorldPosition): { angle: number; label: string } {
  const bearing = Math.atan2(attacker.x - player.x, player.z - attacker.z) + heading;
  const angle = Math.atan2(Math.sin(bearing), Math.cos(bearing));
  const label = Math.abs(angle) < Math.PI / 4 ? 'FRONT' : Math.abs(angle) > Math.PI * 3 / 4 ? 'BEHIND' :
    angle < 0 ? 'LEFT' : 'RIGHT';
  return { angle, label };
}

export class CombatEffects {
  private readonly impacts: Impact[] = [];
  private readonly geometry = new THREE.IcosahedronGeometry(0.025);

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion: () => boolean = () => false) {}

  hit(model: THREE.Object3D, damage: number, critical: boolean, camera: THREE.Camera): void {
    if (damage <= 0) return;
    if (this.impacts.length >= 16) this.remove(this.impacts[0]);
    // Overlay meshes borrow geometry, never change the shared creature materials.
    for (const impact of this.impacts) if (impact.model === model) this.clearFlash(impact);
    model.updateWorldMatrix(true, true);
    const bounds = new THREE.Box3().setFromObject(model);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const towardCamera = camera.position.clone().sub(center).normalize();
    const contact = center.clone().addScaledVector(towardCamera, Math.min(0.4, size.length() * 0.3));
    const color = critical ? 0xffd166 : 0x9ffff1;
    const flash = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const meshes: THREE.Mesh[] = [];
    model.traverse(part => { if (part instanceof THREE.Mesh) meshes.push(part); });
    const overlays = meshes.map(mesh => {
      const overlay = new THREE.Mesh(mesh.geometry, flash);
      overlay.name = 'combat-hit-flash';
      mesh.add(overlay);
      return overlay;
    });
    const group = new THREE.Group();
    group.name = 'combat-impact';
    const sparks = new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false });
    const particles: Impact['particles'] = [];
    if (!this.reducedMotion()) for (let i = 0; i < (critical ? 12 : 8); i++) {
      const angle = i * Math.PI * 2 / (critical ? 12 : 8);
      const mesh = new THREE.Mesh(this.geometry, sparks);
      mesh.position.copy(contact);
      group.add(mesh);
      particles.push({ mesh, velocity: new THREE.Vector3(Math.cos(angle) * 0.9, Math.sin(angle) * 0.7 + 0.5,
        Math.sin(angle * 2) * 0.6).addScaledVector(towardCamera, 0.3) });
    }
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    if (context) {
      context.font = 'bold 42px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.lineWidth = 7;
      context.strokeStyle = '#10182b';
      context.fillStyle = critical ? '#ffd166' : '#bafff4';
      const text = `${critical ? 'CRIT ' : ''}-${damage}`;
      context.strokeText(text, 128, 32, 240);
      context.fillText(text, 128, 32, 240);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
    label.name = 'combat-damage-number';
    label.userData.damage = damage;
    label.userData.critical = critical;
    label.position.copy(center).addScaledVector(new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion),
      Math.min(0.65, size.x / 2 + 0.25));
    label.position.y += Math.min(0.15, size.y * 0.15);
    label.scale.set(critical ? 1.15 : 0.9, critical ? 0.2875 : 0.225, 1);
    group.add(label);
    this.scene.add(group);
    this.impacts.push({ model, group, flash, overlays, sparks, particles, label, elapsed: 0 });
  }

  update(dt: number): void {
    for (const impact of [...this.impacts]) {
      impact.elapsed += dt;
      if (impact.elapsed >= 0.85) { this.remove(impact); continue; }
      if (impact.elapsed >= 0.22) this.clearFlash(impact);
      else impact.flash.opacity = this.reducedMotion() ? 0.5 : 0.7 * (1 - impact.elapsed / 0.22);
      impact.sparks.opacity = Math.max(0, 1 - impact.elapsed / 0.35);
      impact.label.material.opacity = Math.min(1, (0.85 - impact.elapsed) / 0.25);
      if (!this.reducedMotion()) {
        impact.label.position.y += dt * 0.65;
        for (const { mesh, velocity } of impact.particles) {
          mesh.position.addScaledVector(velocity, dt);
          velocity.y -= dt * 2;
        }
      } else for (const { mesh } of impact.particles) mesh.visible = false;
    }
  }

  private clearFlash(impact: Impact): void {
    for (const overlay of impact.overlays) overlay.removeFromParent();
    impact.overlays.length = 0;
  }

  private remove(impact: Impact): void {
    this.clearFlash(impact);
    this.scene.remove(impact.group);
    impact.flash.dispose();
    impact.sparks.dispose();
    impact.label.material.map?.dispose();
    impact.label.material.dispose();
    this.impacts.splice(this.impacts.indexOf(impact), 1);
  }

  clear(): void { for (const impact of [...this.impacts]) this.remove(impact); }
  dispose(): void { this.clear(); this.geometry.dispose(); }
}
