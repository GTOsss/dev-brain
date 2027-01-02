# Runtime-режим и обновление версии

Запуск Dev Brain из неизменяемых готовых релизов через долгоживущий супервизор-gateway,
переключение версии по `POST /runtime/apply` с health-check и откатом, а также клиентский
сценарий обновления в `Help → About`. Сборка релиза и правила версий/changelog — в
`.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`.

Связанные спеки: `.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`,
`.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`,
`.spec/4-рабочая-область/4-рабочая-область.md`.

## Функционал

- `npm run release` собирает неизменяемый релиз в `.dev-brain/releases/<id>/` с
  `manifest.json`, скомпилированным backend (`server/main.js`) и собранной статикой WebUI
  (`web/`); версия и релизные заметки готовятся по правилам `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`.
- `npm run runtime` (`dev:self`) поднимает супервизор (`scripts/runtime.mjs`): gateway на
  `WEB_PORT` (5173) со статикой активного релиза и проксированием `API/WebSocket`, backend-ребёнка
  на `API_PORT` (3001), control API `/runtime/*` (только loopback), периодический скан релизов,
  apply/rollback, перезапуск упавшего backend.
- `npm run runtime:desk` / `runtime:desk:app` поднимают desktop-окно (Tauri dev без Vite или
  собранный exe) против gateway, при необходимости запуская супервизор.
- `Help → About` в runtime-режиме показывает активный релиз и доступное обновление, кнопку
  «Обновить версию» / «Проверить обновления», подтверждение, блокирующий оверлей применения/отката,
  ошибку применения и один автоматический reload после успеха. Автоматического применения нет.
- Внешний updater (`scripts/updater.mjs`, `.dev-brain/runtime/config.json`/env): периодически
  и вручную (CLI `npm run update:check` или `POST /runtime/updater/check`) проверяет
  настраиваемый источник обновлений/канал, скачивает архив релиза, проверяет размер, `sha256`
  и Ed25519-подпись (при настроенном ключе), безопасно распаковывает `tar.gz` и атомарно
  публикует готовый релиз в `.dev-brain/releases/<id>/` как `source: "remote"`. Найденный
  релиз попадает в `/runtime/status.available` и About как обычное обновление; применяется
  только по кнопке.
- Схема БД обновляется контролируемыми миграциями (`server/src/database/`), а не
  `synchronize: true`: при apply до старта нового backend выполняются миграции релиза,
  проверяется совместимость `schemaVersion`/`minSchemaVersion`; несовместимый откат/даунгрейд
  запрещён, ошибка миграции не останавливает активный backend.
- Вне runtime-режима элементы обновления отключены, запросы `/runtime/*` не отправляются.
- Установленное Windows-приложение самодостаточно: Tauri-оболочка запускает встроенный
  Node.js/runtime из ресурсов, состояние живёт в `%LOCALAPPDATA%\Dev Brain` (`DEV_BRAIN_HOME`),
  БД — встроенная SQLite, Gateway/API слушают только `127.0.0.1`. `scripts/package.mjs`
  собирает локально NSIS+MSI-инсталлятор с встроенным runtime и публикует артефакты в
  GitHub Releases (`gh`), не коммитя их в git.
- Автосборки после merge и автообновления shell/установщика нет: shell обновляется
  переустановкой нового инсталлятора, runtime-релизы — штатным `/runtime/apply`/updater (см. ограничения).

## Карта кода

| Файл | Роль |
| --- | --- |
| `scripts/release.mjs` | CLI сборки релиза: args (`--channel` и др.), git-срез, версия/заметки, изолированная сборка во временный каталог, `manifest.json` (включая `channel`/`schemaVersion`/`minSchemaVersion`), атомарная публикация, запись `CHANGELOG.md`/`release-notes/*`/`package.json`, очистка старых релизов, лог `.dev-brain/logs/release-build.log` |
| `scripts/release-notes.mjs` | Помощники версионирования/заметок (подробно — `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`) |
| `scripts/release-manifest.mjs` | Чистые правила формата манифеста (старые манифесты без новых полей валидны), каналов/версий, совместимости схемы БД, `evaluateApplySchema`/`evaluateRollbackSchema` |
| `scripts/updater.mjs` | Внешний updater: конфиг источника/канала, получение метаданных, скачивание архива, проверка размера/`sha256`/Ed25519-подписи, безопасная распаковка `tar.gz`, атомарная публикация в `.dev-brain/releases/<id>/`, лог `.dev-brain/logs/updater.log`, CLI `check` |
| `scripts/runtime-apply.mjs` | Оркестрация apply/rollback с миграциями схемы и проверкой совместимости (зависимости процесса инжектируются; покрывается unit-тестами) |
| `scripts/runtime.mjs` | Супервизор: выбор активного релиза, скан/доступные обновления (с фильтром совместимости схемы), backend-ребёнок, health-check, crash-restart, gateway/прокси/статика (bind `WEB_HOST`, по умолчанию `127.0.0.1`), `/runtime/status`, `/runtime/releases`, `/runtime/apply`, `/runtime/updater/check`, apply/rollback с миграциями, периодический updater, состояние `.dev-brain/runtime/` и `.dev-brain/logs/runtime.log` (под `DEV_BRAIN_HOME`), копирование встроенных релизов/данных и desktop-конфиг (`JWT_SECRET`) |
| `scripts/desktop-entry.mjs` | Точка входа установленного desktop-приложения (запускается встроенным `node.exe`): пользовательский каталог состояния, переиспользование запущенного экземпляра по `enabled`/`/runtime/status`, подбор свободных портов, запуск `runtime.mjs` с `DEV_BRAIN_HOME`/`DEV_BRAIN_DESKTOP=1`/SQLite, вывод `DEV_BRAIN_READY <url>`, остановка дерева процессов |
| `scripts/package.mjs` | Сборка Windows-инсталлятора: release → staging самодостаточного runtime (`node.exe`, production-зависимости сервера, скрипты/gateway, релиз, паки/пресеты) → `tauri build` NSIS+MSI → `.dev-brain/installer/<version>/` с `SHA256SUMS.txt`/`release-info.json`/runtime-архивом; `--publish` публикует в GitHub Releases `v<version>` через `gh` |
| `server/src/database/db-config.ts` | Выбор диалекта БД (`DB_DRIVER`), пути SQLite (`DB_PATH`), каталога данных (`DATA_DIR`/`DEV_BRAIN_HOME`) и параметров PostgreSQL |
| `server/src/database/migrations.ts` | Диалект-независимые миграции: PostgreSQL `upSql`/`downSql` + SQLite `sqliteUpSql`/`sqliteDownSql` (baseline v1, timing v2) |
| `server/src/database/migrate.ts` | Единый раннер миграций для SQLite (`better-sqlite3`) и PostgreSQL (`pg`): `getSchemaVersion`, `runPendingMigrations`, `rollbackMigrationsTo`, `canRollbackSchemaTo`, CLI `--status`/`--rollback` |
| `server/src/database/schema-version.json` | Текущая `schemaVersion`/`minSchemaVersion` и список версий миграций; читается `release.mjs` для манифеста |
| `tests/updater.test.mjs` | Unit-тесты манифеста/совместимости схемы, updater (скачивание, sha256/подпись, структура, path traversal/symlink/каналы) и сценариев apply/rollback с миграциями |
| `server/test/db-sqlite.test.ts` | Unit-тесты SQLite: выбор диалекта/пути БД, миграции up/down/идемпотентность, TypeORM-сущности (uuid/json/enum/float/datetime) |
| `scripts/runtime-desk.mjs` | Запуск desktop-окна против runtime-gateway, ожидание готовности, старт/остановка супервизора при необходимости |
| `web/src-tauri/tauri.runtime.conf.json` | Tauri-конфиг `tauri dev` без Vite (`devUrl: http://127.0.0.1:5173`, пустой `beforeDevCommand`) |
| `web/src-tauri/src/lib.rs` | В `setup`: навигация на `DEV_BRAIN_DESKTOP_URL` (только loopback `http(s)`) или запуск встроенного runtime (`node.exe scripts/desktop-entry.mjs` из ресурсов), чтение `DEV_BRAIN_READY <url>`, навигация окна; завершение дерева процессов при закрытии окна/выходе (`taskkill /T /F` на Windows) |
| `web/src-tauri/tauri.conf.json` | Tauri-конфиг: цели бандла `nsis`+`msi`, `webviewInstallMode: downloadBootstrapper`, NSIS `installMode: currentUser`, иконки/окно |
| `web/src/modules/runtime/types.ts` | Типы `RuntimePhase`, `RuntimeRelease`, `RuntimeStatus`, `RuntimeLastApply`, `RuntimeApplyResponse`, `RuntimeReleaseNote` и др. |
| `web/src/modules/runtime/api.ts` | Same-origin запросы `/runtime/status`, `/runtime/releases`, `/runtime/apply` и строгие парсеры |
| `web/src/modules/runtime/store.ts` | Zustand `useRuntimeStore`: опрос, `applyRelease`, `requestUpdate`/`confirmUpdate`/`cancelUpdate`, pending в `sessionStorage`, один reload, ошибки |
| `web/src/modules/runtime/releases.ts` | `compareReleasesDesc`, `isReleaseNewer`, `selectAvailableUpdate` (правила выбора обновления) |
| `web/src/modules/runtime/format.ts` | `shortCommit`, `formatBuiltAt`, `describeRelease` |
| `web/src/modules/runtime/components/RuntimeConfirmDialog.tsx` | Мини-диалог подтверждения обновления по регламенту модальных окон 9-1.4 (фокус, `Tab`-ловушка, `Ctrl/Cmd+Enter`, подсказки) |
| `web/src/modules/runtime/components/RuntimeApplyOverlay.tsx` | Блокирующий полноэкранный оверлей `applying`/`rolling_back` |
| `web/src/modules/runtime/components/RuntimeErrorNotice.tsx` | Закрываемое уведомление об ошибке применения/отката |
| `web/src/modules/runtime/index.ts` | Реэкспорт стора, компонентов, помощников и типов |
| `web/src/app/layout/HelpMenu.tsx` | Кнопка Help и меню с пунктом About |
| `web/src/app/layout/AboutDialog.tsx` | Текущий релиз, блок «Обновления», секция Changelog (история — см. `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`) |
| `web/src/app/layout/AppLayout.tsx` | Монтаж `HelpMenu`, `RuntimeConfirmDialog`, `RuntimeApplyOverlay`, `RuntimeErrorNotice`; единственный `useRuntimeStore.start()`; блокировка глобальных хоткеев на время apply |
| `web/src/modules/sessions/store.ts` | Раздельные `connectionState`/`connectionError` и `actionError`; connection-ошибки не смешиваются с ошибками действий |
| `web/src/modules/sessions/components/AiSessionsPanel.tsx` | Скрытие мягкого connection-баннера во время `isRuntimeApplyInProgress` (по `connectionState`/`connectionError`) |
| `web/src/shared/api/config.ts` | Транспорт web/desktop: относительные URL через gateway в desktop-runtime |
| `package.json` | Скрипты `release`, `package:windows`/`publish:windows`, `runtime`/`dev:self`, `runtime:desk`/`dev:self:desk`, `runtime:desk:app`, `test:db` |
| `.dev-brain/releases/<id>/` | Сгенерированные релизы (gitignored): `manifest.json`, `server/`, `web/`; в установленном приложении — `<DEV_BRAIN_HOME>/.dev-brain/releases/` (встроенный релиз из ресурсов копируется туда при старте) |
| `.dev-brain/runtime/` | Состояние runtime (gitignored; в установленном приложении `<DEV_BRAIN_HOME>/.dev-brain/runtime/`): `active.json`, `status.json`, `enabled`, необязательный `config.json` (источник/канал внешнего updater) |
| `.dev-brain/logs/` | `release-build.log`, `runtime.log`, `updater.log` (gitignored; в установленном приложении — в `DEV_BRAIN_HOME`) |
| `.dev-brain/installer/<version>/` | Результат `scripts/package.mjs` (gitignored): установщики NSIS/MSI, `dev-brain-<version>-runtime.tar.gz`, `SHA256SUMS.txt`, `release-info.json` |
| `web/src-tauri/resources/runtime/` | Временные ресурсы Tauri на время `package.mjs` (gitignored): staging runtime; после сборки удаляется |
| `.github/workflows/windows-release.yml` | Опциональный workflow: `workflow_dispatch`/тег `v*` → `npm run publish:windows` с `GITHUB_TOKEN` |

