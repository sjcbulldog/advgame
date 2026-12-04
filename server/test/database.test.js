import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { openDatabase, validateUserDetails } from '../dist/database.js';
import { hashPassword, verifyPassword } from '../dist/passwords.js';

test('password hashes are salted and verify without accepting malformed hashes', async () => {
  const a = await hashPassword('test-password');
  const b = await hashPassword('test-password');
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('test-password', a), true);
  assert.equal(await verifyPassword('incorrect', a), false);
  assert.equal(await verifyPassword('test-password', ''), false);
});

test('new user details reject invalid login byte lengths and display names', () => {
  assert.doesNotThrow(() => validateUserDetails('alice', 'Alice Smith'));
  assert.doesNotThrow(() => validateUserDetails('a'.repeat(64), '\u{1f600}'.repeat(64)));
  for (const login of ['', 'a'.repeat(65), '\u00e9'.repeat(33), 'alice smith', 'alice\u001b']) {
    assert.throws(() => validateUserDetails(login, 'Alice'));
  }
  for (const name of ['', ' ', 'a'.repeat(65), 'Alice\nSmith']) {
    assert.throws(() => validateUserDetails('alice', name));
  }
});

test('MySQL startup preserves users and authentication uses the documented contract', {
  skip: !process.env.ADV_DB_PASSWORD,
  timeout: 20000
}, async () => {
  const database = await openDatabase();
  const login = `test-${randomUUID()}`;
  let second;
  try {
    await assert.rejects(() => database.addUser(login, ''), /Invalid password length/);
    await database.addUser(login, 'integration-password', 'Integration test');
    await assert.rejects(() => database.addUser(login, 'replacement-password'), /Login already exists/);
    second = await openDatabase();
    const user = await second.findUser(login);
    assert.equal(user.displayName, 'Integration test');
    assert.deepEqual(user, await second.authenticate(login, 'integration-password'));
    assert.equal(await second.findUser(login.toUpperCase()), null);
    assert.equal(await second.findUser(login + ' '), null);
    assert.equal(await second.findUser("' OR 1=1 --"), null);
    assert.equal((await second.authenticate(login, 'integration-password')).displayName, 'Integration test');
    assert.equal(await second.authenticate(login, 'wrong'), null);
    assert.equal(await second.authenticate("' OR 1=1 --", 'integration-password'), null);
    assert.equal(await second.authenticate(login.toUpperCase(), 'integration-password'), null);
    assert.equal(await second.authenticate(login + ' ', 'integration-password'), null);
  } finally {
    await second?.pool.end();
    await database.pool.execute('DELETE FROM users WHERE login = ?', [login]);
    await database.pool.end();
  }
});
