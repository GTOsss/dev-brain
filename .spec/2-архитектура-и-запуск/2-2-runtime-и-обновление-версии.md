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
- Вне runtime-режима элементы обновления отключены, запросы `/runtime/*` не отправляются.
- Внешних источников обновлений, каналов, подписей/контрольных сумм и автосборки после merge
  нет (см. ограничения).

## Карта кода

| Файл | Роль |
| --- | --- |
| `scripts/release.mjs` | CLI сборки релиза: args, git-срез, версия/заметки, изолированная сборка во временный каталог, `manifest.json`, атомарная публикация, запись `CHANGELOG.md`/`release-notes/*`/`package.json`, очистка старых релизов, лог `.dev-brain/logs/release-build.log` |
| `scripts/release-notes.mjs` | Помощники версионирования/заметок (подробно — `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`) |
| `scripts/runtime.mjs` | Супервизор: выбор активного релиза, скан/доступные обновления, backend-ребёнок, health-check, crash-restart, gateway/прокси/статика, `/runtime/status`, `/runtime/releases`, `/runtime/apply`, apply/rollback, состояние `.dev-brain/runtime/`, лог `.dev-brain/logs/runtime.log` |
| `scripts/runtime-desk.mjs` | Запуск desktop-окна против runtime-gateway, ожидание готовности, старт/остановка супервизора при необходимости |
| `web/src-tauri/tauri.runtime.conf.json` | Tauri-конфиг `tauri dev` без Vite (`devUrl: http://127.0.0.1:5173`, пустой `beforeDevCommand`) |
| `web/src-tauri/src/lib.rs` | В `setup` навигация окна на `DEV_BRAIN_DESKTOP_URL` (только loopback `http(s)`) |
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
| `package.json` | Скрипты `release`, `runtime`/`dev:self`, `runtime:desk`/`dev:self:desk`, `runtime:desk:app` |
| `.dev-brain/releases/<id>/` | Сгенерированные релизы (gitignored): `manifest.json`, `server/`, `web/` |
| `.dev-brain/runtime/` | Состояние runtime (gitignored): `active.json`, `status.json`, `enabled` |
| `.dev-brain/logs/` | `release-build.log`, `runtime.log` (gitignored) |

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
  `branch`; `version` и `changelog` добавляются только если это непустые строки. Старые
  манифесты без них продолжают работать.
- UI-правило доступного обновления (`selectAvailableUpdate` в
  `web/src/modules/runtime/releases.ts`): выбирается самый новый релиз из `available`, который
  строго новее активного по тем же правилам `compareReleasesDesc` (если активного нет — самый
  новый из `available`). Более старые или равные активному релизы обновлением не считаются;
  даунгрейд через UI невозможен. При этом сам `POST /runtime/apply` принимает любой
  ready-неактивный релиз (в том числе более старый) — ограничение только клиентское.

### Gateway и backend-ребёнок

- Gateway — Express в процессе супервизора на `WEB_PORT`. Он продолжает работать во время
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
  ['ignore','pipe','pipe']`, `cwd` = корень репозитория). Окружение: `.env` корня, поверх
  `process.env`, поверх принудительно: `NODE_ENV=production`, `DEV_BRAIN_STATIC_WEB=0` (встроенный
  `static-web.ts` не занимает 5173), `API_PORT`, `WEB_PORT`, `DATA_DIR` (по умолчанию
  `<корень>/data`, относительный путь резолвится от корня), `DEV_BRAIN_ROOT` (корень репозитория).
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
    "updatedAt": "..."
  }
  ```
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
- Сценарий `runApply` (под мьютексом, `startedAt` в начале):
  1. Остановить текущий backend (убить дерево, дождаться закрытия порта) и запустить backend
     кандидата, дождаться health.
  2. Успех: кандидат становится supervised/activeBackend, `activeRelease` = новый релиз,
     обновляются `.dev-brain/runtime/active.json` (`releaseId`, `commit`, `updatedAt`) и список
     `available` (новый активный исключается), `phase: "idle"`, `error: null`,
     `reloadRequired: true`, `target: null`, `lastApply = { releaseId, ok: true,
     rolledBackTo: null, error: null, startedAt, finishedAt }`, статус пишется.
  3. Неудача health-check: убить кандидата, дождаться закрытия порта. Если был предыдущий
     активный релиз — `phase: "rolling_back"`, `target` остаётся кандидатом, статус пишется;
     запустить backend предыдущего релиза и проверить health (файлы старого релиза не удаляются,
     `active.json` не меняется). При успешном откате `lastApply.rolledBackTo = previous.id`;
     при неудачном — откат завершается ошибкой. Итог: `phase: "failed"`, `error` = причина
     отказа кандидата + факт/ошибка отката, `reloadRequired: false`, `target: null`,
     `lastApply = { releaseId кандидата, ok: false, rolledBackTo | null, error, startedAt,
     finishedAt }`. Если откат не удался и есть предыдущий релиз — планируется crash-restart
     предыдущего. `activeRelease`/`active.json` при этом не меняются.
  4. Исключение в процессе: `phase: "failed"`, `error`, `target: null`, `lastApply` с `ok: false`
     и `rolledBackTo: null`, статус пишется.
  5. В `finally` всегда `applying = false`.
