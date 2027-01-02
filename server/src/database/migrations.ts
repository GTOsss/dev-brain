import schemaInfo from './schema-version.json';

/**
 * Контролируемые миграции схемы БД Dev Brain.
 *
 * Каждая миграция — набор SQL-инструкций и версия (целое >= 1). Версия схемы
 * хранится в таблице schema_meta и дублируется в manifest.json релиза
 * (schemaVersion/minSchemaVersion). baseline идемпотентна: на существующей БД,
 * созданной раньше через synchronize, она ничего не ломает и только фиксирует
 * версию схемы 1 в schema_meta.
 */
export interface SchemaMigration {
  version: number;
  name: string;
  upSql: string[];
  downSql?: string[];
}

export const SCHEMA_VERSION: number = schemaInfo.schemaVersion;
export const MIN_SCHEMA_VERSION: number = schemaInfo.minSchemaVersion;

const BASELINE_UP_SQL: string[] = [
  'CREATE EXTENSION IF NOT EXISTS "uuid-ossp"',
  `DO $$ BEGIN
    CREATE TYPE "users_role_enum" AS ENUM ('admin', 'user');
  EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `DO $$ BEGIN
    CREATE TYPE "messages_role_enum" AS ENUM ('user', 'assistant', 'system', 'tool');
  EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `DO $$ BEGIN
    CREATE TYPE "session_runs_status_enum" AS ENUM ('starting', 'running', 'completed', 'failed');
  EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  `CREATE TABLE IF NOT EXISTS "users" (
    "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
    "username" character varying NOT NULL,
    "password_hash" character varying NOT NULL,
    "display_name" character varying,
    "role" "users_role_enum" NOT NULL DEFAULT 'user',
    "harness_enabled" boolean NOT NULL DEFAULT true,
    "harness_preset_id" character varying,
    "created_at" TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT "PK_users_id" PRIMARY KEY ("id"),
    CONSTRAINT "UQ_users_username" UNIQUE ("username")
  )`,
  `CREATE TABLE IF NOT EXISTS "projects" (
    "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
    "name" character varying NOT NULL,
    "path" text NOT NULL,
    "owner_id" uuid NOT NULL,
    "created_at" TIMESTAMP NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT "PK_projects_id" PRIMARY KEY ("id"),
    CONSTRAINT "FK_projects_owner" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_projects_owner_path" ON "projects" ("owner_id", "path")`,
  `CREATE TABLE IF NOT EXISTS "sessions" (
    "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
    "title" character varying NOT NULL DEFAULT 'Новая сессия',
    "project_id" uuid NOT NULL,
    "owner_id" uuid NOT NULL,
    "harness_enabled" boolean NOT NULL DEFAULT true,
    "harness_preset_id" character varying,
    "safe_mode" boolean NOT NULL DEFAULT false,
    "ro_mode" boolean NOT NULL DEFAULT false,
    "opencode_session_id" character varying,
    "origin" jsonb,
    "worktree" jsonb,
    "worktree_disabled" boolean NOT NULL DEFAULT false,
    "preparation" boolean NOT NULL DEFAULT false,
    "unread" boolean NOT NULL DEFAULT false,
    "created_at" TIMESTAMP NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT "PK_sessions_id" PRIMARY KEY ("id"),
    CONSTRAINT "FK_sessions_project" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE,
    CONSTRAINT "FK_sessions_owner" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS "messages" (
    "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
    "session_id" uuid NOT NULL,
    "role" "messages_role_enum" NOT NULL DEFAULT 'user',
    "content" text NOT NULL,
    "actions" jsonb,
    "meta" jsonb,
    "created_at" TIMESTAMP NOT NULL DEFAULT now(),
    CONSTRAINT "PK_messages_id" PRIMARY KEY ("id"),
    CONSTRAINT "FK_messages_session" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS "session_runs" (
    "id" uuid NOT NULL,
    "session_id" uuid NOT NULL,
    "assistant_message_id" uuid NOT NULL,
    "opencode_session_id" character varying,
    "status" "session_runs_status_enum" NOT NULL DEFAULT 'starting',
    "error" text,
    "created_at" TIMESTAMP NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
    "finished_at" TIMESTAMP,
    CONSTRAINT "PK_session_runs_id" PRIMARY KEY ("id"),
    CONSTRAINT "FK_session_runs_session" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE
  )`,
];

const BASELINE_DOWN_SQL: string[] = [
  'DROP TABLE IF EXISTS "session_runs"',
  'DROP TABLE IF EXISTS "messages"',
  'DROP TABLE IF EXISTS "sessions"',
  'DROP TABLE IF EXISTS "projects"',
  'DROP TABLE IF EXISTS "users"',
  'DROP TYPE IF EXISTS "session_runs_status_enum"',
  'DROP TYPE IF EXISTS "messages_role_enum"',
  'DROP TYPE IF EXISTS "users_role_enum"',
];

const SESSION_RUN_TIMING_UP_SQL: string[] = [
  'ALTER TABLE "session_runs" ADD COLUMN IF NOT EXISTS "sent_at" double precision',
  'ALTER TABLE "session_runs" ADD COLUMN IF NOT EXISTS "started_at" double precision',
];

const SESSION_RUN_TIMING_DOWN_SQL: string[] = [
  'ALTER TABLE "session_runs" DROP COLUMN IF EXISTS "started_at"',
  'ALTER TABLE "session_runs" DROP COLUMN IF EXISTS "sent_at"',
];

export const SCHEMA_MIGRATIONS: SchemaMigration[] = [
  {
    version: 1,
    name: 'baseline',
    upSql: BASELINE_UP_SQL,
    downSql: BASELINE_DOWN_SQL,
  },
  {
    version: 2,
    name: 'session_run_timing',
    upSql: SESSION_RUN_TIMING_UP_SQL,
    downSql: SESSION_RUN_TIMING_DOWN_SQL,
  },
];

/**
 * Проверяет, что список миграций согласован с schema-version.json.
 * Используется тестами и раннером для защиты от рассинхрона манифеста и кода.
 */
export function validateSchemaMigrations(
  migrations: SchemaMigration[] = SCHEMA_MIGRATIONS,
  schemaVersion: number = SCHEMA_VERSION,
  minSchemaVersion: number = MIN_SCHEMA_VERSION,
): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
    errors.push(`schemaVersion должен быть целым >= 1 (получено ${schemaVersion})`);
  }
  if (!Number.isInteger(minSchemaVersion) || minSchemaVersion < 1) {
    errors.push(`minSchemaVersion должен быть целым >= 1 (получено ${minSchemaVersion})`);
  }
  if (minSchemaVersion > schemaVersion) {
    errors.push(`minSchemaVersion (${minSchemaVersion}) больше schemaVersion (${schemaVersion})`);
  }
  const versions = new Set<number>();
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      errors.push(`Некорректная версия миграции: ${migration.version}`);
      continue;
    }
    if (versions.has(migration.version)) {
      errors.push(`Дублирующаяся версия миграции: ${migration.version}`);
    }
    versions.add(migration.version);
    if (!migration.upSql || migration.upSql.length === 0) {
      errors.push(`Миграция ${migration.version} не содержит upSql`);
    }
  }
  for (let version = 1; version <= schemaVersion; version += 1) {
    if (!versions.has(version)) {
      errors.push(`Нет миграции для версии схемы ${version}`);
    }
  }
  if (versions.size > 0 && Math.max(...versions) !== schemaVersion) {
    errors.push(
      `Максимальная версия миграций (${Math.max(...versions)}) не совпадает со schemaVersion (${schemaVersion})`,
    );
  }
  return errors;
}
