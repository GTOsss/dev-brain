# Взаимодействие с harness (OpenCode)

Запуск OpenCode harness в корне открытого проекта, потоковая синхронизация
сообщений/рассуждений/действий/форм/подтверждений через Socket.IO, остановка генерации,
контекстное окно, восстановление состояния и список созданных/изменённых файлов.

UI панели и списка AI-сессий — в `.spec/8-ai-сессии/8-1-список-ai-сессий.md`; модель и
контракты сессий (создание, выбор, заголовки, статусы занятости, пресеты, REST/Socket.IO) — в
`.spec/8-ai-сессии/8-8-модель-и-контракты-сессий.md`. Безопасный режим и его связка с режимом только
чтения (RO) — в `.spec/8-ai-сессии/8-2-безопасный-режим.md`; LLM-комментарии к действиям — в
`.spec/8-ai-сессии/8-3-комментарии-к-действиям.md`; обзорщик спецификации в пустом чате — в
`.spec/8-ai-сессии/8-4-обзорщик-спецификации.md`; композер, его клавиатура и инлайн-чипы
`/.spec/...` — в `.spec/8-ai-сессии/8-5-композер-и-чипы-спецификации.md`; многозадачность
через отдельные git-ветки (worktree) — в
`.spec/8-ai-сессии/8-7-многозадачность-worktree.md`.

Связанные спеки: `.spec/4-рабочая-область/4-рабочая-область.md`,
`.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`.
Логика хоткеев, реестр и конфликты (включая `Ctrl+Shift+±`, `Alt`-связки, `Tab/Shift+Tab` и
формы) — `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`.

## Функционал

### Запуск harness и потоковый ответ

- `session:send { sessionId, content, attachments? }`: `attachments` — массив id вложений
  (UUID), загруженных через `POST /api/sessions/:id/attachments`; сообщение может быть только
  с вложениями (пустой `content`). Перед чтением сессии дожидается идущей операции с
  worktree (`waitForWorktreeCreation` — пред-создание/отмена, чтобы не запустить прогон в
  основном каталоге вместо создаваемой ветки, см. 8-7); затем сервер проверяет владельца
  сессии и каждое вложение (`SessionAttachmentsService.resolveForSend`: вложение принадлежит
  этой сессии, метаданные и файл существуют, размер в лимите; при ошибке — `session:error` без
  сохранения сообщения и запуска). Сохраняется сообщение пользователя с
  `meta: { attachments: [{ id, name, mime, size, kind }] }` (уходит клиентам в
  `message:created` и остаётся в истории), вложения помечаются отправленными (`markSent`). Создаётся запись
  `session_runs` (`id`, `assistantMessageId`, `opencodeSessionId`, `status`), запускается
  detached-воркер с `cwd = projectPath` (`project.path` или worktree-каталог сессии, см. 8-7),
  `PWD`/`INIT_CWD = projectPath`, моделью пресета, `safeMode`, `roMode`, `opencodeSessionId`,
  вложениями (`files: [{ uri: <абсолютный file:-URL>, name }]` из `DATA_DIR` — не смешиваются с
  текстом и применяются в том числе в сессии с worktree) и необязательным агентом из
  `OPENCODE_AGENT` (прокидывается в `job.config.opencodeAgent` и далее в переменные воркера).
- Режим RO (`session.roMode`, см. 8-8/8-2/8-5): `roMode` прокидывается из `onSend` в
  `HarnessJob.roMode` и `OpencodeRunOptions.roMode`. В RO-сессии ссылки на задачи/спеки — только
  контекст обычного чата: подготовительная логика по `draft`/`done` не запускается (не
  выставляется `session.preparation`, не добавляется предупреждение, не подмешивается
  `buildPreparationPrompt`, даже если флаг был выставлен ранее), автопред-создание/автосоздание
  worktree по задачам не выполняется. Если worktree у сессии уже создан, прогон идёт в его
  каталоге и остаётся read-only.
- Если у сессии ещё нет `opencodeSessionId`, в промпт подмешивается контекст последних 10
  сообщений (каждое обрезается до 2000 символов; к сообщениям с вложениями добавляется
  пометка `[Вложения: имена]`). Заголовок-заглушка первого сообщения при пустом тексте
  строится по имени первого вложения (`buildFallbackSessionTitle`).
- Вложения в OpenCode: `HarnessRunnerService.startRun` кладёт `files` в `job.json` →
  `harness-worker` → `OpencodeRunOptions.files` → `OpencodeService.run` отправляет
  `POST /api/session/:id/prompt` с телом `{ text: prompt, ...(files?.length ? { files } : {}) }`.
  Поле `text` не меняется (для `recoverSessionAnswer`/поиска промпта); `buildPreparationPrompt`
  по-прежнему применяется только к тексту.
- OpenCode запускается как локальный сервер `opencode serve --hostname 127.0.0.1 --port 0` с
  `cwd = projectPath`, `OPENCODE_WORKDIR`/`PWD`/`INIT_CWD = projectPath`, basic-auth паролем из
  stdout. Агент прогона передаётся в `POST /api/session` (`agent`) и дополнительно фиксируется
  в сессии OpenCode через `POST /api/session/:id/agent`: при `roMode` — собственный
  RO-агент `dev-brain-ro`, иначе `OPENCODE_AGENT` (если задан) или встроенный `build`. Агент
  передаётся всегда, поэтому после выключения RO следующий прогон уже существующей сессии
  OpenCode возвращает её к не-RO агенту. Permissions сессии патчатся на каждый прогон
  (`PATCH /api/session/:id`): `SAFE_MODE_PERMISSIONS` (`*/* ask`, `question allow`) при
  `safeMode`, правила RO (`deny` на мутации + разрешённые чтения) при `roMode`, а при
  `safeMode + roMode` — подтверждение разрешённых чтений (`ask`), `question allow` и `deny`
  на запрещённые RO действия (RO-запрет идёт после `ask` и приоритетнее его); вне режимов —
  `[]`. Конфиг лежит в `<DATA_DIR>/opencode/_system`, временные TMP/cache/state — в `_temp`,
  а постоянное хранилище OpenCode (`opencode.db` с сессиями/сообщениями, auth) — в
  `<DATA_DIR>/opencode/_data` (старый `_temp/data` однократно мигрируется в `_data`). Для
  моделей `opencode-go/*` выполняется синхронизация глобальной авторизации (см. «Авторизация
  OpenCode (opencode-go)»).
- Общие инструкции harness Dev Brain: текст по умолчанию захардкожен в
  `server/src/opencode/harness-instructions.ts` (`HARNESS_INSTRUCTIONS`). Пользователь
  проекта может заменить его своим файлом `.dev-brain/harness-instructions.md`
  (`PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH`, читается
  `loadProjectHarnessInstructions`): непустой текст файла **заменяет** встроенные
  инструкции целиком; нет файла, пустой/пробельный текст или ошибка чтения/каталог вместо
  файла → прежний встроенный текст. `prepareEnvironment` кладёт текст в
  `<DATA_DIR>/opencode/_system/` — встроенный в `harness-instructions.md`,
  пользовательский в `harness-instructions-<sha256[:16]>.md` (атомарная запись; разные
  проекты/прогоны не перезаписывают инструкции друг друга) — и подключает файл через поле
  `instructions` сгенерированного `opencode.json` (`OpencodeService.buildOpencodeConfig`).
  Сессионный прогон (`OpencodeService.run` → `prepareEnvironment` с
  `userInstructionsProjectRoot`) берёт `projectRoot` — корень основного проекта:
  `SessionsGateway.onSend` передаёт `projectRoot: project.path` в
  `HarnessRunnerService.startRun` → `HarnessJob.projectRoot` в `job.json` →
  `harness-worker` → `OpencodeRunOptions.projectRoot`; восстановленный после рестарта
  сервера прогон сохраняет `projectRoot` из `job.json`. Для каждого прогона `run` пишет
  собственный `opencode.json` в `_system/runs/<uuid>/` (удаляется после прогона);
  служебные вызовы (`completeText`/`streamText`, `deleteSession`,
  `recoverSessionAnswer`) пользовательские инструкции не подключают — всегда
  встроенные. В секцию `agents` этого конфига попадает
  переопределение скрытого агента `title` из `buildTitleAgentConfig` и собственный
  primary-агент RO `dev-brain-ro` из `server/src/harness/ro-agent-config.ts`: `mode: 'primary'`,
  системный промпт помощника только чтения (отвечает, объясняет, ищет и читает файлы,
  предлагает изменения текстом/патчем в ответе, не меняет файлы и не обходит запреты) и
  упорядоченные `permissions` (последнее совпавшее правило побеждает): общий `deny`, явные
  `allow` для `read`, `glob`, `grep`, `question`, `skill`, `webfetch`, `websearch` и `deny` для
  `edit` (покрывает `edit`/`write`/`patch`), `shell`, `subagent`, `execute`, `opencode_api`,
  `external_directory`, `generate_image`; запись plan-файлов запрещена. Файл содержит правило
  про `glob` OpenCode:
  по умолчанию он пропускает скрытые каталоги (`.spec`, `.task-manager`, `.opencode`),
  поэтому нужно передавать `hidden: true` и каталог в `path` (например,
  `{ "pattern": "**/*.md", "path": ".spec", "hidden": true }`) либо использовать
  shell/read. Инструкция действует для любой сессии harness и уже открытых проектов
  без ручной правки их `AGENTS.md`.
- Каталог сессии OpenCode: сессия привязана к `location.directory` навсегда —
  `POST /api/session` с существующим `id` игнорирует новый `location.directory`. Перед промптом
  `opencode.service.run` читает `GET /api/session/:id`: при расхождении `location.directory` с
  каталогом прогона сессия переносится `POST /api/session/:id/move { directory }` (история
  сохраняется) и каталог перепроверяется. Если сессию не удалось прочитать/перенести, создаётся
  новая сессия OpenCode без `id` (`onSessionId` сохраняет новый id в БД). После создания
  `location.directory` сверяется с каталогом прогона; при расхождении прогон останавливается
  ошибкой, чтобы инструменты не меняли файлы в чужом каталоге.
