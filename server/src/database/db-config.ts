import * as fs from 'fs';
import * as path from 'path';

export type DbDriver = 'sqlite' | 'postgres';

export interface PostgresDbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export interface DbSettings {
  driver: DbDriver;
  sqlitePath: string;
  dataDir: string;
  postgres: PostgresDbConfig;
}

export type EnvRecord = Record<string, string | string[] | undefined>;

export function envValue(env: EnvRecord, key: string, fallback: string): string {
  const raw = env[key];
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return String(value).trim();
}

export function resolveDbDriver(env: EnvRecord = process.env): DbDriver {
  const raw = envValue(env, 'DB_DRIVER', 'sqlite').toLowerCase();
  if (raw === 'postgres' || raw === 'postgresql' || raw === 'pg') return 'postgres';
  return 'sqlite';
}

/**
 * Каталог данных (пресеты harness, установленные паки, OpenCode, вложения).
 * Приоритет: DATA_DIR → DEV_BRAIN_HOME/data → ../data (из server) или ./data.
 */
export function resolveDataDir(env: EnvRecord = process.env): string {
  const configured = envValue(env, 'DATA_DIR', '');
  if (configured) return path.resolve(process.cwd(), configured);

  const home = envValue(env, 'DEV_BRAIN_HOME', '');
  if (home) return path.join(path.resolve(home), 'data');

  const candidates = [
    path.resolve(process.cwd(), '..', 'data'),
    path.resolve(process.cwd(), 'data'),
  ];
  const existing = candidates.find((dir) => fs.existsSync(path.join(dir, 'harness-presets.json')));
  if (existing) return existing;

  const serverDir = path.resolve(process.cwd(), '..');
  if (path.basename(process.cwd()) === 'server' || fs.existsSync(path.join(serverDir, 'server'))) {
    return path.resolve(process.cwd(), '..', 'data');
  }
  return path.resolve(process.cwd(), 'data');
}

export function resolvePostgresConfig(env: EnvRecord = process.env): PostgresDbConfig {
  return {
    host: envValue(env, 'DB_HOST', 'localhost'),
    port: Number(envValue(env, 'DB_PORT', '5433')),
    user: envValue(env, 'DB_USER', 'dev_brain'),
    password: envValue(env, 'DB_PASSWORD', 'dev_brain'),
    database: envValue(env, 'DB_NAME', 'dev_brain'),
  };
}

export function resolveSqlitePath(env: EnvRecord = process.env, dataDir?: string): string {
  const configured = envValue(env, 'DB_PATH', '');
  if (configured) return path.resolve(process.cwd(), configured);
  return path.join(dataDir ?? resolveDataDir(env), 'dev-brain.sqlite');
}

export function resolveDbSettings(env: EnvRecord = process.env): DbSettings {
  const dataDir = resolveDataDir(env);
  return {
    driver: resolveDbDriver(env),
    sqlitePath: resolveSqlitePath(env, dataDir),
    dataDir,
    postgres: resolvePostgresConfig(env),
  };
}
