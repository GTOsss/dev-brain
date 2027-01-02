# Dev Brain

Среда разработки с AI-сессиями на базе OpenCode harness: NestJS API + React WebUI (Vite). Пользователь открывает проект (физическую директорию на машине), создаёт AI-сессии и работает с harness в корне проекта. Интерфейс стилизован под IDE от JetBrains: слева activity bar с панелями «Проект» (Alt+1), «AI-сессии» (Alt+2) и режимом коммита Git (Ctrl+K).

## Стек

- **server** — NestJS, TypeScript, TypeORM, встроенная SQLite (`better-sqlite3`, диалект по умолчанию), опционально PostgreSQL (`DB_DRIVER=postgres`), Socket.IO
- **web** — React, TypeScript, Vite, Zustand, Tailwind CSS, React Router
- **web/src-tauri** — Tauri desktop-оболочка; в установленном приложении сама поднимает встроенный Node.js runtime/gateway/backend из ресурсов
- **infra** — docker-compose.yml (опциональный PostgreSQL для dev и Alpine-полигон `playground` для испытаний безопасного режима; для обычной работы Docker не нужен)

## Быстрый старт

```bash
npm install
cp .env.example .env   # при необходимости отредактируйте
npm run dev            # SQLite по умолчанию (без Docker/PostgreSQL) + NestJS :3001 + React WebUI :5173
```

В dev-режиме:

- WebUI: http://localhost:5173 (Vite проксирует `/api` и `/socket.io` на :3001)
- NestJS API: http://localhost:3001/api
- БД: SQLite-файл `data/dev-brain.sqlite` (переопределяется `DB_PATH`/`DATA_DIR`); PostgreSQL не требуется
- Администратор по умолчанию (только dev-режим): `admin` / `admin` (см. `ADMIN_USERNAME`, `ADMIN_PASSWORD`)

Для dev-режима на PostgreSQL в Docker: `npm run dev:postgres` (поднимает `docker compose` и выставляет `DB_DRIVER=postgres`). Полигон safe-режима по-прежнему доступен через `docker compose up -d playground`.

### Раздельный запуск фронтенда

```bash
npm run dev:front:web    # WebUI в браузере (Vite :5173)
npm run dev:front:desk   # Desktop-окно Tauri (Vite + Tauri dev)
```

`dev:front:desk` требует установленный Rust-тулчейн и (на Windows) WebView2. Бэкенд запускается отдельно (`npm run dev:back` или `npm run dev`) и остаётся самостоятельным NestJS-сервером: desktop-приложение содержит только UI и общается с ним по HTTP/Socket.IO/WebSocket так же, как web-версия.

## Windows-инсталлятор и GitHub Releases

Готовый установщик собирается локально на машине разработчика (Windows + Rust/Tauri CLI + Node.js) и **не коммитится в git** — артефакты складываются в `.dev-brain/installer/<version>/` и публикуются в GitHub Releases по тегу `v<version>`.

```bash
npm run package:windows      # release -> сборка runtime-пакета -> tauri build (NSIS + MSI) -> SHA256SUMS.txt
npm run publish:windows      # то же + публикация артефактов через GitHub CLI (gh auth login)
```

Что делает `npm run package:windows` (`scripts/package.mjs`):

1. `scripts/release.mjs` собирает версионируемый релиз в `.dev-brain/releases/<id>/` (если не передан `--skip-release`);
2. собирает `web/dist` и самодостаточный runtime в `.dev-brain/package/runtime/`: встроенный `node.exe`, production-зависимости сервера (`@nestjs/*`, `better-sqlite3`, `@vtsls/language-server`, `@vscode/tree-sitter-wasm`, `typescript`, ...), скрипты runtime/gateway, `release-notes/`, `language-packs/`, `data/harness-presets.json` и готовый релиз `releases/<id>/`;
3. копирует runtime в ресурсы Tauri (`web/src-tauri/resources/runtime`, временно, в `.gitignore`) и запускает `tauri build` с целями **NSIS** и **MSI**;
4. кладёт установщики (`*-setup.exe`, `*.msi`), runtime-архив `dev-brain-<version>-runtime.tar.gz` (для внешнего updater), `SHA256SUMS.txt` и `release-info.json` в `.dev-brain/installer/<version>/`.