- Диагностика cwd: `harness-worker` и `opencode.service.run` пишут в `events.jsonl`
  (архивируется в `_history/<sessionId>/<runId>/`) события `diagnostic` с `worker.cwd`,
  `PWD`/`INIT_CWD`, `job.projectPath`, id сессии, фактическим `location.directory` до/после
  переноса/создания и действием (`created`/`reused`/`moved`/`recreated`). UI такие события
  игнорирует.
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
- Таймер выполнения прогона: в тулбаре открытой AI-сессии (`WorkspacePage`, рядом с кнопкой
  Stop и статусными бейджами) показывается компактный таймер активного прогона при `pending`
  (`data-session-run-timer="running"`), а при простое — таймер последнего завершённого прогона
  этой сессии (`data-session-run-timer="done"`). При наведении (`title`/`aria-label`) —
  детализация из трёх величин: прошло с момента отправки сообщения (`finishedAt - sentAt` или
  текущее время во время прогона), задержка запуска harness (`startedAt - sentAt`, до старта
  тикает как текущее ожидание) и время работы harness (`finishedAt - startedAt` или текущее
  время; ожидание формы/подтверждения входит в работу). Интервалы считаются по настенным часам,
  отрицательные значения и `NaN` не показываются, недоступные метки — `—`. Таймер обновляется
  раз в секунду через общие секундные часы (`web/src/shared/clock.ts`, один `setInterval` на
  всех подписчиков, тик только при видимой вкладке); последний завершённый прогон берётся из
  `meta.runTiming` сообщений истории, поэтому таймер сохраняется после F5, реконнекта и
  перезапуска сервера. Для старых сообщений/прогонов без `runTiming` таймер не показывается.
  Метки прогона: `sentAt` — серверное время сохранения пользовательского сообщения, `startedAt`
  — фактический момент отправки промпта в OpenCode (`runStarted` в `OpencodeService.run`),
  `finishedAt` — завершение прогона. Live-состояние отдаёт `liveRunTiming` в `session:state` и
  обновляется событием `session:run-timing`; итоговые метки сохраняются в
  `MessageMeta.runTiming` итогового сообщения ассистента (успех, ошибка, `Stop`/`interrupted`,
  `lost`, восстановленный из OpenCode ответ; при разрезании формы — на итоговом сообщении
  прогона, не на промежуточном префиксе).
- Контекст: после каждого `session.step.ended` и в конце прогона `opencode.service` читает
  `GET /api/experimental/session/:id/context/usage` (`usedTokens` = `window.measured` или
  `estimatedTotal`, `contextWindow` = `window.limit`, при 0 — `limit.context` модели из
  `GET /api/model?types=chat`), шлёт live-событие `context` → gateway `context:usage`, а итог
  сохраняет в `meta.contextUsage`. В композере (`SessionComposer`), вплотную к кнопке
  отправки, показывается компактный бейдж `ContextUsageBadge` без статического текста
  «Контекст:»: иконка, процент, занятые/размер окна токенов, прогресс-бар и подробный tooltip.
- UI: лента сообщений (история + live), `ReasoningBlock` (раскрываемые рассуждения, запоминает
  раскрытие), `ActionTimeline` (действия harness), Markdown-текст ответа, блок «Созданные и
  изменённые файлы (N)» (показывается перед окончательным ответом LLM; окончательный ответ —
  последний непустой текстовый сегмент `timeline` или `content` без таймлайна — выделяется
  тонким общим зелёным бордером, акцентным левым зелёным бордером и минимальной зелёной подложкой, без метки), ошибка,
  структурированные ответы формы (`meta.formAnswers`). Особые
  метки сообщений: `meta.recoveredFrom='opencode'` — жёлтая плашка «ответ восстановлен из сессии
  OpenCode»; `meta.lost=true` + `meta.error` — явный блок «Ответ от harness утерян»;
  `meta.interrupted=true` — плашка «Генерация остановлена пользователем».
- Объединяющий аккордеон деталей harness (`HarnessDetailsAccordion.tsx`): для каждого
  assistant-сообщения (и live-сообщения) рассуждения, действия и промежуточные текстовые
  сегменты (всё, кроме последнего непустого текста — окончательного ответа) собираются в один
  сворачиваемый `<details>` в хронологическом порядке сегментов таймлайна; внутри сохраняются
  прежние `ReasoningBlock`, `ActionTimeline` и промежуточный Markdown. По умолчанию аккордеон
  свёрнут — на виду остаётся только окончательный ответ, блок «Созданные и изменённые файлы (N)»
  перед ним и плашки `recoveredFrom`/`interrupted`/`lost`/ошибки. Fallback старых сообщений без
  `meta.timeline` подчиняется тем же правилам: `reasoning` и `actions` уходят в аккордеон,
  `content` — наружу. Если окончательного текста нет, аккордеон всё равно рендерится свёрнутым;
  сообщение только с ответом аккордеон не создаёт. Заголовок аккордеона показывает подпись
  «Детали работы harness», сводку (число действий/рассуждений/промежуточных текстов), для live —
  спиннер и `liveStatus`, при `meta.error` — красный признак «Ошибка». Раскрытие запоминается в
  памяти вкладки (`useActionFoldingStore.accordions` по ключам `message:<id>` / `live:<sessionId>`),
  не сбрасывается при стриминге и новых сообщениях; при переходе live-сообщения в сохранённое
  (и при разрезе ответа формой) раскрытие переносится с live-ключа на сохранённое сообщение до
  отрисовки. Стриминг рассуждений/действий аккордеон принудительно не раскрывает. DOM-хуки:
  `data-harness-accordion="true"`, `data-harness-accordion-key`, `data-harness-accordion-open="true|false"`.
- `Ctrl/Cmd+Shift+±` и кнопки тулбара «Раскрыть/Свернуть все вызовы инструментов» также
  управляют аккордеонами: `expand-all` раскрывает аккордеоны, вложенные `ActionItem` и
  `ReasoningBlock`; `collapse-all` сворачивает аккордеоны к представлению по умолчанию и
  вложенные действия/рассуждения. `alwaysOpenActions` (`Alt+R`, «Все вызовы раскрыты») держит
  раскрытыми аккордеоны и вложенные `ActionItem` (кнопки тулбара при этом disabled).
- `ActionTimeline`: статус-иконка, tool-бейдж, сводка (`shell · команда`), длительность,
  раскрываемый `<details>` с запоминанием состояния (`actionFolding.ts`), режим «Все вызовы
  раскрыты», читаемый вид (поля/команда/результат/ошибка/метаданные плитками) и raw JSON, кнопка
  «Объяснить действие с помощью LLM» (только CLI-действия; см. 8-3).
- Навигация по шагам harness в ленте AI-сессии: в открытом AI-чате
  (`activePanel === 'ai'`, есть активная сессия, фокус не в Monaco) `Ctrl/Cmd+Shift+Alt+↑/↓`
  последовательно выбирает предыдущий/следующий шаг harness по всей истории и live-сообщению в
  хронологическом порядке — блок рассуждений (`ReasoningBlock`) или отдельное действие
  (`ActionItem` в `ActionTimeline`, включая сгруппированный таймлайн). Первое нажатие `↓` от
  невыбранного состояния выбирает первый шаг, `↑` — последний; на границах список не
  зацикливается. Выбранный шаг прокручивается в видимую область ленты (`scrollIntoView`,
  `block: 'nearest'`), заметно подсвечивается (акцентная sky-обводка, левая полоса и подложка
  `.harness-step-selected`, не меняющая вёрстку и не зависящая от раскрытия `<details>`),
  помечается программно: `data-harness-step="reasoning|action"`,
  `data-harness-step-key`, `data-harness-step-selected="true"` и `aria-current="step"`.
  Выделение хранится по стабильному ключу шага (`reasoning` — `scope:reasoning:<index>`,
  `action` — `action:<actionId>`) и сохраняется при стриминге и приходе новых сообщений;
  сбрасывается при смене сессии и при исчезновении шага (например, live-сообщение заменено
  сохранённым). Сам аккордеон деталей harness шагом не является; при выборе шага, скрытого в
  свёрнутом аккордеоне, аккордеон автоматически раскрывается (ключ `data-harness-accordion-key`
  переводится в открытое состояние), после чего шаг подсвечивается и прокручивается; раскрытие
  самих `ReasoningBlock`/`ActionItem` навигацией не меняется. Вне AI-чата (редактор/Monaco,
  просмотр спецификации) это же сочетание остаётся переходом по Git-изменениям; в AI-чате
  `dev-brain:git-change` не отправляется. Подробно о хоткее и конфликтах —
  `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`.
- Фокус при выборе/смене активной сессии (`AiSessionsPanel` и `WorkspacePage`) идёт через единый
  `requestSessionContentFocus` (`sessionFocus.ts`): ждёт окончания загрузки сообщений и выбирает
  предсказуемую цель — пустой чат: `SpecPicker`; чат с историей: композер, если он доступен, а
  для идущей сессии с `disabled`-композером (или открытой формой/подтверждением) — лента
  `[data-chat-scroll="true"]`. Если композер блокируется, пока в нём был фокус (отправка,
  идущая генерация, потеря соединения), `SessionComposer` переводит фокус в ленту. `Esc` в
  композере и `Esc` в панели AI-сессии (когда фокус на тулбаре/потерян на `body`) возвращают
  фокус в ленту.
- `toolDisplay.ts`: разбор `input` (объект/JSON/raw-текст), определение shell-подобных
  инструментов, детект оболочки (powershell/cmd/bash/…), срез `pwd`, подписи полей, summary для
  grep/glob/read/write/edit/webfetch и shell; правила синхронизированы с серверным
  `resolveCliAction`.
- Композер (`SessionComposer`): черновик на сессию, `Enter` — отправить, `Shift+Enter` —
  перенос, `Esc` — фокус в ленту, тумблеры безопасного режима (`Alt+S`), RO (`roMode`) и
  отдельной ветки, disabled при `pending || !connected`. Поле ввода — `contenteditable`-редактор с инлайн-чипами
  `/.spec/...`, ghost-курсором и внешней вставкой/удалением через `insertRequest`; набор
  чипов синхронизируется с отмеченными пунктами `SpecPicker`. Подробно — 8-5.
- Вопросы harness (`SessionFormPanel`): поля `string / number / integer / boolean / multiselect /
  external`, условия `when`, валидация, отправка `session:form-reply` и отмена
  `session:form-cancel`; серверный поток разрезания ответа — ниже, UI/клавиатура — в 8-2.

