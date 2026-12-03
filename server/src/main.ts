#!/usr/bin/env node
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { loadEnvFile } from 'node:process';
import { randomInt } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Writable } from 'node:stream';
import { openDatabase, validateUserDetails } from './database.js';
import { startServer } from './server.js';
import { WorldStore, setBuildings } from './world.js';
import { loadTextures } from './resources.js';
import { PlayerPositions } from './positions.js';
import { ObjectStore } from './objects.js';
import { WorldClock, parseGameTime } from './clock.js';
import { startWorldAutosave } from './world-autosave.js';
import { initializeTowns } from './quests.js';

async function main(): Promise<void> {
  try { loadEnvFile(); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const port = Number(process.env.ADV_PORT ?? 3847);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ADV_PORT');
  const { values } = parseArgs({ options: { seed: { type: 'string' } }, strict: true });
  const seed = values.seed === undefined ? randomInt(-2147483648, 2147483648) : Number(values.seed);
  if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647) {
    throw new Error('Invalid --seed; expected a 32-bit integer');
  }
  const { worldDir, quests, ...textures } = await loadTextures();
  setBuildings(textures.buildings);
  const objects = await ObjectStore.open(worldDir, textures.objects.map(object => object.name),
    textures.objects.map(object => object.type));
  await mkdir(worldDir, { recursive: true });
  const filename = path.join(worldDir, 'world.adv.gz');
  const positions = await PlayerPositions.open(worldDir);
  const clock = await WorldClock.open(worldDir);
  const world = await WorldStore.load(filename, seed);
  if (values.seed !== undefined && world.seed !== seed) {
    console.warn(`Ignoring --seed ${seed}: the existing world in ${worldDir} uses seed ${world.seed}`);
  }
  const towns = initializeTowns(world, quests);
  if (towns.length) {
    await world.save(filename);
    for (const town of towns) console.log(`Created town "${town.name}" at (${town.x}, ${town.level}, ${town.z})`);
  }
  const database = await openDatabase();
  let service;
  try {
    service = await startServer({ world, authenticate: database.authenticate, port, textures, objects, clock,
      positions: { load: id => positions.load(id), save: (id, state) => positions.save(id, state) } });
  } catch (error) {
    await database.pool.end();
    throw error;
  }
  const autosave = startWorldAutosave(world, filename);
  console.log(`advserve listening on 127.0.0.1:${service.port}; seed ${world.seed}; ${world.size} regions restored`);
  const help = 'Commands: adduser <username>, settime <HH:MM|dawn|noon|dusk|midnight>, status, quit';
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
      console.log(`User "${login}" added.`);
    } catch (error) {
      if (!stopping) console.error('Add user failed:', (error as Error).message);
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
      console.log(`Saved ${world.size} regions to ${filename}`);
    } catch (error) {
      console.error('Shutdown/save failed:', (error as Error).message);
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
    console.error('Server error:', error.message);
    process.exitCode = 1;
    void stop();
  });
}

main().catch(error => {
  console.error('advserve startup failed:', error.message);
  process.exitCode = 1;
});
