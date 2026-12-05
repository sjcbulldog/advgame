import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { EQUIPMENT_SLOTS, emptyEquipment, encodeEquip, decodeEquip, encodeEquipment, decodeEquipment,
  encodeObjectDefs, decodeObjectDefs, encodeMobDefeated, decodeMobDefeated,
  encodeChestContents, decodeChestContents, encodeChestMove, decodeChestMove, MAX_CHEST_ITEMS, isChest, chestType } from '../dist/index.js';
import { Decoder, Opcode, frame, encodeLogin, decodeLogin, encodePosition, decodePosition,
  encodeRegion, decodeRegion, encodeTextures, decodeTextures, encodeWorldObjects, decodeWorldObjects, encodeInventory, decodeInventory, encodeEntities, decodeEntities, encodeActors, decodeActors,
  EMPTY, REGION_VOLUME, MAX_FRAME, VERSION, encodeTime, decodeTime, DAY_SECONDS,
  encodeSigns, decodeSigns, encodeObjectLabels, decodeObjectLabels, encodeNpcSay, decodeNpcSay, encodeNpcInventory, decodeNpcInventory, encodeNpcPurchase, decodeNpcPurchase, encodeNpcGive, decodeNpcGive, encodeQuests, decodeQuests, encodeSelectQuest, decodeSelectQuest, encodePlaceSign, decodePlaceSign, signCells, signCorners, signBacking,
  CombatTargetKind, encodeCombatTarget, decodeCombatTarget, encodeCombatResult, decodeCombatResult, encodeCombatEvent, decodeCombatEvent, encodeCombatHealth, decodeCombatHealth,
  encodeGoldDrops, decodeGoldDrops, encodeProgression, decodeProgression } from '../dist/index.js';

test('chest contents and item moves round-trip and reject malformed input', () => {
  const chest = { x: -5, y: 40, z: 7, open: true, items: [{ id: 3, def: 2 }, { id: 70000, def: 10, label: 'Gift' }] };
  assert.deepEqual(decodeChestContents(encodeChestContents(chest)), chest);
  assert.deepEqual(decodeChestContents(encodeChestContents({ x: 1, y: 2, z: 3, open: false, items: [] })), { x: 1, y: 2, z: 3, open: false, items: [] });
  assert.throws(() => encodeChestContents({ ...chest, items: Array.from({ length: MAX_CHEST_ITEMS + 1 }, (_, i) => ({ id: i + 1, def: 0 })) }));
  assert.throws(() => encodeChestContents({ ...chest, items: [{ id: 3, def: 2 }, { id: 3, def: 2 }] }));
  assert.throws(() => decodeChestContents(encodeChestContents(chest).subarray(0, 20)));
  assert.deepEqual(decodeChestMove(encodeChestMove({ x: -1, y: 2, z: -3, item: 65536 })), { x: -1, y: 2, z: -3, item: 65536 });
  assert.throws(() => encodeChestMove({ x: 0, y: 0, z: 0, item: 0 }));
  assert.throws(() => decodeChestMove(Buffer.alloc(15)));
  assert.deepEqual([0, 1, 2, 3].map(chestType).map(isChest), [true, true, true, true]);
  assert.equal(isChest(chestType(0) - 1), false);
  assert.equal(isChest(chestType(3) + 1), false);
});

test('mob defeat notifications frame and round-trip with validated gold, names and target kinds', () => {
  for (const kind of [CombatTargetKind.Npc, CombatTargetKind.Bear, CombatTargetKind.Snake, CombatTargetKind.Scorpion]) {
    const defeat = { kind, id: 8, name: 'goblin', gold: 0xffffffff };
    const [message] = new Decoder().push(frame(Opcode.MobDefeated, 1, encodeMobDefeated(defeat)));
    assert.equal(message.opcode, Opcode.MobDefeated);
    assert.deepEqual(decodeMobDefeated(message.body), defeat);
    assert.deepEqual(decodeMobDefeated(encodeMobDefeated({ ...defeat, gold: 0 })), { ...defeat, gold: 0 });
    for (const invalid of [{ kind: CombatTargetKind.Player }, { gold: -1 }, { gold: 0x100000000 },
      { gold: 0.5 }, { name: '' }, { name: 'x'.repeat(65) }, { name: 'bad\nname' }, { id: 0 }]) {
      assert.throws(() => encodeMobDefeated({ ...defeat, ...invalid }));
    }
    assert.throws(() => decodeMobDefeated(message.body.subarray(1)));
    assert.throws(() => decodeMobDefeated(Buffer.concat([message.body, Buffer.from([0])])));
    const invalid = Buffer.from(message.body);
    invalid[10] = 0xff;
    assert.throws(() => decodeMobDefeated(invalid));
  }
});