### Авторизация OpenCode (opencode-go)

- Вход в аккаунт OpenCode (интеграция `opencode`, OAuth-метод `device` — «OpenCode account»)
  доступен из Dev Brain без ручного `opencode auth login`: серверный API с JWT-защитой
  `/api/harness/opencode-auth` (`status`, `start`, `attempts/:attemptID`, `complete`, `open`,
  `DELETE`), UI — пункт «Авторизация OpenCode…» в меню `Help` и блок статуса/кнопка «Войти в
  OpenCode» в меню пресета harness и подсказка над композером, если выбран облачный пресет, а
  авторизации нет.
- Вход выполняется в глобальном профиле OpenCode: `OpencodeAuthService` поднимает локальный
  `opencode serve` (глобальные `process.env`, нейтральный каталог в
  `<DATA_DIR>/opencode/_temp/auth/session-*`), ждёт регистрации интеграции `opencode` (до 15 с),
  вызывает `POST /api/integration/opencode/connect/oauth { methodID: 'device' }` и возвращает
  `{ attemptID, url, instructions, mode, paste?, notice?, time, browserOpened }`. Ссылка `url`
  открывается в системном браузере по умолчанию (`system-browser.ts`: `rundll32.exe
  url.dll,FileProtocolHandler` на Windows, `open` на macOS, `xdg-open` на Linux; без `shell`,
  только http/https; ошибка запуска не бросается — UI показывает ссылку и кнопку «Открыть
  браузер»). Повторный старт при активной не истёкшей попытке идемпотентно возвращает её же (без
  второго сервера/браузера).
- Опрос статуса идёт по запросу клиента (`GET attempts/:attemptID` каждые 1.5 с, пока диалог
  открыт): сервер проксирует статус OpenCode (`pending`/`complete`/`failed`/`expired`).
  Завершение: `POST attempts/:attemptID/complete { code }` (для `mode: 'code'` или `paste: true`,
  пустой код → 400, неверный/просроченный → 400, неизвестная попытка → 404). Отмена/закрытие
  диалога/истечение срока (`time.expires` + серверный таймер) best-effort отменяют попытку
  (`DELETE` у OpenCode), гасят дочерний `opencode serve` (ожидание выхода до 1.5 с) и удаляют
  временный каталог; `onModuleDestroy` чистит активную попытку. При завершении сервер находит
  новый/активный credential интеграции `opencode` и при необходимости активирует его
  (`POST /api/credential/:id/activate`), затем сбрасывает кэш `authSynced`, синхронизирует
  глобальный credential в изолированный профиль `<DATA_DIR>/opencode/_data`
  (`OpencodeService.ensureGlobalAuth`) и возвращает статус с аккаунтом. Секреты
  (refresh/access-токены, пароль локального сервера, содержимое `/api/credential`) не логируются
  и не отдаются клиенту.
- Статус (`GET /api/harness/opencode-auth/status`) → `{ authorized: boolean, account?: { label?,
  email? } }`: читает активный credential интеграции `opencode` из изолированного профиля
  (`opencode --standalone auth export opencode` в подготовленном окружении); если активного
  credential там нет, синхронизирует глобальный вход (`ensureGlobalAuth`). При нескольких
  сохранённых credential выбирается активный (`active: true`); при пустом экспорте `[]`
  синхронизация не считается успешной и не кэшируется (совместимость с ручным `opencode auth
  login` сохраняется). Статус кэшируется на 10 с, одновременные запросы объединяются
  (single-flight); после успешного входа кэш сбрасывается. Ошибки: OpenCode недоступен/не
  запустился → 502 «Не удалось запустить вход в OpenCode…»; неизвестная/истёкшая попытка → 404
  «Попытка входа не найдена или истекла…»; `status` при ошибке возвращает `{ authorized: false }`
  без 500.
- UI-диалог (`OpenCodeAuthDialog`, монтируется глобально в `AppLayout` через
  `OpenCodeAuthDialogHost`; состояния `loading | idle | starting | pending | completing | success |
  error`): по регламенту 9-1.4 (`role="dialog"`, `aria-modal`, `aria-labelledby`, `Tab`-ловушка,
  `Esc`/клик по фону, `Ctrl/Cmd+Enter`, фокус внутрь и возврат на инициатор); в ожидании браузера
  показывает инструкции/`notice`/ссылку, кнопку «Открыть браузер», при `mode: 'code'`/`paste` —
  поле кода, «Отмена»/`Esc`/фон закрывают диалог и best-effort отменяют попытку; во время
  `starting`/`completing` закрытие/повтор блокируются. После успеха статус и пресеты обновляются
  без перезагрузки (состояние сохраняется в постоянном хранилище OpenCode после перезапуска
  backend). Меню пресета показывает для облачного пресета метку «OpenCode подключён» / «Нужен
  вход в OpenCode» и блок статуса с кнопкой входа; при выбранном облачном пресете без
  авторизации над композером выводится подсказка с CTA «Войти в OpenCode».

### Сессионный git-worktree (отдельная ветка)

- Если сообщение сессии (первое или сохранённое `session.origin.tasks`) ссылается на
  задачу с флагом `worktree: true` в статусе `ready` («Готово к работе»), harness запускается
  в отдельной git-ветке/worktree этой сессии (`job.projectPath` = каталог проекта внутри
  worktree; рабочая копия основной папки переносится снимком `S`, для старых записей без
  снимка — синхронизация `.task-manager/*.md`, см. 8-7), а в списке сессий показывается
  статус ветки до её вмерживания. Задачи не в статусе `ready` harness не выполняет: `draft`
  (черновик) и `done` (уже выполнено) добавляют в чат сообщение-предупреждение
  `buildTaskPreparationMessage` с первой строкой «Задача не готова к выполнению, будет
  осуществляться подготовительная работа» и подробностями по каждой такой задаче (заголовок и
  id, путь к файлу, статус и его подпись, причина подготовки, что агент делает и чего не делает,
  где идёт работа — в отдельной ветке/worktree или в основной папке с учётом
  `worktreeDisabled`) и переводят всю сессию в режим «Подготовка к работе»
  (`session.preparation = true`); код проекта не меняется. В RO-сессии (`session.roMode`)
  этот блок и автопред-создание/автосоздание worktree не выполняются: задачи/спеки остаются
  контекстом обычного чата только чтения, а уже созданный ранее worktree используется как
  каталог прогона. Для `draft` актуализируются
  файл(ы) задачи в `.task-manager/` (при необходимости спецификация) и задача переводится в
  `ready`; для `done` агент помогает изучить/перепроверить результат или ответить на вопрос по
  задаче (может актуализировать файл задачи/спецификацию), оставляя задачу в `done`. При
  `worktree: true` задачи (черновика или уже выполненной) отдельная ветка создаётся сразу и
  подготовка идёт в её worktree, без флага — в основной папке. Промпт подготовительной сессии
  `buildPreparationPrompt` по-прежнему начинается с короткой фразы предупреждения.
- Удаление чата и связанные данные harness (остановка активного прогона, удаление
  OpenCode-сессий, артефактов `_runs`/`_history` и вложений) — в
  `.spec/8-ai-сессии/8-8-модель-и-контракты-сессий.md` («Как реализовано: Удаление сессии
  (сервер)»). UI-подтверждение — в 8-1, очистка worktree — в 8-7.
- Связь с задачами в статусе «В работе»: пока у сессии есть активный прогон (`session_runs`
  `starting`/`running`), задачи из `session.origin.tasks` (`/.task-manager/<id>.md`) и
  `session.worktree.taskId` получают на сервере эффективный статус `in-progress` с
  `executingSession` (см. 10-1); файл задачи не переписывается, после завершения прогона
  статус возвращается к значению frontmatter. Попытка отправить первое сообщение в новую
  сессию по задаче в `in-progress` от другой сессии не запускает harness: `onSend` отвечает
  через `replyWithoutRun` сообщением о том, что задача уже выполняется, с заголовком и id
  сессии-исполнителя; сессия-исполнитель (и активный прогон) продолжает работу, а задача в
  `done` приоритетнее `in-progress` и переводит новую сессию в подготовительный режим. После
  `createRun` и в `finally` `onSend` рассылается
  `tasks:changed { projectId }` для live-обновления списка задач. Подробно —
  `.spec/8-ai-сессии/8-7-многозадачность-worktree.md`.

### Сохранение, восстановление и надёжность ответа

- Сохранение и восстановление: `session:state` при join/реконнекте (сообщения + live-снимок);
  после рестарта сервера `onModuleInit` подхватывает активные `session_runs` и незавершённые
  прогоны на диске (`_runs/<sessionId>/job.json`). Черновики композера удаляются при удалении
  сессии.
- Непрочитанность при завершении прогона (`applyRunCompletionUnread`, `session:visibility`,
  `sessions.unread` и точки вызова `consumeRun`/`failRun`/`recoverOrFailRun`/`replyWithoutRun`)
  — в `.spec/8-ai-сессии/8-8-модель-и-контракты-сессий.md` («Непрочитанные сессии (сервер и
  стор)»). Успешный/восстановленный ответ по-прежнему транслируется в комнату `session:<uuid>`
  событием `message:done`.
- Уведомления о завершении прогона: gateway (`notifyRunFinished` → `emitRunFinished`) шлёт
  владельцу в комнату `user:<ownerId>` событие `session:run-finished { sessionId, projectId,
  title, outcome: 'completed' | 'failed' | 'interrupted', error? }` — один раз на прогон
  (`runId`, без повторов при `session:join`/реконнекте). Точки вызова: `consumeRun` (успех,
  ошибка сохранения, остановка), `failRun` (ошибка запуска/прогона/потеря ответа),
  `recoverOrFailRun` (восстановленный ответ — `completed`); `replyWithoutRun` уведомление не
  шлёт. Клиент (`web/src/modules/sessions/store.ts`, обработчик `session:run-finished`)
  принимает событие только для текущего проекта и через `pushRunFinishedNotification`
  добавляет in-app toast (`web/src/modules/notifications/store.ts`): название сессии и текст
  «Операция завершена» / «Генерация остановлена пользователем» / «Ошибка: …»; toast
  автозакрывается (8 с), закрывается вручную, а клик выбирает сессию и переключает
  рабочую область на панель `ai` (`openSessionById`, см. 8-1/4). Активная и фоновые сессии
  текущего проекта обрабатываются одинаково, независимо от открытого чата/панели.
  Глобальный хост `RunNotificationToastHost` смонтирован в `AppLayout` поверх любой панели.
  При скрытом/неактивном окне (`document.visibilityState !== 'visible'` или
  `!document.hasFocus()`) и выданном разрешении `Notification.permission === 'granted'`
  дополнительно показывается системное уведомление (`systemNotification.ts`; клик
  фокусирует окно и открывает сессию); при отказе/недоступности Notification API любые
  ошибки API проглатываются и остаётся только in-app toast.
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