Публикация (`--publish` / `npm run publish:windows`) использует `gh release create v<version>` или `gh release upload ... --clobber`, прикладывает установщики, архив, контрольные суммы и заметки из `release-notes/<version>.md`. Автоматизация по тегу — в `.github/workflows/windows-release.yml` (workflow_dispatch / push тега `v*`). Подпись кода (SmartScreen) не обязательна для MVP: сертификат/подпись подключаются через стандартные средства Tauri (`bundle.windows.signCommand`/certificateThumbprint) без изменения логики сборки.

Установленное приложение (Tauri-оболочка в `web/src-tauri/src/lib.rs`):

- использует только ресурсы из своей папки установки (только чтение) и **пользовательский каталог состояния** `%LOCALAPPDATA%\Dev Brain` (переопределяется `DEV_BRAIN_HOME`): там лежат SQLite-БД `data/dev-brain.sqlite`, `data/` (`DATA_DIR`), `.dev-brain/` (релизы, runtime-состояние, логи) и `config.json` со сгенерированным `JWT_SECRET`;
- сама запускает встроенный `node.exe scripts/desktop-entry.mjs`, который поднимает runtime-супервизор/gateway/backend на `127.0.0.1`, подбирает свободные порты, переиспользует уже запущенный экземпляр (single instance) и сообщает окну URL готовности; при закрытии окна дочернее дерево процессов завершается (`taskkill /T /F` на Windows);
- при первом запуске не создаёт `admin/admin`: показывает онбординг создания администратора (`POST /api/setup/initialize`); там же и в уведомлении после входа выводится статус внешних зависимостей;
- внешние зависимости: **Git** и **OpenCode CLI** (`OPENCODE_BIN`, по умолчанию `opencode` в PATH) не бандлятся — приложение проверяет их наличие и показывает понятные инструкции по установке (`GET /api/system/dependencies`); **WebView2** доставляется/проверяется NSIS-бандлером Tauri (`webviewInstallMode: downloadBootstrapper`); **Docker/PostgreSQL не требуются** (Docker нужен только для опционального полигона safe-режима);
- обновление shell (Tauri-оболочки/Node-пакета) выполняется переустановкой нового инсталлятора; runtime-релизы внутри него обновляются штатным `/runtime/apply` и внешним updater.

## Desktop-режим (Tauri)

Desktop-оболочка лежит в `web/src-tauri`, использует тот же React-код из `web/` и не содержит логики NestJS. В dev-режиме Tauri открывает Vite dev server, в production — собранный `web/dist`. В установленном из инсталлятора приложении оболочка дополнительно поднимает встроенный runtime из ресурсов (см. раздел выше).

- В web-режиме UI обращается к API относительными путями через прокси того же origin (Vite dev proxy или `static-web.ts` в production).
- В desktop-режиме UI обращается к API напрямую — по умолчанию `http://127.0.0.1:3001`; адрес можно переопределить через `VITE_API_URL` (origin API) при сборке/запуске.
- Socket.IO и языковой WebSocket (`/ws/languages`) в desktop-режиме также подключаются напрямую к API; CORS на NestJS уже разрешает запросы с origin Tauri.

Сборка desktop-приложения:

```bash
npm run build:desk       # сборка web + Tauri bundle (требует Rust)
```

Порты и файл БД отличаются от `corp-brain`, чтобы оба проекта могли работать одновременно.

По умолчанию используется встроенная SQLite (`data/dev-brain.sqlite`). Опциональный PostgreSQL из `docker-compose.yml` доступен с хоста на порту `5433` (внутри контейнера — `5432`); включить его в бэкенде можно через `DB_DRIVER=postgres` в `.env`:

```bash
npm run db:up
psql -h localhost -p 5433 -U dev_brain -d dev_brain
```

Перенести данные из PostgreSQL во встроенную SQLite (идемпотентно, например после перехода на 0.9.0):

```bash
npm run db:migrate:sqlite
# проверить без записи: node scripts/migrate-postgres-to-sqlite.mjs --dry-run
```

## Продакшн-режим (сборка и запуск desktop-приложения из собранных файлов)

```bash
npm run build          # language-core + сервер + WebUI + Tauri-приложение (target/release)
npm run start          # SQLite по умолчанию + NestJS API :3001 + окно Tauri (собранный exe)
npm run prod           # всё вместе: build, затем start
```