## Как реализовано

### Сборка релиза (`scripts/release.mjs`)

- Аргументы (через `npm run release -- ...`): `--keep N` (по умолчанию 5, целое ≥ 1),
  `--reason manual|merge` (по умолчанию `manual`), `--session ID`, `--commit HASH` (только для
  лога; фактический HEAD берётся из git, расхождение печатается предупреждением), `--bump
  auto|major|minor|patch` (по умолчанию `auto`), `--version X.Y.Z`, `--help/-h`. Неизвестные
  аргументы/значения — ошибка с подсказкой использования и код 1.
- `id = <shortCommit>-<YYYYMMDD-HHmmss>` в UTC; при уже существующем каталоге добавляется
  суффикс `-2`, `-3`, … (`-1` не используется).
- Перед сборкой: чистятся оставшиеся `.tmp-*`; читаются HEAD/ветка, состояние релизов
  (`readReleasesState`), корневой `package.json` и URL репозитория; строится срез коммитов и
  считаются версия, `release-notes/<version>.md` (существующий непустой сохраняется), блок
  `CHANGELOG.md`, sidecar и новое содержимое `package.json` (см.
  `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`).
- Изолированная сборка в `.dev-brain/releases/.tmp-<id>/`:
  1. проверяется наличие `node_modules/typescript/bin/tsc` и `node_modules/vite/bin/vite.js`;
  2. `npm run build:core` (`packages/language-core/dist`);
  3. `tsc -p server/tsconfig.json --outDir <tmp>/server --incremental false`, проверка
     `<tmp>/server/main.js`;
  4. `tsc -p web/tsconfig.json --noEmit`;
  5. `vite build --outDir <tmp>/web --emptyOutDir` (cwd `web`), проверка `<tmp>/web/index.html`;
  6. проверка разрешения зависимостей из `<tmp>/server/main.js` через `createRequire`:
     резолвятся `@nestjs/core` и `@dev-brain/language-core` (через корневой `node_modules` /
     workspace-junction; `node_modules` в релиз не копируется);
  7. `manifest.json` пишется последним в `<tmp>`, затем каталог атомарно переименовывается в
     `.dev-brain/releases/<id>/` (`renameSync`).
- `manifest.json`: `id`, `version`, `commitHash`, `branch`, `builtAt` (ISO времени окончания
  сборки), `status: "ready"`, `changelog` (выбранный текст `release-notes/<version>.md`),
  `artifacts: { server: "server", web: "web" }`, `source: "local"`.
- После публикации каталога записываются `CHANGELOG.md`, `release-notes/<version>.md` (если
  отсутствовал/пуст), `release-notes/<version>.json`, корневой `package.json`; при ошибке записи
  файлы откатываются, а каталог релиза удаляется. При любой ошибке временный каталог удаляется,
  `ready`-релиз не остаётся, скрипт печатает шаг/stderr и завершается с кодом 1.
- `--channel stable|beta` (по умолчанию `stable`); в `manifest.json` также пишутся
  `schemaVersion`/`minSchemaVersion` из `server/src/database/schema-version.json`.
- Очистка (`cleanupOldReleases`): готовые релизы (`manifest.status === "ready"`) сортируются по
  `builtAt` desc, затем `id` desc; сохраняются N последних, текущий публикуемый релиз и активный
  релиз из `.dev-brain/runtime/active.json` (даже если он старше N). Каталоги без `manifest.json`,
  не-ready и `.tmp-*` не удаляются.