- Блок «Созданные и изменённые файлы (N)» остаётся манифестом файлов, фактически тронутых за
  прогон (`meta.files`); git diff ветки worktree показывается отдельно в модалке
  вмерживания (см. `.spec/8-ai-сессии/8-7-многозадачность-worktree.md`).
- До и после прогона снимается манифест файлов проекта (`collectProjectManifest`: относительный
  путь → `{ mtimeMs, size }`, пропуск симлинков и `IGNORED_DIRS` вроде `node_modules`, `.git`,
  `dist`, `...`, а также каталогов `opencode` и `data/cache` внутри проекта).
- `diffProjectManifests`: новые или изменившиеся по `mtimeMs/size` файлы, natural-сортировка;
  пишутся в `meta.files` и показываются в блоке «Созданные и изменённые файлы (N)» перед
  окончательным ответом LLM (`FinalAnswer` в `SessionMessageList.tsx`). Удалённые файлы не
  попадают.

## Карта кода

### Сервер

| Файл | Роль |
| --- | --- |
| `server/src/sessions/sessions.gateway.ts` | Socket.IO: send/form/permission, live-состояние, трансляция событий, фиксация результатов/ошибок, восстановление потерянных прогонов (`recoverOrFailRun`), broadcast комментариев, `notifyTasksChanged` (`tasks:changed`), гейт `in-progress` задач (`buildTaskInProgressMessage`), передача `projectRoot: project.path` в `startRun`; заголовок сессии и busy-статусы — в 8-8 |
| `server/src/sessions/sessions.service.ts` | Сообщения/`session_runs`, `setActionComment` под pessimistic-блокировкой, `findSessionContext`, `updateMessage`/`upsertAssistantMessage` |
| `server/src/sessions/sessions.controller.ts` | Endpoint комментария к действию (см. 8-3), REST вложений сессии (`POST/GET/DELETE /api/sessions/:id/attachments...`) с проверкой владельца через `findOwned` |
| `server/src/sessions/session-attachments.service.ts` | Хранилище вложений в `<DATA_DIR>/session-attachments/<sessionId>/<attachmentId>/` (`content` + `meta.json`): загрузка base64, список, чтение, удаление, удаление вложений сессии, `resolveForSend` (метаданные + `file:` URL для OpenCode), `markSent`, TTL-очистка неотправленных старше 24 ч |
| `server/src/sessions/session-attachment.rules.ts` | Чистые правила вложений: тип по MIME/расширению (`image|pdf|text|file`, без SVG), лимит 20 МиБ, санитизация имени, декодирование/проверка base64, `Content-Disposition` (inline только картинки/PDF), `Content-Type`, `formatAttachmentSize` |
| `server/src/sessions/dto/upload-attachment.dto.ts` | DTO загрузки вложения `{ name, mime?, dataBase64 }` |
| `server/src/opencode/opencode.service.ts` | Запуск OpenCode-сервера в проекте, обработка SSE, сборка результата (text/reasoning/timeline/usage/files/contextUsage/title/interrupted), `session.renamed` и чтение `title` из `GET /api/session/:id`, `interrupt` через `/api/session/:id/interrupt`, выбор агента прогона (`dev-brain-ro` при `roMode`, иначе `OPENCODE_AGENT`/`build`) и permissions сессии (`SAFE_MODE_PERMISSIONS`, RO-правила, связка safe+RO), `buildOpencodeConfig` с `agents.title` и `agents['dev-brain-ro']`, загрузка пользовательских инструкций `.dev-brain/harness-instructions.md` по `projectRoot` (fallback на встроенные, отдельный файл с хэшем и свой `opencode.json` на прогон), чтение `/context/usage` и лимита модели, `recoverSessionAnswer` (экспорт сессии OpenCode), `deleteSession` (`opencode session delete <id> --standalone` в подготовленном окружении), проверка/перенос `location.directory` сессии (`/api/session/:id/move`), диагностика cwd (`diagnostic`), `completeText`, `streamText`, окружение (`_data`/`_temp`/`_system`, `PWD`/`INIT_CWD`/`OPENCODE_WORKDIR`)/авторизация (`ensureGlobalAuth`/`resetAuthSyncCache`, публичные примитивы запуска/CLI для авторизации) |
| `server/src/opencode/opencode-auth.service.ts` | Авторизация OpenCode: OAuth-попытка в глобальном профиле через локальный `opencode serve`, активная попытка/таймер истечения/очистка процесса, завершение/отмена/открытие браузера, активация нового credential, синхронизация в изолированный профиль, статус с кэшем 10 с и single-flight |
| `server/src/opencode/opencode-auth.controller.ts` | REST `/api/harness/opencode-auth` (JWT): `GET status`, `POST start`, `GET/DELETE attempts/:attemptID`, `POST attempts/:attemptID/complete`, `POST attempts/:attemptID/open` |
| `server/src/opencode/system-browser.ts` | Открытие http/https-ссылки в системном браузере по умолчанию без shell |
| `server/src/opencode/opencode-auth.types.ts`, `server/src/opencode/dto/complete-opencode-auth.dto.ts` | Типы статуса/попытки и DTO `{ code }` |
| `server/src/opencode/opencode-session-location.ts` | Нормализация/сравнение каталогов прогона и извлечение `location.directory` из ответа OpenCode (`normalizeSessionDirectory`, `isSameSessionDirectory`, `extractOpencodeSessionDirectory`) |
| `server/src/opencode/harness-instructions.ts` | Встроенный текст общих инструкций harness (`HARNESS_INSTRUCTIONS`, правило про `glob`/`hidden: true` и `path` для `.spec`/`.task-manager`/`.opencode`) и чтение пользовательского `.dev-brain/harness-instructions.md` (`loadProjectHarnessInstructions`, `PROJECT_HARNESS_INSTRUCTIONS_*`) |
| `server/src/opencode/opencode.types.ts` | Контракт `OpencodeEvent/Action/Form/Permission/Result/ContextUsage/ActionComment/Assessment/RecoveredAnswer`, `OpencodeRunOptions.projectRoot`, `OpencodePromptFile`, события `title`/`diagnostic`/`runStarted`, `OpencodeResult.title`/`startedAt`/`finishedAt`, `SessionRunTiming`, `MessageMeta` (`contextUsage`, `interrupted`, `recoveredFrom`, `lost`, `error`, `attachments`, `runTiming`) |
| `server/src/opencode/harness-runner.service.ts` | Управление detached-прогонами на диске (`_runs/<sessionId>`), архивирование прогонов в `_history`, `followRun`, control-очередь (`stopRun`), `deleteSessionArtifacts` (best-effort удаление `_runs`/`_history` сессии при удалении чата), спавн воркера с `cwd = projectPath` и `PWD`/`INIT_CWD = projectPath`, проброс `files` вложений, `roMode`, `projectRoot` и `sentAt` в `job.json` |
| `server/src/opencode/harness-worker.ts` | Detached-воркер одного прогона: `events.jsonl` (включая `diagnostic` с cwd/env и `runStarted` с `startedAt`), `state.json`, `result.json` (со `startedAt`/`finishedAt`), `worker.pid`, опрос `control/*.json` (`stop`, `form-*`, `permission-reply`), проброс `job.files`/`job.roMode`/`job.projectRoot` в `OpencodeService.run` |
| `server/src/opencode/harness-launcher.ts`, `harness-runner.types.ts`, `opencode.module.ts` | Запуск воркера-сироты, типы (`HarnessJob.projectPath`/`projectRoot`/`safeMode`/`roMode`/`files`/`sentAt`), модуль |
| `server/src/harness/ro-agent-config.ts` | RO-агент OpenCode `dev-brain-ro`: системный промпт, `permissions` (чтение/поиск `allow`, мутации `deny`), `RO_AGENT_PERMISSIONS` и `buildRoSessionPermissions(safeMode)` для связки с safe mode |
| `server/src/harness/harness-presets.service.ts` | Модель пресета для запуска прогона (пресеты и `opencode.json` — см. 8-8) |
| `server/src/entities/session.entity.ts`, `message.entity.ts`, `session-run.entity.ts` | Сущности БД |

### Клиент

