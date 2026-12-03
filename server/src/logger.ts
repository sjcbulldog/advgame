import { appendFileSync } from 'node:fs';

export type LogLevel = 'error' | 'warning' | 'info' | 'debug';
const RANK: Record<LogLevel, number> = { error: 0, warning: 1, info: 2, debug: 3 };

export function parseLogLevel(value: string): LogLevel {
  const level = value.toLowerCase();
  if (!(level in RANK)) throw new Error('Invalid --loglevel; expected error, warning, info or debug');
  return level as LogLevel;
}

export class Logger {
  constructor(private level: LogLevel = 'info', private file = 'advgame.log') {}

  configure(level: LogLevel, file: string): void {
    this.level = level;
    this.file = file;
  }

  debug(...args: unknown[]): void { this.write('debug', args); }
  info(...args: unknown[]): void { this.write('info', args); }
  warning(...args: unknown[]): void { this.write('warning', args); }
  error(...args: unknown[]): void { this.write('error', args); }

  private write(level: LogLevel, args: unknown[]): void {
    if (RANK[level] > RANK[this.level]) return;
    const text = args.map(arg => typeof arg === 'string' ? arg : String(arg)).join(' ');
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${text}`;
    (level === 'error' || level === 'warning' ? console.error : console.log)(text);
    try { appendFileSync(this.file, line + '\n'); } catch { /* logging must never crash the server */ }
  }
}

export const log = new Logger();
