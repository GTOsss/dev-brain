#!/usr/bin/env node
/**
 * Перенос данных Dev Brain из PostgreSQL в SQLite.
 *
 * Используется при переходе на встроенную SQLite-БД (релиз 0.9.0): в новом
 * файле SQLite создаётся пользователь-администратор и проект, а старые сессии,
 * сообщения и запуски остаются в старом PostgreSQL.
 *
 * Скрипт идемпотентен:
 *  - существующие пользователи сопоставляются по username (owner_id сессий
 *    перепривязывается к пользователю из SQLite);
 *  - проекты сопоставляются по владельцу и пути (project_id перепривязывается);
 *  - сессии без существующего проекта в источнике пропускаются (проект был
 *    удалён раньше, такие сессии не показывались и в PostgreSQL-версии);
 *  - уже существующие записи (по id) не перезаписываются.
 *
 * Запуск:
 *   node scripts/migrate-postgres-to-sqlite.mjs
 *   node scripts/migrate-postgres-to-sqlite.mjs --sqlite data/dev-brain.sqlite
 *   node scripts/migrate-postgres-to-sqlite.mjs --dry-run
 *
 * Параметры PostgreSQL берутся из окружения (DB_HOST, DB_PORT, DB_USER,
 * DB_PASSWORD, DB_NAME) с теми же значениями по умолчанию, что и у сервера.
 */
import Database from 'better-sqlite3';
import pg from 'pg';
import path from 'path';

const { Client } = pg;