| Файл | Роль |
| --- | --- |
| `web/src/modules/sessions/store.ts` | Zustand-стор: сокет, REST, всё live-состояние (включая `liveRunTiming` и событие `session:run-timing`), обработчики событий harness (включая `session:run-finished` → toast о завершении прогона), actions (`send`, `stopGeneration`, формы, разрешения) |
| `web/src/modules/sessions/runTimer.ts` | Расчёт и форматирование таймера прогона: `buildRunTimerValues` (прошло с отправки, задержка старта, время работы), `formatRunDuration`, `findLastRunTiming` по сообщениям истории |
| `web/src/modules/sessions/components/SessionRunTimer.tsx` | Таймер прогона в тулбаре AI-сессии: тикает через `useSecondClockNow` при `pending`, после завершения показывает последний `meta.runTiming`; детализация в `title`/`aria-label`, хуки `data-session-run-timer="running\|done"` и `data-session-run-timer-total/delay/work` |
| `web/src/shared/clock.ts` | Общие секундные часы `useSecondClockNow` (один интервал на подписчиков, тик только при видимой вкладке); `taskClock.ts` реэкспортирует их как `useTaskClockNow` |
| `web/src/modules/notifications/store.ts` | Состояние in-app уведомлений о завершении прогонов (`notifications`, `pushRunFinishedNotification`, `clearRunNotifications`), тексты исходов и автозакрытие |
| `web/src/modules/notifications/systemNotification.ts` | Системное уведомление через Notification API при скрытом/неактивном окне и выданном разрешении, безопасная обработка отказов/недоступности API |
| `web/src/modules/notifications/components/RunNotificationToastHost.tsx` | Глобальный хост toast-уведомлений, смонтирован в `AppLayout`; клик открывает сессию (`openSessionById`), крестик закрывает |
| `web/src/modules/sessions/toolDisplay.ts` | Форматирование `input`/metadata инструментов и summary |
| `web/src/modules/sessions/actionFolding.ts` | Состояние раскрытия действий, аккордеонов деталей harness и команда раскрытия/сворачивания рассуждений, ключи аккордеонов (`message:<id>` / `live:<sessionId>`), раскрыть/свернуть все (`setAllHarnessActionsOpen`) |
| `web/src/modules/sessions/components/HarnessDetailsAccordion.tsx` | Объединяющий `<details>` деталей harness сообщения assistant/live: свёрнут по умолчанию, сводка деталей/`liveStatus`/признак ошибки, хуки `data-harness-accordion`, `data-harness-accordion-open`, `data-harness-accordion-key` |
| `web/src/modules/sessions/components/SessionMessageList.tsx` | Лента сообщений, таймлайн с аккордеоном деталей harness, live-сообщение, файлы, ответы форм, чипы `/.spec/...` и вложения (`MessageAttachments`) в сообщениях пользователя, автоскролл с привязкой к низу (`pinnedToBottom`), хоткеи сворачивания, навигация по шагам harness (`data-harness-step`, `harness-step-selected`), автораскрытие аккордеона при выборе скрытого шага |
| `web/src/modules/sessions/components/MessageAttachments.tsx` | Вложения в пузыре пользователя: миниатюры картинок (увеличение), карточки файлов (скачивание authenticated GET), токен не в URL |
| `web/src/modules/sessions/useAttachmentObjectUrl.ts` | Object URL вложения через `fetchSessionAttachmentBlob` с освобождением |
| `web/src/modules/sessions/components/ActionTimeline.tsx` | Карточка действия: поля, читаемый/raw вид, объяснение LLM; действие — шаг harness (`data-harness-step="action"`, `aria-current="step"`) |
| `web/src/modules/sessions/components/ReasoningBlock.tsx` | Сворачиваемый блок рассуждений; блок — шаг harness (`data-harness-step="reasoning"`, `aria-current="step"`) |
| `web/src/modules/sessions/harnessNavigation.ts` | Общие константы/ключи навигации по шагам harness: `HARNESS_STEP_EVENT`, `HARNESS_STEP_SELECTOR`, `reasoningHarnessStepKey`, `actionHarnessStepKey` |
| `web/src/modules/sessions/sessionFocus.ts` | Единый фокус при выборе/смене активной сессии: `resolveSessionFocusTarget`, `focusSessionContent`, `requestSessionContentFocus` (ожидание загрузки сообщений, отмена при действии пользователя) |
| `web/src/modules/sessions/openSession.ts` | Переход к AI-сессии из задач (`openSessionById`: `select` + панель `ai` + `requestSessionContentFocus`) |
| `web/src/modules/sessions/components/SessionFormPanel.tsx` | Форма вопроса harness + валидация/клавиатура |
| `web/src/modules/sessions/components/SessionPermissionPanel.tsx` | Карточка подтверждения безопасного режима с подсказкой/оценкой |
| `web/src/modules/sessions/components/HintMarkdown.tsx` | Компактный Markdown-рендер подсказки |
| `web/src/modules/sessions/components/ContextUsageBadge.tsx` | Компактный бейдж контекста в композере: иконка, процент, токены/окно, прогресс-бар, tooltip; без статического текста «Контекст:» |
| `web/src/modules/workspace/pages/WorkspacePage.tsx` | Панель AI-сессии: тулбар (меню пресета, кнопка Stop, таймер прогона `SessionRunTimer`), лента, нижний док, `SESSION_DOCK_HEIGHT`, Alt-хоткеи; передаёт `contextUsage` в `SessionComposer`; запрос единого фокуса при смене сессии (`requestSessionContentFocus`), `Esc` в панели → фокус в ленту (`data-ai-session-panel`); статус/кнопка входа OpenCode в меню пресета (`data-opencode-auth-menu`, `data-opencode-auth-preset-status`), подсказка-CTA над композером при облачном пресете без авторизации (`data-opencode-auth-required-hint`, `data-opencode-auth-login-cta`) |
| `web/src/modules/opencode-auth/*` | Клиентский модуль авторизации OpenCode: `api.ts` (REST-вызовы), `store.ts` (`useOpenCodeAuthStore`: статус, загрузка/ошибка, `dialogOpen`, `openDialog`/`closeDialog`), `types.ts` (`presetRequiresOpenCodeAuth`), `OpenCodeAuthDialog.tsx` (диалог и глобальный `OpenCodeAuthDialogHost` с состояниями, опросом попытки, кодом/paste, отменой и возвратом фокуса) |
| `web/src/modules/sessions/components/AiSessionsPanel.tsx` | Список AI-сессий; `openSession` после `select` запрашивает единый фокус `requestSessionContentFocus(id)` |
| `web/src/shared/types.ts` | Типы `Message`, `MessageMeta.attachments`, `SessionAttachmentMeta`/`SessionAttachment`, `MessageAction`, `OpencodeContextUsage`, `OpencodeForm*`, `SessionPermission`, `HarnessPreset` |

Композер, черновики, инлайн-чипы спецификации (`SessionComposer`, `SpecTokenInput`,
`SpecChips`, `drafts.ts`, `specPaths.ts`) вынесены в
`.spec/8-ai-сессии/8-5-композер-и-чипы-спецификации.md`.

## Контракты

### REST (`/api`, JWT)

Полная таблица REST сессий/сообщений/пресетов — в
`.spec/8-ai-сессии/8-8-модель-и-контракты-сессий.md`. Для harness:

| Метод и путь | Назначение |
| --- | --- |
| `GET /sessions/:id/messages` | История сообщений |
| `POST /sessions/:id/messages/:messageId/actions/:actionId/comment` | Комментарий к действию (см. 8-3) |
| `POST /sessions/:id/attachments` | Загрузить вложение `{ name, mime?, dataBase64 }` (JSON, до 20 МиБ, PNG/JPEG/GIF/WebP/PDF/UTF-8 текст); ответ `{ id, sessionId, name, mime, size, kind }`; файл хранится в `<DATA_DIR>/session-attachments/<sessionId>/<attachmentId>/` (не в проекте); ошибки: 400 (пустой/неподдерживаемый формат), 413 (больше 20 МиБ) |
| `GET /sessions/:id/attachments` | Список существующих вложений сессии (для сверки черновика после перезагрузки) |
| `GET /sessions/:id/attachments/:attachmentId` | Содержимое вложения; `Content-Type`, `X-Content-Type-Options: nosniff`, `Content-Disposition` с безопасным `filename*` (inline только растровые картинки и PDF, иначе attachment); требует JWT и владельца сессии |
| `DELETE /sessions/:id/attachments/:attachmentId` | Удалить неотправленное вложение (best-effort при снятии чипа) |
| `POST /sessions/:id/worktree` | Включить отдельную ветку: без тела — ручной worktree, `{ taskId }` — пред-создание по задаче черновика (подробно 8-7) |
| `DELETE /sessions/:id/worktree` | Отменить пред-созданный worktree до отправки (`{ disableAuto? }`, флаг отказа `worktreeDisabled`; подробно 8-7) |
| `POST /sessions/:id/worktree/merge` | Вмержить сессионную ветку worktree в основную через detached worker; ответ `{ session, merge }` с `merge.jobId`; ошибки структурированные `{ code, message, details?, stage?, recoverable, jobId? }` (см. 8-7) |
| `GET /sessions/:id/worktree/merge-status` | Статус текущего/последнего merge-job'а сессии (см. 8-7) |
| `POST /worktrees/merge` | Тот же мерж для CLI harness-агента (`dev-brain worktree merge`/`merge`): выбор сессии по `sessionId`/`branch`/`cwd`; селектор, вывод CLI и ошибки — в 8-7 |
| `GET /harness/opencode-auth/status` | Статус авторизации OpenCode `{ authorized, account?: { label?, email? } }` |
| `POST /harness/opencode-auth/start` | Старт (или идемпотентный возврат активной) OAuth-попытки входа OpenCode: `{ attemptID, url, instructions, mode, paste?, notice?, time, browserOpened }`; системный браузер открывается на сервере |
| `GET /harness/opencode-auth/attempts/:attemptID` | Опрос статуса попытки: `{ attemptID, status: 'pending' \| 'complete' \| 'failed' \| 'expired', message?, time?, authorized?, account? }` |
| `POST /harness/opencode-auth/attempts/:attemptID/complete` | Завершение кодом (`{ code }`) для `mode: 'code'`/`paste: true`; возвращает статус попытки |
| `POST /harness/opencode-auth/attempts/:attemptID/open` | Повторно открыть ссылку входа в системном браузере `{ opened, url }` |
| `DELETE /harness/opencode-auth/attempts/:attemptID` | Best-effort отмена попытки и остановка локального OpenCode (идемпотентно, 204) |

### Socket.IO (`auth.token` — JWT; комната `session:<uuid>`)

Общие события соединения (`session:join`/`session:leave`/`session:state`, `session:updated`,
`session:error`, `sessions:subscribe`, `sessions:busy`, `session:busy`,
`session:visibility` и `session:updated { unread }`) — в
`.spec/8-ai-сессии/8-8-модель-и-контракты-сессий.md`. Ниже — harness-события.

Клиент → сервер:

- `session:send { sessionId, content, attachments?: string[] }` (без ack; ошибки через
  `session:error`/`tool:event`). Хотя бы одно из `content`/`attachments` непустое; id
  вложений принадлежат этой сессии, иначе `session:error` и сообщение не сохраняется.
- `session:stop { sessionId }` → ack `{ ok, error? }`; пишет control `stop` активному воркеру
  (ошибка, если в сессии нет активного выполнения).
- `session:form-reply { sessionId, formId, answer }` → ack `{ ok, error? }`.
- `session:form-cancel { sessionId, formId, message? }` → ack `{ ok, error? }`.
- `session:permission-reply { sessionId, requestId, decision: 'once' | 'reject', message? }` →
  ack `{ ok, error? }` (для `reject` дефолтное сообщение просит не повторять действие и
  спрашивать через question-форму).

