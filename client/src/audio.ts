import type { WorldPosition } from './bridge.js';

export type FootstepSurface = 'grass' | 'dirt' | 'stone' | 'wood' | 'sand' | 'snow' | 'leaves' | 'glass' | 'water';
type BlockAt = (x: number, y: number, z: number) => number | undefined;

const SURFACES = new Map<number, FootstepSurface>([
  [0, 'grass'], [1, 'dirt'], [2, 'stone'], [3, 'wood'], [4, 'leaves'], [6, 'wood'], [7, 'glass'],
  [8, 'wood'], [9, 'leaves'], [10, 'leaves'], [11, 'stone'], [28, 'sand'], [29, 'wood'], [30, 'snow']
]);
for (let id = 12; id <= 27; id++) SURFACES.set(id, 'wood');

const STEP_DISTANCE = 1.6;

export function footstepSurface(position: WorldPosition, blockAt: BlockAt): FootstepSurface | undefined {
  const x = Math.floor(position.x), y = Math.round(position.y), z = Math.floor(position.z);
  if (blockAt(x, y, z) === 5) return 'water';
  if (blockAt(x, y, z) === 30) return 'snow';
  const type = blockAt(x, y - 1, z);
  return type === undefined ? undefined : SURFACES.get(type) ?? 'stone';
}

export class FootstepCadence {
  private distance = STEP_DISTANCE * 0.65;

  update(distance: number, grounded: boolean): boolean {
    if (!grounded || distance <= 1e-4) {
      this.distance = STEP_DISTANCE * 0.65;
      return false;
    }
    this.distance += distance;
    if (this.distance < STEP_DISTANCE) return false;
    this.distance %= STEP_DISTANCE;
    return true;
  }
}

const PROFILES: Record<FootstepSurface, { frequency: number; q: number; gain: number; duration: number; tone?: number }> = {
  grass: { frequency: 1700, q: 0.7, gain: 0.18, duration: 0.11 },
  dirt: { frequency: 650, q: 0.8, gain: 0.22, duration: 0.09 },
  stone: { frequency: 2500, q: 1.4, gain: 0.2, duration: 0.055, tone: 155 },
  wood: { frequency: 900, q: 2.2, gain: 0.16, duration: 0.07, tone: 115 },
  sand: { frequency: 3600, q: 0.5, gain: 0.16, duration: 0.15 },
  snow: { frequency: 1250, q: 0.55, gain: 0.2, duration: 0.16 },
  leaves: { frequency: 2900, q: 0.6, gain: 0.14, duration: 0.13 },
  glass: { frequency: 4200, q: 3, gain: 0.1, duration: 0.045, tone: 880 },
  water: { frequency: 520, q: 0.9, gain: 0.28, duration: 0.42 }
};

const NOTES = [57, 60, 64, 67, 69, 72, 74, 76];
const CHORDS = [[45, 52, 57, 60], [41, 48, 53, 57], [43, 50, 55, 59], [40, 47, 52, 55]];
const BEAT = 0.75;

export class GameAudio {
  private context?: AudioContext;
  private master?: GainNode;
  private musicGain?: GainNode;
  private effectGain?: GainNode;
  private noise?: AudioBuffer;
  private timer?: ReturnType<typeof setInterval>;
  private nextBeat = 0;
  private beat = 0;
  private musicEnabled = true;
  private active = false;
  private resuming?: Promise<void>;
  private readonly pendingCombat: (boolean | 'hurt')[] = [];

