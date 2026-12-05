import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { FootstepCadence, footstepSurface, GameAudio } from '../dist/audio.js';

test('footstep sounds use the block under the player or a snow layer at foot level', () => {
  const blocks = new Map([['0,4,0', 28], ['1,4,0', 6], ['2,5,0', 30], ['2,4,0', 2], ['4,4,0', 1], ['4,5,0', 5]]);
  const at = (x, y, z) => blocks.get(`${x},${y},${z}`);
  assert.equal(footstepSurface({ x: 0.5, y: 5, z: 0.5 }, at), 'sand');
  assert.equal(footstepSurface({ x: 1.5, y: 5, z: 0.5 }, at), 'wood');
  assert.equal(footstepSurface({ x: 2.5, y: 5, z: 0.5 }, at), 'snow');
  assert.equal(footstepSurface({ x: 3.5, y: 5, z: 0.5 }, at), undefined);
  assert.equal(footstepSurface({ x: 4.5, y: 5, z: 0.5 }, at), 'water');
});

test('footsteps follow grounded distance and restart after stopping or leaving the ground', () => {
  const cadence = new FootstepCadence();
  assert.equal(cadence.update(0.55, true), false);
  assert.equal(cadence.update(0.02, true), true);
  assert.equal(cadence.update(1.5, true), false);
  assert.equal(cadence.update(0.1, true), true);
  assert.equal(cadence.update(5, false), false);
  assert.equal(cadence.update(0.57, true), true);
});

test('combat audio waits for resume without blocking input and discards stopped effects', async () => {
  const audio = new GameAudio();
  let resumed;
  let resumes = 0;
  const context = {
    state: 'suspended',
    resume() {
      resumes++;
      return new Promise(resolve => { resumed = () => { this.state = 'running'; resolve(); }; });
    },
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
  };
  audio.context = context;
  audio.master = {};
  audio.musicEnabled = false;
  const played = [];
  audio.playCombat = hit => played.push(hit);
  audio.playHurt = () => played.push('hurt');
  audio.start();
  audio.start();
  audio.combat(true);
  audio.combat(false);
  audio.hurt();
  assert.equal(resumes, 1);
  assert.deepEqual(played, []);
  resumed();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(played, [true, false, 'hurt']);
  audio.combat(true);
  assert.deepEqual(played, [true, false, 'hurt', true]);
  audio.stop();
  audio.start();
  for (let i = 0; i < 20; i++) audio.combat(true);
  assert.equal(audio.pendingCombat.length, 8);
  audio.stop();
  resumed();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(played.length, 4);
  audio.combat(true);
  assert.equal(played.length, 4);
});