Сервер → комната:

- `session:state { sessionId, pending, messages, streaming?, reasoningStreaming?, liveStatus?,
  liveActions?, liveTimeline?, liveForms?, livePermissions?, liveContextUsage?,
  liveRunTiming? }` (только отправителю на `session:join`; в pending включает
  `liveContextUsage` и `liveRunTiming` — `{ sentAt, startedAt, finishedAt: null }` или `null`).
- `session:run-timing { sessionId, runTiming: SessionRunTiming | null }` — live-обновление меток
  активного прогона: при сохранении пользовательского сообщения (`sentAt`), при фактическом
  старте harness (`runStarted` → `startedAt`) и при восстановлении прогона после рестарта
  сервера (`resumeRun`).
- `message:created` (`Message`), `message:delta { sessionId, delta }`, `message:reasoning
  { sessionId, delta }`, `message:status { sessionId, status }`, `message:done` (`Message`),
  `live:reset { sessionId }`.
- `tool:event { sessionId, type: 'tool' | 'error', content, action? }`. На клиенте
  `session:error` и `tool:event` с `type: 'error'` пишутся в `actionError` со
  `scope: 'session'`/`sessionId` (лента чата и адресная ошибка панели), а не в общий
  connection-`error`; обрыв соединения их не затирает (см. 8-8).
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
- `tasks:changed { projectId }` (в комнату пользователя `user:<id>`): эффективные статусы
  задач проекта могли измениться (старт/завершение прогона сессии); клиент обновляет
  `useTasksStore` (DOM-событие `dev-brain:tasks-changed` → `refresh()`).
- `session:run-finished { sessionId, projectId, title, outcome: 'completed' | 'failed' |
  'interrupted', error? }` (в комнату пользователя `user:<ownerId>`): живое завершение
  прогона сессии — одно событие на прогон, для in-app toast и системного уведомления
  (см. «Уведомления о завершении прогона»).

## Как реализовано

### Live-состояние и таймлайн

`LiveSessionState` в `sessions.gateway.ts`: `{ text, reasoning, status, actions[], timeline[],
forms[], permissions[], contextUsage, runTiming, pendingFormAnswer, lastCommittedMessageId }` — в
памяти на время прогона, при reconnect отдаётся в `session:state` (включая `liveContextUsage` и
`liveRunTiming`). Клиентский аналог в сторе: `streaming`, `reasoningStreaming`, `liveStatus`,
`liveActions`, `liveTimeline`, `forms`, `formError`, `permissions`, `liveContextUsage`,
`liveRunTiming`, `pending`, `stopping`, `actionCommentStreaming`.

Таймлайн строится и в `opencode.service` (сохраняемый результат), и в gateway (live): при первом
`delta`/`reasoning` добавляется/продолжается сегмент `{ type: 'text' | 'reasoning', content }`,
при первом `tool` — `{ type: 'action', actionId }` (повторные `tool` обновляют действие, но не
дублируют сегмент); рассуждения между частями разделяются `\n\n`. `SessionMessageList`
рендерит сегменты: `action` группируются в один `ActionTimeline`, `reasoning` — `ReasoningBlock`,
`text` — `MarkdownContent`. Окончательный ответ (последний непустой текст) остаётся снаружи, а
все остальные детали (`action`-группы, `reasoning`, промежуточные `text`) в хронологическом
порядке упаковываются в один `HarnessDetailsAccordion` сообщения (по умолчанию свёрнут). Для
старых сообщений без `meta.timeline` используется fallback: `reasoning` и `actions` уходят в
аккордеон, `content` остаётся наружу. Live-сообщение использует тот же аккордеон с ключом
`live:<sessionId>`, спиннером и `liveStatus` в заголовке.

### Навигация по шагам harness, фокус и прокрутка истории

- `AppLayout` по `getHarnessStepShortcut` (`Ctrl/Cmd+Shift+Alt+↑/↓`, без `AltGraph`) проверяет
  контекст: при `activePanel === 'ai'`, наличии `activeSessionId` и фокусе вне `.monaco-editor`
  диспатчит `CustomEvent('dev-brain:harness-step', { detail: { direction: 'prev' | 'next' } })`,
  иначе — прежний `dev-brain:git-change`. `SessionMessageList` слушает `dev-brain:harness-step`,
  собирает шаги из DOM по `[data-harness-step]` в порядке документа (история + live-сообщение),
  ищет текущий по `selectedStepKey`, переходит к соседнему (без зацикливания; от невыбранного
  состояния `next` → первый, `prev` → последний), обновляет `selectedStepKey` и делает
  `scrollIntoView({ block: 'nearest', inline: 'nearest' })`. Ключи шагов формируют
  `reasoningHarnessStepKey(scope, index)` (`message:<id>:reasoning:<i>` / `live:reasoning:<i>`)
  и `actionHarnessStepKey(actionId)` (`action:<id>`, одинаков для live и сохранённого
  сообщения). `selectedStepKey` сбрасывается при смене `sessionId` и когда выбранный шаг исчез
  из ленты. Шагами остаются только `ReasoningBlock` и `ActionItem` (`[data-harness-step]`); сам
  аккордеон шагом не является. Если выбранный шаг лежит внутри свёрнутого аккордеона, его ключ
  (`data-harness-accordion-key`) переводится в раскрытое состояние до прокрутки — шаг становится
  видимым и подсвечивается; раскрытие самих `ReasoningBlock`/`ActionItem` навигацией не меняется.
- Подсветка: на `<details>` шага (рассуждение/действие) выставляются `data-harness-step`,
  `data-harness-step-key`, `data-harness-step-selected="true"` и `aria-current="step"`; класс
  `.harness-step-selected` (в `styles.css`) даёт sky-обводку `outline` с отрицательным offset,
  левую полосу через `inset box-shadow` и подложку, не меняя размеры/раскрытие `<details>`.
- Автопрокрутка ленты: `SessionMessageList` держит `pinnedToBottomRef` (обновляется в
  `onScroll`: у низа — `true`, прокрутка вверх — `false`) и `useLayoutEffect` скроллит к низу
  только при включённом тумблере `Автопрокрутка` и привязке к низу. Навигация по шагам снимает
  привязку (до возврата к низу), смена сессии и включение тумблера — сбрасывают её к низу;
  live-обновления больше не возвращают ленту вниз, если пользователь ушёл смотреть историю.
- Фокус: `requestSessionContentFocus(sessionId)` отменяет предыдущий запрос, ждёт
  `messagesLoading === false` (rAF, до 4 с), отменяется при действии пользователя
  (`pointerdown`/`keydown`/`wheel`) и фокусирует `resolveSessionFocusTarget()`: `SpecPicker`
  (пустой чат) → композер (`[data-session-composer="true"]`, если `contenteditable !== 'false'`
  и сессия не `pending`/`busySessionIds`/не отключена) → лента `[data-chat-scroll="true"]`.
  Запрос вызывают `AiSessionsPanel.openSession` и эффект `WorkspacePage` по `activeSessionId`.
  `SessionComposer` при переходе `busy` в `true`, если фокус был в композере, переводит его в
  ленту. `Esc` в композере и глобальный capture-обработчик `Esc` в `WorkspacePage` (при
  видимом чате, кроме открытых форм/подтверждений и меню пресета) фокусируют ленту — включая
  случай, когда фокус потерялся на `body`. Сфокусированная лента (`tabIndex={-1}`) нативно
  прокручивается `↑/↓`, `PageUp/PageDown`, `Home/End`.

### Вложения сообщений

- Хранение: `SessionAttachmentsService` пишет байты в
  `<DATA_DIR>/session-attachments/<sessionId>/<attachmentId>/content`, метаданные — в
  `meta.json` (`{ id, sessionId, name, mime, size, kind, createdAt, sent }`); путь строится
  только из UUID (проверка `isAttachmentUuid`), оригинальное имя в путь не попадает и
  санитизируется (`sanitizeAttachmentName`). Каталог вне проекта/worktree, поэтому вложения
  не попадают в `git status`/`meta.files` и доступны OpenCode по абсолютному `file:` URL и в
  сессии с worktree. При удалении сессии каталог удаляется; неотправленные загрузки старше
  24 часов (и старые каталоги без `meta.json`) подчищает `purgeStale` (по таймеру раз в час и
  при загрузке).
- Валидация на сервере та же, что в UI (`session-attachment.rules.ts`): размер `> 0` и
  `<= 20 МиБ`, тип `image` (PNG/JPEG/GIF/WebP), `pdf`, `text` (UTF-8 текстовые MIME/расширения;
  HTML/text отдаётся только как attachment), иначе 400 «Формат файла не поддерживается»;
  SVG отклоняется. `decodeAttachmentBase64` принимает base64 и `data:`-URL, отклоняет
  мусор и слишком большие данные (413).
- Отдача (`GET`): `Content-Type` из валидного MIME или `application/octet-stream`,
  `X-Content-Type-Options: nosniff`, `Content-Disposition` (`inline` только для растровых
  картинок и PDF, `filename` + RFC 5987 `filename*`).
- Отправка: `SessionsGateway.onSend` валидирует id вложений до сохранения сообщения,
  сохраняет `meta.attachments` и передаёт `files` с абсолютными `file:` URL в
  `HarnessRunnerService.startRun` → `job.json` → `harness-worker` → `OpencodeService.run`
  (`POST /api/session/:id/prompt` с `{ text, files? }`). Вложения только в `files`, текст
  промпта не меняется; `recoverSessionAnswer` продолжает работать по тексту.
- История: `SessionMessageList` рендерит `message.meta.attachments` в пузыре пользователя
  сразу (из `message:created`) и после F5 (из `GET /sessions/:id/messages`); картинки и
  скачивание получают blob через authenticated GET (`fetchSessionAttachmentBlob`), токен не
  попадает в query-строку.

### Каталог прогона и сессии OpenCode (cwd)

- `HarnessRunnerService.startRun` спавнит `harness-launcher` detached с `cwd = projectPath`
  (если каталог существует, иначе `process.cwd()`) и `PWD`/`INIT_CWD = projectPath`; воркер
  наследует этот cwd. `OpencodeService.prepareEnvironment` дополнительно выставляет
  `OPENCODE_WORKDIR`, `PWD` и `INIT_CWD` в разрешённый каталог прогона, чтобы шелл и
  инструменты не зависели от унаследованных переменных основного проекта (на Windows Node не
  обновляет `PWD` при `spawn(..., { cwd })`).
