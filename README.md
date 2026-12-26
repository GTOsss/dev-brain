# AI IDE

Среда разработки с AI-сессиями на базе OpenCode harness: NestJS API + React WebUI (Vite). Пользователь открывает проект (физическую директорию на машине), создаёт AI-сессии и работает с harness в корне проекта. Интерфейс стилизован под IDE от JetBrains: слева activity bar с панелями «Проект» (Alt+1) и «AI-сессии» (Alt+2).

## Стек

- **server** — NestJS, TypeScript, TypeORM, PostgreSQL, Socket.IO
- **web** — React, TypeScript, Vite, Zustand, Tailwind CSS, React Router
- **infra** — docker-compose.yml (PostgreSQL)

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

Порты и имя БД отличаются от `corp-brain`, чтобы оба проекта могли работать одновременно.

PostgreSQL доступен с хоста на порту `5433` (внутри Docker-контейнера он слушает `5432`), бэкенд подключается к `localhost:5433`:

```bash
psql -h localhost -p 5433 -U ai_ide -d ai_ide
```

## Продакшн-режим

```bash
npm run prod           # Postgres в Docker + сборка + NestJS API :3001 + WebUI :5173
```

В production NestJS слушает `API_PORT` (3001), а собранный WebUI раздаётся статическим сервером на `WEB_PORT` (5173) с проксированием API и WebSocket.

## Переменные окружения

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `DB_HOST` / `DB_PORT` | `localhost` / `5433` | Подключение к PostgreSQL |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `ai_ide` | Учётные данные БД |
| `API_PORT` | `3001` | Порт NestJS |
| `WEB_PORT` | `5173` | Порт WebUI |
| `JWT_SECRET` | `change-me-in-production` | Секрет JWT |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / `admin` | Администратор при первом запуске |
| `DATA_DIR` | `../data` | Директория данных (пресеты harness) |
| `OPENCODE_BIN` | `opencode` | Исполняемый файл OpenCode CLI |
| `OPENCODE_MODEL` | — | Модель OpenCode по умолчанию (`provider/model`) |
| `OPENCODE_AGENT` | — | Агент OpenCode |

## Структура

```
ai-ide/
├── docker-compose.yml        # PostgreSQL для разработки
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
    └── src/
        ├── app/              # Роутер, layout (activity bar + sidebar), guards
        ├── modules/          # Доменные модули
        │   ├── auth/         # Вход и состояние авторизации
        │   ├── admin/        # Управление пользователями
        │   ├── projects/     # Проекты, панель «Проект»
        │   ├── sessions/     # AI-сессии, панель «AI-сессии»
        │   └── workspace/    # Рабочая область IDE и состояние панелей
        └── shared/           # API-клиент, типы, UI-компоненты
```

## Архитектура домена

- **User** — учётная запись с ролью `admin` / `user`.
- **Project** — открытая пользователем директория; путь уникален в рамках владельца. В дальнейшем `cwd` процессов OpenCode будет равен `project.path`.
- **Session** — AI-сессия (чат) внутри проекта; хранит `harnessEnabled`, `harnessPresetId` и `opencodeSessionId` для продолжения сессии OpenCode.
- **Message** — сообщение сессии; поле `meta.files` предназначено для списка созданных или изменённых ассистентом файлов.

## Текущий этап

Реализована работа с AI-сессиями: monorepo (server + web), БД, авторизация, админка пользователей, проекты и AI-сессии (CRUD + базовый IDE-интерфейс с панелями и горячими клавишами Alt+1 / Alt+2), а также запуск OpenCode harness в корне проекта (`cwd = project.path`) с потоковой синхронизацией в UI через Socket.IO.

В UI отображаются:

- рассуждения модели («мышление»), текст ответа и статусы выполнения в реальном времени;
- действия OpenCode (инструменты, вход, результат, ошибки) в хронологическом порядке вместе с текстом и рассуждениями;
- список созданных и изменённых ассистентом файлов проекта (сравнение снимка файлов до и после запуска);
- состояние потока после переподключения сокета и выбранный пресет harness.

Следующие этапы:

- проводник файлов и редактор кода;
- предпросмотр изменённых файлов прямо из сообщения ассистента.