function parseArgs(argv) {
  const args = {
    sqlite: process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'dev-brain.sqlite'),
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || '5433'),
    user: process.env.DB_USER || 'dev_brain',
    password: process.env.DB_PASSWORD || 'dev_brain',
    database: process.env.DB_NAME || 'dev_brain',
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (!value) throw new Error(`Не указано значение для ${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--sqlite':
        args.sqlite = path.resolve(process.cwd(), next());
        break;
      case '--host':
        args.host = next();
        break;
      case '--port':
        args.port = Number(next());
        break;
      case '--user':
        args.user = next();
        break;
      case '--password':
        args.password = next();
        break;
      case '--database':
        args.database = next();
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--help':
      case '-h':
        args.help = true;
        break;
      default:
        throw new Error(`Неизвестный аргумент: ${arg}`);
    }
  }
  return args;
}

function normalizeTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return value.toISOString().replace('T', ' ').replace('Z', '');
  }
  const raw = String(value).trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?/);
  if (!match) return raw;
  const fraction = (match[3] ?? '').padEnd(3, '0').slice(0, 3);
  return `${match[1]} ${match[2]}.${fraction}`;
}

function serializeJson(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function normalizePath(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\\/]+/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function toSqliteBool(value) {
  if (value === true || value === 1 || value === '1' || value === 'true' || value === 't') return 1;
  return 0;
}

class DryRunRollback extends Error {
  constructor(resultStats) {
    super('dry-run');
    this.resultStats = resultStats;
  }
}

function printHelp() {
  console.log(`Перенос данных Dev Brain из PostgreSQL в SQLite

Использование:
  node scripts/migrate-postgres-to-sqlite.mjs [параметры]

Параметры:
  --sqlite <path>     путь к файлу SQLite (по умолчанию data/dev-brain.sqlite или DB_PATH)
  --host <host>       хост PostgreSQL (по умолчанию DB_HOST или localhost)
  --port <port>       порт PostgreSQL (по умолчанию DB_PORT или 5433)
  --user <user>       пользователь PostgreSQL (по умолчанию DB_USER или dev_brain)
  --password <pass>   пароль PostgreSQL (по умолчанию DB_PASSWORD или dev_brain)
  --database <name>   база PostgreSQL (по умолчанию DB_NAME или dev_brain)
  --dry-run           показать результат без записи в SQLite (транзакция откатывается)
  --help, -h          показать эту справку`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!Number.isInteger(args.port) || args.port <= 0) {
    throw new Error(`Некорректный порт PostgreSQL: ${args.port}`);
  }

  const client = new Client({
    host: args.host,
    port: args.port,
    user: args.user,
    password: args.password,
    database: args.database,
  });
  await client.connect();

  const db = new Database(args.sqlite);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');

    const sourceUsers = (
      await client.query(
        `SELECT id, username, password_hash, display_name, role, harness_enabled,
                harness_preset_id, created_at::text AS created_at
           FROM users
          ORDER BY created_at, id`,
      )
    ).rows;
    const sourceProjects = (
      await client.query(
        `SELECT id, name, path, owner_id, created_at::text AS created_at,
                updated_at::text AS updated_at
           FROM projects
          ORDER BY created_at, id`,
      )
    ).rows;
    const sourceSessions = (
      await client.query(
        `SELECT id, title, project_id, owner_id, harness_enabled, harness_preset_id,
                safe_mode, ro_mode, opencode_session_id, origin, worktree,
                worktree_disabled, preparation, unread,
                created_at::text AS created_at, updated_at::text AS updated_at
           FROM sessions
          ORDER BY created_at, id`,
      )
    ).rows;
    const sourceMessages = (
      await client.query(
        `SELECT id, session_id, role, content, actions, meta, created_at::text AS created_at
           FROM messages
          ORDER BY created_at, id`,
      )
    ).rows;
    const sourceRuns = (
      await client.query(
        `SELECT id, session_id, assistant_message_id, opencode_session_id, status,
                error, created_at::text AS created_at, updated_at::text AS updated_at,
                finished_at::text AS finished_at, sent_at, started_at
           FROM session_runs
          ORDER BY created_at, id`,
      )
    ).rows;

    const stats = {
      usersInserted: 0,
      usersMapped: 0,
      projectsInserted: 0,
      projectsMapped: 0,
      sessionsInserted: 0,
      sessionsExisting: 0,
      sessionsSkippedNoUser: 0,
      sessionsSkippedNoProject: 0,
      messagesInserted: 0,
      messagesExisting: 0,
      runsInserted: 0,
      runsExisting: 0,
      runsMarkedInterrupted: 0,
    };

    const insertUser = db.prepare(
      `INSERT OR IGNORE INTO users
        (id, username, password_hash, display_name, role, harness_enabled,
         harness_preset_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertProject = db.prepare(
      `INSERT OR IGNORE INTO projects
        (id, name, path, owner_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const insertSession = db.prepare(
      `INSERT OR IGNORE INTO sessions
        (id, title, project_id, owner_id, harness_enabled, harness_preset_id,
         safe_mode, ro_mode, opencode_session_id, origin, worktree,
         worktree_disabled, preparation, unread, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertMessage = db.prepare(
      `INSERT OR IGNORE INTO messages
        (id, session_id, role, content, actions, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertRun = db.prepare(
      `INSERT OR IGNORE INTO session_runs
        (id, session_id, assistant_message_id, opencode_session_id, status, error,
         created_at, updated_at, finished_at, sent_at, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const failStaleRun = db.prepare(
      `UPDATE session_runs
          SET status = 'failed',
              error = COALESCE(error, ?),
              updated_at = ?,
              finished_at = COALESCE(finished_at, ?)
        WHERE id = ? AND status IN ('starting', 'running')`,
    );

    const userMap = new Map();
    const projectMap = new Map();

    const run = db.transaction(() => {
      const targetUsers = db.prepare('SELECT id, username FROM users').all();
      const userByUsername = new Map(targetUsers.map((user) => [user.username, user.id]));
      const userIds = new Set(targetUsers.map((user) => user.id));

      for (const user of sourceUsers) {
        const existingId = userByUsername.get(user.username);
        if (existingId) {
          userMap.set(user.id, existingId);
          stats.usersMapped += 1;
          continue;
        }
        const id = user.id;
        const inserted = insertUser.run(
          id,
          user.username,
          user.password_hash,
          user.display_name,
          user.role,
          toSqliteBool(user.harness_enabled),
          user.harness_preset_id,
          normalizeTimestamp(user.created_at),
        );
        if (inserted.changes > 0) stats.usersInserted += 1;
        userByUsername.set(user.username, id);
        userIds.add(id);
        userMap.set(user.id, id);
      }

      const targetProjects = db.prepare('SELECT id, path, owner_id FROM projects').all();
      const projectByKey = new Map(
        targetProjects.map((project) => [
          `${project.owner_id}::${normalizePath(project.path)}`,
          project.id,
        ]),
      );
      const projectIds = new Set(targetProjects.map((project) => project.id));

      for (const project of sourceProjects) {
        const ownerId = userMap.get(project.owner_id) ?? project.owner_id;
        const key = `${ownerId}::${normalizePath(project.path)}`;
        const existingId = projectByKey.get(key);
        if (existingId) {
          projectMap.set(project.id, existingId);
          stats.projectsMapped += 1;
          continue;
        }
        const id = project.id;
        const inserted = insertProject.run(
          id,
          project.name,
          project.path,
          ownerId,
          normalizeTimestamp(project.created_at),
          normalizeTimestamp(project.updated_at),
        );
        if (inserted.changes > 0) stats.projectsInserted += 1;
        projectByKey.set(key, id);
        projectIds.add(id);
        projectMap.set(project.id, id);
      }

      const migratedSessionIds = new Set();
      for (const session of sourceSessions) {
        const ownerId = userMap.get(session.owner_id);
        if (!ownerId) {
          stats.sessionsSkippedNoUser += 1;
          continue;
        }
        const projectId = projectMap.get(session.project_id);
        if (!projectId) {
          stats.sessionsSkippedNoProject += 1;
          continue;
        }
        migratedSessionIds.add(session.id);
        const inserted = insertSession.run(
          session.id,
          session.title,
          projectId,
          ownerId,
          toSqliteBool(session.harness_enabled),
          session.harness_preset_id,
          toSqliteBool(session.safe_mode),
          toSqliteBool(session.ro_mode),
          session.opencode_session_id,
          serializeJson(session.origin),
          serializeJson(session.worktree),
          toSqliteBool(session.worktree_disabled),
          toSqliteBool(session.preparation),
          toSqliteBool(session.unread),
          normalizeTimestamp(session.created_at),
          normalizeTimestamp(session.updated_at),
        );
        if (inserted.changes > 0) stats.sessionsInserted += 1;
        else stats.sessionsExisting += 1;
      }

      const sessionsForMessages = new Set(
        db
          .prepare('SELECT id FROM sessions')
          .all()
          .map((row) => row.id)
          .filter((id) => migratedSessionIds.has(id)),
      );

      for (const message of sourceMessages) {
        if (!sessionsForMessages.has(message.session_id)) continue;
        const inserted = insertMessage.run(
          message.id,
          message.session_id,
          message.role,
          message.content,
          serializeJson(message.actions),
          serializeJson(message.meta),
          normalizeTimestamp(message.created_at),
        );
        if (inserted.changes > 0) stats.messagesInserted += 1;
        else stats.messagesExisting += 1;
      }

      const nowTimestamp = normalizeTimestamp(new Date().toISOString());
      for (const sessionRun of sourceRuns) {
        if (!sessionsForMessages.has(sessionRun.session_id)) continue;
        // В новом хранилище для старого прогона нет живого worker'а: активные
        // (starting/running) прогоны из PostgreSQL считаем прерванными, иначе
        // сессия навсегда останется с незавершённым запуском.
        const stale =
          sessionRun.status === 'starting' || sessionRun.status === 'running';
        const status = stale ? 'failed' : sessionRun.status;
        const error = stale
          ? sessionRun.error ||
            'Прогон прерван: данные перенесены из PostgreSQL в SQLite'
          : sessionRun.error;
        const finishedAt = stale
          ? normalizeTimestamp(sessionRun.finished_at) || nowTimestamp
          : normalizeTimestamp(sessionRun.finished_at);
        const inserted = insertRun.run(
          sessionRun.id,
          sessionRun.session_id,
          sessionRun.assistant_message_id,
          sessionRun.opencode_session_id,
          status,
          error,
          normalizeTimestamp(sessionRun.created_at),
          normalizeTimestamp(sessionRun.updated_at),
          finishedAt,
          sessionRun.sent_at,
          sessionRun.started_at,
        );
        if (inserted.changes > 0) {
          stats.runsInserted += 1;
        } else {
          stats.runsExisting += 1;
          const updated = failStaleRun.run(
            'Прогон прерван: данные перенесены из PostgreSQL в SQLite',
            nowTimestamp,
            nowTimestamp,
            sessionRun.id,
          );
          if (updated.changes > 0) stats.runsMarkedInterrupted += 1;
        }
      }

      if (args.dryRun) {
        throw new DryRunRollback(stats);
      }
    });

    let result = stats;
    try {
      run();
    } catch (error) {
      if (error instanceof DryRunRollback) {
        result = error.resultStats;
      } else {
        throw error;
      }
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          dryRun: args.dryRun,
          sqlite: args.sqlite,
          postgres: `${args.host}:${args.port}/${args.database}`,
          ...result,
        },
        null,
        2,
      ),
    );
  } finally {
    client.end().catch(() => undefined);
    db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
