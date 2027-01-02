import { Client } from 'pg';
import {
  MIN_SCHEMA_VERSION,
  SCHEMA_MIGRATIONS,
  SCHEMA_VERSION,
  validateSchemaMigrations,
  type SchemaMigration,
} from './migrations';

/**
 * Раннер контролируемых миграций схемы БД.
 *
 * Используется:
 *  - backend'ом при старте (app.module.ts) — до подключения TypeORM с synchronize: false;
 *  - runtime-супервизором перед стартом нового релиза при apply (через require
 *    скомпилированного server/database/migrate.js из каталога релиза).
 *
 * Версия схемы хранится в таблице schema_meta (одна строка id=1). Миграции
 * выполняются по одной в транзакции; при ошибке транзакция откатывается и
 * версия схемы не меняется.
 */

export interface DatabaseConnectionOptions {
  env?: Record<string, string | string[] | undefined>;
  retryAttempts?: number;
  retryDelayMs?: number;
}

export interface MigrationRunResult {
  fromVersion: number;
  toVersion: number;
  applied: number[];
}

function envValue(env: Record<string, string | string[] | undefined>, key: string, fallback: string): string {
  const raw = env[key];
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return String(value).trim();
}

export function resolveDbConfig(options: DatabaseConnectionOptions = {}): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
} {
  const env = options.env ?? process.env;
  return {
    host: envValue(env, 'DB_HOST', 'localhost'),
    port: Number(envValue(env, 'DB_PORT', '5433')),
    user: envValue(env, 'DB_USER', 'dev_brain'),
    password: envValue(env, 'DB_PASSWORD', 'dev_brain'),
    database: envValue(env, 'DB_NAME', 'dev_brain'),
  };
}

async function connect(options: DatabaseConnectionOptions): Promise<Client> {
  const retryAttempts = options.retryAttempts ?? 15;
  const retryDelayMs = options.retryDelayMs ?? 2000;
  let lastError: unknown;
  for (let attempt = 1; attempt <= Math.max(1, retryAttempts); attempt += 1) {
    const client = new Client(resolveDbConfig(options));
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

async function ensureMetaTable(client: Client): Promise<void> {
  await client.query(
    `CREATE TABLE IF NOT EXISTS "schema_meta" (
      "id" integer NOT NULL,
      "version" integer NOT NULL,
      "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
      CONSTRAINT "PK_schema_meta_id" PRIMARY KEY ("id")
    )`,
  );
}

async function readMetaVersion(client: Client): Promise<number> {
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

async function writeMetaVersion(client: Client, version: number): Promise<void> {
  await client.query(
    `INSERT INTO "schema_meta" ("id", "version", "updated_at") VALUES (1, $1, now())
     ON CONFLICT ("id") DO UPDATE SET "version" = EXCLUDED."version", "updated_at" = now()`,
    [version],
  );
}

export async function getSchemaVersion(options: DatabaseConnectionOptions = {}): Promise<number> {
  const client = await connect({ ...options, retryAttempts: options.retryAttempts ?? 3 });
  try {
    return await readMetaVersion(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function runPendingMigrations(
  options: DatabaseConnectionOptions & { migrations?: SchemaMigration[] } = {},
): Promise<MigrationRunResult> {
  const migrations = [...(options.migrations ?? SCHEMA_MIGRATIONS)].sort((a, b) => a.version - b.version);
  const validationErrors = validateSchemaMigrations(migrations, SCHEMA_VERSION, MIN_SCHEMA_VERSION);
  if (validationErrors.length > 0) {
    throw new Error(`Некорректный набор миграций схемы: ${validationErrors.join('; ')}`);
  }
  const client = await connect(options);
  try {
    await ensureMetaTable(client);
    const fromVersion = await readMetaVersion(client);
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
        await writeMetaVersion(client, migration.version);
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
  const migrations = [...(options.migrations ?? SCHEMA_MIGRATIONS)].sort((a, b) => b.version - a.version);
  const client = await connect(options);
  try {
    const fromVersion = await readMetaVersion(client);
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
        await writeMetaVersion(client, migration.version - 1);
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
): boolean {
  const byVersion = new Map(migrations.map((migration) => [migration.version, migration]));
  for (let version = SCHEMA_VERSION; version > targetVersion; version -= 1) {
    const migration = byVersion.get(version);
    if (!migration || !migration.downSql || migration.downSql.length === 0) return false;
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
