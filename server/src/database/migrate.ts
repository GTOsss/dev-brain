import * as fs from 'fs';
import * as path from 'path';
import Database from 'better-sqlite3';
import { Client } from 'pg';
import {
  MIN_SCHEMA_VERSION,
  SCHEMA_MIGRATIONS,
  SCHEMA_VERSION,
  validateSchemaMigrations,
  type SchemaMigration,
} from './migrations';
import {
  resolveDbDriver,
  resolveDbSettings,
  type DbDriver,
  type PostgresDbConfig,
} from './db-config';

/**
 * Раннер контролируемых миграций схемы БД.
 *
 * Используется:
 *  - backend'ом при старте (app.module.ts) — до подключения TypeORM с synchronize: false;
 *  - runtime-супервизором перед стартом нового релиза при apply (через require
 *    скомпилированного server/database/migrate.js из каталога релиза).
 *
 * Диалект выбирается переменной DB_DRIVER: sqlite (по умолчанию, встроенная БД в
 * файле DB_PATH / <DATA_DIR>/dev-brain.sqlite) или postgres (dev-режим).
 * Версия схемы хранится в таблице schema_meta (одна строка id=1). Миграции
 * выполняются по одной в транзакции; при ошибке транзакция откатывается и
 * версия схемы не меняется.
 */

export interface DatabaseConnectionOptions {
  env?: Record<string, string | string[] | undefined>;
  retryAttempts?: number;
  retryDelayMs?: number;
  driver?: DbDriver;
  sqlitePath?: string;
}

export interface MigrationRunResult {
  fromVersion: number;
  toVersion: number;
  applied: number[];
}

export function resolveDbConfig(options: DatabaseConnectionOptions = {}): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
} {
  return resolveDbSettings(options.env ?? process.env).postgres;
}