- `OpencodeService.run` перед созданием/возобновлением сессии OpenCode проверяет
  `location.directory`: для существующего `options.sessionId` делается `GET /api/session/:id`;
  если каталог совпадает с `cwd` (сравнение через `isSameSessionDirectory`, на Windows без учёта
  регистра/слэшей) — сессия переиспользуется; если отличается — `POST /api/session/:id/move
  { directory: cwd }`, затем `GET` для подтверждения, что `location.directory` стал `cwd`
  (история сессии сохраняется). При ошибке чтения/переноса/неподтверждённом переносе запрос
  `POST /api/session` идёт без `id` — создаётся новая сессия OpenCode, `onSessionId` сохраняет
  новый id. После ответа `POST /api/session` каталог ещё раз сверяется с `cwd`; при расхождении
  прогон завершается ошибкой до отправки промпта.
- Диагностика: `harness-worker` при старте пишет событие `diagnostic` (`worker.cwd`, `PWD`,
  `INIT_CWD`, `job.projectPath`, `job.opencodeSessionId`), а `run` — событие `diagnostic` после
  подготовки сессии (`requestedCwd`, `workerCwd`, `envPwd`, `envInitCwd`, `previousSessionDirectory`,
  `sessionDirectory`, `action`, `reason`). События пишутся в `events.jsonl` и остаются в архиве
  `_history`; в UI не выводятся.
- Проверка: `server/test/opencode-session-directory.test.ts` (в `test:language`) проверяет
  нормализацию/сравнение каталогов, `prepareEnvironment` (`PWD`/`INIT_CWD`/`OPENCODE_WORKDIR`), а
  с реальным `opencode serve` (если бинарник найден) — сценарий «сессия создана в основном
  каталоге → move в worktree → shell печатает cwd worktree, файл создаётся в worktree, а не в
  основном каталоге».
- Инструкции harness: `server/test/harness-instructions.test.ts` (в `test:language`) проверяет
  содержимое `HARNESS_INSTRUCTIONS` (правило `hidden: true` + `path`, скрытые каталоги),
  наличие правила в шаблоне `AGENTS.md`, а также что `prepareEnvironment` генерирует
  `opencode.json` с `instructions: [<DATA_DIR>/opencode/_system/harness-instructions.md]` и
  пишет сам файл инструкций; пользовательский `.dev-brain/harness-instructions.md` заменяет
  встроенный текст (отдельный файл с хэшем в `instructions`), при отсутствии/пустом/
  нечитаемом файле используется встроенный, worktree-прогон читает файл из основного
  проекта по `projectRoot`, а служебные вызовы с реальным `projectPath` пользовательские
  инструкции не подключают.
- RO-режим: `server/test/ro-mode.test.ts` (в `test:language`) проверяет конфиг RO-агента
  `dev-brain-ro` (правила `allow`/`deny` чтения и мутаций, `buildRoSessionPermissions` для
  RO и `safeMode + roMode`) и наличие агента в сгенерированном `opencode.json` рядом с `title`.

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

### Stop/interrupt

- `HarnessRunnerService.stopRun` кладёт control `{ type: 'stop' }`;
  `harness-worker` вызывает `controls.interrupt()` (до готовности контролов запоминает
  `stopRequested` и вызывает при `onReady`). В `opencode.service.run` `interrupt()` отправляет
  `POST /api/session/:id/interrupt`; ответ `{ interrupted: true }` ждёт SSE
  `session.execution.interrupted` (fallback-таймер 4 с), `false`/ошибка завершают прогон
  локально. Результат получает `interrupted: true`, в gateway не запускается recovery и не
  ставится `LOST_ANSWER_ERROR`; сообщение сохраняется с `meta.interrupted=true`.

### Worktree: создание и вмерживание

- Сессионный worktree пред-создаётся из черновика до отправки (`POST /sessions/:id/worktree`
  с `{ taskId }`), а `SessionsGateway.onSend` автоматически создаёт ветку по задаче
  (`worktree: true`, см. 8-7) только если worktree ещё нет и пользователь не выключил
  тумблер «Ветка» до отправки (`worktreeDisabled`); пред-созданный/ручной активный worktree
  используется как есть. Ветка
  вмерживается через `POST /sessions/:id/worktree/merge`: git-мерж выполняет detached
  `merge-worker.ts` с атомарным `merge-tree`/`commit-tree`/`update-ref`, журналом job'а и
  восстановлением после перезапуска API; `POST /worktrees/merge` — та же операция для CLI
  harness-агента (`dev-brain worktree merge`) по селектору `sessionId`/`branch`/`cwd`.
  Формат вывода CLI (человекочитаемый stdout без `merge.jobId`, stderr с `code`/`jobId`/
  `conflictId`, коды выхода), селекторы и контракты — в
  `.spec/8-ai-сессии/8-7-многозадачность-worktree.md`.

### Контекстное окно

- `readContextUsage()` в `opencode.service.run` ходит в
  `GET /api/experimental/session/:id/context/usage?topItems=1` с таймаутом 5 с. `usedTokens` —
  `window.measured` (если > 0) иначе `estimatedTotal`; `contextWindow` — `window.limit`, а при
  0 — `limit.context` модели из `GET /api/model?types=chat` (сначала точный `providerID/modelID`,
  затем та же модель по `modelID`; кэш 30 с). `percent` ограничен 100 и округлён до 0.1.
  `refreshContextUsage(true)` вызывается на `session.step.ended` (событие `context` в
  `events.jsonl`), дополнительно снимок берётся в `finally` перед остановкой OpenCode-сервера и
  кладётся в `result.contextUsage`. Gateway транслирует `context:usage`, хранит
  `live.contextUsage`, пишет его в `meta.contextUsage` итогового/промежуточного сообщения. Клиент
  в `WorkspacePage` берёт live-снимок при `pending`, иначе последний `meta.contextUsage` из
  истории, и передаёт `contextUsage` в `SessionComposer`, где `ContextUsageBadge` рендерится
  рядом с кнопкой отправки; при отсутствии данных показывает компактный значок `Gauge` с
  пояснением в tooltip (без текстовой заглушки).

### Таймер прогона и метки времени

- Тип `SessionRunTiming` (`server/src/opencode/opencode.types.ts`, `web/src/shared/types.ts`):
  `{ sentAt: number | null; startedAt: number | null; finishedAt?: number | null }` — абсолютные
  метки unix ms по настенным часам. `sentAt` фиксируется в `SessionsGateway.onSend` при
  сохранении пользовательского сообщения (и кладётся в `session_runs.sent_at` и `job.json`),
  `startedAt` — в `OpencodeService.run` непосредственно перед `POST /api/session/:id/prompt`
  (`promptStarted`), `finishedAt` — при завершении прогона (`OpencodeResult.finishedAt` или
  `Date.now()` в gateway).
- Реальное время и восстановление: `OpencodeService.run` эмитит событие `runStarted`
  (`startedAt`); `harness-worker` пишет его в `events.jsonl` с `ts`, а также `startedAt`/
  `finishedAt` в `result.json`. Gateway сохраняет `startedAt` в `session_runs.started_at`
  (`updateRun`), держит `LiveSessionState.runTiming` и шлёт `session:run-timing` клиентам.
  При рестарте сервера `resumeRun` восстанавливает `sentAt` из `job.json`/`session_runs`, а
  `startedAt` — из `session_runs` и/или повторного прочтения `events.jsonl` (`followRun`
  проигрывает `runStarted`). Если меток нет (старые прогоны/потерянные данные), они остаются
  `null` — клиент не показывает ложные нули.
- Сохранение на итоговом сообщении: `consumeRun` пишет `meta.runTiming` в сообщение ассистента
  при любом исходе (успех, ошибка, `Stop`/`interrupted`, `lost`, восстановленный из OpenCode
  ответ — с `startedAt`/`finishedAt` из экспорта OpenCode, если доступны); `failRun` — в
  сообщение об ошибке; `recoverOrFailRun` — в восстановленное сообщение. Для ответов,
  разрезанных формой, `runTiming` есть только на итоговом сообщении прогона (промежуточный
  префикс его не получает). Метки занимают `session_runs.sent_at`/`started_at` (`double
  precision`, nullable; `synchronize: true` создаёт колонки автоматически).
- Клиент: `useSessionsStore` хранит `liveRunTiming` (из `session:state`/`session:run-timing`,
  сбрасывается в `EMPTY_LIVE`; при `live:reset` сохраняется, т.к. прогон продолжается после
  формы). `WorkspacePage` передаёт в `SessionRunTimer` статус `pending` и `liveRunTiming` либо
  `findLastRunTiming(messages)` (последний `meta.runTiming` из истории). Завершённый таймер
  статичен и не подписывается на часы; активный подписывается на `useSecondClockNow` и тикает
  раз в секунду. Клиентская проверка NaN/отрицательных интервалов и подписи — в `runTimer.ts`.

### Формы вопросов

- Воркер получает `{ replyForm, cancelForm }` (`POST /api/session/:id/form/:formId/reply`,
  `DELETE /api/session/:id/form/:formId?message=`) и отвечает на события OpenCode
  `form.replied`/`form.cancelled` (или локально при 404/409).
- `flushPendingFormAnswer` в gateway при `formSettled(answered)` и начале продолжения ответа
  разрезает live-ответ: сохраняет префикс ассистента с детерминированным UUID, шлёт
  `live:reset`, сохраняет user-сообщение с `meta.formAnswers`, после чего ответ продолжается.
- `normalizeForm` в `opencode.service.ts` нормализует поля; `buildFormAnswers` и
  `flushPendingFormAnswer` — в gateway.

### Авторизация OpenCode (opencode-go)