test('catalog tools and object strength round-trip and reject malformed metadata', () => {
  const png = Buffer.from([1, 2]);
  const blocks = [{ id: 0, png, tools: 'axe, shovel' }, { id: 1, png }];
  const objects = [{ id: 1000, name: 'tool', type: 'axe', png, tools: 'hammer', strength: 3 }, { id: 7, name: 'default', type: 'axe', png }];
  assert.deepEqual(decodeTextures(encodeTextures(blocks)), blocks);
  assert.deepEqual(decodeObjectDefs(encodeObjectDefs(objects)), objects);
  assert.throws(() => encodeObjectDefs([objects[0], { ...objects[1], id: objects[0].id }]));
  for (const id of [undefined, null, -1, 0.5, '7', 32768]) {
    assert.throws(() => encodeObjectDefs([{ ...objects[0], id }]));
  }
  const duplicateIds = encodeObjectDefs(objects);
  const metadataStart = duplicateIds.length - 4 - duplicateIds.readUInt32BE(duplicateIds.length - 4);
  duplicateIds.writeUInt16BE(objects[0].id, metadataStart + 9 + Buffer.byteLength(objects[0].tools));
  assert.throws(() => decodeObjectDefs(duplicateIds));
  const inventory = [{ id: 1, def: 1000 }, { id: 2, def: 7 }];
  assert.deepEqual(decodeInventory(encodeInventory(inventory)), inventory);
  for (const tools of [null, [], 4, ',axe', 'axe,', 'axe,,shovel', 'a'.repeat(1025)]) {
    assert.throws(() => encodeTextures([{ ...blocks[0], tools }]));
    assert.throws(() => encodeObjectDefs([{ ...objects[0], tools }]));
  }
  for (const strength of [null, 0, -1, 1.5, '3', 0x100000000]) {
    assert.throws(() => encodeObjectDefs([{ ...objects[0], strength }]));
  }
  const badBlock = encodeTextures(blocks);
  badBlock.writeUInt16BE(65535, 9);
  assert.throws(() => decodeTextures(badBlock));
  const badObject = encodeObjectDefs(objects);
  badObject.writeUInt16BE(65535, badObject.length - 6);
  assert.throws(() => decodeObjectDefs(badObject));
});

