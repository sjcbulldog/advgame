import { readFileSync } from 'node:fs';

export function databaseConfig() {
  const password = process.env.ADV_DB_PASSWORD;
  if (!password) throw new Error('Set ADV_DB_PASSWORD before starting advserve');
  const database = process.env.ADV_DB_SCHEMA ?? 'advserver';
  if (!/^[a-zA-Z0-9_]{1,64}$/.test(database)) throw new Error('Invalid ADV_DB_SCHEMA');
  const port = Number(process.env.ADV_DB_PORT ?? 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ADV_DB_PORT');
  const host = process.env.ADV_DB_HOST ?? 'localhost';
  const ca = process.env.ADV_DB_CA ? readFileSync(process.env.ADV_DB_CA, 'utf8') : undefined;
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  if (!local && !ca) throw new Error('Remote MySQL requires ADV_DB_CA for verified TLS');
  return {
    host,
    port,
    user: process.env.ADV_DB_USER ?? 'advserver',
    password,
    database,
    ssl: ca ? { ca, rejectUnauthorized: true } : undefined,
    allowPublicKeyRetrieval: local && !ca,
    connectTimeout: 5000
  };
}
