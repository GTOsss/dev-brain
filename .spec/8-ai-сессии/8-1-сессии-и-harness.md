# AI-сессии и OpenCode harness

Создание AI-сессий (чатов) внутри открытого проекта, запуск OpenCode harness в корне проекта,
потоковая синхронизация сообщений/рассуждений/действий/форм/подтверждений через Socket.IO,
восстановление состояния и список созданных/изменённых файлов. Безопасный режим выделен в
`.spec/8-ai-сессии/8-2-безопасный-режим.md`; LLM-комментарии к действиям — в
`.spec/8-ai-сессии/8-3-комментарии-к-действиям.md`; обзорщик спецификации в пустом чате —
в `.spec/8-ai-сессии/8-4-обзорщик-спецификации.md`; композер, его клавиатура и инлайн-чипы
`/.spec/...` — в `.spec/8-ai-сессии/8-5-композер-и-чипы-спецификации.md`.

Связанные спеки: `.spec/4-рабочая-область/4-рабочая-область.md`, `.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`.
Логика хоткеев, реестр и конфликты (включая `Ctrl+Shift+±`, `Alt`-связки, `Tab/Shift+Tab` и
формы) — `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`.

## Функционал

### Сессии и пресеты

- Проект → список сессий (`GET /api/sessions?projectId=`), создание (`POST /api/sessions
  { projectId }`), удаление (`DELETE /api/sessions/:id`), выбор. Активная сессия на проект
  хранится в `localStorage['ai-ide:active-session:<projectId>']`.
- Серверный `PATCH /api/sessions/:id` умеет `title`, `harnessEnabled`, `safeMode`,
  `harnessPresetId`; в UI ручного переименования нет — заголовок автоматически берётся из
  короткого названия сессии OpenCode (`session.renamed` / `GET /api/session/:id`, в БД до 80
  символов) с broadcast `session:updated`, а до его появления используется заглушка из первого
  сообщения (`buildFallbackSessionTitle`: без сырых токенов `/.spec/...` и `/.task-manager/...`,
  до 50 символов + `…`).
- Создание сессии наследует `harnessEnabled`/`harnessPresetId` пользователя; смена пресета или
  `harnessEnabled` в сессии запоминается в записи пользователя. `harnessEnabled` при запуске
  фактически не проверяется.
- Пресеты harness: `GET /api/harness/presets` → `{ defaultPresetId, presets: [{ id, name,
  description, model }] }` из `<DATA_DIR>/harness-presets.json`; провайдеры пресетов попадают в
  генерируемый `opencode.json`. Встроенное наполнение: `local` (LM Studio, автоопределение
  загруженной модели через `/models`) и `cloud` (`opencode-go/deepseek-v4.1-flash`). Выбор
  пресета — в меню тулбара AI-сессии.
- Панель «AI-сессии» (`Alt+2`): список чатов, создание (`+` или `Ctrl+Alt+N`/`Ctrl+N` при
  активной панели `ai`), удаление, выбор, Speed Search по заголовку (набор символов, `↑/↓`,
  `Enter`, `Esc`), спиннер у любой сессии, которая сейчас выполняется (синхронизируется в
  реальном времени независимо от выбранного чата). Заголовок сессии показывается как имя без
  токенов `/.spec/...`/`/.task-manager/...`, а чипы спецификации/задач — отдельным рядом под
  именем (как в сообщениях чата, с визуальным отличием типа чипа).
- **Множественный выбор в списке сессий** (в духе JetBrains): `Shift+клик`/`Shift+↑/↓/PageUp/PageDown/Home/End`
  — выбор диапазона от якоря, `Ctrl/Cmd+клик` — переключить отдельную сессию, `Space` — выбрать
  только фокусный пункт (повторный `Space` снимает выбор) и перейти к следующему,
  `Ctrl/Cmd+Space` — добавить/убрать фокусный пункт, сохранив уже выбранные, и перейти к
  следующему (удобно выбирать через одну), `Ctrl/Cmd+A` — выбрать все, `Esc` — снять выбор.
  `Delete` удаляет все выбранные сессии (а если выбор пуст — фокусную); выбранные строки
  подсвечиваются и помечаются `data-session-selected="true"`. Обычная навигация `↑/↓` без
  модификаторов схлопывает выбор на фокусной строке; `Ctrl/Cmd+↑/↓` двигает курсор, сохраняя
  выбор. Кнопка-корзина на строке удаляет только эту сессию.
