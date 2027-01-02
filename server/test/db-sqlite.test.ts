import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DataSource } from 'typeorm';
import {
  getSchemaVersion,
  rollbackMigrationsTo,
  runPendingMigrations,
  canRollbackSchemaTo,
} from '../src/database/migrate';
import { resolveDbSettings } from '../src/database/db-config';
import { User, UserRole } from '../src/entities/user.entity';
import { Project } from '../src/entities/project.entity';
import { Session } from '../src/entities/session.entity';
import { Message, MessageRole } from '../src/entities/message.entity';
import { SessionRun, SessionRunStatus } from '../src/entities/session-run.entity';

function tempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-brain-sqlite-test-'));
  return {
    dir,
    env: {
      DB_DRIVER: 'sqlite',
      DATA_DIR: dir,
      DB_PATH: path.join(dir, 'test.sqlite'),
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('sqlite: настройки по умолчанию выбирают sqlite и путь в DATA_DIR', () => {
  const { env, cleanup } = tempEnv();
  try {
    const settings = resolveDbSettings(env);
    assert.equal(settings.driver, 'sqlite');
    assert.equal(settings.sqlitePath, env.DB_PATH);
    assert.equal(settings.dataDir, env.DATA_DIR);
    assert.equal(resolveDbSettings({ ...env, DB_DRIVER: 'postgres' }).driver, 'postgres');
  } finally {
    cleanup();
  }
});

test('sqlite: миграции создают схему, идемпотентны и откатываются', async () => {
  const { env, cleanup } = tempEnv();
  try {
    assert.equal(await getSchemaVersion({ env }), 0);

    const first = await runPendingMigrations({ env });
    assert.equal(first.fromVersion, 0);
    assert.equal(first.toVersion, 2);
    assert.deepEqual(first.applied, [1, 2]);
    assert.equal(await getSchemaVersion({ env }), 2);

    const second = await runPendingMigrations({ env });
    assert.equal(second.fromVersion, 2);
    assert.equal(second.toVersion, 2);
    assert.deepEqual(second.applied, []);

    const db = new Database(env.DB_PATH);
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const names = new Set(tables.map((t) => t.name));
      for (const table of ['users', 'projects', 'sessions', 'messages', 'session_runs', 'schema_meta']) {
        assert.equal(names.has(table), true, `нет таблицы ${table}`);
      }
      const runColumns = (db.prepare('PRAGMA table_info("session_runs")').all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      assert.equal(runColumns.includes('sent_at'), true);
      assert.equal(runColumns.includes('started_at'), true);
    } finally {
      db.close();
    }

    assert.equal(canRollbackSchemaTo(1), true);
    assert.equal(canRollbackSchemaTo(0), true);
    const rolledTo1 = await rollbackMigrationsTo(1, { env });
    assert.equal(rolledTo1.toVersion, 1);
    assert.deepEqual(rolledTo1.applied, [2]);
    const db1 = new Database(env.DB_PATH);
    try {
      const runColumns = (db1.prepare('PRAGMA table_info("session_runs")').all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      assert.equal(runColumns.includes('sent_at'), false);
    } finally {
      db1.close();
    }

    const rolledTo0 = await rollbackMigrationsTo(0, { env });
    assert.equal(rolledTo0.toVersion, 0);
    const reapply = await runPendingMigrations({ env });
    assert.equal(reapply.toVersion, 2);
  } finally {
    cleanup();
  }
});

test('sqlite: TypeORM-сущности читаются и пишутся с json/uuid/enum/float/datetime', async () => {
  const { env, cleanup } = tempEnv();
  try {
    await runPendingMigrations({ env });
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: env.DB_PATH,
      entities: [User, Project, Session, Message, SessionRun],
      synchronize: false,
      enableWAL: true,
      prepareDatabase: (db: { pragma: (sql: string) => unknown }) => {
        db.pragma('foreign_keys = ON');
      },
    });
    await ds.initialize();
    try {
      const users = ds.getRepository(User);
      const projects = ds.getRepository(Project);
      const sessions = ds.getRepository(Session);
      const messages = ds.getRepository(Message);
      const runs = ds.getRepository(SessionRun);

      const user = await users.save(
        users.create({
          username: 'admin',
          passwordHash: 'hash',
          displayName: 'Администратор',
          role: UserRole.ADMIN,
        }),
      );
      assert.match(user.id, /^[0-9a-f-]{36}$/);

      const project = await projects.save(
        projects.create({ name: 'Demo', path: '/tmp/demo', ownerId: user.id }),
      );
      const session = await sessions.save(
        sessions.create({
          title: 'Сессия',
          projectId: project.id,
          ownerId: user.id,
          origin: { type: 'user', meta: { nested: true, list: [1, 2, 3] } } as any,
          worktree: { enabled: true, branch: 'x', path: '/tmp/x' } as any,
        }),
      );
      const loadedSession = await sessions.findOneByOrFail({ id: session.id });
      assert.deepEqual(loadedSession.origin, { type: 'user', meta: { nested: true, list: [1, 2, 3] } });
      assert.deepEqual(loadedSession.worktree, { enabled: true, branch: 'x', path: '/tmp/x' });

      await messages.save(
        messages.create({
          sessionId: session.id,
          role: MessageRole.ASSISTANT,
          content: 'Ответ',
          actions: [{ id: 'a1', tool: 'read', status: 'completed', title: 'read' }] as any,
          meta: { files: ['a.ts'] } as any,
        }),
      );
      const loadedMessage = await messages.findOneByOrFail({ sessionId: session.id });
      assert.equal(loadedMessage.role, MessageRole.ASSISTANT);
      assert.equal(Array.isArray(loadedMessage.actions), true);
      assert.deepEqual(loadedMessage.meta, { files: ['a.ts'] });

      const run = await runs.save(
        runs.create({
          id: '00000000-0000-4000-8000-000000000001',
          sessionId: session.id,
          assistantMessageId: loadedMessage.id,
          status: SessionRunStatus.RUNNING,
          sentAt: 1700000000000,
          startedAt: 1700000000500.5,
          finishedAt: new Date('2027-01-01T00:00:00.000Z'),
        }),
      );
      const loadedRun = await runs.findOneByOrFail({ id: run.id });
      assert.equal(loadedRun.status, SessionRunStatus.RUNNING);
      assert.equal(loadedRun.sentAt, 1700000000000);
      assert.equal(Math.round((loadedRun.startedAt ?? 0) * 10), 17000000005005);
      assert.equal(loadedRun.finishedAt instanceof Date, true);
    } finally {
      await ds.destroy();
    }
  } finally {
    cleanup();
  }
});