- Файлы состояния в `.dev-brain/runtime/` (gitignored): `active.json` (`releaseId`, `commit`,
  `updatedAt`), `status.json` (объект статуса выше, атомарная запись через временный файл),
  `enabled` (JSON `{ enabled: true, pid, startedAt, webPort, apiPort }`, создаётся при старте и
  удаляется при штатной остановке/ошибке старта; используется `runtime-desk.mjs` и внешними
  проверками). Лог событий — `.dev-brain/logs/runtime.log` (строки с ISO-временем, `[runtime]`,
  уровнем). При старте gateway-ошибка на порту → `removeEnabledMarker`, `phase: "failed"`,
  ошибка в статусе, выход с кодом 1.
- Остановка: SIGINT/SIGTERM (и SIGBREAK на Windows) вызывают `shutdown`: снимаются таймеры
  restart/scan, закрывается gateway (не дольше 1 с), убиваются все backend-хэндлы, удаляется
  `enabled`, `phase: "idle"`, `target: null`, статус пишется, выход. На `process.exit` дополнительно
  синхронно убиваются оставшиеся дети и удаляется `enabled`. `unhandledRejection` пишется в лог.
- Код супервизора (`scripts/runtime.mjs`) загружается в память при старте: apply меняет только
  backend-ребёнка и статику WebUI. Изменения `scripts/runtime.mjs` (новые маршруты/поля
  `/runtime/*`) вступают в силу только после перезапуска процесса runtime; старый gateway может
  отвечать `404` на новый маршрут даже с применённым новым релизом.

### Клиентский UI обновления (`web/src/modules/runtime/`, `Help → About`)

- Запросы строго same-origin, без `/api` и без `Authorization`; таймауты: статус/история 8 с,
  apply 20 с. `requestRuntimeStatus` при `200` парсит `parseRuntimeStatus`: требуется
  JSON-объект с `runtime === true`, валидной фазой, массивом `available`, корректными
  `active`/`target` (объект или `null`); `version`/`changelog` сохраняются только непустыми
  строками; иначе `null` без исключений.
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
- Нет внешних источников/каналов обновления, подписей, контрольных сумм, `minSchemaVersion` и
  публикации тегов/GitHub Release (`t-20261230-224246-8`); релизы только локальные в
  `.dev-brain/releases/`.
- Runtime-режиму нужны готовые релизы в `.dev-brain/releases/`; без них супервизор выходит с
  ошибкой. Для запуска из исходников используется классический `npm run dev` (nest watch + Vite),
  который не связан с runtime-супервизором.
- Gateway/control API (`scripts/runtime.mjs`) не перезагружается при apply: правки самого
  супервизора требуют перезапуска процесса `npm run runtime`; до этого старый gateway может не
  знать новых маршрутов/полей.
- `/runtime/*` защищён только проверкой loopback-адреса и отсутствием CORS; отдельной
  аутентификации/авторизации у control API нет (рассчитан на локальный запуск из того же origin).
- UI не предлагает даунгрейд, но `POST /runtime/apply` принимает любой ready-неактивный релиз,
  включая более старый; UI-правило строго более новой версии — только клиентское.
- Нет e2e-тестов UI/сервера и тестов супервизора/apply; покрыты только чистые правила
  релизных заметок (`tests/release.test.mjs`) и языковое ядро/шлюз.
- Контроль версии Tauri-бинарника/внешнего установщика не выполняется: обновляется только
  web-статика и backend внутри релиза; `npm run start`/`build` по-прежнему требуют пересборки.

## Где менять

- Сборка/публикация релиза, аргументы CLI, очистка старых релизов, лог сборок:
  `scripts/release.mjs`, скрипт `release` в `package.json` (правила версий/changelog —
  `scripts/release-notes.mjs`, см. `.spec/2-архитектура-и-запуск/2-1-changelog-и-релизные-заметки.md`).
- Супервизор, gateway/прокси/статика, `/runtime/status`, `/runtime/releases`, `/runtime/apply`,
  apply/rollback, crash-restart, состояние и лог: `scripts/runtime.mjs`.
- Клиентский стор/запросы/выбор обновления/форматирование/компоненты:
  `web/src/modules/runtime/` (`types.ts`, `api.ts`, `store.ts`, `releases.ts`, `format.ts`,
  `components/RuntimeConfirmDialog.tsx`, `RuntimeApplyOverlay.tsx`, `RuntimeErrorNotice.tsx`,
  `index.ts`).
- UI Help/About и монтаж/хоткеи: `web/src/app/layout/HelpMenu.tsx`, `AboutDialog.tsx`,
  `AppLayout.tsx`; скрытие connection-баннера при apply/откате —
  `web/src/modules/sessions/components/AiSessionsPanel.tsx` (по `connectionState`/`connectionError`).
- Desktop-runtime: `scripts/runtime-desk.mjs`, `web/src-tauri/tauri.runtime.conf.json`,
  `web/src-tauri/src/lib.rs`; транспорт web/desktop — `web/src/shared/api/config.ts`.
- Переменные запуска/таймауты (`API_PORT`, `WEB_PORT`, `RUNTIME_HEALTH_TIMEOUT_MS`,
  `RUNTIME_DESK_READY_TIMEOUT_MS`, `DEV_BRAIN_DESKTOP_URL`, `DEV_BRAIN_ROOT`, env backend) —
  таблица в `.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`.
- Состояние runtime: `.dev-brain/runtime/active.json`, `.dev-brain/runtime/status.json`,
  `.dev-brain/runtime/enabled`.