- Новый пустой чат вместо заглушки «Сессия готова» показывает обзорщик спецификации и задач
  (`SpecPicker`): по умолчанию видны и задачи, и дерево `.spec/` (режимы `Всё / Спека / Задачи`
  переключаются кнопками или `Alt+←/→`), справа — Markdown-превью выбранного файла/задачи;
  чипы `/.spec/...` синие, чипы задач `/.task-manager/...` янтарные. Подробно см.
  `.spec/8-ai-сессии/8-4-обзорщик-спецификации.md`.

### Запуск harness и потоковый ответ

- `session:send { sessionId, content }`: сохраняется сообщение пользователя, создаётся запись
  `session_runs` (`id`, `assistantMessageId`, `opencodeSessionId`, `status`), запускается
  detached-воркер в `project.path` с моделью пресета, `safeMode` и `opencodeSessionId`.
- Если у сессии ещё нет `opencodeSessionId`, в промпт подмешивается контекст последних 10
  сообщений (каждое обрезается до 2000 символов).
- OpenCode запускается как локальный сервер `opencode serve --hostname 127.0.0.1 --port 0` с
  `cwd = project.path`, basic-auth паролем из stdout. Конфиг лежит в
  `<DATA_DIR>/opencode/_system`, временные TMP/cache/state — в `_temp`, а постоянное хранилище
  OpenCode (`opencode.db` с сессиями/сообщениями, auth) — в `<DATA_DIR>/opencode/_data` (старый
  `_temp/data` однократно мигрируется в `_data`). Для моделей `opencode-go/*` выполняется
  одноразовый импорт глобальной авторизации.
- Обрабатываемые события SSE `/api/event`: текст (`session.text.*`), рассуждения
  (`session.reasoning.*`), инструменты (`session.tool.input/called/progress/success/failed`),
  формы (`form.created/replied/cancelled`), разрешения (`permission.asked/replied`), шаги/usage
  (`session.step.*`), retry, ошибки и завершение.
- Watchdog: idle-таймаут 10 мин (не тикает, пока ожидается форма/разрешение), общий таймаут
  60 мин, до 5 retry (`OPENCODE_*_TIMEOUT_MS`, `OPENCODE_MAX_RETRIES`).
- Остановка прогона: кнопка `Stop` в тулбаре активной AI-сессии (видна при `pending`) шлёт
  `session:stop { sessionId }` → gateway пишет control-файл `stop` воркеру → воркер вызывает
  `POST /api/session/:id/interrupt` у OpenCode; прогон завершается с частичным ответом и
  `meta.interrupted=true`, плашка «Генерация остановлена пользователем», без ошибки «ответ
  утерян» и без восстановления. При незапущенном prompt/ожидании формы или разрешения
  остановка завершает воркер локально.
- Контекст: после каждого `session.step.ended` и в конце прогона `opencode.service` читает
  `GET /api/experimental/session/:id/context/usage` (`usedTokens` = `window.measured` или
  `estimatedTotal`, `contextWindow` = `window.limit`, при 0 — `limit.context` модели из
  `GET /api/model?types=chat`), шлёт live-событие `context` → gateway `context:usage`, а итог
  сохраняет в `meta.contextUsage`. В тулбаре показывается бейдж `ContextUsageBadge`:
  процент, занятые/размер окна токенов, прогресс-бар и подробный tooltip.
- UI: лента сообщений (история + live), `ReasoningBlock` (раскрываемые рассуждения, запоминает
  раскрытие), `ActionTimeline` (действия harness), Markdown-текст ответа, блок «Созданные и
  изменённые файлы (N)», ошибка, структурированные ответы формы (`meta.formAnswers`). Особые
  метки сообщений: `meta.recoveredFrom='opencode'` — жёлтая плашка «ответ восстановлен из сессии
  OpenCode»; `meta.lost=true` + `meta.error` — явный блок «Ответ от harness утерян»;
  `meta.interrupted=true` — плашка «Генерация остановлена пользователем».
- `ActionTimeline`: статус-иконка, tool-бейдж, сводка (`shell · команда`), длительность,
  раскрываемый `<details>` с запоминанием состояния (`actionFolding.ts`), режим «Все вызовы
  раскрыты», читаемый вид (поля/команда/результат/ошибка/метаданные плитками) и raw JSON, кнопка
  «Объяснить действие с помощью LLM» (только CLI-действия; см. 8-3).
