import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { pickSign, wrapText } from '../dist/signs.js';

// A 2x1 sign on a wall at z=0 facing +z, covering cells x 3..4 at y=5.
const sign = { id: 1, x: 3, y: 5, z: 1, face: 0, width: 2, height: 1, text: 'Inn' };

test('a view ray picks the sign it crosses and ignores signs behind it or out of reach', () => {
  // Looking along -z (heading 0) from in front of the sign at its centre height.
  const eye = { x: 4, y: 5.5 - 1.6, z: 4 };
  const hit = pickSign(eye, 0, 0, 5, [sign]);
  assert.equal(hit.sign.id, 1);
  assert.ok(Math.abs(hit.distance - (4 - (1 + 0.02))) < 1e-6);
  assert.equal(pickSign({ ...eye, x: 6 }, 0, 0, 5, [sign]), undefined);
  assert.equal(pickSign({ ...eye, z: 9 }, 0, 0, 5, [sign]), undefined);
  // From behind the wall the sign's back is not targeted.
  assert.equal(pickSign({ ...eye, z: -3 }, Math.PI, 0, 5, [sign]), undefined);
});

test('text wraps on words, honours newlines and breaks overlong words', () => {
  const width = line => line.length;
  assert.deepEqual(wrapText('the quick brown fox', width, 9), ['the quick', 'brown fox']);
  assert.deepEqual(wrapText('a\nb', width, 9), ['a', 'b']);
  assert.deepEqual(wrapText('abcdefghij', width, 4), ['abcd', 'efgh', 'ij']);
});