- Лог попыток — `.dev-brain/logs/release-build.log` (JSON Lines). Успех: `time`, `startedAt`,
  `finishedAt`, `id`, `version`, `commit`, `shortCommit`, `branch`, `reason`, `sessionId`,
  `requestedCommit`, `durationMs`, `result: "success"`, `error: null`, `stderr` (последние 64 КБ
  собранного stderr шагов), `removedReleases`. Ошибка добавляет `step` и `error`/stderr. Сетевых
  вызовов GitHub нет; публикация тега/GitHub Release — внешний ручной шаг.

### Формат релиза, активный релиз и доступные обновления

- Релиз (`inspectRelease` в `scripts/runtime.mjs`): каталог `.dev-brain/releases/<id>/` (id без
  `/`, `\`, `.`, `..`), `manifest.json` — валидный объект. Используются:
  `manifest.id` (иначе имя каталога), `artifacts.server`/`artifacts.web` (строки, иначе
  `server`/`web`), `commitHash` (или `commit`), `branch`, `builtAt`, `version` (непустая строка),
  `changelog` (приоритетно свежий непустой `release-notes/<version>.md`, иначе
  `manifest.changelog`). Готовым (`ready`) релиз считается только при `manifest.status === "ready"`
  и наличии `<artifacts.server>/main.js`; иначе возвращается причина (`reason`).
- Скан `scanReadyReleases` игнорирует скрытые каталоги, собирает ready-релизы и сортирует
  `compareReleasesDesc`: `builtAt` desc (невалидная/пустая дата = 0), при равенстве — `id`
  desc через `localeCompare`.
- При старте `chooseInitialRelease`: если `active.json.releaseId` найден среди ready — берётся
  он; иначе последний ready (первый в отсортированном списке); `active.json` нормализуется под
  выбранный релиз (`releaseId`, `commit`, `updatedAt`). Если ready-релизов нет — сообщение с
  подсказкой `npm run release` и выход с кодом 1.
- `available` в статусе — все ready-релизы, кроме активного (по `id`), в порядке
  `compareReleasesDesc`. Список обновляется периодическим сканом каждые 5 с и при
  `GET /runtime/status`; при изменении статус перезаписывается. Авто-применения нет.
- Публичный объект релиза (`toPublicRelease`) всегда содержит `id`, `commit`, `builtAt`,
  `branch`; `version`/`changelog` и опциональные `channel`/`source`/`schemaVersion`/
  `minSchemaVersion` добавляются только при наличии валидных значений. Старые манифесты без
  новых полей продолжают работать.
- Формат манифеста (`scripts/release-manifest.mjs`):
  - локальный релиз: `id`, `version`, `commitHash`, `branch`, `builtAt`, `status`, `changelog`,
    `artifacts: { server: "server", web: "web" }`, `source: "local"`, `channel`,
    `schemaVersion`, `minSchemaVersion`;
  - удалённый релиз (`source: "remote"`): дополнительно обязательны `channel`, `archiveUrl`
    (http/https, может быть относительным в feed и резолвится от URL метаданных),
    `archiveSize` (целое > 0, байты), `sha256` (hex 64), `builtAt` (ISO-дата) и `version`
    (валидный semver); `signature` — Ed25519-подпись (base64) сырых байтов архива. При
    настроенном ключе проверки неподписанный/невалидно подписанный релиз отклоняется;
  - обратная совместимость: отсутствующие `source`/`channel`/`schemaVersion`/
    `minSchemaVersion` трактуются как `local`/`stable`/`1`/`1`; некорректные значения делают
    релиз не-ready (с причиной в `inspectRelease`) или отклоняются валидатором внешнего feed.
- Каналы и версии: конфиг задаёт один канал (`stable` по умолчанию или `beta`); feed может
  отдавать один манифест или `{ releases: [...] }` (выбирается максимальная semver-версия
  подходящего канала). Манифест с другим `channel` отклоняется. Prerelease-версии
  допустимы только в канале `beta`; в `stable` отклоняются. Обновлением в UI считается
  только релиз строго новее активного по `compareReleasesDesc`.

### Внешний updater (`scripts/updater.mjs`)

- Конфиг: `.dev-brain/runtime/config.json` — секция `updater` (или плоский объект) с полями
  `url` (синоним `feedUrl`, http/https URL метаданных), `channel` (`stable`/`beta`, по
  умолчанию `stable`), `checkIntervalMs` (целое >= 1000, по умолчанию 6 ч),
  `timeoutMs` (по умолчанию 15000), `publicKey` (PEM-строка или путь к PEM-файлу
  Ed25519), `maxArchiveBytes` (по умолчанию 512 МБ). Env-переопределения:
  `DEV_BRAIN_UPDATER_URL`/`DEV_BRAIN_UPDATER_FEED_URL`, `DEV_BRAIN_UPDATER_CHANNEL`,
  `DEV_BRAIN_UPDATER_INTERVAL_MS`, `DEV_BRAIN_UPDATER_TIMEOUT_MS`,
  `DEV_BRAIN_UPDATER_PUBLIC_KEY`. Без URL (и без env) внешняя проверка отключена; ошибка
  конфига отключает проверку и пишется в лог/статус `updater.lastError`.
- Протокол проверки: GET метаданных (таймаут, ошибки HTTP/JSON → ошибка в лог, релиз не
  публикуется) → выбор/валидация удалённого манифеста → если релиз с таким `id` уже
  опубликован локально (`manifest.json` в `.dev-brain/releases/<id>/`) — `already-present`
  без скачивания → скачивание архива (проверка `Content-Length` и фактического размера
  против `archiveSize`, лимит `maxArchiveBytes`) → `sha256` → проверка Ed25519-подписи
  (если настроен `publicKey`) → безопасная распаковка `tar.gz` во временный каталог
  `.dev-brain/releases/.tmp-updater-*` → проверка структуры (`manifest.json`, совпадение
  `id`/`version` с feed, `server/main.js`, `web/index.html`, артефакты `server/`/`web/`) →
  канонический `manifest.json` (`status: "ready"`, `source: "remote"`) пишется последним →
  атомарный `rename` в `.dev-brain/releases/<id>/`. При любой ошибке `.tmp-*` удаляется,
  ready-релиз не остаётся; старые `.tmp-updater-*` чистятся.
- Безопасность распаковки: только обычные файлы и каталоги tar; symlink/hardlink/спецфайлы
  запрещены; абсолютные пути, `..`, обратные слэши и выход за каталог распаковки запрещены;
  лимиты на распакованный размер и число записей (защита от zip-бомбы). Архивы — `tar.gz`
  (`.tgz`).
- Лог: `.dev-brain/logs/updater.log` (строки с ISO-временем/уровнем) и дублирование в
  `runtime.log` при вызове из супервизора; ошибки не роняют супервизор и не меняют `phase`.
- Запуск: CLI `node scripts/updater.mjs check` / `npm run update:check` (печатает JSON
  результата, код 1 при ошибке); в runtime — периодически по `checkIntervalMs` (первая
  проверка через `min(2 с, interval)` после старта и после каждой проверки планируется
  следующая) и вручную `POST /runtime/updater/check` (loopback-only, single-flight:
  `202 { accepted: true, status }` или `202 { accepted: false, inProgress: true, status }`;
  не настроено → `400 { error, status }`). Состояние в `/runtime/status.updater`:
  `{ configured, enabled, channel, checking, lastCheckAt, lastResult: { ok, status,
  releaseId, skipped } | null, lastError, nextCheckAt }` — новые опциональные поля;
  клиентский `parseRuntimeStatus` их читает мягко и не ломается на старом статусе.
  После публикации релиза runtime обновляет `available` и `status.json`.
- UI-правило доступного обновления (`selectAvailableUpdate` в
  `web/src/modules/runtime/releases.ts`): выбирается самый новый релиз из `available`, который
  строго новее активного по тем же правилам `compareReleasesDesc` (если активного нет — самый
  новый из `available`). Более старые или равные активному релизы обновлением не считаются;
  даунгрейд через UI невозможен. При этом сам `POST /runtime/apply` принимает любой
  ready-неактивный релиз (в том числе более старый) — ограничение только клиентское.

### Gateway и backend-ребёнок

- Gateway — Express в процессе супервизора на `WEB_PORT` и `WEB_HOST` (по умолчанию
  `127.0.0.1`; в desktop/установленном приложении всегда loopback). Он продолжает работать во время
  остановки/запуска/отката backend:
  - `/runtime/*` обслуживается control API (см. ниже);
  - `/api`, `/socket.io`, `/ws` проксируются через `http-proxy-middleware` на
    `http://127.0.0.1:${API_PORT}` (`ws: true`, `changeOrigin: true`). Прокси монтируется на
    корень с `pathFilter`, чтобы Express не срезал префикс `/api` из `req.url`. При ошибке
    прокси клиент получает `502` JSON `{ statusCode: 502, message }` (ошибка в лог пишется не
    чаще раза в 5 с; если заголовки уже отправлены — просто `res.end()`);
  - статика WebUI раздаётся из `artifacts.web` активного релиза через `express.static` с кэшем
    middleware по ключу `<dir>|<webRel>`; `activeRelease` читается на каждый запрос, поэтому после
    успешного apply gateway без рестарта отдаёт новый релиз;
  - SPA-fallback: для `GET`/`HEAD` отдаётся `index.html` активного релиза через
    `res.sendFile('index.html', { root: webDir })` (root обязателен: путь в `.dev-brain` содержит
    сегмент с точкой и без root считается dotfile → 404). Если активного релиза нет — `503` с
    подсказкой `npm run release`; если нет `index.html` — `503`; прочее — `404 Not found`.
  - Невалидный JSON тела `/runtime/*` даёт `400 { error: "Некорректный JSON в теле запроса" }`,
    прочие ошибки middleware — `500`.
- Backend-ребёнок запускается как `node <release.entry>` (`process.execPath`, `stdio:
  ['ignore','pipe','pipe']`, `cwd` = корень ресурсов/репозитория). Окружение: `.env` из
  `DEV_BRAIN_HOME` (или корня репозитория), поверх `process.env`, поверх принудительно:
  `NODE_ENV=production`, `DEV_BRAIN_STATIC_WEB=0` (встроенный `static-web.ts` не занимает 5173),
  `API_PORT`, `WEB_PORT`, `DATA_DIR` (по умолчанию `<stateRoot>/data`, где `stateRoot` —
  `DEV_BRAIN_HOME` или корень репозитория), `DEV_BRAIN_ROOT` (корень ресурсов), `NODE_PATH`
  с `node_modules` ресурсов (и `server/node_modules` в dev) — чтобы backend и `migrate.js`
  релиза находили зависимости; в desktop-режиме (`DEV_BRAIN_DESKTOP=1`) дополнительно
  `DEV_BRAIN_DESKTOP=1`, `API_HOST=127.0.0.1`, `DB_DRIVER=sqlite` и `JWT_SECRET` из
  `<stateRoot>/config.json` (генерируется при первом старте).
  `stdout`/`stderr` транслируются в консоль с префиксом `[backend <id>]`; последние 20 строк
  хранятся в `handle.tail`, в сообщения об ошибках попадают последние 5.
- Проверка готовности: `GET http://127.0.0.1:${API_PORT}/api/health` каждые 300 мс; каждый запрос
  прерывается через 2 с; общий таймаут `RUNTIME_HEALTH_TIMEOUT_MS` (45000 мс). Цикл также
  проверяет, что процесс жив, и поддерживает `abortFn` (завершение/применение). При выходе
  ребёнка до health возвращается код/сигнал и хвост вывода.
- Остановка backend (`killBackendHandle`): ожидание `exit` с жёстким таймаутом 6 с и опросом
  каждые 50 мс; на Windows `taskkill /PID <pid> /T /F`, на POSIX `SIGTERM` и через 3 с `SIGKILL`.
  При apply дополнительно ждётся закрытие `API_PORT` (до 5 с; при неудачном запуске/откате 2 с).
- При неожиданном завершении supervised-активного backend (не `shuttingDown`, не `applying`, не
  `stopping`, этот же handle) `handleUnexpectedExit` ставит `phase: "failed"`, `error` с
  кодом/сигналом и хвостом, пишет статус и планирует перезапуск того же релиза через
  `crashBackoffMs` (стартует с 1 с, удваивается до 30 с). Перезапуск выполняется под мьютексом:
  `phase: "starting"` → spawn → health; успех: supervised/activeBackend, `crashBackoffMs = 1000`,
  `phase: "idle"`, `error: null`; неудача: убить, `phase: "failed"` и снова запланировать.
- Первичный запуск (`runInitialStart`) тоже повторяет попытки с задержкой 1→2→…→30 с, пока не
  получится `health ok` (или не начнётся apply/остановка).
- Все операции запуска/остановки/apply/restart сериализуются promise-мьютексом
  (`withBackendLock`).

### Схема БД, миграции и совместимость при apply

- Схема БД обновляется только контролируемыми миграциями (`server/src/database/`):
  TypeORM подключается с `synchronize: false`; `app.module.ts` перед созданием
  подключения вызывает `runPendingMigrations()` (в dev и production одинаково). Baseline-миграция
  версии 1 идемпотентна (`CREATE TABLE/INDEX IF NOT EXISTS`, типы в `DO`-блоках) и
  безопасна для существующей БД, созданной ранее через `synchronize`. Версия схемы
  хранится в таблице `schema_meta` (`id = 1`, `version`, `updated_at`); каждая миграция
  выполняется в транзакции (`BEGIN`/`COMMIT`, при ошибке `ROLLBACK` и версия не меняется).
- `server/src/database/schema-version.json`: `schemaVersion` (максимальная версия схемы,
  до которой поднимает БД этот релиз) и `minSchemaVersion` (минимальная версия схемы,
  с которой совместим код релиза). Оба значения попадают в `manifest.json` при
  `npm run release`; старые манифесты без полей считаются вердией 1/1.
- Совместимость релиза со схемой: `minSchemaVersion <= schema <= schemaVersion`.
  - Даунгрейд схемы запрещён: `POST /runtime/apply` отклоняет релиз с `schemaVersion`
    меньше текущей схемы (синхронно `400`, если известно, иначе в `runApply` до остановки
    backend; `lastApply.ok: false` с понятной ошибкой).
  - `available`/`scan` фильтрует релизы, неприменимые к текущей схеме (даунгрейд).
  - Если релиз поднимает схему (`schemaVersion > current`), runtime перед остановкой
    активного backend загружает `server/database/migrate.js` целевого релиза и выполняет
    `runPendingMigrations` (в транзакциях). Ошибка миграции оставляет активный backend
    работать: `phase: "failed"`, `error`/`lastApply.error` с причиной, `activeRelease`
    не меняется. Перед миграцией проверяется, что предыдущий активный релиз совместим с
    новой схемой или целевой релиз поддерживает откат схемы (`canRollbackSchemaTo`);
    иначе применение отклоняется до миграции/остановки backend.
  - При неудачном health-check кандидата: если предыдущий релиз совместим с текущей схемой —
    обычный откат backend; если нет — runtime откатывает схему через `rollbackMigrationsTo`
    (down-миграции целевого релиза) и только затем поднимает предыдущий backend. Если откат
    схемы невозможен/не удался, предыдущий backend не запускается (ошибка с причиной в
    `error`/`lastApply`, crash-restart предыдущего не планируется).
  - После успешного apply версия схемы сохраняется в памяти супервизора (`knownSchemaVersion`),
    при старте читается из активного релиза (`refreshKnownSchemaVersion`); если модуль
    миграций у старого релиза отсутствует, используется `manifest.schemaVersion`.

### Control API `/runtime/*`, apply/rollback и состояние

- Доступ к `/runtime/*` разрешён только loopback-адресам сокета (`127.0.0.1`, `::1`,
  `::ffff:127.0.0.1`); остальным — `403 { error }`. CORS не настроен; `express.json` для
  `/runtime` с лимитом 64 КБ; неизвестный маршрут `/runtime/*` — `404 { error }`.
- `GET /runtime/status`: обновляет `available`, при изменении пишет статус; возвращает:
  ```json
  {
    "runtime": true,
    "phase": "idle | starting | applying | rolling_back | failed",
    "active": { "id": "...", "commit": "...", "builtAt": "...", "branch": "...", "version": "...", "changelog": "..." },
    "available": [ ... ],
    "error": "текст последней ошибки | null",
    "lastApply": {
      "releaseId": "...", "ok": true, "rolledBackTo": null,
      "error": null, "startedAt": "...", "finishedAt": "..."
    },
    "reloadRequired": false,
    "target": { ... } | null,
    "updater": {
      "configured": true, "enabled": true, "channel": "stable", "checking": false,
      "lastCheckAt": "...", "lastResult": { "ok": true, "status": "published", "releaseId": "...", "skipped": false },
      "lastError": null, "nextCheckAt": "..."
    },
    "updatedAt": "..."
  }
  ```
  `updater` — опциональное дополнение к статусу (старые парсеры/клиенты без него работают);
  `POST /runtime/updater/check` — ручной запуск внешней проверки (см. «Внешний updater»).
  `version`/`changelog` в публичных релизах присутствуют только при наличии непустых строк;
  `lastApply` равен `null` до первого apply; `target` — применяемый релиз во время
  `applying`/`rolling_back` (иначе `null`); `reloadRequired` выставляется `true` после успешного
  apply и сбрасывается в начале следующего apply (в UI триггером reload не является). Тот же
  объект атомарно пишется в `.dev-brain/runtime/status.json`.
- `GET /runtime/releases` — история релизов для About (loopback-only; контракт и формат —
  `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`).
- `POST /runtime/apply` с телом `{ "releaseId": "<id>" }`:
  - если уже идёт apply (`applying === true` или фаза `applying`/`rolling_back`) —
    single-flight: `202 { accepted: false, inProgress: true, status }` без второго перезапуска
    (проверяется до валидации тела);
  - пустой/нестроковый `releaseId` → `400`; нет каталога → `404`; `inspectRelease` вернул другой
    `id`, чем запрошен, или релиз не `ready` → `400` с причиной; релиз уже активен →
    `200 { accepted: false, alreadyActive: true, status }`;
  - иначе синхронно выставляются `applying = true`, очищается запланированный crash-restart,
    `phase: "applying"`, `target = релиз`, `error: null`, `reloadRequired: false`, статус
    пишется на диск и сразу возвращается `202 { accepted: true, status }`; переключение идёт
    асинхронно (`void runApply`).
- Сценарий `runApply` (под мьютексом, `startedAt` в начале; оркестрация —
  `scripts/runtime-apply.mjs`):
  0. Прочитать текущую версию схемы БД (модуль `migrate.js` релиза/известная), проверить
     совместимость (`evaluateApplySchema`), при необходимости выполнить миграции до
     `schemaVersion` релиза (до остановки backend; ошибка → `phase: "failed"` и активный
     backend продолжает работать), проверить `canRollbackSchemaTo` для несовместимого с
     новой схемой предыдущего релиза.
  1. Остановить текущий backend (убить дерево, дождаться закрытия порта) и запустить backend
     кандидата, дождаться health.
  2. Успех: кандидат становится supervised/activeBackend, `activeRelease` = новый релиз,
     обновляются `.dev-brain/runtime/active.json` (`releaseId`, `commit`, `updatedAt`) и список
     `available` (новый активный исключается), `phase: "idle"`, `error: null`,
     `reloadRequired: true`, `target: null`, `lastApply = { releaseId, ok: true,
     rolledBackTo: null, error: null, startedAt, finishedAt }`, статус пишется.
  3. Неудача health-check: убить кандидата, дождаться закрытия порта. Если был предыдущий
     активный релиз — `phase: "rolling_back"`, `target` остаётся кандидатом, статус пишется;
     при необходимости (схема после миграции несовместима с предыдущим релизом) выполнить
     откат схемы down-миграциями целевого релиза; запустить backend предыдущего релиза и
     проверить health (файлы старого релиза не удаляются, `active.json` не меняется). При
     успешном откате `lastApply.rolledBackTo = previous.id`;
     при неудачном — откат завершается ошибкой. Итог: `phase: "failed"`, `error` = причина
     отказа кандидата + факт/ошибка отката, `reloadRequired: false`, `target: null`,
     `lastApply = { releaseId кандидата, ok: false, rolledBackTo | null, error, startedAt,
     finishedAt }`. Если откат не удался и есть предыдущий релиз — планируется crash-restart
     предыдущего. `activeRelease`/`active.json` при этом не меняются.
  4. Исключение в процессе: `phase: "failed"`, `error`, `target: null`, `lastApply` с `ok: false`
     и `rolledBackTo: null`, статус пишется.
  5. В `finally` всегда `applying = false`.
- Файлы состояния в `.dev-brain/runtime/` (в установленном приложении — в
  `<DEV_BRAIN_HOME>/.dev-brain/runtime/`): `active.json` (`releaseId`, `commit`,
  `updatedAt`), `status.json` (объект статуса выше, атомарная запись через временный файл),
  `enabled` (JSON `{ enabled: true, pid, startedAt, webPort, apiPort }`, создаётся при старте и
  удаляется при штатной остановке/ошибке старта; используется `runtime-desk.mjs`,
  `desktop-entry.mjs` и внешними проверками). Лог событий — `.dev-brain/logs/runtime.log`
  (строки с ISO-временем, `[runtime]`, уровнем). При старте gateway-ошибка на порту →
  `removeEnabledMarker`, `phase: "failed"`, ошибка в статусе, выход с кодом 1.
- Остановка: SIGINT/SIGTERM (и SIGBREAK на Windows) вызывают `shutdown`: снимаются таймеры
  restart/scan, закрывается gateway (не дольше 1 с), убиваются все backend-хэндлы, удаляется
  `enabled`, `phase: "idle"`, `target: null`, статус пишется, выход. На `process.exit` дополнительно
  синхронно убиваются оставшиеся дети и удаляется `enabled`. `unhandledRejection` пишется в лог.
- Код супервизора (`scripts/runtime.mjs`) загружается в память при старте: apply меняет только
  backend-ребёнка и статику WebUI. Изменения `scripts/runtime.mjs` (новые маршруты/поля
  `/runtime/*`) вступают в силу только после перезапуска процесса runtime; старый gateway может
  отвечать `404` на новый маршрут даже с применённым новым релизом.

### Установленное desktop-приложение и инсталлятор

- `scripts/package.mjs` (`npm run package:windows` / `npm run publish:windows`): при
  необходимости запускает `scripts/release.mjs`, выбирает готовый релиз (`--release-id`/версию
  из `package.json`), собирает `web/dist` (`build:core` + `build:front`) и staging runtime в
  `.dev-brain/package/runtime/`: `node.exe`, production-зависимости сервера через изолированный
  `npm install --omit=dev` (включая `@nestjs/*`, `express`, `http-proxy-middleware`,
  `better-sqlite3`, `@vtsls/language-server`, `@vscode/tree-sitter-wasm`, `typescript`;
  `better-sqlite3` держится в пределах `^12`, совместимых с peer-диапазоном TypeORM),
  `scripts/{runtime,runtime-apply,release-manifest,release-notes,updater,desktop-entry}.mjs`,
  `release-notes/`, `language-packs/`, `data/*.json`, `packages/language-core` и
  `releases/<id>/{manifest.json,server,web}`. Обязательные файлы (включая имя `node.exe`/`node`
  по платформе) проверяются до сборки Tauri.
- Tauri-сборка использует временный конфиг `web/src-tauri/tauri.package.conf.json`
  (`version` из релиза/`package.json` и `bundle.resources: { "resources/runtime/": "runtime/" }`),
  ресурсы копируются в `web/src-tauri/resources/runtime` и удаляются после `tauri build`.
  Цели — `nsis` и `msi`; `tauri.conf.json` задаёт `webviewInstallMode: downloadBootstrapper`
  и NSIS `installMode: currentUser`. Подпись кода не подключена (MVP), закладывается
  стандартными настройками `bundle.windows` Tauri.
- Результат: `.dev-brain/installer/<version>/` с `*-setup.exe`, `*.msi`,
  `dev-brain-<version>-runtime.tar.gz` (если доступен `tar`), `SHA256SUMS.txt`,
  `release-info.json`. `--publish` через `gh release view/create/upload` публикует их по тегу
  `v<version>` (beta — с `--prerelease`); если тег уже есть, файлы догружаются `--clobber`.
  В git артефакты не попадают (`.dev-brain/` в `.gitignore`, `web/src-tauri/resources/` тоже).
- В установленном приложении ресурсы (только чтение) содержат тот же runtime-каталог;
  `web/src-tauri/src/lib.rs` находит его (`resource_dir/runtime`, `resource_dir/resources/runtime`
  и соседние варианты; override — `DEV_BRAIN_RUNTIME_DIR`), запускает
  `<runtime>/node.exe scripts/desktop-entry.mjs` и по строке `DEV_BRAIN_READY <url>` навигирует
  окно на loopback-URL. Пути от `resource_dir()` на Windows приходят канонизированными с
  verbatim-префиксом `\\?\`; оболочка снимает его перед проверкой/запуском, иначе Node.js не
  принимает путь скрипта (`EISDIR: lstat 'C:'`) и backend не стартует. Без
  `DEV_BRAIN_DESKTOP_URL` и без ресурсов (обычный `tauri dev`) окно
  грузит devUrl/встроенный `web/dist` как раньше.
- `scripts/desktop-entry.mjs`: состояние — `%LOCALAPPDATA%\Dev Brain` (`DEV_BRAIN_HOME`; Linux —
  `$XDG_DATA_HOME/dev-brain`, macOS — `Application Support/Dev Brain`); если
  `.dev-brain/runtime/enabled` указывает на живой `GET /runtime/status`, печатает его URL и не
  поднимает второй runtime (single instance); иначе перебирает до 25 пар свободных портов от
  `WEB_PORT`/`API_PORT`, спавнит `runtime.mjs` с `DEV_BRAIN_HOME`, `DEV_BRAIN_DESKTOP=1`,
  `DB_DRIVER=sqlite`, `DB_PATH=<home>/data/dev-brain.sqlite`, `DATA_DIR=<home>/data`,
  `WEB_HOST/API_HOST=127.0.0.1`, `NODE_PATH=<runtime>/node_modules`, ждёт `phase: "idle"` с
  `active` (таймаут `RUNTIME_DESK_READY_TIMEOUT_MS`/health+20 с), пишет `DEV_BRAIN_READY`, а при
  сигнале/закрытии stdin/runtime завершает дерево (`taskkill /T /F` на Windows).
- `runtime.mjs` при `DEV_BRAIN_DESKTOP=1` генерирует и хранит `JWT_SECRET` в
  `<home>/config.json` (если отсутствует/короче 32 символов), при `DEV_BRAIN_HOME` копирует
  встроенные `releases/<id>/` и `data/*.json` в пользовательский каталог, если их там нет;
  `loadUpdaterConfig`/`runUpdaterCheck` получают `root=stateRoot`, поэтому обновления
  публикуются в `<home>/.dev-brain/releases/`, а `release-notes` читаются из ресурсов.
- Онбординг первого запуска и проверка внешних зависимостей (Git, OpenCode CLI, WebView2
  через NSIS, Docker не требуется) — см. `.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`
  и `.spec/3-пользователи-и-доступ/3-пользователи-и-доступ.md`. Обновление shell выполняется
  переустановкой нового инсталлятора; внешний updater/`/runtime/apply` обновляют только
  релиз `server/`+`web/` внутри установленного runtime.

### Клиентский UI обновления (`web/src/modules/runtime/`, `Help → About`)

- Запросы строго same-origin, без `/api` и без `Authorization`; таймауты: статус/история 8 с,
  apply 20 с, ручная проверка обновлений 10 с. `requestRuntimeStatus` при `200` парсит `parseRuntimeStatus`: требуется
  JSON-объект с `runtime === true`, валидной фазой, массивом `available`, корректными
  `active`/`target` (объект или `null`); `version`/`changelog` (и опциональные
  `channel`/`source`/`schemaVersion`/`minSchemaVersion`) сохраняются только валидными
  значениями; необязательный объект `updater` читается мягко (отсутствие/невалидность не
  ломает статус); иначе `null` без исключений.
- Runtime-режим включается (`enabled = true`) только при валидном ответе `/runtime/status`.
  Первый `start()` запускает немедленный опрос; при повторных подписках таймер/слушатели не
  дублируются; при отписке последнего подписчика таймер и слушатели `focus`/
  `visibilitychange` снимаются. Пока `enabled`, опрос идёт каждые 5 с в `idle`, каждые 1 с при
  `applying`/`rolling_back` или локальном apply; дополнительно на `focus`/
  `visibilitychange`; параллельные запросы статуса не накладываются (`inFlightStatus`). Если
  `/runtime/status` перестал быть валидным и apply не идёт — `enabled = false`, статус
  сбрасывается, элементы обновления скрываются.
- Вне runtime (`enabled === false`): About показывает пометку о неактивном runtime-режиме и
  заглушки обновлений/changelog, запросы `/runtime/*` не отправляются; глобальные компоненты
  обновления ничего не показывают.
- `applyRelease(releaseId)` (стор) — single-flight на клиенте: не выполняется, если уже
  `actionPending` или `isRuntimeApplyInProgress` (фаза `applying`/`rolling_back`, локальный
  pending или `pendingReleaseId !== null`). Перед запросом ставит `actionPending: true`,
  `pendingReleaseId`/`pendingRelease`, очищает ошибки и `confirmRelease`, пишет pending в
  `sessionStorage` и запускает частый опрос. Обработка `requestRuntimeApply`:
  - `202 { accepted: true, status }` → ожидание apply;
  - `202 { accepted: false, inProgress: true, status }` → второй `POST` не отправляется,
    продолжаем ждать по статусу;
  - `200 { accepted: false, alreadyActive: true, status }` → сброс локального ожидания/pending,
    применяется статус, ошибки и reload нет;
  - ошибка сети/таймаута, `400`/`403`/`404`, невалидный/не-JSON ответ → `actionError` с
    читаемым текстом (или `error` сервера), локальный pending очищается, страница не
    перезагружается.
- `requestUpdate(releaseOrId)` игнорируется при идущем apply; находит релиз в `active`/
  `target`/`available` (если передан id) и кладёт его в `confirmRelease` (открывает
  `RuntimeConfirmDialog`); `cancelUpdate` просто закрывает подтверждение; `confirmUpdate`
  закрывает его и вызывает `applyRelease(confirmRelease.id)`. Прямых `POST /runtime/apply` из
  About нет — используется общий стор.
- Точка входа — `Help → About` (`HelpMenu.tsx`, `AboutDialog.tsx`):
  - `HelpMenu` открывает меню вправо от activity bar; пункт About открывает модальный
    `AboutDialog` (`data-about-dialog`), который читает общий `useRuntimeStore` (без своего
    `start()`), сбрасывает локальное состояние истории при каждом открытии и закрывается по Esc
    (capture-обработчик подтверждения останавливает Esc, пока открыт `RuntimeConfirmDialog`),
    крестику `data-about-close` и клику вне диалога;
  - окно About имеет фиксированные габариты в пределах вьюпорта
    (`h-[min(86vh,840px)] w-[min(1100px,94vw)]`): заголовок `h-11`, нижняя часть —
    `flex-1 min-h-0`; секции «Текущий релиз» (`data-about-section="current"`) и «Обновления»
    (`data-about-section="updates"`) встроены в компактную верхнюю полосу фиксированной высоты
    (`h-[208px]`, собственный скролл; на широком экране две колонки, на узком — одна), поэтому
    появление ошибок/блоков update не меняет габариты и не сдвигает layout; секция Changelog
    (`data-about-section="changelog"`, `flex-1 min-h-0`) занимает оставшуюся высоту, а её
    заглушки (`data-about-changelog-disabled`/`loading`/`empty`) заполняют ту же область;
  - секция «Текущий релиз» показывает активный релиз (при наличии `version`, id, короткий и
    полный commit, ветка, время сборки в локали `ru-RU`) или пометку об отсутствии runtime/релиза;
  - секция «Обновления»: если `selectAvailableUpdate(active, available)` вернул релиз — карточка
    `data-about-available` с его данными (id, короткий commit, ветка, сборка, `version`) и
    кнопка «Обновить версию» (`data-about-apply`), вызывающая `requestUpdate(update)`; иначе
    «Установлена последняя версия — обновлений нет.» и кнопка «Проверить обновления»
    (`data-about-check`), вызывающая `refresh()` + перезагрузку истории с индикацией загрузки;
    если в статусе `updater.configured === true`, кнопка запускает внешнюю проверку
    `checkForUpdates()` (POST `/runtime/updater/check`, ожидание `updater.checking === false`
    по статусу до 60 с, ошибка проверки → `actionError`), затем обновляет статус и историю;
    ошибка последней проверки `updater.lastError` (если нет другой видимой ошибки)
    показывается строкой `data-about-updater-error`;
  - при фазах `applying`/`rolling_back`/локальном apply в секции показывается блок
    `data-about-applying` с фазой, целевым релизом (`target`/`pendingRelease`) и текстом о
    недоступности действий; кнопки обновления `disabled`;
  - ошибка (`getVisibleRuntimeError`: `actionError`, иначе `lastApply.error`/`status.error` при
    `lastApply.ok === false` или `phase === "failed"`) выводится в `data-about-error` с кнопкой
    закрытия (`data-about-error-dismiss`, `dismissError()`), после чего действие можно повторить;
    та же ошибка дублируется глобальным `RuntimeErrorNotice`;
  - секция Changelog (`data-about-section="changelog"`): сайдбар релизов, шапка выбранного
    релиза, markdown-рендер и data-атрибуты — в
    `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`.
- `RuntimeConfirmDialog` (глобально в `AppLayout`, `z-[190]`): открыт при
  `confirmRelease !== null` и отсутствии overlay-фазы; показывает id релиза, короткий commit,
  время сборки и предупреждение о перезапуске backend/перезагрузке страницы. Соответствует
  регламенту модальных окон 9-1.4: при открытии фокус переводится на «Отмена», `Tab`/`Shift+Tab`
  замыкаются в диалоге, после закрытия фокус возвращается на кнопку «Обновить версию» в About;
  `Esc` (capture, `preventDefault`/`stopPropagation`), клик по фону и «Отмена»
  (`data-runtime-confirm="cancel"`) закрывают без запроса, `Ctrl/Cmd+Enter` (без `repeat`)
  и «Обновить» (`data-runtime-confirm="confirm"`) вызывают `confirmUpdate` → `applyRelease`;
  во время `actionPending` кнопки disabled, `Esc`/клик по фону/`Ctrl+Enter` игнорируются;
  видимая строка `Ctrl+Enter — подтвердить · Esc — отмена` и `title` кнопок
  «Отмена (Esc)»/«Обновить (Ctrl+Enter)» (см. `.spec/9-хоткеи/9-2-подсказки-хоткеев.md`).
- `RuntimeApplyOverlay` (глобально, `z-[200]`): фаза `getRuntimeOverlayPhase` —
  `rolling_back`, если статус в `rolling_back`; `applying`, если статус `applying` или
  `actionPending` или есть `pendingReleaseId`; иначе не показан. Полноэкранный блокирующий
  `role="dialog"`/`aria-modal`/`aria-busy`, `data-runtime-overlay="applying|rolling_back"`,
  фокус на контейнер, `Tab` подавляется; показывает «Применяется обновление…» / «Откат на
  предыдущую версию…», целевой релиз (id · короткий commit) и текущий активный релиз. Пока
  `isRuntimeApplyInProgress`, глобальный обработчик хоткеев `AppLayout` не выполняется.
- `RuntimeErrorNotice` (глобально, `z-[180]`): показывается при наличии видимой ошибки и
  отсутствии overlay-фазы; закрывается `dismissError` (`data-runtime-error-dismiss`).
  `dismissError` очищает `actionError` и запоминает `dismissedError` для текущего текста
  статусной ошибки, чтобы не показывать её снова до изменения текста.
- Один reload после успеха: ключ `sessionStorage` — `dev-brain:runtime-pending-release` (fallback
  в памяти вкладки). Pending пишется при `applyRelease` и при наблюдении фазы
  `applying`/`rolling_back` с `target.id`. Логика `applyStatus`:
  - если первый валидный статус после загрузки страницы (`initial`) пришёл в фазе
    `applying`/`rolling_back`, pending сохраняется и ожидание/оверлей продолжаются; в остальных
    фазах (`idle`/`failed`) первый статус просто очищает pending без перезагрузки (страница уже
    загружена, либо apply завершился ошибкой);
  - пока apply идёт, pending сохраняется; при `phase: "idle"`, `lastApply.ok === true` и
    `active.id === pending` pending очищается и вызывается `location.reload()` ровно один раз
    (модульный флаг `reloadTriggered`); после reload первый статус снова очищает pending —
    второго reload нет;
  - при `phase: "failed"` или `lastApply.ok === false` для этого pending он очищается без
    reload; при `idle` для другого релиза/устаревшего pending — тоже очищается без reload;
  - `reloadRequired` из статуса в этой логике не участвует.
- Во время ожидания apply/отката (`isRuntimeApplyInProgress`) стор сессий продолжает
  фиксировать `connectionState`/`connectionError` (обрыв Socket.IO ожидаем и не является
  ошибкой действия), но `AiSessionsPanel` не показывает мягкий connection-баннер
  переподключения, пока идёт apply/откат; `actionError` (ошибки действий) при этом не
  скрывается и не очищается. `connect` очищает только `connectionError`; после успешного
  reload стор сессий поднимается заново из `GET /api/sessions`; при неудачном apply backend
  откатывается, и reconnect очищает connection-ошибку.

### Desktop в runtime-режиме

- `scripts/runtime-desk.mjs` сначала проверяет `GET http://127.0.0.1:${WEB_PORT}/runtime/status`
  (таймаут 1500 мс): ответ `http-error`/не-runtime JSON означает, что порт занят не
  супервизором (например, Vite) — понятная ошибка; недоступность — запускает
  `scripts/runtime.mjs` дочерним процессом с наследованием stdio; уже работающий супервизор
  переиспользуется и после закрытия окна не останавливается.
- Готовность ожидается опросом статуса каждые 350 мс (таймаут запроса 1200 мс) до `phase: "idle"`
  с `active`; общий таймаут `RUNTIME_DESK_READY_TIMEOUT_MS` (по умолчанию
  `RUNTIME_HEALTH_TIMEOUT_MS + 20000`); ошибка/выход запущенного супервизора пробрасывается;
  раз в 3 с печатается текущая фаза ожидания.
- Режимы:
  - без аргументов — `tauri dev --config web/src-tauri/tauri.runtime.conf.json` (cwd `web`):
    `devUrl` = `http://127.0.0.1:5173`, `beforeDevCommand` пустой, Vite не стартует;
  - `--app` — запускает собранный `web/src-tauri/target/release/dev-brain-desktop(.exe)` с
    `DEV_BRAIN_DESKTOP_URL=http://127.0.0.1:${WEB_PORT}` (если бинарника нет — ошибка с
    подсказкой `npm run build:tauri`).
- `web/src-tauri/src/lib.rs` в `setup` читает `DEV_BRAIN_DESKTOP_URL`; если это валидный URL со
  схемой `http`/`https` и хостом `127.0.0.1`/`localhost`/`::1` — навигирует главное окно на
  него; иначе печатает причину в stderr и оставляет вшитый `web/dist`. Так собранное desktop-
  приложение грузит UI активного релиза с gateway и обновляется через `location.reload()` без
  пересборки Tauri; токен `localStorage['dev-brain-token']` сохраняется на origin gateway.
- Транспорт UI (`web/src/shared/api/config.ts`): в Tauri-окне на loopback HTTP без
  `script[src="/@vite/client"]` (`isDesktopRuntimeGateway`) API/WS идут относительными URL на
  origin gateway (gateway проксирует `/api`, `/socket.io`, `/ws`), как в web; классический
  `tauri dev` под Vite и вшитый `web/dist` ходят в API напрямую (`VITE_API_URL` или
  `http://127.0.0.1:3001`). В web production gateway/static-web отдают тот же origin.
- При закрытии окна/сигналах `runtime-desk` останавливает только запущенный им супервизор
  (Windows `taskkill /PID /T /F`, POSIX `SIGINT` с ожиданием exit до 6 с) и удаляет `enabled`,
  если его `pid` совпадает; ранее работавший супервизор не трогается.
- CSP в `tauri.conf.json` остаётся `null`, Rust-команд/плагинов нет, ACL Tauri блокирует IPC из
  remote-origin; разрешены только loopback `http(s)` URL, внешние URL отклоняются. Классические
  `npm run dev:front:desk`, `npm run build`/`build:desk` и `npm run start` (собранный backend +
  вшитый Tauri без runtime) не меняются.

## Ограничения и не реализовано

- Нет авто-применения релизов и автосборки после squash-мержа: новый релиз собирается вручную
  командой `npm run release`, после чего его нужно явно применить (`POST /runtime/apply` или
  About).
- Внешний updater скачивает только архивы `tar.gz`; источник — статический HTTP(S) JSON
  (один манифест или `{ releases }`), аутентификация/нестандартные фиды не реализованы —
  архив и удалённый манифест (с `sha256`, `archiveSize`, `archiveUrl`, опционально `signature`)
  готовятся внешним пайплайном. `scripts/package.mjs` собирает runtime-архив
  `dev-brain-<version>-runtime.tar.gz`, но удалённый манифест/`feed.json` не публикует.
- Установщик и GitHub Release публикуются локальной командой `npm run publish:windows`
  (или опциональным `.github/workflows/windows-release.yml` по тегу/вручную); автосборки
  после merge средой не выполняется, код-подпись (SmartScreen) не настроена.
- Shell установленного desktop-приложения (Tauri/Node/встроенный runtime) не имеет
  автообновления: обновляется переустановкой нового инсталлятора. Shell не предоставляет трей,
  Rust-команды для frontend или плагины; single instance реализован через переиспользование
  живого runtime (`enabled` + `/runtime/status`), без отдельного нативного мьютекса.
- Автоматического downgrade схемы БД нет: релиз с `schemaVersion` меньше текущей схемы
  отклоняется; откат схемы выполняется только down-миграциями целевого релиза при
  неудачном откате backend.
- Runtime-режиму нужны готовые релизы в `.dev-brain/releases/`; без них супервизор выходит с
  ошибкой. Для запуска из исходников используется классический `npm run dev` (nest watch + Vite),
  который не связан с runtime-супервизором.
- Gateway/control API (`scripts/runtime.mjs`) не перезагружается при apply: правки самого
  супервизора требуют перезапуска процесса `npm run runtime`; до этого старый gateway может не
  знать новых маршрутов/полей.
- `/runtime/*` защищён только проверкой loopback-адреса и отсутствием CORS; отдельной
  аутентификации/авторизации у control API нет (рассчитан на локальный запуск из того же origin).
- UI не предлагает даунгрейд; `POST /runtime/apply` принимает ready-неактивный релиз старше
  активного, только если он совместим с текущей схемой БД и не является даунгрейдом схемы.
  UI-правило строго более новой версии — клиентское.
- Нет e2e-тестов UI/сервера, живого интеграционного теста супервизора с PostgreSQL и теста
  реальной сборки установщика; покрыты чистые правила релизных заметок
  (`tests/release.test.mjs`), формат манифеста/совместимость схемы, внешний updater и сценарии
  apply/rollback с миграциями (`tests/updater.test.mjs`), SQLite-настройки/миграции/сущности
  (`server/test/db-sqlite.test.ts`), языковое ядро/шлюз.
- Контроль версии Tauri-бинарника/внешнего установщика не выполняется: обновляется только
  web-статика и backend внутри релиза (SQLite/PostgreSQL); `npm run start`/`build` и shell
  по-прежнему требуют пересборки/переустановки.

## Где менять

- Сборка/публикация релиза, аргументы CLI, очистка старых релизов, лог сборок:
  `scripts/release.mjs`, скрипт `release` в `package.json` (правила версий/changelog —
  `scripts/release-notes.mjs`, см. `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`).
- Супервизор, gateway/прокси/статика, `/runtime/status`, `/runtime/releases`, `/runtime/apply`,
  `/runtime/updater/check`, apply/rollback, crash-restart, состояние и лог: `scripts/runtime.mjs`;
  оркестрация apply/rollback с миграциями — `scripts/runtime-apply.mjs`; формат манифеста и
  совместимость схемы — `scripts/release-manifest.mjs`.
- Внешний updater и его конфиг: `scripts/updater.mjs`, `.dev-brain/runtime/config.json`,
  env `DEV_BRAIN_UPDATER_*`, скрипты `updater`/`update:check` в `package.json`.
- Миграции и версия схемы БД: `server/src/database/schema-version.json`,
  `server/src/database/migrations.ts`, `server/src/database/migrate.ts`,
  `server/src/database/db-config.ts`, `server/src/app.module.ts` (диалект SQLite/PostgreSQL и
  путь `DB_PATH`/`DATA_DIR`; см. `.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`).
- Инсталлятор и desktop-shell: `scripts/package.mjs`, `scripts/desktop-entry.mjs`,
  `web/src-tauri/src/lib.rs`, `web/src-tauri/tauri.conf.json`,
  `.github/workflows/windows-release.yml`; скрипты `package:windows`/`publish:windows` в
  `package.json` (артефакты — `.dev-brain/installer/<version>/`).
- Клиентский стор/запросы/выбор обновления/форматирование/компоненты:
  `web/src/modules/runtime/` (`types.ts`, `api.ts`, `store.ts`, `releases.ts`, `format.ts`,
  `components/RuntimeConfirmDialog.tsx`, `RuntimeApplyOverlay.tsx`, `RuntimeErrorNotice.tsx`,
  `index.ts`).
- UI Help/About и монтаж/хоткеи: `web/src/app/layout/HelpMenu.tsx`, `AboutDialog.tsx`,
  `AppLayout.tsx`; скрытие connection-баннера при apply/откате —
  `web/src/modules/sessions/components/AiSessionsPanel.tsx` (по `connectionState`/`connectionError`).
- Desktop-runtime: `scripts/runtime-desk.mjs`, `scripts/desktop-entry.mjs`,
  `web/src-tauri/tauri.runtime.conf.json`, `web/src-tauri/src/lib.rs`; транспорт web/desktop —
  `web/src/shared/api/config.ts`.
- Переменные запуска/таймауты (`API_PORT`, `WEB_PORT`, `RUNTIME_HEALTH_TIMEOUT_MS`,
  `RUNTIME_DESK_READY_TIMEOUT_MS`, `DEV_BRAIN_DESKTOP_URL`, `DEV_BRAIN_ROOT`, env backend) —
  таблица в `.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`.
- Состояние runtime: `.dev-brain/runtime/active.json`, `.dev-brain/runtime/status.json`,
  `.dev-brain/runtime/enabled`, `.dev-brain/runtime/config.json` (необязательный).