  start(): void {
    const context = this.context ?? new AudioContext();
    this.context = context;
    if (!this.master) {
      this.master = context.createGain();
      this.master.gain.value = 0.75;
      this.master.connect(context.destination);
      this.musicGain = context.createGain();
      this.musicGain.gain.value = 0.18;
      this.musicGain.connect(this.master);
      this.effectGain = context.createGain();
      this.effectGain.connect(this.master);
      this.noise = context.createBuffer(1, context.sampleRate / 2, context.sampleRate);
      const samples = this.noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    this.active = true;
    if (context.state !== 'running' && !this.resuming) {
      this.resuming = context.resume();
      void this.resuming.then(() => {
        if (this.active) for (const effect of this.pendingCombat.splice(0)) this.playEffect(effect);
      }).catch(() => { this.pendingCombat.length = 0; }).finally(() => { this.resuming = undefined; });
    }
    if (this.musicEnabled) this.startMusic();
  }

  stop(): void {
    this.active = false;
    this.pendingCombat.length = 0;
    this.stopMusic();
    void this.context?.suspend();
  }

  toggleMusic(): boolean {
    this.musicEnabled = !this.musicEnabled;
    if (this.musicEnabled) this.startMusic(); else this.stopMusic();
    return this.musicEnabled;
  }

  combat(hit: boolean): void {
    this.effect(hit);
  }

  hurt(): void { this.effect('hurt'); }

  private effect(effect: boolean | 'hurt'): void {
    if (!this.active || !this.context) return;
    if (this.context.state === 'running') this.playEffect(effect);
    else if (this.resuming && this.pendingCombat.length < 8) this.pendingCombat.push(effect);
  }

  private playEffect(effect: boolean | 'hurt'): void {
    if (effect === 'hurt') this.playHurt();
    else this.playCombat(effect);
  }

  private playHurt(): void {
    const context = this.context, output = this.effectGain;
    if (!context || !output || context.state !== 'running') return;
    const now = context.currentTime;
    for (const delay of [0, 0.12]) {
      const tone = context.createOscillator(), gain = context.createGain();
      tone.type = 'sine';
      tone.frequency.setValueAtTime(90, now + delay);
      tone.frequency.exponentialRampToValueAtTime(35, now + delay + 0.16);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(delay ? 0.2 : 0.4, now + delay + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.2);
      tone.connect(gain).connect(output);
      tone.start(now + delay);
      tone.stop(now + delay + 0.22);
    }
  }

  private playCombat(hit: boolean): void {
    const context = this.context, output = this.effectGain;
    if (!context || !output || context.state !== 'running') return;
    const now = context.currentTime, duration = hit ? 0.18 : 0.09;
    const oscillator = context.createOscillator(), gain = context.createGain();
    oscillator.type = hit ? 'triangle' : 'sine';
    oscillator.frequency.setValueAtTime(hit ? 180 : 500, now);
    oscillator.frequency.exponentialRampToValueAtTime(hit ? 65 : 220, now + duration);
    gain.gain.setValueAtTime(hit ? 0.3 : 0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    oscillator.connect(gain).connect(output);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.02);
    if (hit && this.noise) {
      const source = context.createBufferSource(), filter = context.createBiquadFilter(), impact = context.createGain();
      source.buffer = this.noise;
      filter.type = 'bandpass';
      filter.frequency.value = 1800;
      filter.Q.value = 0.8;
      impact.gain.setValueAtTime(0.0001, now);
      impact.gain.exponentialRampToValueAtTime(0.45, now + 0.004);
      impact.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
      source.connect(filter).connect(impact).connect(output);
      source.start(now, 0, 0.14);
    }
  }

  footstep(surface: FootstepSurface): void {
    const context = this.context, output = this.effectGain, noise = this.noise;
    if (!context || !output || !noise || context.state !== 'running') return;
    if (surface === 'water') { this.slosh(context, output, noise); return; }
    const profile = PROFILES[surface];
    const now = context.currentTime;
    const source = context.createBufferSource();
    source.buffer = noise;
    source.playbackRate.value = 0.85 + Math.random() * 0.3;
    const filter = context.createBiquadFilter();
    filter.type = surface === 'dirt' ? 'lowpass' : 'bandpass';
    filter.frequency.value = profile.frequency * (0.9 + Math.random() * 0.2);
    filter.Q.value = profile.q;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(profile.gain, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + profile.duration);
    source.connect(filter).connect(gain).connect(output);
    source.start(now, Math.random() * 0.2, profile.duration + 0.02);
    if (profile.tone) {
      const oscillator = context.createOscillator();
      const toneGain = context.createGain();
      oscillator.type = surface === 'glass' ? 'sine' : 'triangle';
      oscillator.frequency.setValueAtTime(profile.tone, now);
      oscillator.frequency.exponentialRampToValueAtTime(profile.tone * 0.65, now + profile.duration);
      toneGain.gain.setValueAtTime(profile.gain * 0.35, now);
      toneGain.gain.exponentialRampToValueAtTime(0.0001, now + profile.duration);
      oscillator.connect(toneGain).connect(output);
      oscillator.start(now);
      oscillator.stop(now + profile.duration + 0.02);
    }
  }

  // A low swell of filtered noise whose cutoff rises then falls, followed by a few small bubbles.
  private slosh(context: AudioContext, output: GainNode, noise: AudioBuffer): void {
    const profile = PROFILES.water;
    const now = context.currentTime;
    const source = context.createBufferSource();
    source.buffer = noise;
    source.playbackRate.value = 0.55 + Math.random() * 0.15;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 4;
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.exponentialRampToValueAtTime(profile.frequency * (0.9 + Math.random() * 0.3), now + 0.12);
    filter.frequency.exponentialRampToValueAtTime(180, now + profile.duration);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(profile.gain, now + 0.07);
    gain.gain.exponentialRampToValueAtTime(profile.gain * 0.45, now + 0.18);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + profile.duration);
    source.connect(filter).connect(gain).connect(output);
    source.start(now, Math.random() * 0.05, profile.duration + 0.03);
    const bubbles = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < bubbles; i++) {
      const start = now + 0.08 + Math.random() * 0.25;
      const base = 260 + Math.random() * 360;
      const oscillator = context.createOscillator();
      const bubbleGain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(base, start);
      oscillator.frequency.exponentialRampToValueAtTime(base * 2.1, start + 0.05);
      bubbleGain.gain.setValueAtTime(0.0001, start);
      bubbleGain.gain.exponentialRampToValueAtTime(0.035, start + 0.006);
      bubbleGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.06);
      oscillator.connect(bubbleGain).connect(output);
      oscillator.start(start);
      oscillator.stop(start + 0.07);
    }
  }

  private startMusic(): void {
    const context = this.context;
    if (!context || this.timer) return;
    this.nextBeat = Math.max(this.nextBeat, context.currentTime + 0.05);
    this.timer = setInterval(() => this.scheduleMusic(), 100);
    this.scheduleMusic();
  }

  private stopMusic(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private scheduleMusic(): void {
    const context = this.context;
    if (!context || !this.musicGain) return;
    while (this.nextBeat < context.currentTime + 0.5) {
      const bar = Math.floor(this.beat / 8) % CHORDS.length;
      if (this.beat % 8 === 0) {
        for (const note of CHORDS[bar]) this.note(note, this.nextBeat, BEAT * 7.5, 0.035, 'sine');
      }
      const pattern = [0, 2, 4, 3, 5, 4, 2, 1];
      if (this.beat % 2 === 0 || this.beat % 8 === 5) {
        const note = NOTES[(pattern[this.beat % 8] + bar) % NOTES.length];
        this.note(note, this.nextBeat, BEAT * 1.6, 0.055, 'triangle');
      }
      this.nextBeat += BEAT;
      this.beat = (this.beat + 1) % (CHORDS.length * 8);
    }
  }

  private note(midi: number, start: number, duration: number, volume: number, type: OscillatorType): void {
    const context = this.context!;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + Math.min(0.4, duration / 4));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain).connect(this.musicGain!);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.05);
  }
}