Сборка и запуск управляются из корня проекта:

- `npm run build:back` — только сервер (`nest build` → `server/dist`);
- `npm run build:front` — только WebUI (`tsc --noEmit && vite build` → `web/dist`);
- `npm run build:tauri` — только Tauri-бинарник (`tauri build --no-bundle`) из уже собранного
  `web/dist`; Tauri не пересобирает фронтенд повторно (`beforeBuildCommand` пустой);
- `npm run build` — `language-core`, бэкенд, WebUI и Tauri-бинарник (фронтенд собирается один раз);
- `npm run build:desk` — полная desktop-сборка с бандлами/инсталляторами Tauri.

`npm run start` не пересобирает проект: он использует SQLite по умолчанию (PostgreSQL не
требуется), запускает собранный NestJS API на `API_PORT` (3001) без браузерной раздачи WebUI (`DEV_BRAIN_STATIC_WEB=0`) и
открывает собранное Tauri-приложение (`web/src-tauri/target/release/dev-brain-desktop.exe`).
Tauri-окно использует встроенный `web/dist` и ходит напрямую в API на `127.0.0.1:3001`.
При закрытии окна бэкенд останавливается. Перед первым запуском (или после изменений кода)
выполните `npm run build`.

Браузерный production-режим (NestJS API + раздача WebUI на :5173) остался доступен отдельно:
`npm run start:web`.

## Runtime-режим (запуск из релиза и обновление версии)

Runtime-режим запускает Dev Brain не из исходников, а из готового релиза в
`.dev-brain/releases/<id>/` (`manifest.json` со `status: "ready"`, `server/main.js`, `web/`).
Отдельный процесс-супервизор (`scripts/runtime.mjs`) держит стабильный gateway на
`WEB_PORT` (5173): раздаёт WebUI активного релиза, проксирует `/api`, `/socket.io`, `/ws` на
backend (`API_PORT`, 3001) и обслуживает control API `/runtime/*`. Изменения исходников не
перезапускают backend и не перезагружают UI — версия меняется только по явному apply.

```bash
npm run runtime        # супервизор + gateway 127.0.0.1:5173 + API :3001 из активного релиза
# алиас: npm run dev:self
```

Остановка — `Ctrl+C` в терминале (SIGINT/SIGTERM): супервизор завершает backend-ребёнка и
убирает маркер `.dev-brain/runtime/enabled`. Если готовых релизов нет, запуск завершится
ошибкой с подсказкой выполнить `npm run release`.

Состояние и логи:

- `.dev-brain/runtime/active.json` — активный релиз (`releaseId`, `commit`, `updatedAt`);
- `.dev-brain/runtime/status.json` — копия статуса для внешних наблюдателей (`phase`, `active`,
  `available`, `error`, `lastApply`, `reloadRequired`);
- `.dev-brain/runtime/enabled` — маркер включённого runtime (по нему другие процессы, например
  `runtime-desk.mjs`, понимают, что runtime-режим активен);
- `.dev-brain/logs/runtime.log` — старт, выбор релиза, запуск/падение/перезапуск backend,
  apply/rollback, ошибки.

Control API (только loopback-запросы, без CORS):

- `GET /runtime/status` → `{ runtime: true, phase, active: { id, commit, builtAt, branch },
  available: [{ id, commit, builtAt, branch }], error, lastApply, reloadRequired, target,
  updatedAt }`.
  `phase`: `idle | starting | applying | rolling_back | failed`; `available` — готовые
  неактивные релизы, новые первыми;
- `POST /runtime/apply` с телом `{ "releaseId": "<id>" }` → `202 { accepted: true, status }`;
  повторный вызов во время apply — `202 { accepted: false, inProgress: true, status }` (single
  flight); несуществующий релиз — `404`, не-ready — `400`, уже активный — `200
  { accepted: false, alreadyActive: true, status }`. Супервизор останавливает текущий
  backend, запускает backend нового релиза, ждёт `GET /api/health` (таймаут
  `RUNTIME_HEALTH_TIMEOUT_MS`, по умолчанию 45000 мс). Успех — обновляет `active.json`,
  `phase: "idle"`, `reloadRequired: true`, `lastApply.ok: true`. Неудача — убивает кандидата,
  поднимает предыдущий релиз, пишет `phase: "failed"` и ошибку в `error`/`lastApply`; gateway
  при этом продолжает работать.