- `toolDisplay.ts`: разбор `input` (объект/JSON/raw-текст), определение shell-подобных
  инструментов, детект оболочки (powershell/cmd/bash/…), срез `pwd`, подписи полей, summary для
  grep/glob/read/write/edit/webfetch и shell; правила синхронизированы с серверным
  `resolveCliAction`.
- Композер (`SessionComposer`): черновик на сессию, `Enter` — отправить, `Shift+Enter` —
  перенос, `Esc` — фокус в ленту, тумблер безопасного режима (`Alt+S`), disabled при
  `pending || !connected`. Поле ввода — `contenteditable`-редактор с инлайн-чипами
  `/.spec/...`, ghost-курсором и внешней вставкой/удалением через `insertRequest`; набор
  чипов синхронизируется с отмеченными пунктами `SpecPicker`. Подробно — 8-5.
- Вопросы harness (`SessionFormPanel`): поля `string / number / integer / boolean / multiselect /
  external`, условия `when`, валидация, отправка `session:form-reply` и отмена
  `session:form-cancel`; серверный поток разрезания ответа — ниже, UI/клавиатура — в 8-2.
- Сохранение и восстановление: `session:state` при join/реконнекте (сообщения + live-снимок);
  после рестарта сервера `onModuleInit` подхватывает активные `session_runs` и незавершённые
  прогоны на диске (`_runs/<sessionId>/job.json`). Черновики композера удаляются при удалении
  сессии.
- Надёжность ответа harness (многоуровневая):
  1. Итоговый ответ сохраняется в `messages` идемпотентно (`upsertAssistantMessage` по заранее
     выделенному `assistantMessageId`); `created_at` всех сообщений задаётся только `now()` БД
     (JS `createdAt` не передаётся), а клиент сортирует ленту при каждом `message:created` /
     `message:done` — порядок сообщений после формы/реконнекта не ломается.
  2. Артефакты каждого прогона (`job.json`, `state.json`, `events.jsonl`, `result.json`) при
     очистке `_runs/<sessionId>` архивируются в
     `<DATA_DIR>/opencode/_history/<sessionId>/<runId>/` — след прогона остаётся даже после
     удаления рабочего каталога; `startRun` тоже архивирует предыдущий каталог, а не удаляет
     молча.
  3. Если `result.json`/воркер потеряны, но `opencodeSessionId` известен, gateway восстанавливает
     ответ ассистента из постоянной базы OpenCode через
     `opencode session export <id> --standalone` (`OpencodeService.recoverSessionAnswer`):
     берутся assistant-сообщения после соответствующего user-промпта, собираются
     `text/reasoning/actions/timeline`; сообщение сохраняется с `meta.recoveredFrom='opencode'`.
  4. Если восстановить не удалось (крайний случай), в чат сохраняется сообщение об ошибке с
     `meta.lost=true` и текстом «Ответ от harness утерян…»; прогон помечается `failed` в
     `session_runs`, а UI показывает явный красный блок «Ответ от harness утерян».

### Изменённые файлы

- До и после прогона снимается манифест файлов проекта (`collectProjectManifest`: относительный
  путь → `{ mtimeMs, size }`, пропуск симлинков и `IGNORED_DIRS` вроде `node_modules`, `.git`,
  `dist`, `...`, а также каталогов `opencode` и `data/cache` внутри проекта).
- `diffProjectManifests`: новые или изменившиеся по `mtimeMs/size` файлы, natural-сортировка;
  пишутся в `meta.files` и показываются в блоке «Созданные и изменённые файлы (N)». Удалённые
  файлы не попадают.

## Карта кода

### Сервер

