import {
  evaluateApplySchema,
  evaluateRollbackSchema,
} from './release-manifest.mjs';

/**
 * Оркестрация apply релиза в runtime-супервизоре с учётом миграций схемы БД.
 *
 * Чистая относительно процесса логика: все побочные действия (остановка/
 * запуск backend, health-check, миграции, переключение phase) передаются
 * через зависимости, поэтому сценарии apply/rollback покрываются
 * unit-тестами без реального PostgreSQL/Express.
 *
 * Возвращает outcome:
 *   { ok: true, handle, schemaFrom, schemaTo, migrated }
 *   { ok: false, aborted?, error, handle? (rollback), rolledBackTo, rollbackAttempted,
 *     schemaFrom, schemaTo, migrationFailed, activeUntouched }
 */
export async function runApplyFlow(context) {
  const {
    release,
    previous = null,
    startedAt = new Date().toISOString(),
    log = () => {},
    isShuttingDown = () => false,
    getSchemaVersion = async () => 1,
    runMigrations = async () => ({ fromVersion: 0, toVersion: 0 }),
    rollbackSchemaTo = async () => ({ toVersion: 0 }),
    canRollbackSchemaTo = async () => false,
    onPhase = () => {},
    stopBackend = async () => {},
    spawnBackend = async () => ({ id: release.id }),
    waitHealth = async () => ({ ok: true }),
    killBackend = async () => {},
  } = context;

  let schemaFrom = 1;
  let schemaTo = 1;
  log(`apply: переключение ${previous?.id ?? '—'} -> ${release.id} (commit ${release.commit || '?'})`);

  try {
    // 1. Проверяем совместимость манифеста релиза с текущей схемой БД.
    const currentSchema = await getSchemaVersion();
    schemaFrom = Number.isInteger(currentSchema) ? currentSchema : 0;
    schemaTo = schemaFrom;
    const canRollbackSchema = await canRollbackSchemaTo(
      previous ? Math.max(1, previous.schemaVersion || 1) : 0,
    );
    const plan = evaluateApplySchema({
      release,
      currentSchemaVersion: schemaFrom,
      previousRelease: previous,
      canRollbackSchemaTo: canRollbackSchema,
    });
    if (!plan.ok) {
      return {
        ok: false,
        error: plan.error,
        rolledBackTo: null,
        rollbackAttempted: false,
        schemaFrom,
        schemaTo,
        migrationFailed: false,
        activeUntouched: true,
      };
    }

    // 2. Миграции схемы БД выполняются ДО остановки активного backend:
    // при ошибке миграции текущая версия продолжает работать.
    if (plan.needsMigration) {
      log(`apply: миграция схемы БД ${schemaFrom} -> ${plan.toVersion} перед запуском ${release.id}`);
      try {
        const migrated = await runMigrations(plan.toVersion);
        schemaTo = Number.isInteger(migrated?.toVersion) ? migrated.toVersion : plan.toVersion;
      } catch (error) {
        const message = `Ошибка миграции БД перед применением релиза ${release.id}: ${error?.message ?? error}`;
        log(message);
        return {
          ok: false,
          error: message,
          rolledBackTo: null,
          rollbackAttempted: false,
          schemaFrom,
          schemaTo,
          migrationFailed: true,
          activeUntouched: true,
        };
      }
      if (schemaTo < (release.minSchemaVersion || 1) || schemaTo > (release.schemaVersion || 1)) {
        return {
          ok: false,
          error:
            `После миграции схема БД версии ${schemaTo} несовместима с релизом ${release.id} ` +
            `(требуется ${release.minSchemaVersion || 1}..${release.schemaVersion || 1})`,
          rolledBackTo: null,
          rollbackAttempted: false,
          schemaFrom,
          schemaTo,
          migrationFailed: true,
          activeUntouched: true,
        };
      }
    }

    if (isShuttingDown()) {
      return { ok: false, aborted: true, error: 'Завершение работы', schemaFrom, schemaTo };
    }

    // 3. Останавливаем текущий backend и запускаем кандидата.
    await stopBackend();
    if (isShuttingDown()) {
      return { ok: false, aborted: true, error: 'Завершение работы', schemaFrom, schemaTo };
    }
    log(`apply: запуск backend ${release.id}`);
    const candidate = await spawnBackend(release);
    const health = await waitHealth(candidate);
    if (isShuttingDown()) {
      await killBackend(candidate, 'завершение работы');
      return { ok: false, aborted: true, error: 'Завершение работы', schemaFrom, schemaTo };
    }
    if (health.ok) {
      return {
        ok: true,
        handle: candidate,
        schemaFrom,
        schemaTo,
        migrated: Boolean(plan.needsMigration),
        startedAt,
      };
    }

    // 4. Кандидат не прошёл health-check — откат backend (и схемы при необходимости).
    log(`apply: релиз ${release.id} не прошёл health-check: ${health.error}`);
    await killBackend(candidate, 'health-check не пройден');

    let rollbackOk = false;
    let rollbackHandle = null;
    let rollbackError = '';
    let rollbackAttempted = false;
    if (previous) {
      rollbackAttempted = true;
      onPhase('rolling_back');
      log(`apply: откат на предыдущий релиз ${previous.id}`);
      try {
        const currentSchemaVersion = await getSchemaVersion();
        schemaTo = Number.isInteger(currentSchemaVersion) ? currentSchemaVersion : schemaTo;
      } catch {
        // используем последнюю известную версию схемы
      }
      const rollbackSchema = evaluateRollbackSchema(previous, schemaTo);
      let schemaReady = rollbackSchema.ok;
      if (!schemaReady) {
        log(`apply: ${rollbackSchema.reason}; пробую откат схемы БД`);
        try {
          const rolled = await rollbackSchemaTo(previous.schemaVersion || 1);
          schemaTo = Number.isInteger(rolled?.toVersion)
            ? rolled.toVersion
            : previous.schemaVersion || 1;
          const recheck = evaluateRollbackSchema(previous, schemaTo);
          schemaReady = recheck.ok;
          if (!schemaReady) rollbackError = recheck.reason;
        } catch (error) {
          rollbackError = `откат схемы БД не выполнен: ${error?.message ?? error}`;
        }
      }
      if (schemaReady) {
        const rollback = await spawnBackend(previous);
        const rollbackHealth = await waitHealth(rollback);
        if (rollbackHealth.ok && !isShuttingDown()) {
          rollbackOk = true;
          rollbackHandle = rollback;
          log(`apply: откат выполнен, активен релиз ${previous.id}`);
        } else {
          rollbackError = rollbackHealth.aborted ? 'завершение работы' : rollbackHealth.error;
          log(`apply: откат на ${previous.id} не удался: ${rollbackError}`);
          await killBackend(rollback, 'откат не удался');
        }
      } else {
        log(`apply: откат на ${previous.id} невозможен: ${rollbackError}`);
      }
    }

    const details =
      `Не удалось применить релиз ${release.id}: ${health.error}` +
      (previous
        ? rollbackOk
          ? `; выполнен откат на ${previous.id}`
          : `; откат на ${previous.id} не удался${rollbackError ? ` (${rollbackError})` : ''}`
        : '');
    return {
      ok: false,
      error: details,
      handle: rollbackHandle,
      rolledBackTo: rollbackOk && previous ? previous.id : null,
      rollbackAttempted,
      rollbackOk,
      schemaFrom,
      schemaTo,
      migrationFailed: false,
      activeUntouched: false,
    };
  } catch (error) {
    return {
      ok: false,
      error: `Ошибка применения релиза ${release.id}: ${error?.message ?? error}`,
      rolledBackTo: null,
      rollbackAttempted: false,
      schemaFrom,
      schemaTo,
      migrationFailed: false,
      activeUntouched: false,
    };
  }
}