### Внешняя доставка обновлений и миграции БД

Схема БД обновляется контролируемыми миграциями (`server/src/database/`, `synchronize: false`);
при apply runtime выполняет миграции релиза до старта нового backend и проверяет
совместимость `schemaVersion`/`minSchemaVersion`, а при сбое откатывает backend (и схему
down-миграциями, если нужно). Ошибка миграции не останавливает активную версию.

Внешний updater проверяет настраиваемый HTTP(S) источник обновлений (манифест релиза или
`{ "releases": [...] }`), скачивает архив `tar.gz`, проверяет размер, `sha256` и (если настроен
ключ) Ed25519-подпись, безопасно распаковывает и атомарно публикует релиз в
`.dev-brain/releases/<id>/` как `ready` (`source: "remote"`). Авто-применения нет — релиз
появляется в `Help → About` как доступное обновление.

Конфиг — необязательный `.dev-brain/runtime/config.json` (без URL проверка отключена):

```json
{
  "updater": {
    "url": "https://updates.example.com/dev-brain/feed.json",
    "channel": "stable",
    "checkIntervalMs": 21600000,
    "timeoutMs": 15000,
    "publicKey": "-----BEGIN PUBLIC KEY-----\n..."
  }
}
```

или env-переменные `DEV_BRAIN_UPDATER_URL`, `DEV_BRAIN_UPDATER_CHANNEL` (`stable`/`beta`;
prerelease-версии допустимы только в `beta`), `DEV_BRAIN_UPDATER_INTERVAL_MS`,
`DEV_BRAIN_UPDATER_TIMEOUT_MS`, `DEV_BRAIN_UPDATER_PUBLIC_KEY` (PEM-строка или путь к файлу).
Проверка запускается периодически в runtime, по кнопке «Проверить обновления» в About
(`POST /runtime/updater/check`) и вручную из CLI:

```bash
npm run update:check
# или: node scripts/updater.mjs check
```

Состояние проверки (`updater.configured/channel/checking/lastCheckAt/lastError`) видно в
`GET /runtime/status`, ошибки и результаты пишутся в `.dev-brain/logs/updater.log` и
`runtime.log`. Формат удалённого манифеста: `source: "remote"`, `channel`, `archiveUrl`,
`archiveSize`, `sha256`, `builtAt`, `version`, `schemaVersion`/`minSchemaVersion`,
опционально `signature` (Ed25519-подпись base64 сырых байтов архива). Архив — `tar.gz` с
`manifest.json`, `server/main.js`, `web/index.html` в корне.

## Переменные окружения

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `DB_DRIVER` | `sqlite` | Диалект БД: `sqlite` (встроенная, по умолчанию) или `postgres` |
| `DB_PATH` | `<DATA_DIR>/dev-brain.sqlite` | Путь к файлу SQLite |
| `DATA_DIR` | `../data` (от server) / `<DEV_BRAIN_HOME>/data` | Каталог данных (пресеты, паки, OpenCode, вложения) |
| `DEV_BRAIN_HOME` | — (в репо — корень) | Пользовательский каталог состояния установленного приложения (`%LOCALAPPDATA%\Dev Brain`); в нём `.dev-brain/`, `data/`, `config.json` |
| `DEV_BRAIN_DESKTOP` | — | `1` включает desktop-режим: БД SQLite, API/gateway на `127.0.0.1`, онбординг вместо `admin/admin`, JWT-секрет из `config.json` |
| `DB_HOST` / `DB_PORT` | `localhost` / `5433` | Подключение к PostgreSQL (только при `DB_DRIVER=postgres`) |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `dev_brain` | Учётные данные PostgreSQL |
| `API_PORT` | `3001` | Порт NestJS |
| `WEB_PORT` | `5173` | Порт WebUI / gateway |
| `API_HOST` / `WEB_HOST` | `127.0.0.1` для gateway и desktop API | Интерфейс привязки (в desktop-режиме принудительно loopback) |
| `RUNTIME_HEALTH_TIMEOUT_MS` | `45000` | Таймаут health-check `/api/health` при старте/apply runtime |
| `DEV_BRAIN_UPDATER_URL` / `DEV_BRAIN_UPDATER_CHANNEL` | — / `stable` | URL метаданных и канал внешнего updater (`stable`/`beta`); без URL проверка отключена |
| `DEV_BRAIN_UPDATER_INTERVAL_MS` / `DEV_BRAIN_UPDATER_TIMEOUT_MS` | `21600000` / `15000` | Интервал периодической проверки и таймаут HTTP updater |
| `DEV_BRAIN_UPDATER_PUBLIC_KEY` | — | Ed25519-ключ проверки подписи архива (PEM или путь к файлу) |
| `VITE_API_URL` | `http://127.0.0.1:3001` | Origin API для desktop UI (в web задаёт цель Vite-прокси) |
| `VITE_SOCKET_URL` | — | Явный origin Socket.IO (переопределяет автоопределение) |
| `JWT_SECRET` | `change-me-in-production` (desktop — генерируется) | Секрет JWT |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / `admin` | Администратор при первом запуске в dev-режиме (в desktop — онбординг) |
| `OPENCODE_BIN` | `opencode` | Исполняемый файл OpenCode CLI (не бандлится, проверяется в UI) |
| `OPENCODE_MODEL` | — | Модель OpenCode по умолчанию (`provider/model`) |
| `OPENCODE_AGENT` | — | Агент OpenCode |