test('equipment requests, snapshots and catalog slots round-trip with strict validation', () => {
  const equipment = { head: 1, hands: 2, torso: 3, trunk: 4, feet: 5 };
  const messages = new Decoder().push(Buffer.concat([
    frame(Opcode.Equip, 1, encodeEquip('head', 1)), frame(Opcode.Equipment, 2, encodeEquipment(equipment))
  ]));
  assert.deepEqual(messages.map(message => message.opcode), [Opcode.Equip, Opcode.Equipment]);
  assert.deepEqual(decodeEquipment(encodeEquipment(equipment)), equipment);
  assert.deepEqual(decodeEquipment(encodeEquipment(emptyEquipment())), emptyEquipment());
  for (const slot of EQUIPMENT_SLOTS) {
    assert.deepEqual(decodeEquip(encodeEquip(slot, 0xffffffff)), { slot, item: 0xffffffff });
    assert.deepEqual(decodeEquip(encodeEquip(slot, 0)), { slot, item: 0 });
  }
  assert.throws(() => encodeEquip('back', 1));
  assert.throws(() => encodeEquip('head', -1));
  assert.throws(() => decodeEquip(Buffer.of(5, 0, 0, 0, 1)));
  assert.throws(() => decodeEquip(Buffer.alloc(6)));
  assert.throws(() => encodeEquipment({ ...equipment, feet: 1 }));
  assert.throws(() => decodeEquipment(Buffer.alloc(19)));
  const duplicate = encodeEquipment(equipment);
  duplicate.writeUInt32BE(1, 16);
  assert.throws(() => decodeEquipment(duplicate));
  const png = Buffer.from([1]);
  const blocks = EQUIPMENT_SLOTS.map((equip, id) => ({ id, png, equip, solid: false }));
  assert.deepEqual(decodeTextures(encodeTextures(blocks)), blocks);
  assert.throws(() => encodeTextures([{ id: 0, png, equip: 'back' }]));
  const invalidFlags = encodeTextures(blocks);
  invalidFlags[4] = 12;
  assert.throws(() => decodeTextures(invalidFlags));
  const defs = EQUIPMENT_SLOTS.map((equip, index) => ({ id: index, name: `item${index}`, type: 'sword', png, equip }));
  defs.push({ id: 1000, name: 'default', type: 'axe', png });
  assert.deepEqual(decodeObjectDefs(encodeObjectDefs(defs)), defs);
  assert.throws(() => encodeObjectDefs([{ ...defs[0], equip: null }]));
  const invalid = encodeObjectDefs(defs);
  invalid[invalid.length - 1] = 6;
  assert.throws(() => decodeObjectDefs(invalid));
  assert.throws(() => decodeObjectDefs(encodeObjectDefs(defs).subarray(0, -1)));
});

test('gold and progression messages round-trip and reject malformed values', () => {
  const drops = [{ id: 1, x: -123456, y: 7, z: 31, amount: 0xffffffff }];
  assert.deepEqual(decodeGoldDrops(encodeGoldDrops(drops)), drops);
  assert.deepEqual(decodeProgression(encodeProgression({ xp: 300, level: 3 })), { xp: 300, level: 3 });
  assert.throws(() => encodeGoldDrops([...drops, drops[0]]));
  assert.throws(() => encodeGoldDrops([{ ...drops[0], amount: 0 }]));
  assert.throws(() => decodeGoldDrops(encodeGoldDrops(drops).subarray(0, -1)));
  assert.throws(() => encodeProgression({ xp: -1, level: 1 }));
  assert.throws(() => decodeProgression(Buffer.alloc(6)));
});

test('combat messages round-trip and reject malformed targets and results', () => {
  const target = { kind: CombatTargetKind.Player, id: 0xffffffff };
  assert.deepEqual(decodeCombatTarget(encodeCombatTarget(target)), target);
  const result = { ...target, hit: true, critical: true, damage: 4, health: 0, maxHealth: 10 };
  assert.deepEqual(decodeCombatResult(encodeCombatResult(result)), result);
  assert.equal(new Decoder().push(frame(Opcode.CombatResult, 1, encodeCombatResult(result)))[0].opcode, Opcode.CombatResult);
  assert.throws(() => decodeCombatTarget(Buffer.alloc(5)));
  assert.throws(() => decodeCombatTarget(Buffer.alloc(6)));
  for (const kind of [CombatTargetKind.Snake, CombatTargetKind.Scorpion]) {
    const target = { kind, id: 1 };
    assert.deepEqual(decodeCombatTarget(encodeCombatTarget(target)), target);
    const result = { ...target, hit: true, critical: false, damage: 1, health: 3, maxHealth: 4 };
    assert.deepEqual(decodeCombatResult(encodeCombatResult(result)), result);
  }
  assert.throws(() => encodeCombatTarget({ kind: 6, id: 1 }));
  assert.throws(() => decodeCombatTarget(Buffer.of(6, 0, 0, 0, 1)));
  assert.throws(() => encodeCombatResult({ ...result, hit: false }));
  assert.throws(() => encodeCombatResult({ ...result, health: 11 }));
  const invalid = encodeCombatResult(result);
  invalid[5] = 4;
  assert.throws(() => decodeCombatResult(invalid));
  const event = { attacker: { kind: CombatTargetKind.Scorpion, id: 2 }, result, role: 2 };
  assert.deepEqual(decodeCombatEvent(encodeCombatEvent(event)), event);
  assert.equal(new Decoder().push(frame(Opcode.CombatEvent, 1, encodeCombatEvent(event)))[0].opcode, Opcode.CombatEvent);
  assert.throws(() => encodeCombatEvent({ ...event, role: 3 }));
  assert.throws(() => decodeCombatEvent(encodeCombatEvent(event).subarray(1)));
  const invalidEvent = encodeCombatEvent(event);
  invalidEvent[17] = 3;
  assert.throws(() => decodeCombatEvent(invalidEvent));
  const health = [{ ...target, health: 4, maxHealth: 10 }, { kind: CombatTargetKind.Bear, id: 2, health: 16, maxHealth: 16 },
    { kind: CombatTargetKind.Scorpion, id: 2, health: 4, maxHealth: 4 }];
  assert.deepEqual(decodeCombatHealth(encodeCombatHealth(health)), health);
  assert.equal(new Decoder().push(frame(Opcode.CombatHealth, 1, encodeCombatHealth(health)))[0].opcode, Opcode.CombatHealth);
  assert.throws(() => encodeCombatHealth([health[0], health[0]]));
  assert.throws(() => encodeCombatHealth([{ ...health[0], health: 11 }]));
  assert.throws(() => decodeCombatHealth(encodeCombatHealth(health).subarray(1)));
});

