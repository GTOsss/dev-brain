# LLM-комментарии к действиям harness

Спека описывает фичу из коммита `e1e28ba` (`feat(sessions): комментарии ИИ к действиям harness`).

## 1. Назначение

Пользователь видит в таймлайне действие harness (например, запуск shell-команды) и может по
запросу получить от LLM краткое пояснение: что делает команда, что означают флаги и аргументы,
какие возможны побочные эффекты. Комментарий:

- обычно генерируется по явному запросу пользователя (кнопка в UI);
- в безопасном режиме для CLI-действия, ожидающего подтверждения, тот же комментарий
  генерируется автоматически как подсказка (см. `spec/sec-mod.md`); после сохранения он
  переиспользуется кнопкой «Объяснить действие» без повторного вызова LLM;
- привязан к конкретному действию (`actionId`) внутри сообщения и сохраняется в БД;
- доступен всем участникам комнаты сессии в реальном времени;
- переживает перезагрузку страницы, т.к. хранится в JSONB-поле `actions` сообщения.

Поддерживаются только действия типа CLI (shell-команды). Остальные типы действий кнопку
объяснения не показывают и через API отклоняются с `400`.

## 2. Термины и модель данных

```ts
interface OpencodeActionComment {
  text: string;      // очищенный текст ответа LLM
  kind: string;      // тип действия, сейчас всегда 'cli'
  model?: string;    // модель, которой задан вопрос (если определена)
  createdAt: number; // unix ms
}

interface OpencodeAction {
  // ... существующие поля
  comment?: OpencodeActionComment | null;
}
```

- На сервере тип объявлен в `server/src/opencode/opencode.types.ts`.
- На клиенте — `MessageActionComment` в `web/src/shared/types.ts` и `comment` в `MessageAction`.
- Хранение: поле `comment` в элементе массива `message.actions` (JSONB). Отдельной таблицы нет.

## 3. Конфигурация

Файл `<dataDir>/action-comments.json` (dataDir берётся из `HarnessPresetsService.getDataDir()`).
При отсутствии файла сервис создаёт его со значениями по умолчанию:

```json
{
  "enabled": true,
  "kinds": {
    "cli": {
      "enabled": true,
      "prompt": "Ты объясняешь пользователю, что делает команда терминала. Кратко и по делу объясни назначение команды, основные аргументы и флаги, а также возможные побочные эффекты. Не выполняй команду и не предлагай её запускать. Опирайся только на текст команды.",
      "maxCommandLength": 16000
    }
  }
}
```

Правила чтения конфига:

- Файл читается при каждом запросе комментария (горячая правка без перезапуска).
- Некорректный JSON / ошибка чтения → используются значения по умолчанию (без падения).
- `enabled: false` на верхнем уровне отключает фичу целиком (`400`).
- `kinds.<kind>.enabled === false` отключает конкретный тип (`400`).
- Значение `kinds.<kind>` может быть строкой — тогда это `prompt`, а тип считается включённым.
- Ключи `kinds` нормализуются к нижнему регистру.
- `maxCommandLength` — положительное целое, иначе игнорируется (дефолт 16000).
- `model` — необязательная строка; пустая/пробельная игнорируется.
- `enabled` у типа по умолчанию `true` (отключается только явным `false`).

Приоритет выбора модели:

1. `kinds.<kind>.model` из `action-comments.json`;
2. модель пресета harness, к которому привязана сессия (`HarnessPresetsService.resolveModel`);
3. если ничего не задано — модель по умолчанию из `completeText`
   (`OPENCODE_MODEL` → модель дефолтного пресета).

## 4. Определение CLI-действия и подготовка промпта

`resolveCliAction(action)`:

1. `action.input` может быть объектом, JSON-строкой или обычным текстом.
   Строка, начинающаяся с `{` или `[`, пытается распарситься как JSON (неполный JSON во время
   стриминга допустим — тогда используется как raw-текст).