## Структура

```
dev-brain/
├── docker-compose.yml        # Опциональный PostgreSQL и Alpine-полигон для разработки
├── data/harness-presets.json # Пресеты моделей harness
├── scripts/wait-for-api.mjs  # Ожидание готовности API перед стартом WebUI
├── scripts/runtime.mjs       # Runtime-супервизор: gateway :5173 + backend из релиза + apply/rollback
├── scripts/desktop-entry.mjs # Запуск установленного desktop-приложения (порты, состояние, single instance)
├── scripts/package.mjs       # Сборка Windows-инсталлятора (NSIS/MSI), sha256 и публикация в GitHub Releases
├── scripts/updater.mjs       # Внешний updater: скачивание/проверка/публикация удалённого релиза
├── scripts/release-manifest.mjs # Формат манифеста и совместимость схемы БД
├── scripts/runtime-apply.mjs # Оркестрация apply/rollback с миграциями схемы
├── server/                   # NestJS API (модульная структура по фичам)
│   └── src/
│       ├── auth/             # JWT-авторизация, дефолтный админ
│       ├── users/            # CRUD пользователей (админ)
│       ├── projects/         # Открытые проекты (физические директории)
│       ├── sessions/         # AI-сессии проекта и их сообщения
│       ├── opencode/         # Контракт и запуск OpenCode harness в корне проекта
│       ├── harness/          # Пресеты harness
│       ├── entities/         # TypeORM-сущности (User, Project, Session, Message, SessionRun)
│       ├── database/         # Диалект-независимые миграции (SQLite/PostgreSQL) и schema_meta
│       ├── setup/            # Онбординг первого запуска и проверка внешних зависимостей
│       └── static-web.ts     # Раздача WebUI в production
└── web/                      # React WebUI (фичевые модули + React Router)
    ├── src-tauri/            # Tauri desktop-оболочка (только UI, без бэкенда)
    └── src/
        ├── app/              # Роутер, layout (activity bar + sidebar), guards
        ├── modules/          # Доменные модули
        │   ├── auth/         # Вход и состояние авторизации
        │   ├── admin/        # Управление пользователями
        │   ├── projects/     # Проекты, панель «Проект»
        │   ├── sessions/     # AI-сессии, панель «AI-сессии»
        │   ├── git/          # Режим коммита Git (Ctrl+K): изменения, diff, amend, rollback
        │   └── workspace/    # Рабочая область IDE и состояние панелей
        └── shared/           # API-клиент, конфиг API/web/desktop, типы, UI-компоненты
```

## Архитектура домена

- **User** — учётная запись с ролью `admin` / `user`.
- **Project** — открытая пользователем директория; путь уникален в рамках владельца. В дальнейшем `cwd` процессов OpenCode будет равен `project.path`.
- **Session** — AI-сессия (чат) внутри проекта; новая сессия в панели «AI-сессии» (Alt+2) создаётся по Ctrl+Alt+N (Ctrl+N в браузере занят открытием нового окна) или кнопкой «+»; хранит `harnessEnabled`, `harnessPresetId` и `opencodeSessionId` для продолжения сессии OpenCode.
- **Message** — сообщение сессии; поле `meta.files` предназначено для списка созданных или изменённых ассистентом файлов.