- Для моделей `opencode-go/*` и `opencode/*` перед запуском OpenCode (`run`, `completeText`,
  `streamText`) вызывается `OpencodeService.ensureGlobalAuth` в
  `server/src/opencode/opencode.service.ts`: CLI `opencode --standalone auth export opencode` в
  глобальном окружении (`process.env`) выгружает credentials, затем `auth import` импортирует
  их в изолированное окружение (`XDG_DATA_HOME = <DATA_DIR>/opencode/_data`), а
  `auth switch opencode <activeId>` активирует тот же credential, что активен в глобальном
  профиле (`findActiveCredentialId`). Успешная синхронизация кэшируется в `authSynced`
  (Promise), ошибка сбрасывает кэш; `resetAuthSyncOnError` сбрасывает кэш при ошибках
  OpenCode об истёкшей/отозванной авторизации или недоступной облачной модели.
- В Dev Brain нет API/UI входа, статуса или выхода из аккаунта OpenCode: вход выполняется
  извне (например, `opencode auth login` или другой клиент OpenCode), а Dev Brain только
  подтягивает существующий глобальный credential. `GET /api/harness/presets` возвращает
  список пресетов без статуса авторизации.

## Ограничения и не реализовано

- Авторизация OpenCode ограничена импортом уже существующего глобального credential: в Dev
  Brain нет входа через браузер, статуса авторизации и выхода; без глобального входа
  облачные модели `opencode-go/*`/`opencode/*` недоступны (вход через браузер запланирован в
  `t-20261230-132414`).
- Stop прерывает прогон: продолжение с очереди/steer после interrupt не поддерживается
  (`resume=true` не используется); после остановки пользователь отправляет новый запрос вручную.
- Контекстный API OpenCode помечен экспериментальным; при недоступности endpoint или
  неизвестном лимите модели `contextWindow=0`, процент не показывается (бейдж показывает только
  занятые токены). Для старых сообщений без `meta.contextUsage` данные появятся после
  следующего прогона (исторический контекст задним числом не запрашивается).
- `meta.usage`/`meta.steps`/стоимость сохраняются, но отдельно в UI не отображаются (контекстный
  бейдж показывает только токены активного контекста и размер окна).
- Удалённые файлы в `meta.files` не определяются; при недоступности манифеста список пуст.
- Инструмент `glob` OpenCode по умолчанию не ищет в скрытых каталогах (`.spec`,
  `.task-manager`, `.opencode`): в каждой сессии harness получает инструкцию передавать
  `hidden: true` и каталог в `path` (см. выше и `harness-instructions.ts`), но жёстко изменить
  поведение самого инструмента Dev Brain не может. Пользователь проекта может заменить этот
  (и любой другой) текст своим `.dev-brain/harness-instructions.md` в формате Markdown —
  файл подключается вместо встроенного целиком (не дополняет его).
- При отсутствии `opencodeSessionId` контекст — грубая склейка последних 10 сообщений, а не
  полноценная история.
- Восстановление из OpenCode (`recoverSessionAnswer`) не восстанавливает `meta.files`, `usage`,
  `steps` и привязанные комментарии LLM к действиям; промпт ищется в экспорте по точному тексту
  `job.prompt`, иначе (если промпта нет) берётся последний user-промпт сессии.
- Архив `_history/<sessionId>/<runId>/` и база OpenCode `_data` не ротируются и автоматически не
  чистятся (растут по мере работы); при удалении чата артефакты `_runs`/`_history` этой сессии
  и её сессии OpenCode удаляются best-effort, но общая база `_data` и архивы других сессий
  остаются.
- Перенос сессии OpenCode (`/api/session/:id/move`) опирается на API OpenCode 2.x (проверено на
  v2.6.7). Если сессия недоступна или перенос не удался, создаётся новая сессия OpenCode: id
  обновляется в БД, но внутренняя история OpenCode-диалога в неё не переносится (история
  сообщений остаётся в чате Dev Brain; контекст последних сообщений подмешивается только при
  штатном создании сессии в `onSend`, когда у app-сессии ещё нет `opencodeSessionId`).
- Ограничения сессионного worktree (один worktree на сессию, отсутствие push и т.п.) — в 8-7.

## Где менять

- События/команды Socket.IO, live-состояние, восстановление:
  `server/src/sessions/sessions.gateway.ts` (`LiveSessionState`, `applyLiveEvent`, `consumeRun`,
  `flushPendingFormAnswer`, `addPendingPermission`, `generatePermissionHint`).
- Stop/abort: control-тип `stop` в `harness-runner.types.ts`, обработка в `harness-worker.ts`,
  `stopRun` в `harness-runner.service.ts`, `interrupt` и SSE-обработка
  `session.execution.interrupted` в `opencode.service.ts`, событие/ack `session:stop` в
  `sessions.gateway.ts`, action `stopGeneration` в `store.ts`, кнопка Stop в
  `WorkspacePage.tsx`.
- Контекстное окно/токены: `readContextUsage`/`resolveContextWindow` в `opencode.service.ts`,
  `context`-событие и `meta.contextUsage` в `sessions.gateway.ts`, `liveContextUsage`/событие
  `context:usage` в `store.ts`, `ContextUsageBadge.tsx`, `SessionComposer.tsx` и передача
  `contextUsage` из `WorkspacePage.tsx`.
- Инструкции harness: `server/src/opencode/harness-instructions.ts`
  (`HARNESS_INSTRUCTIONS`, `loadProjectHarnessInstructions`), `prepareEnvironment`/
  `buildOpencodeConfig`/`run` в `opencode.service.ts`, передача `projectRoot` в
  `sessions.gateway.ts` → `harness-runner.service.ts`/`harness-runner.types.ts` →
  `harness-worker.ts`/`opencode.types.ts`; пользовательский файл —
  `.dev-brain/harness-instructions.md`; тест — `server/test/harness-instructions.test.ts`.
- Таймер прогона и метки времени: `SessionRunTiming`/`MessageMeta.runTiming` в
  `server/src/opencode/opencode.types.ts` и `web/src/shared/types.ts`; `sentAt`/`startedAt` в
  `server/src/entities/session-run.entity.ts`, `SessionsService.createRun`/`updateRun`;
  `SessionsGateway.onSend`/`consumeRun`/`resumeRun`/`failRun`/`recoverOrFailRun`/`applyLiveEvent`
  (`runStarted`), `OpencodeService.run` (`runStarted`, `startedAt`/`finishedAt` в результате),
  `harness-worker.ts`, `harness-runner.service.ts` (`sentAt` в `job.json`); клиент —
  `SessionRunTimer.tsx`, `runTimer.ts`, `web/src/shared/clock.ts`, `store.ts`
  (`liveRunTiming`, `session:run-timing`), `WorkspacePage.tsx`.
- Логика OpenCode/события/таймауты/файлы: `server/src/opencode/opencode.service.ts`
  (`run`, `handleEvent`, `collectProjectManifest`, `completeText`, `streamText`,
  `recoverSessionAnswer`, `deleteSession`, `prepareEnvironment`/`migrateLegacyDataDir`).
- Удаление чата и артефактов прогонов: `SessionsService.remove`/`performRemove`,
  `deleteSessionArtifacts` в `harness-runner.service.ts`, UI-подтверждение — в 8-1, контракт
  удаления — в 8-8, работа с worktree — в 8-7.
- Каталог сессии/cwd прогона: `server/src/opencode/opencode-session-location.ts`,
  проверка и перенос `location.directory` в `OpencodeService.run`
  (`GET /api/session/:id`, `POST /api/session/:id/move`), `PWD`/`INIT_CWD` в
  `prepareEnvironment` и `HarnessRunnerService.startRun`, диагностические события
  `diagnostic` в `harness-worker.ts`; тест — `server/test/opencode-session-directory.test.ts`.
- Надёжность сохранения/восстановление потерянного прогона: `consumeRun`, `recoverOrFailRun`,
  `failRun`, `applyRunCompletionUnread` в `sessions.gateway.ts`; `archiveRun`/`cleanupRun`/`followRun` в
  `harness-runner.service.ts`; `upsertAssistantMessage` в `sessions.service.ts`; плашки
  `recoveredFrom`/`lost` в `SessionMessageList.tsx`.
- UI таймлайна/аккордеона/форматирования/рассуждений: `SessionMessageList.tsx`,
  `HarnessDetailsAccordion.tsx`, `ActionTimeline.tsx`, `toolDisplay.ts`, `ReasoningBlock.tsx`,
  `actionFolding.ts` (состояние аккордеонов/действий и `setAllHarnessActionsOpen`).
- Навигация по шагам harness (хоткей и подсветка), автопрокрутка с привязкой к низу:
  `getHarnessStepShortcut` в `web/src/shared/ui/shortcuts.ts`, ветка `aiChatOpen` и
  `dev-brain:harness-step` в `AppLayout.tsx`, `harnessNavigation.ts`, `SessionMessageList.tsx`
  (`selectedStepKey`, `pinnedToBottomRef`, `data-harness-step*`, автораскрытие аккордеона),
  `HarnessDetailsAccordion.tsx`, `ReasoningBlock.tsx`, `ActionTimeline.tsx`
  (`ActionItem.selected`), стили `.harness-step-selected` в `styles.css`.
- Фокус при выборе/смене сессии и `Esc` в ленту: `sessionFocus.ts`
  (`requestSessionContentFocus`, `resolveSessionFocusTarget`), `AiSessionsPanel.tsx` (`openSession`),
  `WorkspacePage.tsx` (эффект `activeSessionId` и `Esc`-обработчик), `SessionComposer.tsx`
  (`busy`-эффект и `Esc`).
- Формы вопросов: `SessionFormPanel.tsx`, `normalizeForm` в `opencode.service.ts`,
  `buildFormAnswers`/`flushPendingFormAnswer` в `sessions.gateway.ts`.
- Пресеты/модели: `server/src/harness/harness-presets.service.ts`
  (`<DATA_DIR>/harness-presets.json`), меню пресета в `WorkspacePage.tsx` (подробно — 8-8).
- Авторизация OpenCode (`opencode-go`): `ensureGlobalAuth`, `findActiveCredentialId`,
  `resetAuthSyncOnError`, `authSynced` и вызовы в `run`/`completeText`/`streamText` в
  `server/src/opencode/opencode.service.ts`; `GET /api/harness/presets` —
  `server/src/harness/harness.controller.ts`; меню пресета — `WorkspacePage.tsx`, меню Help —
  `web/src/app/layout/HelpMenu.tsx`.
- Сессионный worktree: см. `.spec/8-ai-сессии/8-7-многозадачность-worktree.md`.
