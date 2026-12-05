#!/usr/bin/env node
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { loadEnvFile } from 'node:process';
import { randomInt } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Writable } from 'node:stream';
import { openDatabase, validateUserDetails } from './database.js';
import { startServer } from './server.js';
import { WorldStore, buildingItemsIn } from './world.js';
import { setSpawnPoint } from './buildings.js';
import { loadTextures } from './resources.js';
import { PlayerPositions } from './positions.js';
import { PlayerStatsStore } from './stats.js';
import { ObjectStore } from './objects.js';
import { WorldClock, parseGameTime } from './clock.js';
import { startWorldAutosave } from './world-autosave.js';
import { initializeQuestFeatures, initializeTorchStock, restoreNpcInitialStock, restoreNpcPrices, restoreQuestWorld } from './quests.js';
import { QuestProgress } from './quest-progress.js';
import { log, parseLogLevel } from './logger.js';
import { Npcs } from './npcs.js';
import { CombatJournal } from './combat-journal.js';
import { EntityCombatStore } from './combat-state.js';
import { BearSpawnStore } from './bear-spawns.js';
import { GoldStore } from './gold.js';
import { EMPTY } from '@adv/protocol';

async function main(): Promise<void> {
  try { loadEnvFile(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const port = Number(process.env.ADV_PORT ?? 3847);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ADV_PORT');
  const { values } = parseArgs({
    options: { seed: { type: 'string' }, logfile: { type: 'string' }, loglevel: { type: 'string' }, clear: { type: 'boolean' } }, strict: true
  });
  log.configure(parseLogLevel(values.loglevel ?? 'info'), values.logfile ?? 'advgame.log');
  const seed = values.seed === undefined ? randomInt(-2147483648, 2147483648) : Number(values.seed);
  if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647) {
    throw new Error('Invalid --seed; expected a 32-bit integer');
  }
  const { worldDir, newPlayers, quests, caves, questObjects, questDefinitions, ...textures } = await loadTextures();
  setSpawnPoint(newPlayers.spawn);
  if (values.clear) {
    // Only the world's own data files are removed; user accounts live in the database and are kept.
    for (const file of ['world.adv.gz', 'objects.json', 'players.json', 'stats.json', 'quests.json', 'time.json', 'combat.json', 'bears.json', 'snakes.json', 'scorpions.json', 'gold.json', 'combat-transaction.json']) await rm(path.join(worldDir, file), { force: true });
    log.info(`Cleared existing world data in ${worldDir}`);
  }
  const journal = await CombatJournal.open(worldDir);
  const combat = await EntityCombatStore.open(worldDir, journal);
  const bearSpawns = await BearSpawnStore.open(worldDir, journal);
  const snakeSpawns = await BearSpawnStore.open(worldDir, journal, 'snakes.json');
  const scorpionSpawns = await BearSpawnStore.open(worldDir, journal, 'scorpions.json');
  const gold = await GoldStore.open(worldDir, journal);
  const objects = await ObjectStore.open(worldDir, textures.objects.map(object => object.name),
    textures.objects.map(object => object.type), journal, textures.objects.map(object => object.id));
  await mkdir(worldDir, { recursive: true });
  const filename = path.join(worldDir, 'world.adv.gz');
  const positions = await PlayerPositions.open(worldDir, journal);
  const stats = await PlayerStatsStore.open(worldDir, Math.random, journal, newPlayers.gold);
  const clock = await WorldClock.open(worldDir);
  const world = await WorldStore.load(filename, seed);
  world.useJournal(journal, filename);
  // Buildings generated with the world bring the floating objects their definition contains, once, with their region.
  world.onGenerate = region => {
    for (const item of buildingItemsIn(region, world.seed)) {
      if (!objects.createItem(item.object, { at: item.at })) log.warning(`Could not place object ${item.object} in building at (${item.at.x}, ${item.at.y}, ${item.at.z})`);
    }
  };
  if (values.seed !== undefined && world.seed !== seed) {
    log.warning(`Ignoring --seed ${seed}: the existing world in ${worldDir} uses seed ${world.seed}`);
  }
  await journal.transaction(() => {
    const recovered = restoreQuestWorld(world, quests.filter(town => world.hasQuestInit(town.key)), objects);
    const { towns, caves: createdCaves, objects: createdObjects } = initializeQuestFeatures(world, quests, caves, objects, questObjects);
    const pricesRestored = restoreNpcPrices(world, quests);
    const restored = restoreQuestWorld(world, quests, objects);
    const torchesStocked = initializeTorchStock(world, quests, objects, textures.objects.find(object => object.type === 'torch')?.id ?? -1);
    const stockRestored = restoreNpcInitialStock(world, quests);
    if (towns.length || createdCaves.length || createdObjects || pricesRestored || recovered.worldChanged || restored.worldChanged || stockRestored || torchesStocked) {
      void world.save(filename).catch(() => {});
    }
    if (towns.length || createdCaves.length || createdObjects || recovered.objectsChanged || restored.objectsChanged) void objects.save().catch(() => {});
    for (const town of towns) log.info(`Created town "${town.name}" at (${town.x}, ${town.level}, ${town.z})`);
  });
  const questProgress = await QuestProgress.open(worldDir, questDefinitions, journal);
  const passable = new Set(textures.blocks.filter(block => block.solid === false).map(block => block.id));
  const npcs = new Npcs(world, name => textures.entities.findIndex(entity => entity.name === name),
    type => type !== EMPTY && !passable.has(type));
  if (npcs.size) log.info(`${npcs.size} NPCs active`);
  const database = await openDatabase();
  let service;
  try {
    service = await startServer({ world, authenticate: database.authenticate, port, textures, objects, clock, npcs, stats, questProgress, journal, combat, spawn: newPlayers.spawn, bearSpawns, snakeSpawns, scorpionSpawns, gold,
      saveWorld: () => world.save(filename),
      positions: { load: id => positions.load(id), save: (id, state) => positions.save(id, state), get: id => positions.get(id) } });
  } catch (error) {
    await database.pool.end();
    throw error;
  }
  const autosave = startWorldAutosave(world, filename);
  log.info(`advserve listening on 127.0.0.1:${service.port}; seed ${world.seed}; ${world.size} regions restored`);
  const help = 'Commands: adduser <username>, addinv block|object <player> <id> [quantity], addgold <player> <quantity>, settime <HH:MM|dawn|noon|dusk|midnight>, damage <login> <amount>, status, quit';
  console.log(help);
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (hidden) callback();
      else process.stdout.write(chunk, encoding, callback);
    }
  });
  const terminal = createInterface({
    input: process.stdin,
    output,
    terminal: process.stdin.isTTY,
    historySize: 0
  });
  const questions = new AbortController();
  let commandTask: Promise<void> | undefined;
  let stopping = false;
  const askPassword = async (prompt: string): Promise<string> => {
    hidden = Boolean(process.stdin.isTTY);
    const answer = terminal.question('', { signal: questions.signal });
    // Written after question() so its line refresh can't erase it; hidden output swallows later refreshes.
    process.stdout.write(prompt);
    try { return await answer; } finally {
      hidden = false;
      if (process.stdin.isTTY) process.stdout.write('\n');
    }
  };
  const askText = async (prompt: string): Promise<string> =>
    (await terminal.question(prompt, { signal: questions.signal })).trim();
  const addUser = async (login: string): Promise<void> => {
    let password = '';
    let confirmation = '';
    try {
      validateUserDetails(login, login);
      const displayName = await askText('Display Name: ');
      validateUserDetails(login, displayName);
      const email = await askText('Email: ');
      password = await askPassword('Password: ');
      confirmation = await askPassword('Confirmation Password: ');
      if (password !== confirmation) throw new Error('Passwords do not match');
      await database.addUser(login, password, displayName, email);
      log.info(`User "${login}" added.`);
    } catch (error) {
      if (!stopping) log.error('Add user failed:', (error as Error).message);
    } finally {
      password = '';
      confirmation = '';
    }
  };
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const autosaveStopped = autosave.stop();
    questions.abort();
    terminal.close();
    process.stdin.destroy();
    try {
      await commandTask;
      await service.close();
      await autosaveStopped;
      await world.save(filename);
      await clock.save();
      await stats.save();
      await questProgress.save();
      log.info(`Saved ${world.size} regions to ${filename}`);
    } catch (error) {
      log.error('Shutdown/save failed:', (error as Error).message);
      process.exitCode = 1;
    } finally {
      await database.pool.end();
    }
  };
  terminal.on('line', line => {
    if (stopping) return;
    if (line.trim() === 'quit') void stop();
    else if (commandTask) console.log('A user command is already in progress');
    else if (line.trim() === 'status') console.log(`${world.size} generated regions; game time ${clock.format()}`);
    else if (/^settime(?:\s|$)/u.test(line.trim())) {
      const seconds = parseGameTime(line.trim().slice('settime'.length));
      if (seconds === undefined) { console.log('Usage: settime <HH:MM|dawn|noon|dusk|midnight>'); return; }
      clock.set(seconds);
      service.syncTime();
      void clock.save().catch(() => {});
      console.log(`Game time set to ${clock.format()}`);
    }
    else if (/^damage(?:\s|$)/u.test(line.trim())) {
      const match = /^damage\s+(\S+)\s+(\d+)$/u.exec(line.trim());
      if (!match) { console.log('Usage: damage <login> <amount>'); return; }
      commandTask = service.damage(match[1], Number(match[2])).then(health => {
        console.log(health === undefined ? `${match[1]} is not online` : health === 0 ? `${match[1]} is dead` : `${match[1]} has ${health} health left`);
      }).catch(error => log.error('Damage failed:', (error as Error).message)).finally(() => { commandTask = undefined; });
    }
    else if (/^addinv(?:\s|$)/u.test(line.trim())) {
      const match = /^addinv\s+(block|object)\s+(\S+)\s+(\d+)(?:\s+(\d+))?$/u.exec(line.trim());
      if (!match) { console.log('Usage: addinv block|object <player-login> <block-id|object-id> [quantity]'); return; }
      const kind = match[1] as 'block' | 'object', login = match[2], id = Number(match[3]);
      const quantity = match[4] === undefined ? 1 : Number(match[4]);
      commandTask = database.findUser(login).then(async user => {
        if (!user) throw new Error(`Unknown player "${login}"`);
        await service.addInventory(user.id, kind, id, quantity);
        console.log(`Added ${kind} ${id} to "${login}"${quantity === 1 ? '' : ` (quantity ${quantity})`}`);
      }).catch(error => log.error('Add inventory failed:', (error as Error).message)).finally(() => { commandTask = undefined; });
    }
    else if (/^addgold(?:\s|$)/u.test(line.trim())) {
      const match = /^addgold\s+(\S+)\s+(\d+)$/u.exec(line.trim());
      if (!match) { console.log('Usage: addgold <player-login> <quantity>'); return; }
      const login = match[1], quantity = Number(match[2]);
      commandTask = database.findUser(login).then(async user => {
        if (!user) throw new Error(`Unknown player "${login}"`);
        const total = await service.addGold(user.id, quantity);
        console.log(`Added ${quantity} gold to "${login}" (now ${total})`);
      }).catch(error => log.error('Add gold failed:', (error as Error).message)).finally(() => { commandTask = undefined; });
    }
    else if (/^adduser(?:\s|$)/u.test(line.trim())) {
      const match = /^adduser\s+(\S+)$/u.exec(line.trim());
      if (!match) { console.log('Usage: adduser <username>'); return; }
      commandTask = addUser(match[1]).finally(() => { commandTask = undefined; });
    } else console.log(help);
  });
  terminal.on('SIGINT', () => void stop());
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  service.server.on('error', error => {
    log.error('Server error:', error.message);
    process.exitCode = 1;
    void stop();
  });
}

main().catch(error => {
  log.error('advserve startup failed:', error.message);
  process.exitCode = 1;
});