test('quest list and selection round-trip and reject invalid state', () => {
  const quests = [{ id: 0, name: 'A', active: true, completed: false, step: 'Find town', progress: 1, target: { x: -2.5, z: 42.25 }, recentSteps: ['First step'] },
    { id: 1, name: 'B', active: false, completed: true, step: '', progress: 256 }];
  const encoded = encodeQuests(quests);
  assert.deepEqual(decodeQuests(encoded), quests);
  assert.equal(new Decoder().push(frame(Opcode.Quests, 1, encoded))[0].opcode, Opcode.Quests);
  assert.equal(decodeSelectQuest(encodeSelectQuest(0)), 0);
  assert.throws(() => decodeQuests(encoded.subarray(0, -1)));
  assert.throws(() => encodeQuests([...quests, quests[0]]));
  assert.throws(() => encodeQuests([{ ...quests[0], target: { x: NaN, z: 0 } }]));
  assert.throws(() => encodeQuests([{ ...quests[0], active: false }]));
  assert.throws(() => encodeQuests([{ ...quests[0], recentSteps: ['One', 'Two'] }]));
  const invalid = Buffer.from(encoded);
  invalid.writeDoubleBE(Infinity, 1 + 10 + Buffer.byteLength('AFind town'));
  assert.throws(() => decodeQuests(invalid));
  assert.throws(() => encodeSelectQuest(64));
});

test('NPC inventory and selected purchase round-trip and reject malformed input', () => {
  const inventory = { npc: 7, items: [{ id: 1, def: 2, cost: 0, name: 'Gift' }, { id: 5, def: 3, cost: 12, name: 'Sword' }, { id: 6, def: 0x8002, cost: 0, name: 'Stone' }] };
  const encoded = encodeNpcInventory(inventory);
  assert.deepEqual(decodeNpcInventory(encoded), inventory);
  assert.equal(new Decoder().push(frame(Opcode.NpcInventory, 1, encoded))[0].opcode, Opcode.NpcInventory);
  assert.deepEqual(decodeNpcPurchase(encodeNpcPurchase(7, 5)), { npc: 7, item: 5 });
  assert.deepEqual(decodeNpcGive(encodeNpcGive(7, 65536)), { npc: 7, item: 65536 });
  assert.throws(() => decodeNpcGive(Buffer.alloc(7)));
  assert.throws(() => encodeNpcGive(7, 0));
  assert.throws(() => decodeNpcInventory(encoded.subarray(0, -1)));
  assert.throws(() => encodeNpcInventory({ npc: 7, items: [inventory.items[0], inventory.items[0]] }));
  assert.throws(() => encodeNpcPurchase(7, 0));
});