2. Действие считается shell-подобным, если:
   - `action.tool` (в нижнем регистре) входит в множество
     `shell, shell_client, bash, sh, zsh, fish, cmd, powershell, pwsh, terminal`, **или**
   - во входе есть строковое поле `command` и при этом нет полей `path`, `filePath`, `file_path`.
3. Команда извлекается из первого непустого строкового поля среди `command`, `cmd`, `script`.
   Для не-JSON raw-текста берётся сам текст (если он не начинается с `{`/`[`).
4. Если команда не найдена или пустая → `null` (действие не поддерживается).

Правила синхронизированы с `web/src/modules/sessions/toolDisplay.ts`.

Подготовка запроса:

- Из команды удаляются NUL-символы (`stripNullChars`), текст тримится.
- Если длина команды больше `maxCommandLength`, команда обрезается до лимита.
- Шаблон промпта: если в нём есть плейсхолдер `{{command}}`, он заменяется на команду
  (все вхождения); иначе к промпту добавляется блок `\n\nКоманда:\n<команда>`.
- Пустой шаблон промпта → `400`.

## 5. Backend API

### 5.1. Запрос комментария

`POST /sessions/:id/messages/:messageId/actions/:actionId/comment`

- Требует аутентификации (`AuthGuard`), доступ проверяется по владельцу сессии.
- `:id` и `:messageId` — UUID (`ParseUUIDPipe`), `:actionId` — строка.
- Ответ `200`:

```json
{
  "sessionId": "uuid",
  "messageId": "uuid",
  "actionId": "action-id",
  "comment": { "text": "...", "kind": "cli", "model": "...", "createdAt": 1767... }
}
```

Логика:

1. Проверяется владение сессией и сообщением; действие ищется в `message.actions` по `id`.
   Сессия/сообщение/действие не найдены → `404`.
2. Если у действия уже есть `comment.text` — возвращается сохранённый комментарий **без вызова
   LLM** (кэш на уровне данных).
3. Иначе определяется `defaultModel` из пресета сессии и вызывается
   `ActionCommentsService.commentAction` с колбэком `onDelta`: каждая дельта итогового
   текста broadcast-ится в комнату `session:<sessionId>` событием `action:comment:delta`
   с payload `{ sessionId, messageId, actionId, delta }` (рассуждения модели не стримятся).
4. Комментарий сохраняется через `sessions.setActionComment`, затем в комнату
   `session:<sessionId>` broadcast-ится событие `action:comment` с payload
   `{ sessionId, messageId, actionId, comment }`. При ошибке генерации/сохранения после
   начала стриминга broadcast-ится `action:comment:error` с payload
   `{ sessionId, messageId, actionId, message }`, чтобы другие вкладки сбросили частичный текст.
5. Параллельные одинаковые запросы (`sessionId:messageId:actionId`) объединяются: второй
   запрос получает тот же `Promise`, повторный вызов LLM не происходит.

Ошибки:

- `400` — фича/тип отключены, неподходящий тип действия, пустой промпт.
- `404` — чужая/несуществующая сессия, сообщение или действие.
- `502` — ошибка вызова LLM (сервер не стартовал, таймаут, не-2xx ответ, пустой ответ).

### 5.2. Сервис `ActionCommentsService`

`server/src/action-comments/action-comments.service.ts` — модуль `ActionCommentsModule`
(импортирует `HarnessModule`, `OpencodeModule`; экспортирует сервис; подключён в `SessionsModule`).

- Загружает конфиг, определяет тип и команду, собирает промпт и модель; при наличии
  `onDelta` вызывает `OpencodeService.streamText` и пробрасывает очищенные от NUL дельты,
  иначе — `OpencodeService.completeText`.
- Чистит ответ от NUL-символов и тримит; пустой ответ → `502`.
- Возвращает `{ text, kind: 'cli', model?, createdAt: Date.now() }`.
- `isCommentingEnabled(action)` проверяет, включены ли комментарии для типа действия с учётом
  `action-comments.json` (используется безопасным режимом, чтобы не запускать LLM и не
  показывать ошибку при отключённой фиче).