| Файл | Роль |
| --- | --- |
| `server/src/sessions/sessions.controller.ts` | REST сессий/сообщений + endpoint комментария к действию |
| `server/src/sessions/sessions.service.ts` | CRUD сессий/сообщений, `session_runs`, `setActionComment` под pessimistic-блокировкой, `findOwnedWithProject`, `findSessionContext`, `updateMessage`/`upsertAssistantMessage`, `touchTitle`, `updateTitleIfChanged` |
| `server/src/sessions/sessions.gateway.ts` | Socket.IO: join/leave/send/form/permission, live-состояние, трансляция событий, фиксация результатов/ошибок, восстановление потерянных прогонов (`recoverOrFailRun`), заголовок из OpenCode (`applyOpencodeTitle`, `buildFallbackSessionTitle`), broadcast комментариев |
| `server/src/sessions/sessions.module.ts` | Модуль |
| `server/src/sessions/dto/create-session.dto.ts`, `update-session.dto.ts` | DTO (`title`, `harnessEnabled`, `safeMode`, `harnessPresetId`) |
| `server/src/opencode/opencode.service.ts` | Запуск OpenCode-сервера в проекте, обработка SSE, сборка результата (text/reasoning/timeline/usage/files/contextUsage/title/interrupted), `session.renamed` и чтение `title` из `GET /api/session/:id`, `interrupt` через `/api/session/:id/interrupt`, чтение `/context/usage` и лимита модели, `recoverSessionAnswer` (экспорт сессии OpenCode), `completeText`, `streamText`, окружение (`_data`/`_temp`/`_system`)/авторизация |
| `server/src/opencode/opencode.types.ts` | Контракт `OpencodeEvent/Action/Form/Permission/Result/ContextUsage/ActionComment/Assessment/RecoveredAnswer`, событие `title`, `OpencodeResult.title`, `MessageMeta` (`contextUsage`, `interrupted`, `recoveredFrom`, `lost`, `error`) |
| `server/src/opencode/harness-runner.service.ts` | Управление detached-прогонами на диске (`_runs/<sessionId>`), архивирование прогонов в `_history`, `followRun`, control-очередь (`stopRun`) |
| `server/src/opencode/harness-worker.ts` | Detached-воркер одного прогона: `events.jsonl`, `state.json`, `result.json`, `worker.pid`, опрос `control/*.json` (`stop`, `form-*`, `permission-reply`) |
| `server/src/opencode/harness-launcher.ts`, `harness-runner.types.ts`, `opencode.module.ts` | Запуск воркера-сироты, типы, модуль |
| `server/src/harness/harness-presets.service.ts` | Пресеты, модель (автодетект LM Studio), провайдеры для `opencode.json` |
| `server/src/harness/harness.controller.ts` | `GET /api/harness/presets` |
| `server/src/entities/session.entity.ts`, `message.entity.ts`, `session-run.entity.ts` | Сущности БД |

### Клиент

| Файл | Роль |
| --- | --- |
| `web/src/modules/sessions/store.ts` | Zustand-стор: сокет, REST, всё live-состояние, обработчики событий, actions |
| `web/src/modules/sessions/toolDisplay.ts` | Форматирование `input`/metadata инструментов и summary |
| `web/src/modules/sessions/actionFolding.ts` | Состояние раскрытия действий, раскрыть/свернуть все |
| `web/src/modules/sessions/components/AiSessionsPanel.tsx` | Список сессий: create/select/delete, множественный выбор (`Shift`/`Ctrl`+клик, `Space`/`Ctrl+Space`, `Ctrl+A`, `Delete`), Speed Search, раздельный рендер имени и чипов `/.spec/...` (`parseSessionTitle` + `SpecChip`) |
| `web/src/modules/sessions/components/SessionMessageList.tsx` | Лента сообщений, таймлайн, live-сообщение, файлы, ответы форм, чипы `/.spec/...` в сообщениях пользователя, автоскролл, хоткеи сворачивания |
| `web/src/modules/sessions/components/ActionTimeline.tsx` | Карточка действия: поля, читаемый/raw вид, объяснение LLM |
| `web/src/modules/sessions/components/ReasoningBlock.tsx` | Сворачиваемый блок рассуждений |
| `web/src/modules/sessions/components/SessionFormPanel.tsx` | Форма вопроса harness + валидация/клавиатура |
| `web/src/modules/sessions/components/SessionPermissionPanel.tsx` | Карточка подтверждения безопасного режима с подсказкой/оценкой |
| `web/src/modules/sessions/components/HintMarkdown.tsx` | Компактный Markdown-рендер подсказки |
| `web/src/modules/sessions/components/ContextUsageBadge.tsx` | Бейдж контекста: процент, токены/окно, прогресс-бар, tooltip |
| `web/src/modules/workspace/pages/WorkspacePage.tsx` | Панель AI-сессии: тулбар (бейдж контекста, кнопка Stop), лента, нижний док, `SESSION_DOCK_HEIGHT`, Alt-хоткеи |
| `web/src/shared/types.ts` | Типы `Session`, `Message`, `MessageAction`, `OpencodeContextUsage`, `OpencodeForm*`, `SessionPermission`, `HarnessPreset` |

Композер, черновики, инлайн-чипы спецификации (`SessionComposer`, `SpecTokenInput`,
`SpecChips`, `drafts.ts`, `specPaths.ts`) вынесены в
`.spec/8-ai-сессии/8-5-композер-и-чипы-спецификации.md`.

