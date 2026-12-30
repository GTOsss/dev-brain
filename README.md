# Dev Brain

Среда разработки с AI-сессиями на базе OpenCode harness: NestJS API + React WebUI (Vite). Пользователь открывает проект (физическую директорию на машине), создаёт AI-сессии и работает с harness в корне проекта. Интерфейс стилизован под IDE от JetBrains: слева activity bar с панелями «Проект» (Alt+1), «AI-сессии» (Alt+2) и режимом коммита Git (Ctrl+K).

## Стек

- **server** — NestJS, TypeScript, TypeORM, PostgreSQL, Socket.IO
- **web** — React, TypeScript, Vite, Zustand, Tailwind CSS, React Router
- **web/src-tauri** — Tauri desktop-оболочка для UI (без переноса логики бэкенда)
- **infra** — docker-compose.yml (PostgreSQL и Alpine-полигон `playground` для испытаний безопасного режима)

## Быстрый старт

```bash
npm install
cp .env.example .env   # при необходимости отредактируйте
npm run dev            # Postgres в Docker + NestJS :3001 + React WebUI :5173
```

В dev-режиме:

- WebUI: http://localhost:5173 (Vite проксирует `/api` и `/socket.io` на :3001)
- NestJS API: http://localhost:3001/api
- Администратор по умолчанию: `admin` / `admin` (см. `ADMIN_USERNAME`, `ADMIN_PASSWORD`)

### Раздельный запуск фронтенда

```bash
npm run dev:front:web    # WebUI в браузере (Vite :5173)
npm run dev:front:desk   # Desktop-окно Tauri (Vite + Tauri dev)
```

`dev:front:desk` требует установленный Rust-тулчейн и (на Windows) WebView2. Бэкенд запускается отдельно (`npm run dev:back` или `npm run dev`) и остаётся самостоятельным NestJS-сервером: desktop-приложение содержит только UI и общается с ним по HTTP/Socket.IO/WebSocket так же, как web-версия.

## Desktop-режим (Tauri)

Desktop-оболочка лежит в `web/src-tauri`, использует тот же React-код из `web/` и не содержит логики NestJS. В dev-режиме Tauri открывает Vite dev server, в production — собранный `web/dist`.

- В web-режиме UI обращается к API относительными путями через прокси того же origin (Vite dev proxy или `static-web.ts` в production).
- В desktop-режиме UI обращается к API напрямую — по умолчанию `http://127.0.0.1:3001`; адрес можно переопределить через `VITE_API_URL` (origin API) при сборке/запуске.
- Socket.IO и языковой WebSocket (`/ws/languages`) в desktop-режиме также подключаются напрямую к API; CORS на NestJS уже разрешает запросы с origin Tauri.

Сборка desktop-приложения:

```bash
npm run build:desk       # сборка web + Tauri bundle (требует Rust)
```

Порты и имя БД отличаются от `corp-brain`, чтобы оба проекта могли работать одновременно.

PostgreSQL доступен с хоста на порту `5433` (внутри Docker-контейнера он слушает `5432`), бэкенд подключается к `localhost:5433`:

```bash
psql -h localhost -p 5433 -U dev_brain -d dev_brain
```

## Продакшн-режим (сборка и запуск desktop-приложения из собранных файлов)

```bash
npm run build          # language-core + сервер + WebUI + Tauri-приложение (target/release)
npm run start          # Postgres в Docker + NestJS API :3001 + окно Tauri (собранный exe)
npm run prod           # всё вместе: build, затем start
```

Сборка и запуск управляются из корня проекта:

- `npm run build:back` — только сервер (`nest build` → `server/dist`);
- `npm run build:front` — только WebUI (`tsc --noEmit && vite build` → `web/dist`);
- `npm run build:tauri` — только Tauri-бинарник (`tauri build --no-bundle`) из уже собранного
  `web/dist`; Tauri не пересобирает фронтенд повторно (`beforeBuildCommand` пустой);
- `npm run build` — `language-core`, бэкенд, WebUI и Tauri-бинарник (фронтенд собирается один раз);
- `npm run build:desk` — полная desktop-сборка с бандлами/инсталляторами Tauri.

`npm run start` не пересобирает проект: он поднимает PostgreSQL, запускает собранный
NestJS API на `API_PORT` (3001) без браузерной раздачи WebUI (`DEV_BRAIN_STATIC_WEB=0`) и
открывает собранное Tauri-приложение (`web/src-tauri/target/release/dev-brain-desktop.exe`).
Tauri-окно использует встроенный `web/dist` и ходит напрямую в API на `127.0.0.1:3001`.
При закрытии окна бэкенд останавливается. Перед первым запуском (или после изменений кода)
выполните `npm run build`.

Браузерный production-режим (NestJS API + раздача WebUI на :5173) остался доступен отдельно:
`npm run start:web`.

## Переменные окружения

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `DB_HOST` / `DB_PORT` | `localhost` / `5433` | Подключение к PostgreSQL |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `dev_brain` | Учётные данные БД |
| `API_PORT` | `3001` | Порт NestJS |
| `WEB_PORT` | `5173` | Порт WebUI |
| `VITE_API_URL` | `http://127.0.0.1:3001` | Origin API для desktop UI (в web задаёт цель Vite-прокси) |
| `VITE_SOCKET_URL` | — | Явный origin Socket.IO (переопределяет автоопределение) |
| `JWT_SECRET` | `change-me-in-production` | Секрет JWT |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / `admin` | Администратор при первом запуске |
| `DATA_DIR` | `../data` | Директория данных (пресеты harness) |
| `OPENCODE_BIN` | `opencode` | Исполняемый файл OpenCode CLI |
| `OPENCODE_MODEL` | — | Модель OpenCode по умолчанию (`provider/model`) |
| `OPENCODE_AGENT` | — | Агент OpenCode |

## Структура

```
dev-brain/
├── docker-compose.yml        # PostgreSQL и Alpine-полигон для разработки
├── data/harness-presets.json # Пресеты моделей harness
├── scripts/wait-for-api.mjs  # Ожидание готовности API перед стартом WebUI
├── server/                   # NestJS API (модульная структура по фичам)
│   └── src/
│       ├── auth/             # JWT-авторизация, дефолтный админ
│       ├── users/            # CRUD пользователей (админ)
│       ├── projects/         # Открытые проекты (физические директории)
│       ├── sessions/         # AI-сессии проекта и их сообщения
│       ├── opencode/         # Контракт и запуск OpenCode harness в корне проекта
│       ├── harness/          # Пресеты harness
│       ├── entities/         # TypeORM-сущности (User, Project, Session, Message)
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