- Одновременные запросы комментария для одного действия объединяются по его `id` (single-flight),
  общий для безопасного режима и ручного эндпоинта; повторный запрос возвращает тот же Promise
  и не запускает вторую генерацию LLM.

### 5.3. Хранение `SessionsService`

- `findOwnedMessage(ownerId, sessionId, messageId)` — проверяет владение сессией и находит
  сообщение или бросает `404`.
- `setActionComment(ownerId, sessionId, messageId, actionId, comment)`:
  - проверяет владение сессией;
  - санитизирует комментарий (`sanitizeForStorage`, `stripNullChars`, trim);
  - внутри транзакции читает сообщение с `pessimistic_write`-блокировкой строки, чтобы
    параллельные сохранения комментариев в одном сообщении не перезатёрли друг друга;
  - заменяет `comment` у нужного действия в копии массива `actions`, сохраняет сообщение;
  - возвращает сохранённый `safeComment`; если действие исчезло — `404`.

### 5.4. Real-time

- `SessionsGateway.broadcastActionComment(sessionId, { messageId, actionId, comment })`
  отправляет в комнату `session:<sessionId>` событие `action:comment`.
- `broadcastActionCommentDelta(sessionId, { messageId, actionId, delta })` —
  событие `action:comment:delta`.
- `broadcastActionCommentError(sessionId, { messageId, actionId, message })` —
  событие `action:comment:error`.

Если сервер не запущен, отправка игнорируется.

### 5.5. Одноразовый вызов LLM `OpencodeService.completeText`

`server/src/opencode/opencode.service.ts`:

- Чистый stateless-вызов `POST /api/experimental/generate/text` у временно поднимаемого
  OpenCode-сервера: без сессии, истории, инструментов, MCP и файлов проекта.
- Модель: аргумент → `OPENCODE_MODEL` → модель дефолтного пресета. Некорректная ссылка на
  модель → ошибка.
- Рабочая директория — нейтральная `<tmpdir>/ai-ide-commentary`, чтобы OpenCode не видел проект
  пользователя.
- Временный конфиг: `$schema`, `mcp: {}`, провайдеры из `HarnessPresetsService.buildOpencodeProviders()`
  и `model` (если задана); пишется в `systemDir/commentary/opencode-<uuid>.json` через
  расширенные опции `prepareEnvironment(projectPath, { config, configPath })`.
- Для моделей `opencode-go/*` и `opencode/*` выполняется `ensureGlobalAuth`.
- Сервер запускается на `127.0.0.1` со случайным портом (`serve --hostname 127.0.0.1 --port 0`);
  адрес и basic-auth пароль парсятся из stdout; таймаут старта — 20 с.
- Таймаут запроса — `input.timeoutMs` или `OPENCODE_COMMENT_TIMEOUT_MS` (дефолт 60 с).
- Ответ разбирается как JSON (или raw-строка): поддерживаются `text`, `data.text`,
  `data.content` (конвертируется в текст), строка; пустой ответ → ошибка.
- В `finally` дочерний процесс убивается, временный конфиг удаляется.

### 5.6. Поточный вызов `OpencodeService.streamText`

`streamText({ prompt, model, timeoutMs, onDelta })` использует тот же изолированный
временный OpenCode-сервер и конфиг, но вместо stateless-endpoint:

- создаёт одноразовую сессию в нейтральной директории с `permissions` deny-all
  (инструменты запрещены) и подписывается на SSE `/api/event`;
- отправляет промпт через `POST /api/session/:id/prompt` с повтором при
  `ModelNotFoundError`, пока модель прогревается;
- обрабатывает только текстовые события (`session.text.started/delta/ended`) и зовёт
  `onDelta` на каждую дельту; события рассуждений игнорируются;
- завершает стрим по `session.execution.succeeded`, а ошибки выполнения/таймаут
  превращает в исключение;
- в `finally` удаляет одноразовую сессию (best-effort), убивает сервер и удаляет конфиг.

## 6. Frontend

### 6.1. Проброс идентификаторов