## Контракты

### REST (`/api`, JWT)

| Метод и путь | Назначение |
| --- | --- |
| `GET /sessions?projectId=` | Сессии проекта |
| `POST /sessions { projectId, title? }` | Создать сессию |
| `PATCH /sessions/:id { title?, harnessEnabled?, safeMode?, harnessPresetId? }` | Обновить сессию |
| `DELETE /sessions/:id` | Удалить сессию (каскадно сообщения/прогоны) |
| `GET /sessions/:id/messages` | История сообщений |
| `GET /projects/:id/spec` | Дерево `.spec/`: `{ sections: [{ name, path, files: [{ name, path, relativePath, title, description }] }] }` (см. `.spec/6-проекты-и-файлы/6-проекты-и-файлы.md`) |
| `POST /sessions/:id/messages/:messageId/actions/:actionId/comment` | Комментарий к действию (см. 8-3) |
| `GET /harness/presets` | Пресеты harness |

### Socket.IO (`auth.token` — JWT; комната `session:<uuid>`)

Клиент → сервер:

- `session:join { sessionId }` → только отправителю `session:state { sessionId, pending,
  messages, streaming?, reasoningStreaming?, liveStatus?, liveActions?, liveTimeline?,
  liveForms?, livePermissions? }` или `session:error { sessionId, message }`.
- `session:leave { sessionId }`.
- `sessions:subscribe` → сервер добавляет сокет в комнату `user:<ownerId>` и шлёт только
  отправителю снимок `sessions:busy { sessionIds: string[] }` — все занятые сессии
  пользователя (пересечение `sessions` владельца с `activeSessions`).
- `session:send { sessionId, content }` (без ack; ошибки через `session:error`/`tool:event`).
- `session:stop { sessionId }` → ack `{ ok, error? }`; пишет control `stop` активному воркеру
  (ошибка, если в сессии нет активного выполнения).
- `session:form-reply { sessionId, formId, answer }` → ack `{ ok, error? }`.
- `session:form-cancel { sessionId, formId, message? }` → ack `{ ok, error? }`.
- `session:permission-reply { sessionId, requestId, decision: 'once' | 'reject', message? }` →
  ack `{ ok, error? }` (для `reject` дефолтное сообщение просит не повторять действие и
  спрашивать через question-форму).

Сервер → комната:

- `session:state` (в pending включает `liveContextUsage`), `session:updated { sessionId, title }`,
  `session:error { sessionId?, message }`.
- `sessions:busy { sessionIds: string[] }` — снимок занятости сессий пользователя (ответ на
  `sessions:subscribe`).
- `session:busy { sessionId, busy: boolean }` — в комнату `user:<ownerId>` при старте/возобновлении
  прогона (`busy: true`) и его завершении/ошибке (`busy: false`).
- `message:created` (`Message`), `message:delta { sessionId, delta }`, `message:reasoning
  { sessionId, delta }`, `message:status { sessionId, status }`, `message:done` (`Message`),
  `live:reset { sessionId }`.
- `tool:event { sessionId, type: 'tool' | 'error', content, action? }`.
- `context:usage { sessionId, contextUsage: { contextWindow, usedTokens, percent, model?,
  updatedAt } }` — live-обновление заполненности контекста во время прогона.
- `form:created { sessionId, form }`, `form:settled { sessionId, formId, status: 'answered' |
  'cancelled', answer?, message? }`, `form:error { sessionId, formId, message }`.
- `permission:request { sessionId, permission }`, `permission:settled { sessionId, requestId,
  decision? }`, `permission:hint:delta { sessionId, requestId, delta }`, `permission:hint
  { sessionId, requestId, hint, assessment }`, `permission:hint:error { sessionId, requestId,
  message }` (см. 8-2).
- `action:comment:delta { sessionId, messageId, actionId, delta }`, `action:comment
  { sessionId, messageId, actionId, comment }`, `action:comment:error { sessionId, messageId,
  actionId, message? }` (см. 8-3).

## Как реализовано

### Заголовок сессии

- Основной источник — короткое название, которое OpenCode генерирует сам. `opencode.service`
  ловит SSE `session.renamed { data: { sessionID, title } }` (до проверки `completed`, чтобы не
  потерять событие после завершения ответа) и дублирующе читает `title` из
  `GET /api/session/:id` в `finally` перед остановкой сервера; название попадает в
  `OpencodeResult.title` и событие `title`. Gateway (`applyOpencodeTitle` →
  `SessionsService.updateTitleIfChanged`) обновляет `sessions.title` (до 80 символов) только при
  изменении и рассылает `session:updated` владельцу (комната `user:<ownerId>`) либо в комнату
  сессии.
