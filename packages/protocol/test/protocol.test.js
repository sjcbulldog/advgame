import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Decoder, Opcode, frame, encodeLogin, decodeLogin, encodePosition, decodePosition,
  encodeRegion, decodeRegion, encodeTextures, decodeTextures, encodeWorldObjects, decodeWorldObjects, encodeInventory, decodeInventory, encodeEntities, decodeEntities, encodeActors, decodeActors,
  EMPTY, REGION_VOLUME, MAX_FRAME, VERSION, encodeTime, decodeTime, DAY_SECONDS } from '../dist/index.js';

test('world time round-trips within one day and rejects out-of-range values', () => {
  assert.equal(decodeTime(encodeTime(1234.5)), 1234.5);
  assert.equal(new Decoder().push(frame(Opcode.Time, 1, encodeTime(0)))[0].opcode, Opcode.Time);
  assert.throws(() => encodeTime(DAY_SECONDS));
  assert.throws(() => encodeTime(-1));
  assert.throws(() => decodeTime(Buffer.alloc(7)));
});

test('actor snapshots preserve position and reject malformed, duplicate or unbounded actors', () => {
  const actor = { id: 5, x: -1.5, y: 6.125, z: 2.5, heading: 0.5, walking: true };
  const encoded = encodeActors([actor]);
  assert.deepEqual(decodeActors(encoded), [actor]);
  assert.deepEqual(decodeActors(encodeActors([])), []);
  assert.equal(new Decoder().push(frame(Opcode.Actors, 4, encoded))[0].opcode, Opcode.Actors);
  assert.throws(() => decodeActors(encoded.subarray(0, -1)));
  assert.throws(() => decodeActors(encodeActors([actor, actor])));
  assert.throws(() => encodeActors(Array(129).fill(actor)));
  assert.throws(() => encodeActors([{ ...actor, x: Infinity }]));
  const invalid = Buffer.from(encoded);
  invalid[34] = 2;
  assert.throws(() => decodeActors(invalid));
});

test('entity catalog preserves names, types and texture bytes and rejects malformed data', () => {
  const entities = [{ name: 'player', type: 'human', png: Buffer.from([1, 2, 3]) },
    { name: 'other', type: 'human', png: Buffer.from([4]) }];
  const encoded = encodeEntities(entities);
  assert.deepEqual(decodeEntities(encoded), entities);
  assert.throws(() => decodeEntities(encoded.subarray(0, -1)));
  assert.throws(() => decodeEntities(Buffer.concat([encoded, Buffer.from([0])])));
  assert.throws(() => encodeEntities([entities[0], entities[0]]));
  assert.throws(() => encodeEntities([{ ...entities[0], type: 'bad/path' }]));
  assert.throws(() => encodeEntities([{ ...entities[0], png: Buffer.alloc(65537) }]));
});

test('texture catalog preserves binary data and rejects malformed entries', () => {
  const catalog = [{ id: 0, png: Buffer.from([0, 1, 2]) }, { id: 2, png: Buffer.from([3, 4]) }];
  const encoded = encodeTextures(catalog);
  assert.deepEqual(decodeTextures(encoded), catalog);
  assert.throws(() => decodeTextures(encoded.subarray(0, -1)));
  assert.throws(() => decodeTextures(Buffer.concat([encoded, Buffer.from([0])])));
  assert.throws(() => encodeTextures([catalog[0], catalog[0]]));
  assert.throws(() => encodeTextures([{ id: EMPTY, png: Buffer.from([1]) }]));
  assert.throws(() => encodeTextures([{ id: 1, png: Buffer.alloc(65537) }]));
});

test('framing handles arbitrary fragmentation and coalescing', () => {
  const a = frame(Opcode.Login, 1, encodeLogin('alice', 'secret'));
  const b = frame(Opcode.GetRegion, 2, encodePosition({ x: -1, y: 0, z: 2 }));
  const decoder = new Decoder();
  const results = [];
  for (const byte of Buffer.concat([a, b])) results.push(...decoder.push(Buffer.from([byte])));
  assert.deepEqual(decodeLogin(results[0].body), { login: 'alice', password: 'secret' });
  assert.deepEqual(decodePosition(results[1].body), { x: -1, y: 0, z: 2 });
  assert.equal(new Decoder().push(Buffer.concat([a, b])).length, 2);
});

test('raw and RLE regions preserve type zero, empty and maximum type', () => {
  for (const blocks of [
    new Uint16Array(REGION_VOLUME).fill(EMPTY),
    Uint16Array.from({ length: REGION_VOLUME }, (_, i) => [0, 65534, EMPTY][i % 3])
  ]) {
    const region = { x: -3, y: 1, z: 0, blocks };
    const encoded = encodeRegion(region);
    assert.deepEqual(decodeRegion(encoded), region);
    assert.ok(encoded.length <= MAX_FRAME - 6);
  }
});

test('rejects invalid versions, lengths, credentials and run counts', () => {
  const bad = frame(Opcode.GetRegion, 1, encodePosition({ x: 0, y: 0, z: 0 }));
  bad[4] = VERSION + 1;
  assert.throws(() => new Decoder().push(bad));
  const oversized = Buffer.alloc(4);
  oversized.writeUInt32BE(MAX_FRAME + 1);
  assert.throws(() => new Decoder().push(oversized));
  assert.throws(() => encodeLogin('', 'secret'));
  assert.throws(() => decodeLogin(Buffer.alloc(4)));
  assert.throws(() => encodePosition({ x: 0.5, y: 0, z: 0 }));
  const rle = encodeRegion({ x: 0, y: 0, z: 0, blocks: new Uint16Array(REGION_VOLUME) });
  rle.writeUInt16BE(0, 15);
  assert.throws(() => decodeRegion(rle));
});

test('texture solid flag, world objects and inventory round trip', () => {
  const textures = [{ id: 0, png: Buffer.from([1]) }, { id: 5, png: Buffer.from([2]), solid: false }];
  assert.deepEqual(decodeTextures(encodeTextures(textures)), textures);
  const named = [{ name: 'Simple Sword', type: 'sword', png: Buffer.from([1]) }];
  assert.deepEqual(decodeEntities(encodeEntities(named)), named);
  const objects = [{ id: 7, def: 1, x: -3, y: 4, z: 90 }];
  assert.deepEqual(decodeWorldObjects(encodeWorldObjects(objects)), objects);
  assert.throws(() => decodeWorldObjects(Buffer.from([0, 1, 0])));
  const items = [{ id: 7, def: 1 }, { id: 8, def: 0 }];
  assert.deepEqual(decodeInventory(encodeInventory(items)), items);
  assert.throws(() => decodeInventory(Buffer.from([0, 1, 0])));
});