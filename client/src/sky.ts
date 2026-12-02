import * as THREE from 'three';

export const DAY_SECONDS = 3600;
const SKY_DISTANCE = 150;
const STAR_COUNT = 450;

// Sky color keyframes by game hour; the day wraps from 24 back to 0.
const KEYFRAMES: [number, number][] = [
  [0, 0x050816], [4.5, 0x080d24], [5.5, 0x3a3060], [6.25, 0xe8825a], [7.5, 0x87ceeb],
  [12, 0x6fb7f0], [16.5, 0x87ceeb], [17.75, 0xf08a4b], [18.75, 0x3a2f5c], [19.75, 0x0b1230], [24, 0x050816]
];

export function skyColor(hour: number, target = new THREE.Color()): THREE.Color {
  const h = ((hour % 24) + 24) % 24;
  let i = 1;
  while (i < KEYFRAMES.length - 1 && KEYFRAMES[i][0] < h) i++;
  const [h0, c0] = KEYFRAMES[i - 1];
  const [h1, c1] = KEYFRAMES[i];
  return target.setHex(c0).lerp(new THREE.Color(c1), (h - h0) / (h1 - h0));
}

// Sun elevation in [-1, 1]: rises at 06:00, peaks at 12:00, sets at 18:00.
export function sunElevation(hour: number): number {
  return Math.sin((hour - 6) / 12 * Math.PI);
}

export class Sky {
  readonly group = new THREE.Group();
  private readonly sun: THREE.Mesh;
  private readonly moon: THREE.Mesh;
  private readonly stars: THREE.Points;
  private readonly color = new THREE.Color();
  private readonly direction = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene, private readonly ambient: THREE.AmbientLight, private readonly light: THREE.DirectionalLight) {
    const disc = (size: number, color: number) => new THREE.Mesh(new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({ color, fog: false, side: THREE.DoubleSide }));
    this.sun = disc(24, 0xfff2a0);
    this.moon = disc(18, 0xe8ecff);
    const positions = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i++) {
      // Uniform points on a sphere.
      const z = Math.random() * 2 - 1, angle = Math.random() * Math.PI * 2, ring = Math.sqrt(1 - z * z);
      positions.set([ring * Math.cos(angle) * SKY_DISTANCE, z * SKY_DISTANCE, ring * Math.sin(angle) * SKY_DISTANCE], i * 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.stars = new THREE.Points(geometry,
      new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, fog: false, transparent: true, depthWrite: false }));
    this.group.add(this.sun, this.moon, this.stars);
    scene.add(this.group);
    scene.background = this.color;
  }

  // Positions the sky around the camera for the given time of day.
  update(seconds: number, center: THREE.Vector3): void {
    const hour = (((seconds % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS) / DAY_SECONDS * 24;
    const angle = (hour - 6) / 12 * Math.PI;
    const elevation = Math.sin(angle);
    this.group.position.copy(center);
    skyColor(hour, this.color);
    if (this.scene.fog) this.scene.fog.color.copy(this.color);

    this.direction.set(Math.cos(angle), elevation, 0.35).normalize();
    this.sun.position.copy(this.direction).multiplyScalar(SKY_DISTANCE);
    this.sun.lookAt(center);
    this.sun.visible = elevation > -0.08;
    this.moon.position.copy(this.sun.position).negate();
    this.moon.lookAt(center);
    this.moon.visible = elevation < 0.08;
    this.stars.rotation.z = angle;
    (this.stars.material as THREE.PointsMaterial).opacity = THREE.MathUtils.clamp((0.15 - elevation) / 0.3, 0, 1);

    const day = THREE.MathUtils.clamp(elevation * 3 + 0.5, 0, 1);
    this.ambient.intensity = 0.45 + 0.65 * day;
    this.light.intensity = 0.35 + 1.85 * day;
    this.light.color.setHex(day > 0.5 ? 0xffffff : 0x9fb0ff);
    // Light comes from whichever of the sun or moon is up.
    this.light.position.copy(elevation >= 0 ? this.sun.position : this.moon.position).normalize().multiplyScalar(10);
  }

  dispose(): void {
    this.scene.remove(this.group);
    for (const mesh of [this.sun, this.moon]) { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); }
    this.stars.geometry.dispose();
    (this.stars.material as THREE.Material).dispose();
  }
}