- Заглушка до появления названия OpenCode (и если он его не сгенерировал) строится из первого
  сообщения (`buildFallbackSessionTitle`): токены `/.spec/...` заменяются читаемыми именами
  файлов/разделов, токены `/.task-manager/...` — `задача <id>`, пробелы схлопываются,
  результат обрезается до 50 символов + `…`.
- Старые сессии с сырыми путями в заголовке обновятся при следующем прогоне (GET вернёт уже
  существующий `title` OpenCode); до этого `AiSessionsPanel` раскладывает заголовок через
  `splitSpecSegments`/`parseSessionTitle` на имя без токенов (первая строка, `truncate`) и
  отдельный ряд чипов `SpecChip` (дубли по токену схлопываются). Speed Search ищет по исходному
  `session.title`.

### Статусы занятости сессий в списке чатов

- Сервер — источник истины: `activeSessions` в `sessions.gateway.ts`; `sessionOwners`
  (`sessionId → ownerId`) нужен для адресной рассылки в комнату `user:<ownerId>`.
- `sessions:subscribe` (клиент шлёт на `connect` и после реконнекта) возвращает снимок
  `sessions:busy`, а живые изменения приходят событием `session:busy` — без привязки к
  выбранному чату и его комнате `session:<uuid>`.
- `markSessionActive` вызывается в `onSend` и `resumeRun` (владелец при возобновлении
  подтягивается из `sessions.findById`), `markSessionIdle` — в `finally` обоих путей, включая
  ошибки и рестарт сервера.
- Клиент хранит `busySessionIds: Record<string, boolean>` (не сбрасывается при переключении
  чата; очищается при disconnect/connect_error/reset). `AiSessionsPanel` показывает спиннер
  при `busySessionIds[session.id] || (active && pending)`.
- `pending` и live-состояние по-прежнему относятся только к активному чату (его комната
  `session:<uuid>`).

### Live-состояние и таймлайн

`LiveSessionState` в `sessions.gateway.ts`: `{ text, reasoning, status, actions[], timeline[],
forms[], permissions[], contextUsage, pendingFormAnswer, lastCommittedMessageId }` — в памяти на
время прогона, при reconnect отдаётся в `session:state` (включая `liveContextUsage`). Клиентский
аналог в сторе: `streaming`, `reasoningStreaming`, `liveStatus`, `liveActions`, `liveTimeline`,
`forms`, `formError`, `permissions`, `liveContextUsage`, `pending`, `stopping`,
`actionCommentStreaming`.

Таймлайн строится и в `opencode.service` (сохраняемый результат), и в gateway (live): при первом
`delta`/`reasoning` добавляется/продолжается сегмент `{ type: 'text' | 'reasoning', content }`,
при первом `tool` — `{ type: 'action', actionId }` (повторные `tool` обновляют действие, но не
дублируют сегмент); рассуждения между частями разделяются `\n\n`. `SessionMessageList`
рендерит сегменты: `action` группируются в один `ActionTimeline`, `reasoning` — `ReasoningBlock`,
`text` — `MarkdownContent`. Для старых сообщений без `meta.timeline` используется fallback:
reasoning → actions → content.

### Detached-прогон (`harness-runner.service.ts` / `harness-worker.ts`)

- `startRun`: прежний каталог прогона архивируется в `_history`, затем создаётся
  `<DATA_DIR>/opencode/_runs/<sessionId>` (`job.json`); спавн
  `node harness-launcher.js harness-worker.js job.json` в detached-режиме. Воркер пишет
  `events.jsonl`, `state.json`, `result.json`, `worker.pid` и слушает control-файлы
  (`stop`, `form-reply`, `form-cancel`, `permission-reply`).
- `followRun`: polling `events.jsonl` каждые 120 мс; ждёт `result.json` или смерти pid (20 с
  ожидания); при готовом результате дочитывает и последнюю строку `events.jsonl` без `\n`;
  события `session` (новый `opencodeSessionId`) → `onSessionId`, остальные → `onEvent`.