function resolveConnection(options: DatabaseConnectionOptions): {
  driver: DbDriver;
  sqlitePath: string;
  postgres: PostgresDbConfig;
} {
  const settings = resolveDbSettings(options.env ?? process.env);
  return {
    driver: options.driver ?? settings.driver,
    sqlitePath: options.sqlitePath ?? settings.sqlitePath,
    postgres: settings.postgres,
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

async function connectPg(
  options: DatabaseConnectionOptions,
  postgres: PostgresDbConfig,
): Promise<Client> {
  const retryAttempts = options.retryAttempts ?? 15;
  const retryDelayMs = options.retryDelayMs ?? 2000;
  let lastError: unknown;
  for (let attempt = 1; attempt <= Math.max(1, retryAttempts); attempt += 1) {
    const client = new Client(postgres);
    try {
      await client.connect();
      return client;
    } catch (error) {
      lastError = error;
      try {
        await client.end();
      } catch {
        // ignore
      }
      if (attempt < retryAttempts) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function ensureMetaTablePg(client: Client): Promise<void> {
  await client.query(
    `CREATE TABLE IF NOT EXISTS "schema_meta" (
      "id" integer NOT NULL,
      "version" integer NOT NULL,
      "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
      CONSTRAINT "PK_schema_meta_id" PRIMARY KEY ("id")
    )`,
  );
}

async function readMetaVersionPg(client: Client): Promise<number> {
  try {
    const result = await client.query('SELECT "version" FROM "schema_meta" WHERE "id" = 1');
    if (result.rowCount === 0) return 0;
    const version = Number(result.rows[0]?.version);
    return Number.isInteger(version) && version >= 0 ? version : 0;
  } catch (error: any) {
    if (error?.code === '42P01') return 0;
    throw error;
  }
}

async function writeMetaVersionPg(client: Client, version: number): Promise<void> {
  await client.query(
    `INSERT INTO "schema_meta" ("id", "version", "updated_at") VALUES (1, $1, now())
     ON CONFLICT ("id") DO UPDATE SET "version" = EXCLUDED."version", "updated_at" = now()`,
    [version],
  );
}

// ---------------------------------------------------------------------------
// SQLite (better-sqlite3)
// ---------------------------------------------------------------------------

function openSqlite(sqlitePath: string): Database.Database {
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  const db = new Database(sqlitePath);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
  } catch {
    // PRAGMA не критичны для открытия
  }
  return db;
}

function ensureMetaTableSqlite(db: Database.Database): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS "schema_meta" (
      "id" integer NOT NULL,
      "version" integer NOT NULL,
      "updated_at" datetime NOT NULL DEFAULT (datetime('now')),
      CONSTRAINT "PK_schema_meta_id" PRIMARY KEY ("id")
    )`,
  );
}

function readMetaVersionSqlite(db: Database.Database): number {
  try {
    const hasTable = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'`)
      .get();
    if (!hasTable) return 0;
    const row = db.prepare('SELECT "version" FROM "schema_meta" WHERE "id" = 1').get() as
      | { version?: unknown }
      | undefined;
    const version = Number(row?.version);
    return Number.isInteger(version) && version >= 0 ? version : 0;
  } catch {
    return 0;
  }
}

function writeMetaVersionSqlite(db: Database.Database, version: number): void {
  db.prepare(
    `INSERT INTO "schema_meta" ("id", "version", "updated_at") VALUES (1, ?, datetime('now'))
     ON CONFLICT ("id") DO UPDATE SET "version" = excluded."version", "updated_at" = excluded."updated_at"`,
  ).run(version);
}

function migrationSqliteUpSql(migration: SchemaMigration): string[] {
  return migration.sqliteUpSql && migration.sqliteUpSql.length > 0
    ? migration.sqliteUpSql
    : migration.upSql;
}

function migrationSqliteDownSql(migration: SchemaMigration): string[] {
  if (migration.sqliteDownSql && migration.sqliteDownSql.length > 0) return migration.sqliteDownSql;
  return migration.downSql ?? [];
}

function runPendingMigrationsSqlite(
  options: DatabaseConnectionOptions,
  sqlitePath: string,
  migrationsInput: SchemaMigration[],
): MigrationRunResult {
  const migrations = [...migrationsInput].sort((a, b) => a.version - b.version);
  const db = openSqlite(sqlitePath);
  try {
    ensureMetaTableSqlite(db);
    const fromVersion = readMetaVersionSqlite(db);
    if (fromVersion > SCHEMA_VERSION) {
      throw new Error(
        `Схема БД версии ${fromVersion} новее, чем поддерживает этот релиз (${SCHEMA_VERSION}); откат схемы не выполняется автоматически`,
      );
    }
    const applied: number[] = [];
    let currentVersion = fromVersion;
    for (const migration of migrations) {
      if (migration.version <= currentVersion) continue;
      if (migration.version !== currentVersion + 1) {
        throw new Error(
          `Разрыв в версиях миграций: ожидалась версия ${currentVersion + 1}, найдена ${migration.version}`,
        );
      }
      db.exec('BEGIN');
      try {
        for (const statement of migrationSqliteUpSql(migration)) {
          db.exec(statement);
        }
        writeMetaVersionSqlite(db, migration.version);
        db.exec('COMMIT');
      } catch (error: any) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw new Error(
          `Миграция схемы ${migration.version} (${migration.name}) не выполнена: ${error?.message ?? error}`,
        );
      }
      currentVersion = migration.version;
      applied.push(migration.version);
    }
    return { fromVersion, toVersion: currentVersion, applied };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

function rollbackMigrationsToSqlite(
  targetVersion: number,
  options: DatabaseConnectionOptions,
  sqlitePath: string,
  migrationsInput: SchemaMigration[],
): MigrationRunResult {
  const migrations = [...migrationsInput].sort((a, b) => b.version - a.version);
  const db = openSqlite(sqlitePath);
  try {
    ensureMetaTableSqlite(db);
    const fromVersion = readMetaVersionSqlite(db);
    if (targetVersion >= fromVersion) {
      return { fromVersion, toVersion: fromVersion, applied: [] };
    }
    let currentVersion = fromVersion;
    const applied: number[] = [];
    for (const migration of migrations) {
      if (currentVersion <= targetVersion) break;
      if (migration.version !== currentVersion) continue;
      const downSql = migrationSqliteDownSql(migration);
      if (downSql.length === 0) {
        throw new Error(
          `Миграция схемы ${migration.version} (${migration.name}) не поддерживает откат (нет downSql)`,
        );
      }
      db.exec('BEGIN');
      try {
        for (const statement of downSql) {
          db.exec(statement);
        }
        writeMetaVersionSqlite(db, migration.version - 1);
        db.exec('COMMIT');
      } catch (error: any) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw new Error(
          `Откат миграции схемы ${migration.version} (${migration.name}) не выполнен: ${error?.message ?? error}`,
        );
      }
      currentVersion = migration.version - 1;
      applied.push(migration.version);
    }
    if (currentVersion !== targetVersion) {
      throw new Error(
        `Не удалось откатить схему до версии ${targetVersion}: остановились на ${currentVersion}`,
      );
    }
    return { fromVersion, toVersion: currentVersion, applied };
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Публичный контракт (диалект-независимый)
// ---------------------------------------------------------------------------

export async function getSchemaVersion(options: DatabaseConnectionOptions = {}): Promise<number> {
  const connection = resolveConnection(options);
  if (connection.driver === 'sqlite') {
    if (!fs.existsSync(connection.sqlitePath)) return 0;
    const db = openSqlite(connection.sqlitePath);
    try {
      return readMetaVersionSqlite(db);
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
  const client = await connectPg(
    { ...options, retryAttempts: options.retryAttempts ?? 3 },
    connection.postgres,
  );
  try {
    return await readMetaVersionPg(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function runPendingMigrations(
  options: DatabaseConnectionOptions & { migrations?: SchemaMigration[] } = {},
): Promise<MigrationRunResult> {
  const migrationsInput = options.migrations ?? SCHEMA_MIGRATIONS;
  const migrations = [...migrationsInput].sort((a, b) => a.version - b.version);
  const validationErrors = validateSchemaMigrations(migrations, SCHEMA_VERSION, MIN_SCHEMA_VERSION);
  if (validationErrors.length > 0) {
    throw new Error(`Некорректный набор миграций схемы: ${validationErrors.join('; ')}`);
  }
  const connection = resolveConnection(options);
  if (connection.driver === 'sqlite') {
    return runPendingMigrationsSqlite(options, connection.sqlitePath, migrations);
  }

  const client = await connectPg(options, connection.postgres);
  try {
    await ensureMetaTablePg(client);
    const fromVersion = await readMetaVersionPg(client);
    if (fromVersion > SCHEMA_VERSION) {
      throw new Error(
        `Схема БД версии ${fromVersion} новее, чем поддерживает этот релиз (${SCHEMA_VERSION}); откат схемы не выполняется автоматически`,
      );
    }
    const applied: number[] = [];
    let currentVersion = fromVersion;
    for (const migration of migrations) {
      if (migration.version <= currentVersion) continue;
      if (migration.version !== currentVersion + 1) {
        throw new Error(
          `Разрыв в версиях миграций: ожидалась версия ${currentVersion + 1}, найдена ${migration.version}`,
        );
      }
      await client.query('BEGIN');
      try {
        for (const statement of migration.upSql) {
          await client.query(statement);
        }
        await writeMetaVersionPg(client, migration.version);
        await client.query('COMMIT');
      } catch (error: any) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore
        }
        throw new Error(
          `Миграция схемы ${migration.version} (${migration.name}) не выполнена: ${error?.message ?? error}`,
        );
      }
      currentVersion = migration.version;
      applied.push(migration.version);
    }
    return { fromVersion, toVersion: currentVersion, applied };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function rollbackMigrationsTo(
  targetVersion: number,
  options: DatabaseConnectionOptions & { migrations?: SchemaMigration[] } = {},
): Promise<MigrationRunResult> {
  if (!Number.isInteger(targetVersion) || targetVersion < 0) {
    throw new Error(`Некорректная целевая версия схемы: ${targetVersion}`);
  }
  const migrationsInput = options.migrations ?? SCHEMA_MIGRATIONS;
  const connection = resolveConnection(options);
  if (connection.driver === 'sqlite') {
    return rollbackMigrationsToSqlite(
      targetVersion,
      options,
      connection.sqlitePath,
      migrationsInput,
    );
  }

  const migrations = [...migrationsInput].sort((a, b) => b.version - a.version);
  const client = await connectPg(options, connection.postgres);
  try {
    const fromVersion = await readMetaVersionPg(client);
    if (targetVersion >= fromVersion) {
      return { fromVersion, toVersion: fromVersion, applied: [] };
    }
    let currentVersion = fromVersion;
    const applied: number[] = [];
    for (const migration of migrations) {
      if (currentVersion <= targetVersion) break;
      if (migration.version !== currentVersion) continue;
      if (!migration.downSql || migration.downSql.length === 0) {
        throw new Error(
          `Миграция схемы ${migration.version} (${migration.name}) не поддерживает откат (нет downSql)`,
        );
      }
      await client.query('BEGIN');
      try {
        for (const statement of migration.downSql) {
          await client.query(statement);
        }
        await writeMetaVersionPg(client, migration.version - 1);
        await client.query('COMMIT');
      } catch (error: any) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore
        }
        throw new Error(
          `Откат миграции схемы ${migration.version} (${migration.name}) не выполнен: ${error?.message ?? error}`,
        );
      }
      currentVersion = migration.version - 1;
      applied.push(migration.version);
    }
    if (currentVersion !== targetVersion) {
      throw new Error(
        `Не удалось откатить схему до версии ${targetVersion}: остановились на ${currentVersion}`,
      );
    }
    return { fromVersion, toVersion: currentVersion, applied };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export function canRollbackSchemaTo(
  targetVersion: number,
  migrations: SchemaMigration[] = SCHEMA_MIGRATIONS,
  driver: DbDriver = 'sqlite',
): boolean {
  const byVersion = new Map(migrations.map((migration) => [migration.version, migration]));
  for (let version = SCHEMA_VERSION; version > targetVersion; version -= 1) {
    const migration = byVersion.get(version);
    if (!migration) return false;
    const sql = driver === 'sqlite' ? migrationSqliteDownSql(migration) : migration.downSql ?? [];
    if (sql.length === 0) return false;
  }
  return true;
}

async function cli(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--status')) {
    const currentSchemaVersion = await getSchemaVersion();
    console.log(
      JSON.stringify({
        ok: true,
        driver: resolveDbDriver(process.env),
        codeSchemaVersion: SCHEMA_VERSION,
        minSchemaVersion: MIN_SCHEMA_VERSION,
        currentSchemaVersion,
      }),
    );
    return;
  }
  if (args.includes('--rollback')) {
    const index = args.indexOf('--rollback');
    const target = Number(args[index + 1]);
    const result = await rollbackMigrationsTo(target);
    console.log(JSON.stringify({ ok: true, ...result }));
    return;
  }
  const result = await runPendingMigrations();
  console.log(JSON.stringify({ ok: true, ...result }));
}

if (require.main === module) {
  cli().catch((error) => {
    console.error(`[migrate] ${error?.message ?? error}`);
    process.exit(1);
  });
}