test('object labels and NPC speech round-trip and reject oversized text', () => {
  const labels = [{ id: 4, text: 'Sir Lancelot Sword' }, { id: 9, text: 'Über 🙂' }];
  assert.deepEqual(decodeObjectLabels(encodeObjectLabels(labels)), labels);
  assert.throws(() => encodeObjectLabels([{ id: 1, text: '' }]));
  assert.throws(() => encodeObjectLabels([{ id: 1, text: 'x'.repeat(129) }]));
  assert.throws(() => decodeObjectLabels(Buffer.concat([encodeObjectLabels(labels), Buffer.from([0])])));
  const say = { npc: 2, offer: true, text: 'Hello, traveller!' };
  assert.deepEqual(decodeNpcSay(encodeNpcSay(say)), say);
  assert.throws(() => encodeNpcSay({ ...say, text: 'x'.repeat(513) }));
  assert.throws(() => decodeNpcSay(Buffer.from([0, 0, 0, 2, 2, 72])));
});

test('signs round-trip and enforce the area and text limits', () => {
  const sign = { id: 3, x: -5, y: 40, z: 9, face: 1, width: 4, height: 4, text: 'Héllo\nwörld 🙂' };
  assert.deepEqual(decodeSigns(encodeSigns([sign])), [sign]);
  const { id, ...shape } = sign;
  assert.deepEqual(decodePlaceSign(encodePlaceSign({ ...shape, item: 7 })), { ...shape, item: 7 });
  assert.throws(() => encodeSigns([{ ...sign, width: 5, height: 4 }]));
  assert.throws(() => encodeSigns([{ ...sign, width: 0 }]));
  assert.throws(() => encodeSigns([{ ...sign, text: 'x'.repeat(257) }]));
  assert.throws(() => encodeSigns([{ ...sign, face: 4 }]));
  assert.doesNotThrow(() => encodeSigns([{ ...sign, text: '🙂'.repeat(256) }]));
  assert.throws(() => decodeSigns(Buffer.concat([encodeSigns([sign]), Buffer.from([0])])));
});

test('sign cells extend to the viewer\'s right and each corner is backed by the wall', () => {
  // Facing +z the viewer looks toward -z, so right is +x; facing +x it is -z.
  const shape = { x: 10, y: 5, z: 20, face: 0, width: 3, height: 2 };
  assert.deepEqual(signCells(shape).map(c => [c.x, c.y, c.z]), [[10, 5, 20], [11, 5, 20], [12, 5, 20], [10, 6, 20], [11, 6, 20], [12, 6, 20]]);
  assert.deepEqual(signCorners(shape).map(c => [c.x, c.y, c.z]), [[10, 5, 20], [12, 5, 20], [10, 6, 20], [12, 6, 20]]);
  assert.deepEqual(signBacking(shape, { x: 12, y: 6, z: 20 }), { x: 12, y: 6, z: 19 });
  assert.deepEqual(signCells({ ...shape, face: 1, width: 2, height: 1 }).map(c => [c.x, c.z]), [[10, 20], [10, 19]]);
});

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
  const distant = [{ id: 8, def: 0, x: 70000, y: 1, z: -70000 }];
  assert.deepEqual(decodeWorldObjects(encodeWorldObjects(distant)), distant);
  assert.throws(() => encodeWorldObjects([{ ...distant[0], x: 2000000 }]));
  assert.throws(() => decodeWorldObjects(Buffer.from([0, 1, 0])));
  const items = [{ id: 7, def: 1 }, { id: 8, def: 0 }];
  assert.deepEqual(decodeInventory(encodeInventory(items)), items);
  assert.throws(() => decodeInventory(Buffer.from([0, 1, 0])));
});
test('player stats round-trip and reject out-of-range values', async () => {
  const { encodeStats, decodeStats } = await import('../dist/index.js');
  const stats = { strength: 10, dexterity: 12, constitution: 14, intelligence: 8, wisdom: 9, charisma: 18, health: 7, maxHealth: 14, gold: 10 };
  assert.deepEqual(decodeStats(encodeStats(stats)), stats);
  assert.throws(() => decodeStats(encodeStats(stats).subarray(1)));
  assert.throws(() => encodeStats({ ...stats, health: 15 }));
  assert.throws(() => encodeStats({ ...stats, strength: 0 }));
});