- `onModuleInit`: активные `session_runs` без job → `recoverOrFailRun` (попытка восстановления из
  `opencode session export`, иначе `LOST_RUN_ERROR` с `meta.lost`), с job — `resumeRun`; плюс
  `listPendingSessions()` с диска. `cleanupRun` архивирует каталог в `_history` и удаляет `_runs`.
- `consumeRun`: если `result.json` есть, его `text/reasoning/actions/timeline` приоритетнее live
  событий (кроме случая разрезания ответа формой, когда `live` содержит только продолжение после
  `live:reset`); если результата нет или он пустой — сначала пробует
  `OpencodeService.recoverSessionAnswer(opencodeSessionId, { projectPath, prompt })`, затем
  сохраняет ответ/ошибку через `upsertAssistantMessage`. При потере ответа ставит `meta.lost=true`
  и шлёт `tool:event` error.
- Идемпотентность сохранения: заранее выделенные `assistantMessageId`, детерминированные UUID
  для префикса ответа до формы (`assistant-before-form:<session>:<form>`) и ответа формы
  (`form-answer:<session>:<form>`); `created_at` этих сообщений больше не задаётся из JS (только
  `now()` БД), поэтому порядок «префикс → ответ пользователя → продолжение ответа» корректен.
  Каталог прогона архивируется/удаляется только после сохранения результата и фиксации
  `opencodeSessionId`/статуса.
- Stop/interrupt: `HarnessRunnerService.stopRun` кладёт control `{ type: 'stop' }`;
  `harness-worker` вызывает `controls.interrupt()` (до готовности контролов запоминает
  `stopRequested` и вызывает при `onReady`). В `opencode.service.run` `interrupt()` отправляет
  `POST /api/session/:id/interrupt`; ответ `{ interrupted: true }` ждёт SSE
  `session.execution.interrupted` (fallback-таймер 4 с), `false`/ошибка завершают прогон
  локально. Результат получает `interrupted: true`, в gateway не запускается recovery и не
  ставится `LOST_ANSWER_ERROR`; сообщение сохраняется с `meta.interrupted=true`.
- Контекст: `readContextUsage()` в `opencode.service.run` ходит в
  `GET /api/experimental/session/:id/context/usage?topItems=1` с таймаутом 5 с. `usedTokens` —
  `window.measured` (если > 0) иначе `estimatedTotal`; `contextWindow` — `window.limit`, а при
  0 — `limit.context` модели из `GET /api/model?types=chat` (сначала точный `providerID/modelID`,
  затем та же модель по `modelID`; кэш 30 с). `percent` ограничен 100 и округлён до 0.1.
  `refreshContextUsage(true)` вызывается на `session.step.ended` (событие `context` в
  `events.jsonl`), дополнительно снимок берётся в `finally` перед остановкой OpenCode-сервера и
  кладётся в `result.contextUsage`. Gateway транслирует `context:usage`, хранит
  `live.contextUsage`, пишет его в `meta.contextUsage` итогового/промежуточного сообщения. Клиент
  в `WorkspacePage` берёт live-снимок при `pending`, иначе последний `meta.contextUsage` из
  истории, и рендерит `ContextUsageBadge`; при отсутствии данных показывает «Контекст: —».

### Формы вопросов

- Воркер получает `{ replyForm, cancelForm }` (`POST /api/session/:id/form/:formId/reply`,
  `DELETE /api/session/:id/form/:formId?message=`) и отвечает на события OpenCode
  `form.replied`/`form.cancelled` (или локально при 404/409).
- `flushPendingFormAnswer` в gateway при `formSettled(answered)` и начале продолжения ответа
  разрезает live-ответ: сохраняет префикс ассистента с детерминированным UUID, шлёт
  `live:reset`, сохраняет user-сообщение с `meta.formAnswers`, после чего ответ продолжается.
- `normalizeForm` в `opencode.service.ts` нормализует поля; `buildFormAnswers` и
  `flushPendingFormAnswer` — в gateway.

## Ограничения и не реализовано

- Stop прерывает прогон: продолжение с очереди/steer после interrupt не поддерживается
  (`resume=true` не используется); после остановки пользователь отправляет новый запрос вручную.
- Контекстный API OpenCode помечен экспериментальным; при недоступности endpoint или
  неизвестном лимите модели `contextWindow=0`, процент не показывается (бейдж показывает только
  занятые токены). Для старых сообщений без `meta.contextUsage` данные появятся после
  следующего прогона (исторический контекст задним числом не запрашивается).
- `meta.usage`/`meta.steps`/стоимость сохраняются, но отдельно в UI не отображаются (контекстный
  бейдж показывает только токены активного контекста и размер окна).