## Текущий этап

Реализована работа с AI-сессиями: monorepo (server + web), БД, авторизация, админка пользователей, проекты и AI-сессии (CRUD + базовый IDE-интерфейс с панелями и горячими клавишами Alt+1 / Alt+2), а также запуск OpenCode harness в корне проекта (`cwd = project.path`) с потоковой синхронизацией в UI через Socket.IO.

В UI отображаются:

- дерево файлов проекта в панели «Проект» (Alt+1): ленивая загрузка папок, иконки типов файлов, навигация с клавиатуры, быстрый поиск по набору имени, контекстное меню, сворачивание/разворачивание, автообновление при изменении файлов на диске, подсветка статусов Git (изменённые, добавленные, удалённые, игнорируемые и конфликты), добавление изменений выбранного файла или папки в индекс (Ctrl+Alt+A);
- предпросмотр открытого из дерева файла с нумерацией строк и обновлением содержимого;
- режим коммита Git (Ctrl+K, иконка в activity bar): панель изменённых файлов заменяет дерево проекта и исключает одновременный просмотр дерева и коммита; список файлов с чекбоксами и статусами, Ctrl+A отмечает все файлы, Ctrl+Alt+A добавляет изменения выбранного файла/папки/группы в индекс, diff выбранного файла с нумерацией строк (Enter или двойной клик по файлу открывает его в редакторе и закрывает режим коммита), сообщение коммита с историей и черновиком, частичный коммит выбранных файлов, amend, commit and push, откат выбранных изменений (rollback), инициализация Git в проекте без репозитория;
- рассуждения модели («мышление»), текст ответа и статусы выполнения в реальном времени;
- действия OpenCode (инструменты, вход, результат, ошибки) в хронологическом порядке вместе с текстом и рассуждениями;
- список созданных и изменённых ассистентом файлов проекта (сравнение снимка файлов до и после запуска);
- состояние потока после переподключения сокета и выбранный пресет harness.

Следующие этапы:

- предпросмотр изменённых файлов прямо из сообщения ассистента.

## Языковой интеллект

Текстовые файлы открываются в редакторе Monaco с вкладками, сохранением, обработкой внешних изменений и конфликтов. Языковая поддержка полностью декларативная и описана в `docs/language-packs.md`:

- **встроенные паки** (`language-packs/`): `js-ts` (JS/TS/JSX/TSX + `vtsls`), `json` (JSON/JSONC на `vscode-json-languageservice` со схемами), `markdown` (на `vscode-markdown-languageservice`); пользовательские паки ставятся в `DATA_DIR/language-packs`;
- **TextMate-подсветка** в Web Worker (`vscode-textmate` + `vscode-oniguruma`), semantic tokens поверх неё;
- **LSP-шлюз** `/ws/languages?ticket=...`: одноразовый тикет через `POST /api/projects/:id/language-session`, агрегация провайдеров, маршрутизация по `languageId`, зеркало документов, `workspace/applyEdit`, файловый watcher → `workspace/didChangeWatchedFiles`;
- **клиент LSP** и Monaco-провайдеры: completion (с resolve и auto-import), hover, signature help, definition/implementation/type definition, references, rename, code actions, formatting, semantic tokens, inlay hints, code lens, folding, selection range, linked editing, document links, outline/breadcrumbs, workspace symbols (`Ctrl+T`), панель проблем, quick open (`Ctrl+P`), конфликты буферов и внешних изменений;
- **AI-интеграция**: `LanguageIntelligenceService` и REST `/api/projects/:id/intelligence/{diagnostics,outline,symbols,hover,references,definition}` (видят несохранённые буферы активной сессии);
- **управление языками** в UI (кнопка Globe в левой панели): паки, установка из папки/zip, удаление, матрица возможностей, статусы серверов, `files.associations`, установка известных серверов в `DATA_DIR/language-servers`;
- **baseline**: `web-tree-sitter` на сервере даёт outline/folding/selectionRange для языков без LSP.

Документация: `docs/language-packs.md`. Ручной чек-лист приёмки: `docs/qa-language-ts.md`.
