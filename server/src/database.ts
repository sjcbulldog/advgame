import mysql, { type RowDataPacket, type Pool } from 'mysql2/promise';
import { databaseConfig } from './dbconsts.js';
import { hashPassword, verifyPassword } from './passwords.js';

export interface User { id: string; displayName: string }

export function validateUserDetails(login: string, displayName: string): void {
  if (!login || Buffer.byteLength(login) > 64 || /\s|[\u0000-\u001f\u007f-\u009f]/u.test(login)) {
    throw new Error('Login must contain 1-64 UTF-8 bytes with no whitespace or control characters');
  }
  if (!displayName.trim() || [...displayName].length > 64 || /[\u0000-\u001f\u007f-\u009f]/u.test(displayName)) {
    throw new Error('Display name must contain 1-64 characters with no control characters');
  }
}

export async function openDatabase(): Promise<{
  pool: Pool;
  authenticate(login: string, password: string): Promise<User | null>;
  findUser(login: string): Promise<User | null>;
  addUser(login: string, password: string, displayName?: string, email?: string): Promise<void>;
}> {
  const config = databaseConfig();
  const connection = await mysql.createConnection({ ...config, database: undefined });
  try {
    const [schemas] = await connection.execute<RowDataPacket[]>(
      'SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?', [config.database]);
    if (!schemas.length) {
      await connection.query(`CREATE DATABASE IF NOT EXISTS \`${config.database}\` CHARACTER SET utf8mb4`);
    }
    const [tables] = await connection.execute<RowDataPacket[]>(
      'SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [config.database, 'users']);
    if (!tables.length) {
      await connection.query(`CREATE TABLE IF NOT EXISTS \`${config.database}\`.users (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        login VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
        password_hash VARCHAR(128) CHARACTER SET ascii NOT NULL,
        display_name VARCHAR(64) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    }
    const [columns] = await connection.execute<RowDataPacket[]>(
      'SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?',
      [config.database, 'users', 'email']);
    if (!columns.length) {
      await connection.query(`ALTER TABLE \`${config.database}\`.users ADD COLUMN email VARCHAR(254) NULL`);
    }
  } finally {
    await connection.end();
  }
  const pool = mysql.createPool({ ...config, connectionLimit: 8, waitForConnections: false,
    supportBigNumbers: true, bigNumberStrings: true });
  return {
    pool,
    async findUser(login) {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT id, display_name FROM users WHERE login = ? AND CAST(login AS BINARY) = CAST(? AS BINARY) LIMIT 1',
        [login, login]);
      return rows[0] ? { id: String(rows[0].id), displayName: String(rows[0].display_name) } : null;
    },
    async addUser(login, password, displayName = login, email) {
      validateUserDetails(login, displayName);
      if (email !== undefined && (email.length > 254 || !/^[^\s@]+@[^\s@]+$/u.test(email))) {
        throw new Error('Email address is invalid');
      }
      const hash = await hashPassword(password);
      try {
        await pool.execute('INSERT INTO users (login, password_hash, display_name, email) VALUES (?, ?, ?, ?)',
          [login, hash, displayName, email ?? null]);
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw new Error('Login already exists');
        throw new Error('Could not create user');
      }
    },
    async authenticate(login, password) {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'SELECT id, password_hash, display_name FROM users WHERE login = ? AND CAST(login AS BINARY) = CAST(? AS BINARY) LIMIT 1',
        [login, login]);
      const row = rows[0];
      const valid = await verifyPassword(password, row?.password_hash ?? '');
      return valid && row ? { id: String(row.id), displayName: String(row.display_name) } : null;
    }
  };
}