- Нет ручного переименования сессии в UI (серверный `PATCH title` есть); `harnessEnabled` в UI
  не переключается и при запуске не проверяется. Заголовок старой сессии с сырым путём
  обновляется на название OpenCode только после следующего сообщения в этой сессии (или если
  OpenCode не вернул `title` — остаётся очищенная заглушка/старый заголовок, разложенный на имя и
  чипы).
- В списке чатов показывается только бинарный статус «выполняется» (спиннер); различий между
  генерацией, ожиданием формы и подтверждения нет. Нет закладок/пинов/групп/поиска по
  сообщениям.
- Удалённые файлы в `meta.files` не определяются; при недоступности манифеста список пуст.
- При отсутствии `opencodeSessionId` контекст — грубая склейка последних 10 сообщений, а не
  полноценная история.
- Удаление сессии не останавливает detached-воркер и не чистит `_runs/<sessionId>` и
  архив `_history/<sessionId>`.
- Восстановление из OpenCode (`recoverSessionAnswer`) не восстанавливает `meta.files`, `usage`,
  `steps` и привязанные комментарии LLM к действиям; промпт ищется в экспорте по точному тексту
  `job.prompt`, иначе (если промпта нет) берётся последний user-промпт сессии.
- Архив `_history/<sessionId>/<runId>/` и база OpenCode `_data` не ротируются и автоматически не
  чистятся (растут по мере работы).

## Где менять

- События/команды Socket.IO, live-состояние, восстановление:
  `server/src/sessions/sessions.gateway.ts` (`LiveSessionState`, `applyLiveEvent`, `consumeRun`,
  `flushPendingFormAnswer`, `addPendingPermission`, `generatePermissionHint`).
- Статусы занятости в списке чатов: `markSessionActive`/`bindSessionOwner`/`markSessionIdle`,
  `onSessionsSubscribe` в `sessions.gateway.ts`; `busySessionIds`, обработчики
  `sessions:busy`/`session:busy` в `web/src/modules/sessions/store.ts`; спиннер в
  `AiSessionsPanel.tsx`.
- REST/поля сессии и сущности: `sessions.controller.ts`, `sessions.service.ts`, DTO,
  `entities/session.entity.ts`, `web/src/shared/types.ts`, `web/src/modules/sessions/store.ts`.
- Stop/abort: control-тип `stop` в `harness-runner.types.ts`, обработка в `harness-worker.ts`,
  `stopRun` в `harness-runner.service.ts`, `interrupt` и SSE-обработка
  `session.execution.interrupted` в `opencode.service.ts`, событие/ack `session:stop` в
  `sessions.gateway.ts`, action `stopGeneration` в `store.ts`, кнопка Stop в
  `WorkspacePage.tsx`.
- Контекстное окно/токены: `readContextUsage`/`resolveContextWindow` в `opencode.service.ts`,
  `context`-событие и `meta.contextUsage` в `sessions.gateway.ts`, `liveContextUsage`/событие
  `context:usage` в `store.ts`, `ContextUsageBadge.tsx` и тулбар `WorkspacePage.tsx`.
- Логика OpenCode/события/таймауты/файлы: `server/src/opencode/opencode.service.ts`
  (`run`, `handleEvent`, `collectProjectManifest`, `completeText`, `streamText`,
  `recoverSessionAnswer`, `prepareEnvironment`/`migrateLegacyDataDir`).
- Надёжность сохранения/восстановление потерянного прогона: `consumeRun`, `recoverOrFailRun`,
  `failRun` в `sessions.gateway.ts`; `archiveRun`/`cleanupRun`/`followRun` в
  `harness-runner.service.ts`; `upsertAssistantMessage` в `sessions.service.ts`; плашки
  `recoveredFrom`/`lost` в `SessionMessageList.tsx`.
- UI таймлайна/форматирования/рассуждений: `SessionMessageList.tsx`, `ActionTimeline.tsx`,
  `toolDisplay.ts`, `ReasoningBlock.tsx`.
- Формы вопросов: `SessionFormPanel.tsx`, `normalizeForm` в `opencode.service.ts`,
  `buildFormAnswers`/`flushPendingFormAnswer` в `sessions.gateway.ts`.
- Пресеты/модели: `server/src/harness/harness-presets.service.ts`
  (`<DATA_DIR>/harness-presets.json`), меню пресета в `WorkspacePage.tsx`.