`SessionMessageList` передаёт `sessionId` в `MessageBubble`, а тот — `sessionId` и `messageId`
в `TimelineContent`/`ActionTimeline`. `ActionTimeline` прокидывает их в каждый `ActionItem`.

### 6.2. Кнопка объяснения в `ActionTimeline`

- Показывается (`canExplain`), только если заданы `sessionId`, `messageId` и у действия
  распознана CLI-команда (`toolDisplay.command !== undefined`).
- Кнопка — иконка `MessageCircleQuestionMark` (активная загрузка — крутящийся `Loader2`,
  кнопка `disabled`). Если комментарий уже есть — иконка подсвечена синим, tooltip
  «Показать объяснение LLM», иначе «Объяснить действие с помощью LLM».
- Клик: `preventDefault`/`stopPropagation`, при необходимости раскрывает `<details>`
  (если не включён `alwaysOpen`), затем, если комментария ещё нет и запрос не в полёте,
  вызывает `requestActionComment(messageId, actionId)`.
- Ошибка запроса отображается красным блоком внутри раскрытого действия; можно повторить.
- Если у действия есть `action.comment.text` или приходит стрим `action:comment:delta`,
  над содержимым выводится блок «Объяснение LLM» с текстом комментария (частичный текст
  во время стриминга), отрендеренным через `MarkdownContent` (как основной ответ и рассуждения).
- При наличии комментария повторный клик не шлёт новый запрос.

Попутно в `ActionTimeline` метаданные в raw- и обычном режиме рендерятся через новый компонент
`MetadataTiles` (сетка плиток вместо одного `<pre>` в raw-режиме).

### 6.3. Store `web/src/modules/sessions/store.ts`

- `requestActionComment(messageId, actionId): Promise<MessageActionComment>`:
  - берёт `activeSessionId` (иначе ошибка «Сессия не выбрана»);
  - `POST /sessions/:sessionId/messages/:messageId/actions/:actionId/comment`;
  - если активная сессия не сменилась, прикрепляет комментарий к сообщению в состоянии;
  - возвращает комментарий.
- `actionCommentStreaming: Record<string, string>` — частичные тексты по ключу
  `${messageId}:${actionId}`.
- Подписка на `action:comment:delta`: при совпадении `sessionId` дописывает `delta` в
  `actionCommentStreaming[key]`.
- Подписка на `action:comment:error`: очищает частичный текст для этого действия.
- Подписка на socket-событие `action:comment`: если `payload.sessionId === activeSessionId`,
  обновляет сообщение (`attachActionComment`) и очищает частичный текст, иначе игнорирует.
- `attachActionComment(messages, { messageId, actionId, comment })` — иммутабельно обновляет
  нужное действие в нужном сообщении; если ничего не изменилось, возвращает исходный массив.

## 7. Сценарий пользователя

1. Пользователь открывает сессию и видит действие harness с shell-командой.
2. Нажимает иконку вопроса — действие раскрывается, показывается спиннер.
3. Сервер проверяет владение, находит действие, при отсутствии комментария вызывает LLM через
   одноразовый OpenCode-сервер, сохраняет результат и broadcast-ит `action:comment`.
4. Все открытые вкладки сессии получают комментарий и показывают блок «Объяснение LLM».
5. Повторное нажатие или перезагрузка страницы отдают сохранённый комментарий без вызова LLM.

## 8. Границы фичи (не входит)

- Автоматическая генерация комментариев при появлении действия, кроме подсказки CLI-действию,
  ожидающему подтверждения в безопасном режиме (см. `spec/sec-mod.md`); для остальных действий
  комментарий по-прежнему запрашивается только явно.
- Явный UI редактирования `action-comments.json`.
- Объяснение не-CLI действий (файловые операции, MCP-инструменты и т. п.).
- Стриминг рассуждений LLM: в UI стримится только итоговый текст подсказки.
- Защита от промпт-инъекций сверх того, что команда передаётся как данные в промпте
  (инструменты и файлы проекта в вызове недоступны).
