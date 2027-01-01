# Многозадачность: отдельные ветки задач через git-worktree

Поддержка параллельной работы без конфликтов: задача может быть помечена флагом
`worktree`, и AI-сессия, запущенная по такой задаче, выполняется в отдельной git-ветке и
отдельном рабочем каталоге (git worktree). Пользователь также может включить отдельную ветку
для любой сессии вручную. Сессия получает в списке отдельный статус отдельной ветки и
показывает, что режим включён задачей или вручную, пока ветка не вмержена обратно в основную
ветку проекта.

Сервер — единственный владелец жизненного цикла мержа: UI, harness-агент (CLI
`dev-brain worktree merge`) и внешние изменения git (через сверку на `GET /sessions`)
приводят состояние к одному доменному результату.

Связанные спеки: `.spec/8-ai-сессии/8-6-взаимодействие-с-harness.md` (запуск harness,
`session:send`, `session:updated`, прогоны), `.spec/8-ai-сессии/8-1-список-ai-сессий.md`
(список сессий, точки статусов, preview), `.spec/10-задачи-и-спецификация/10-1-таск-менеджер.md`
(задачи, frontmatter, карточка задачи), `.spec/7-git/7-1-режим-коммита.md` (Git-панель).

## Функционал

### Флаг задачи

- В шапке карточки задачи (`TaskCardHeader`) есть чекбокс **«Отдельная ветка»** с иконкой
  ветки и `data-task-worktree="true|false"`. Он переключает поле `worktree` во
  frontmatter `.md`-файла задачи через `PATCH /api/projects/:id/tasks/:taskId`.
- Поле `worktree` хранится в `ProjectTask` и в frontmatter задачи (`worktree: true` /
  `worktree: false`; отсутствие = `false`). В списке и дереве задач задача с флагом
  помечается иконкой ветки `GitBranch` (в том числе в компактном дереве `SpecPicker`, без
  текстовой подписи; см. 8-4).
- Флаг означает: сессия, сообщение которой ссылается на эту задачу
  (`/.task-manager/...`), должна выполняться в отдельной ветке, а не в рабочей копии
  основной ветки.
- Статус — гейт выполнения: harness выполняет задачу только в статусе `ready` («Готово к
  работе», см. `10-1`); `worktree: true` у `ready`-задачи создаёт ветку и выполнение.
  Задача в `draft` (черновик) или `done` («Выполнено») не выполняется: сервер добавляет в чат
  сообщение-предупреждение `buildTaskPreparationMessage` (первая строка «Задача не готова к
  выполнению, будет осуществляться подготовительная работа», ниже — подробности по каждой
  задаче: заголовок и id, путь к файлу, статус и его подпись, причина подготовки, что агент
  делает и чего не делает, работа в отдельной ветке/worktree или в основной папке с учётом
  `worktreeDisabled`), а сессия по ней на всю жизнь помечается как «Подготовка к работе»
  (`sessions.preparation = true`, см. 8-1) — это подготовительная работа со спецификацией и
  таск-менеджером, а не выполнение задачи; код проекта не меняется.
  - `draft`: harness по skill `task` сверяет задачу со спекой, актуализирует файл(ы) задачи
    в `.task-manager/` (метаданные и тело), при необходимости по задаче актуализирует
    спецификацию по skill `spec`, и переводит поле `status` во frontmatter в `ready` (файл
    не перемещается).
  - `done`: задача уже выполнена — harness не переделывает и не выполняет её заново и не
    меняет код проекта, а помогает пользователю: изучает/перепроверяет результат по
    спецификации и файлу задачи, отвечает на вопрос по задаче, при необходимости
    актуализирует файл задачи/спецификацию по skill `task`/`spec`; задача остаётся в
    статусе `done` (переводить её в `ready`/`draft` без явной просьбы пользователя не нужно).
- Подготовительный режим (`draft` или `done`) разрешён и через worktree: если у задачи
  `worktree: true`, отдельная ветка/worktree создаётся сразу (как для `ready`), и вся
  подготовительная сессия работает в ней; если флага нет — в основной папке. Вся сессия
  остаётся подготовительной (все её сообщения — в подготовительном режиме); для выполнения
  `ready`-задачи запускается отдельная сессия (подготовительную ветку при необходимости
  вмерживают squash-коммитом). Статус берётся из эффективного статуса задачи (поле `status`
  frontmatter, отсутствие поля — `draft`; `in-progress`, пока задачу выполняет активная
  AI-сессия, см. 10-1). Пока задача в `in-progress` от другой сессии, запуск новой сессии по
  ней не выполняется и ветка не создаётся — сервер сразу отвечает сообщением о том, что задача
  уже выполняется, с заголовком и id сессии-исполнителя; перевод задачи в `done` приоритетнее
  `in-progress` и переводит сессию в подготовительный режим (а не блокирует запуск).
- Пользователь может включить отдельную ветку самостоятельно для любой сессии (в том числе
  без задачи) — тумблером «Ветка» в композере (см. ниже). Источник режима хранится в самом
  `SessionWorktree`: `taskId` заполнен, если ветку создала задача, и `null`, если ветка
  создана вручную.

### Пред-создание worktree по задаче из черновика (до отправки)

- Как только в черновике композера появляется чип задачи `/.task-manager/<id>.md` с
  `worktree: true` (через `SpecPicker`, вставку/удаление чипа, ручной ввод или paste),
  клиент до отправки сообщения инициирует создание worktree для активной сессии, пока она
  ещё не запускалась и у неё нет активного worktree: `POST /api/sessions/:id/worktree` с
  телом `{ taskId }`. Сервер — единственный владелец проверок: находит задачу через
  `TasksService.list`, требует `worktree: true` и статус `draft`/`ready`/`done`
  (`isTaskEligibleForTaskWorktree`), создаёт worktree с метаданными задачи (`taskId`,
  `taskTitle`, `taskType`, `taskScope`, `sessionTitle`), сохраняет в `sessions.worktree`,
  сбрасывает `worktreeDisabled` и рассылает `session:updated`.
- В одной сессии допускается один worktree: он создаётся для первой добавленной
  worktree-задачи черновика; остальные worktree-задачи второй worktree не создают. Если
  активный worktree уже есть (создан вручную или по другой задаче), запрос идемпотентно
  возвращает текущую сессию без пересоздания; использованный (`mergedAt`/`missingAt`) —
  `400`.
- Пока идёт создание/отмена, на тумблере показывается `Loader2`, а композер блокирует
  отправку (`worktreeBusy[sessionId]` входит в `busy`); после ошибки отправка снова
  доступна. Ошибки создания/отмены (`проект не git`, detached HEAD, нет коммитов, активный
  прогон, задача не найдена/без флага/в `in-progress`, сессия уже запускалась) приходят
  `400`, хранятся в `worktreeErrors[sessionId]` и показываются в композере
  (`data-session-worktree-error`); повторно автоматически не запрашиваются до изменения
  набора задач черновика.
- Если пользователь убрал из черновика последний чип worktree-задачи (и других
  worktree-задач не осталось) до отправки первого сообщения, пред-созданный задачей
  worktree отменяется: `DELETE /api/sessions/:id/worktree` с `{ disableAuto: false }` —
  сервер best-effort удаляет worktree/ветку и сбрасывает `session.worktree`; при повторном
  добавлении задачи ветка создаётся снова. При явном выключении тумблера (`disableAuto:
  true`) запоминается отказ (`sessions.worktreeDisabled = true`), чтобы `onSend` не создал
  ветку вопреки решению пользователя; удаление задачи из черновика (`disableAuto: false`)
  сбрасывает отказ.
- Отмена разрешена только до первого запуска сессии: при активном прогоне, заполненном
  `opencodeSessionId` или наличии пользовательских сообщений сервер отвечает `400`.
  Ошибки git при очистке не оставляют сессию с «залипшей» веткой (запись сбрасывается,
  очистка best-effort).

### Ручное включение отдельной ветки

- В композере (`SessionComposer`, рядом с тумблером безопасного режима) есть тумблер
  **«Ветка»** (`role="switch"`, `aria-label="Отдельная ветка (worktree)"`,
  `data-session-worktree-toggle="off|active|merged|missing"`,
  `data-session-worktree-action="enable|disable"`). Пока у сессии нет worktree,
  он выключен и активен: клик вызывает `POST /api/sessions/:id/worktree` (если в черновике
  есть worktree-задача — с её `taskId`, иначе без тела — ручной worktree с `taskId: null`),
  сервер сразу создаёт отдельную ветку (ручную — по заголовку сессии
  `dev-brain/<slug-заголовка>-<sessionId[0..8]>`), сохраняет снимок метаданных в
  `sessions.worktree`, сбрасывает `worktreeDisabled` и рассылает `session:updated`; тумблер
  становится фиолетовым включённым. То же действие без мыши — хоткей `Alt+W`
  (`SESSION_WORKTREE_SHORTCUT`, физический `KeyW`, `AltGraph`/`repeat` игнорируются) в
  `WorkspacePage`: только при видимом чате (`chatVisible`), состояние/действие берутся из
  `resolveWorktreeToggle` (как у клика), поэтому при некликабельном тумблере (`action === null`:
  после отправки, `busy`, `merged`/`missing`) запросов нет; включение передаёт `taskId` первой
  worktree-задачи черновика (или `null`), выключение — `cancelWorktree` с `disableAuto: true`.
  При удержании `Alt` над тумблером показывается `kbd`-бейдж `Alt+W` (как у `Alt+S`), а хоткей
  указан в `title` тумблера. Пока идёт создание/отмена, на тумблере показывается
  `Loader2`, а композер блокирует отправку сообщения (`enablingWorktree`/`worktreeBusy`
  входит в `busy`): `Enter`/кнопка не запускают отправку до завершения операции; после
  ошибки отправка снова доступна.
- Активный worktree до отправки первого сообщения (в том числе пред-созданный по задаче)
  можно **принудительно выключить** тумблером: клик вызывает
  `DELETE /api/sessions/:id/worktree` с `{ disableAuto: true }`, сервер удаляет
  ветку/worktree, сбрасывает `session.worktree` и сохраняет отказ `worktreeDisabled: true`.
  Повторное включение тумблера снова создаёт worktree (привязанный к worktree-задаче
  черновика, если она есть, иначе ручной).
- После отправки первого сообщения (сессия запущена: есть `opencodeSessionId`, `origin`,
  пользовательские сообщения или идёт прогон) поведение прежнее: активный worktree —
  включён и заблокирован (`data-session-worktree-toggle="active"`, `title` объясняет
  источник — задачу или ручное включение — и вмерживание); вмерженный/потерянный —
  выключен и приглушён; отменить ветку из UI нельзя. В одной сессии повторное создание
  ветки после использования не поддерживается.
- Ручное включение запрещено при активном прогоне сессии (`400`) и при уже использованном
  worktree (`mergedAt`/`missingAt` заполнены, `400`). Если активный worktree уже есть,
  повторный запрос идемпотентно возвращает текущую сессию без создания второй ветки.
- Ошибка создания (проект не Git-репозиторий, detached HEAD, нет коммитов, активный прогон,
  ветка уже использовалась, задача не найдена/без флага/в `in-progress`) возвращается как
  `400` и показывается в композере (`data-session-worktree-error`, `worktreeErrors`).
- После ручного/пред-созданного создания первое и последующие сообщения сессии выполняются
  в `session.worktree.path` — той же веткой `onSend` пользуется и для задач.
- В тулбаре активной сессии (`WorkspacePage`) виден один компактный бейдж отдельной ветки —
  только иконка `GitBranch` (`data-session-worktree-state="active|merged|missing"`,
  `data-session-worktree-origin="task|manual"`); вся информация (ветка, основная ветка,
  статус, источник — задача с флагом «Отдельная ветка» или ручное включение кнопкой
  «Ветка» — и действие «Вмержить (squash)») показывается в `title`-подсказке при наведении.

### Удаление сессии с worktree

- Удаление из списка AI-сессий выполняется только клавишей `Delete` (кнопки-корзины на
  строке нет) и всегда через модальное подтверждение `SessionDeleteConfirmDialog`
  (`role="dialog"`, `aria-modal="true"`, `data-session-delete-confirm="true"`): заголовок
  «Удалить», список заголовков удаляемых чатов, `Ctrl/Cmd+Enter` — подтвердить, `Esc`/клик по
  фону — отмена, фокус внутрь и возврат в список (`см. 8-1`). Если среди удаляемых чатов есть
  хотя бы один с активным worktree (`worktreeActive`), в этой же модалке показывается
  предупреждение, что вместе с чатами будут удалены их отдельный git-worktree и ветка
  (`session.worktree.branch`), незамёрженные изменения потеряются без вмерживания, а связанные
  сессии harness OpenCode будут удалены. При нескольких выбранных сессиях окно одно:
  показывает количество выбранных чатов и список веток активных worktree, предупреждает, что
  удалятся все выбранные чаты с их worktree (включая сессии без ветки). Кнопки «Отмена» и
  «Удалить»/«Удалить чат и ветку»/«Удалить чаты и ветки»; во время удаления кнопки
  заблокированы, повторное подтверждение не создаёт дублирующих запросов. Чаты без активного
  worktree (включая вмерженную/потерянную ветку) удаляются через ту же модалку, но без
  предупреждения о worktree.
- Сервер (`SessionsService.remove` → `enqueueWorktreeOp(id, performRemove)`):
  - удаление сериализуется с идущими операциями worktree сессии (`enableWorktree`/
    `cancelWorktree`); при активном разрешении конфликта или активном merge-job этой сессии
    возвращается `409 ConflictException` — worktree под мержем не удаляется;
  - при активном прогоне (`findActiveRunBySession`) воркеру отправляется `stopRun` и
    ограниченно (10 с) ожидается завершение прогона; если воркер не остановился/не завершился —
    `409` и данные/worktree не удаляются;
  - затем best-effort очищаются активный worktree и ветка (`WorktreesService.cleanup`),
    состояние конфликтов (`removeConflictsForSession`), связанные сессии OpenCode
    (`opencodeSessionId` сессии и её `session_runs` → `OpencodeService.deleteSession`) и
    артефакты прогонов `<DATA_DIR>/opencode/_runs/<sessionId>` и `_history/<sessionId>`
    (`HarnessRunnerService.deleteSessionArtifacts`); ошибки очистки не отменяют удаление;
  - запись сессии удаляется последней (каскад сообщений/прогонов, ответ `{ ok: true }`).

### Создание отдельной ветки (worktree) для сессии

- `SessionsGateway.onSend` перед чтением сессии дожидается идущей операции с worktree
  (создание/отмена) для этой сессии (`SessionsService.waitForWorktreeCreation`,
  очередь `pendingWorktreeCreations`), чтобы не прочитать сессию без ещё не сохранённой
  ветки и не запустить harness в основном каталоге.
- `onSend` уважает решение UI из тумблера: если активный `session.worktree` уже есть
  (пред-создан по задаче или вручную) — запускает harness в его `path` и не создаёт вторую
  ветку; если `session.worktreeDisabled = true` (пользователь явно выключил автоветку до
  отправки) — не создаёт worktree и запускает сессию в основном `project.path` даже при
  `worktree: true` у задачи; иначе создаёт ветку по первой подходящей задаче из
  `origin.tasks`/`session.origin.tasks` как раньше (`shouldAutoCreateWorktreeOnSend`).
- `SessionsGateway.onSend` берёт токены задач из `origin.tasks` первого сообщения либо из
  сохранённого `session.origin.tasks` (последующие сообщения — чтобы worktree создался
  после причёсывания задачи), через `TasksService.list` находит задачи и проверяет их
  статус. Выполняется только задача в статусе `ready`; задача в эффективном статусе
  `in-progress` от другой сессии получает ответное сообщение `buildTaskInProgressMessage`
  («Задача … уже находится в работе: её выполняет AI-сессия «…» (id)…») без запуска
  harness и без создания ветки. `draft` и `done` (в том числе с `worktree: true`) переводят
  сессию в подготовительный режим (`sessions.preparation = true`): в чат добавляется
  сообщение `buildTaskPreparationMessage` с первой строкой «Задача не готова к выполнению,
  будет осуществляться подготовительная работа» и подробностями по каждой такой задаче
  (заголовок/id, путь к файлу, статус, причина подготовки, что агент делает и чего не делает,
  где идёт работа с учётом `worktreeDisabled`), а промпт `buildPreparationPrompt` на каждый
  прогон сессии запрещает выполнять задачу и менять код проекта (начинается с короткой фразы
  предупреждения). Для `draft` промпт разрешает актуализировать `.task-manager/`
  и при необходимости `.spec/` по skill `spec` и требует перевести `status` в `ready`; для
  `done` промпт сообщает, что задача уже выполнена, требует не переделывать её и не менять
  код проекта, а помочь пользователю изучить/перепроверить результат, ответить на вопрос по
  задаче и при необходимости актуализировать файл задачи/спецификацию, оставив задачу в
  `done`. Задача в `in-progress` от текущей сессии-исполнителя гейтом не блокируется.
  Проверка статуса действует до первого запуска harness (`!session.opencodeSessionId`);
  пред-созданный из черновика worktree (активный, но без `opencodeSessionId`) гейт не
  отключает. Пока у сессии активный прогон, её задачи
  на сервере имеют эффективный статус `in-progress` с `executingSession` (файл задачи не
  переписывается); после завершения прогона/`done` статус возвращается к актуальному, а
  клиенты получают `tasks:changed`.
- Если у `ready`-задачи или у задачи подготовительной сессии (`draft`/`done`) стоит
  `worktree: true`, сервер до запуска harness вызывает `WorktreesService.createForSession`
  с метаданными задачи (подготовка идёт в его worktree):
  - определяет корень Git-репозитория, префикс папки проекта в репозитории и текущую ветку;
  - формирует снимок метаданных: `taskId`, `taskTitle`, `taskType`, `taskScope`,
    `sessionTitle` (очищенный от токенов-чипов заголовок сессии);
  - **снимок рабочей копии**: если в основной папке есть незакоммиченные/неотслеживаемые
    (не ignored) файлы (`git status --porcelain` непуст), через временный индекс
    (`GIT_INDEX_FILE`: `git read-tree HEAD`, `git add -A`, `git write-tree`,
    `git commit-tree <tree> -p HEAD -m <служебное сообщение>`) создаётся коммит-снимок `S`
    без изменения основной ветки/индекса/рабочей копии; объект закрепляется ссылкой
    `refs/dev-brain/snapshots/<sessionId>`; `.dev-brain/` исключается (`.git/info/exclude`),
    ignored-файлы (`.env`, `node_modules`, …) в снимок не попадают. Для чистой рабочей копии
    снимок не создаётся (`baseSnapshot: null`);
  - создаёт ветку по шаблону `dev-brain/<slug-задачи>-<taskId>` от снимка `S` (или от
    `baseBranch`, если снимка нет): `git worktree add -b <branch> <worktreeDir> <S|baseBranch>`;
    slug — безопасная транслитерация названия задачи с очисткой недопустимых для git
    символов, при коллизии имени добавляется суффикс `-2`, `-3`, …; для ручного worktree
    суффикс — `<sessionId[0..8]>`; в worktree оказываются все незакоммиченные/неотслеживаемые
    файлы основной папки (`.task-manager`, `.spec`, код, новые файлы);
  - размещает worktree вне проекта в
    `<DATA_DIR>/worktrees/<projectId>/<sessionId>`;
  - для старых записей без `baseSnapshot` по-прежнему синхронизирует `.task-manager/*.md`
    из основной папки (`syncTaskFiles`/`syncTaskFilesIntoWorktree` перед первым запуском,
    пока `opencodeSessionId` пуст); для новых записей со снимком зеркалирование не нужно;
  - возвращает `SessionWorktree`: `branch`, `path` (рабочий каталог проекта внутри
    worktree с учётом префикса подпапки), `baseBranch`, `baseCommit` (HEAD основной
    ветки на момент создания), `baseSnapshot` (`S` или `null`), `mergedCommit: null`,
    `taskId`, `taskTitle`, `taskType`, `taskScope`, `sessionTitle`, `createdAt`,
    `mergedAt: null`, `missingAt: null`.
- Результат сохраняется в `sessions.worktree` (jsonb) через
  `SessionsService.setSessionWorktree`, владельцу рассылается
  `session:updated { sessionId, worktree }`.
- Дальше detached-воркер harness запускается с `projectPath = worktree.path` (cwd процесса
  воркера и OpenCode-сервера — worktree, `PWD`/`INIT_CWD`/`OPENCODE_WORKDIR` также указывают на
  worktree). Если OpenCode-сессия была создана на предыдущем прогоне в основном каталоге, она
  переносится в актуальный `location.directory` (`POST /api/session/:id/move`) до отправки
  промпта — shell/PTY и файловые инструменты работают в worktree, история диалога сохраняется
  (детали и диагностика cwd — в `.spec/8-ai-сессии/8-6-взаимодействие-с-harness.md`). Все
  последующие сообщения этой же сессии, пока ветка не вмержена (`mergedAt` пуст), тоже идут в
  `session.worktree.path`.
- После вмерживания (`mergedAt` заполнен) новые сообщения сессии снова выполняются в
  основном `project.path`.
- Если worktree создать нельзя (проект не Git-репозиторий, detached HEAD, нет коммитов),
  прогон не запускается: в чат сохраняется сообщение об ошибке
  (`Не удалось запустить harness: …`).

### Статус сессии в списке

- `describeSession` (`sessionPresentation.ts`) отдаёт `worktree`, `worktreeOrigin`
  (`task`/`manual` по `taskId`), `worktreeActive` (ветка есть и `mergedAt`/`missingAt`
  пусты), `worktreeMerged` и `worktreeMissing`.
- Пока ветка не вмержена, сессия в списке `AiSessionsPanel`:
  - получает фиолетовую точку-классификатор (`kind: 'worktree'`,
    `data-session-dot="worktree"`);
  - под заголовком/чипами показывает строку с иконкой ветки, именем ветки, меткой
    `· не вмержена` (`data-session-worktree="active"`) и компактным источником режима
    (`data-session-worktree-origin="task|manual"`: `· <название/taskId задачи>` или
    `· вручную`, подробности в `title`);
  - не приглушается прозрачностью, даже если сессия прочитана (незамёрженная ветка —
    исключение из приглушения прочитанных строк, см. 8-1);
  - в preview-тултипе (`SessionPreview`) показывает секцию «Отдельная ветка (worktree)»:
    ветка, статус, «Включена задачей `<taskId>` (флаг «Отдельная ветка»)» или «Включена
    вручную пользователем в композере», основная ветка.
- После вмерживания строка может приглушаться как обычная прочитанная (если нет других
  исключений: выполнения, черновика и т.п.) (`data-session-worktree="merged"`,
  метка `· вмержена`), фиолетовая точка исчезает.
- Если сверка с git не нашла ветку/worktree без признака мержа, строка становится
  розовой (`data-session-worktree="missing"`, метка `· ветка потеряна`), точка —
  розовая (`data-session-dot="worktree"`), а кнопка вмерживания в тулбаре скрыта.
  Такая сессия снова выполняется в основном каталоге проекта и тоже не приглушается
  (потерянная ветка требует внимания).
- В списке задач/в preview задач у задачи с флагом показывается признак отдельной ветки.
- **Выполнено в worktree (`worktreeDone`)**: пока worktree активен (ветка не вмержена и не
  потеряна), сервер (`TasksService.list`/`update`) читает `.task-manager/<id>.md` из
  `session.worktree.path` для задач сессии (`worktree.taskId`, `origin.tasks`) и, если в файле
  ветки стоит `status: done`, а в основной папке задача ещё не `done`, отдаёт
  `ProjectTask.worktreeDone { sessionId, sessionTitle, branch }` (самый свежий активный
  worktree при нескольких; активный прогон и `done` основной папки приоритетнее — тогда
  `worktreeDone: null`). Файл задачи в основной папке и его `status` не меняются; `status`/фильтр
  по статусам остаются прежними. Признак показывается во всех списках/индикаторах задач
  («Готово в ветке» / «Выполнено в отдельной ветке», фиолетово-изумрудный тон с иконками
  `GitBranch`/`Check`) с переходом к сессии-исполнителю (`openSessionById`): `SpecTaskTree`
  (полное и компактное), `TaskCardHeader`, `TaskInProgressNotice`, шапка превью `SpecPicker`,
  чипы `SpecChip`/`SpecTokenInput` (`.spec-chip-worktree-done`), список/превью AI-сессий
  (`AiSessionsPanel`/`SessionPreview`), предупреждение композера `worktree-done`; data-атрибуты
  `data-task-worktree-done`/`data-task-worktree-done-session`, тултип с веткой и сессией,
  `taskSearchHaystack` и `title` строки/статуса. При мерже/потере ветки (`session:updated` с
  `worktree` → `dev-brain:tasks-changed`) или переводе задачи в `done` в основной папке признак
  исчезает без перезагрузки; ошибки чтения worktree не ломают `GET /tasks`. Детали контракта и
  кэша — `.spec/10-задачи-и-спецификация/10-1-таск-менеджер.md`.

### Вмерживание обратно в основную ветку

- В тулбаре активной AI-сессии (`WorkspacePage`) при активной ветке worktree показывается
  единый компактный бейдж-кнопка с иконкой `GitBranch` (фиолетовый, `data-session-worktree-origin="task|manual"`),
  в `title` — ветка/основная ветка, статус «не вмержена», источник и подсказка о мерже;
  после вмерживания — приглушённая иконка (`data-session-worktree-state="merged"`), при
  потере ветки — розовая иконка (`data-session-worktree-state="missing"`), без кнопки мержа.
- Клик по бейджу активной ветки открывает собственную модалку вмерживания
  `WorktreeMergeModal` (не `window.confirm`) с предпросмотром мержа
  `GET /api/sessions/:id/worktree/merge-preview` (dry-run без изменения основной папки/веток):
  - без конфликта — последние коммиты текущей ветки `baseBranch` (хеш, автор/дата, сообщение)
    и будущий squash-коммит (сообщение по шаблону настроек, файлы/изменения); клик по коммиту
    или файлу открывает git diff через `GitDiffViewer` (режимы text/Monaco; для коммитов
    ветки — существующие `git-commit-files`/`git-commit-diff`/`git-commit-diff-contents`,
    для будущего squash-коммита — `worktree/diff/file` и `worktree/diff/file/contents`);
  - с конфликтом — список конфликтных файлов (ветка ↔ основная ветка и ветка ↔ правки
    рабочей копии) и просмотр файла через данные конфликта
    (`GET /api/sessions/:id/worktree/merge-preview/file?path=...`: base/ours/theirs/result,
    блоки, text/Monaco), подтверждение мержа при конфликте заблокировано; кнопка «Разрешить
    конфликт» запускает обычный `POST .../worktree/merge` (создаёт состояние конфликта с
    базой `S`), после чего доступен существующий экран `WorktreeConflictResolver`; после
    разрешения предпросмотр можно обновить;
  - прогресс/ошибки реального мержа (структурированные `code`/`details`) показываются в
    этой же модалке.
- Кнопка/модалка недоступна во время активного прогона (`pending`/`busySessionIds`) или
  операции merge этой сессии (`mergingWorktreeBySession[sessionId]`); подсказка объясняет
  причину, `Loader2` показывается только у своей сессии.
- Модалка соответствует регламенту 9-1.4: контейнер диалога `role="dialog"`,
  `aria-modal="true"`, `aria-labelledby` на заголовок; при открытии фокус переводится на
  «Отмена», `Tab`/`Shift+Tab` замкнуты в диалоге, после закрытия фокус возвращается на
  бейдж worktree в тулбаре (или в его фолбэк). `Esc` и клик по фону закрывают модалку как
  отмену, только пока не идёт вмерживание (`merging || storeMerging`); `Ctrl/Cmd+Enter`
  нажимает основную доступную кнопку (`data-worktree-merge-confirm="true"`): «Вмержить»,
  при конфликтах — «Разрешить конфликт», при `existingConflictId` — «Открыть разрешение»;
  `repeat` игнорируется, повторное подтверждение во время операции не создаёт дублирующих
  запросов. В футере видна строка подсказок `Ctrl+Enter — подтвердить · Esc — отмена`,
  хоткеи продублированы в `title` кнопок (см. 9-2).
- Предпросмотр и diff ветки:
  - `GET /sessions/:id/worktree/merge-preview` — `{ branch, baseBranch, currentHead,
    baseSnapshot, hasChanges, hasConflicts, conflicts[], branchConflicts[],
    workingCopyConflicts[], commitMessage, squashFiles[], recentCommits[], existingConflictId }`;
  - `GET /sessions/:id/worktree/merge-preview/file?path=` — детали конфликтного файла для
    предпросмотра (без сохранения состояния конфликта);
  - `GET /sessions/:id/worktree/diff` — сводка diff ветки: `{ available, branch, baseBranch,
    base, target, merged, mergedCommit, files[] }`. База — `baseSnapshot` (или `baseCommit`/
    merge-base для старых/чистых записей): пока ветка активна, diff считается от базы до
    рабочей копии worktree (включая untracked), после мержа — по squash-коммиту
    `mergedCommit^..mergedCommit`; учитывается префикс подпапки проекта, переименования;
  - `GET /sessions/:id/worktree/diff/file?path=` — unified diff файла ветки
    (`{ path, oldPath?, status, binary, truncated, additions, deletions, hunks, notice }`),
    `GET /sessions/:id/worktree/diff/file/contents?path=` — две версии для Monaco
    (`{ path, oldPath?, status, binary, truncated, oldContent, newContent, notice }`).
  - Существующий блок «Созданные и изменённые файлы (N)» в чате (`meta.files`, манифест
    `collectProjectManifest`/`diffProjectManifests`) не меняется — он показывает файлы,
    фактически тронутые за прогон (см. `.spec/8-ai-сессии/8-6-взаимодействие-с-harness.md`).
- Сервер (`SessionsService.mergeWorktree` → `WorktreeMergeJobsService` → detached
  `merge-worker.ts` → `WorktreesService.cleanup`):
  1. если у сессии уже стоит `mergedAt`, это идемпотентный успех: возвращает
     `{ merge: { merged: true, branch, alreadyMerged: true, ... } }` без изменений и без
     нового job'а;
  2. проверяет, что сессия не выполняется (`session_runs` без завершения) — иначе
     структурированная ошибка `ACTIVE_RUN`;
  3. восстанавливает/дозавершает незавершённые job'ы проекта (после рестарта API или
     мёртвого worker'а), применяя их `mergedAt`/cleanup к БД;
  4. если в проекте уже есть активный job: для той же сессии — присоединяется и ждёт его
     результат (single-flight), для другой сессии — `409 MERGE_IN_PROGRESS` с `jobId`;
  5. собирает сообщение коммита по шаблону `git.worktreeCommitMessageTemplate` из
     `.dev-brain/settings.json` (по умолчанию
     `{{type}}({{scope}}): {{taskTitle|lowerFirst}} ({{taskId}})`) и снимку метаданных
     worktree, создаёт job (`prepared`) и запускает detached worker; API ждёт завершения job'а
     (poll журнала) и возвращает прежнюю форму ответа;
  6. worker: проверяет ветку; авто-коммитит незакоммиченные изменения worktree (`git add
     -A` + `git commit -m <commitMessage>`, `committedChanges`) → tip `B`; проверяет, что
     основная папка на `baseBranch`; `H` — актуальный tip `baseBranch` (не требуется
     `H === baseCommit`: в основной ветке могли закоммитить во время работы агента);
     - для worktree со снимком `S` (`baseSnapshot`): если работы нет (0 коммитов `S..B`
       или деревья совпадают) — идемпотентный `alreadyMerged: true`. Иначе собирает дерево
       `git merge-tree --write-tree --name-only -z --merge-base=<S> <H> <B>` (если git не
       поддерживает `--merge-base`, синтетический коммит с деревом `H` и родителем `S`
       даёт обычный merge-tree с базой `S`) и `git commit-tree <tree> -p <H> -m
       <commitMessage>` → коммит `C`. В `C` попадает только дельта агента `S..B`, правки
       пользователя из снимка не коммитятся; конфликт ветки с `H` — честный `CONFLICT` со
       списком файлов **до любых изменений** основной папки. Затем снимается снимок `W`
       текущей рабочей копии от `H` (включая правки, сделанные во время работы агента) и
       проверяется `git merge-tree --write-tree --merge-base=<H> <W> <C>`: при конфликте —
       `CONFLICT` до `update-ref`, HEAD и рабочая копия не тронуты. Если чисто: CAS
       `git update-ref refs/heads/<baseBranch> <C> <H>`, дерево `W'` материализуется в
       рабочую копию (временный индекс: `read-tree` + `checkout-index`, удаления из
       diff), реальный индекс остаётся на `C` (правки пользователя — незакоммиченными
       поверх), worktree/ветка/ссылка снимка очищаются. Stash и проверка пересечения путей
       `BOARD_DIRTY_CONFLICT` для снимков не используются (их заменяет 3-way проверка);
     - для старых worktree без `baseSnapshot` — прежняя логика: 0 коммитов ветки вне
       `baseBranch` → `alreadyMerged`; пересечение путей пользователя и ветки
       (`BOARD_DIRTY_CONFLICT` до изменений) и stash; `git merge-tree --write-tree` +
       `commit-tree` (fallback `git merge --squash`), CAS `update-ref`, `git reset --hard
       <newCommit>`, `git stash pop --index`; `.git/SQUASH_MSG` не остаётся;
  7. API (`SessionsService.finalizeMergeJob`/восстановление) сохраняет в БД `path: null`,
     `mergedAt: now`, `mergedCommit` (хеш squash-коммита), `missingAt: null` до
     разрушительной очистки, рассылает `session:updated`;
  8. затем best-effort `WorktreesService.cleanup`: удаляет worktree (`git worktree remove
     --force`, fallback — `fs.rm` + `git worktree prune`), ветку (`git branch -D`) и
     служебную ссылку снимка `refs/dev-brain/snapshots/<sessionId>`. Ошибки очистки не
     отменяют уже зафиксированный мерж;
  9. возвращает `{ session, merge: { merged: true, branch, commitHash,
     committedChanges, alreadyMerged, jobId } }`. Для снимков восстановление после падения
     после `update-ref` материализует сохранённое в журнале `workingTree` без потери правок
     пользователя. Ошибки приходят в едином формате
     `{ code, message, details?, stage?, recoverable, jobId? }` (`MERGE_IN_PROGRESS` —
     409, `NOT_FOUND` — 404/400 для отсутствия worktree/входных данных, остальные — 400).
     Если `stash pop` конфликтует уже после применённого коммита, коммит/`mergedAt`/cleanup
     фиксируются, stash сохраняется, а запрос возвращает структурированную ошибку с
     упоминанием коммита и stash.

### Разрешение merge-конфликтов (трёхсторонний diff-редактор)

- При `CONFLICT` merge-job не завершается тупиковой ошибкой без продолжения: detached worker создаёт сохраняемое состояние разрешения конфликта `conflictId` в `<DATA_DIR>/merge-conflicts/<projectKey>/<conflictId>.json` (черновики результатов хранятся там же в состоянии файла), привязанное к сессии, проекту, ветке/worktree и merge-job. Основная папка и ветка/worktree не меняются, stash пользователя возвращается; состояние переживает перезагрузку страницы и рестарт API. Job получает терминальный `failed` с ошибкой `CONFLICT`, `details.conflicts` (пути) и `details.conflictId`.
- Активное разрешение конфликта — single-flight на проект: повторный `POST /api/sessions/:id/worktree/merge` той же сессии возвращает структурированную ошибку `CONFLICT` с тем же `conflictId`, другой merge этого проекта получает `409 MERGE_IN_PROGRESS`; после `complete`/`cancel` блокировка снимается. Отмена и успешное завершение удаляют файл конфликта; изменение основной ветки или ветки worktree во время разрешения даёт `CONFLICT_STALE` (409, `recoverable: true`) без `update-ref` и без потери черновиков; устаревание/пропажа ветки при сверке также чистит состояние конфликта.
- Сервер готовит данные трёх панелей по git-объектам (`merge-base`, blob-ы `expectedHead`/ветки), не трогая индекс и рабочую копию основной папки:
  - `base` — общий предок (для снимков `baseSnapshot` `S`; для конфликта с рабочей копией `H`), `ours` — версия в основной ветке (`H`/`W`), `theirs` — версия вливаемой ветки (`B`) или коммит результата слияния (`C`), `result` — автоматически слитый результат с маркерами конфликтов; `createWorktreeConflictState` принимает явные `mergeBase`/`oursRef`/`theirsRef` и `kind: 'working-copy'` (`targetCommit`/`workingCopySnapshot`); для каждого конфликтного файла отдаются блоки (`blocks`: `start`/`end`, `startLine`/`endLine`, `ours`/`theirs`/`base`), тип (`content`, `add/add`, `modify/delete`, `delete/modify`, `binary`), признаки бинарности/удаления, лимит размера (`CONFLICT_MAX_FILE_BYTES`, флаг `truncated`); неконфликтные файлы автоматического слияния перечисляются с `autoMerged: true` и `status: 'resolved'`; для текстовых файлов отдаются варианты результата с неконфликтными изменениями (`nonConflicting.ours/theirs`).
  - Контракт API:
    - `POST /api/sessions/:id/worktree/merge` — при конфликте `400 CONFLICT` с `details.conflicts` и `details.conflictId` (успех без конфликтов прежний `{ session, merge }`);
    - `GET /api/sessions/:id/worktree/conflict` — сводка активного разрешения (`conflictId`, `branch`/`baseBranch`, `expectedHead`/`branchHead`, `files[]` со статусами `unresolved`/`resolved`, числом конфликтов, `autoMerged`, счётчики `conflictCount`/`resolvedFiles`/`totalFiles`) или `null`;
    - `GET /api/sessions/:id/worktree/conflict/file?path=...` — `base`/`ours`/`theirs`/`result`, `blocks`, метаданные (`binary`, `oursDeleted`/`theirsDeleted`, `truncated`, `nonConflicting`) и текущий черновик;
    - `PUT /api/sessions/:id/worktree/conflict/file` — `{ path, content?, deleted?, resolved?, choice? }`: автосохранение черновика при вводе/переключении файла/`Ctrl+S`, ручная отметка решённым/снятие, выбор стороны/удаления для бинарных и `modify/delete`/`delete/modify` (ответ — детали файла и обновлённая сводка `conflict`);
    - `PUT /api/sessions/:id/worktree/conflict/files` — bulk-сохранение разрешений конфликта одним запросом: тело `{ files: [{ path, content?, deleted?, resolved?, choice? }] }` (также принимается голый массив элементов); элементы и валидация/ошибки те же, что у `conflict/file` (`NOT_FOUND` на пустой путь/неизвестный/неконфликтный файл), проверка всего списка идёт до применения изменений (без частичного сохранения), применение — одной сериализованной операцией очереди конфликта; ответ `{ files: WorktreeConflictFileDetails[], conflict: WorktreeConflictSummary }`;
    - `POST /api/sessions/:id/worktree/conflict/complete` — завершение (только когда все конфликтные файлы `resolved`, иначе `CONFLICT_NOT_RESOLVED` без побочных эффектов);
    - `DELETE /api/sessions/:id/worktree/conflict` — отмена разрешения (удаляет состояние и черновики, ветку/worktree не трогает);
    - `GET /api/sessions/:id/worktree/merge-status` — дополнен `hasConflict`/`conflictId`/`conflict` для восстановления экрана после перезагрузки/переподключения.
- Завершение (`complete`) запускает merge-job в режиме `complete` с `conflictId`: проверяет актуальность `expectedHead` основной ветки и головы ветки worktree (`CONFLICT_STALE` при расхождении), собирает дерево через временный индекс `GIT_INDEX_FILE` из автоматического дерева слияния с перезаписью разрешённых конфликтных файлов (контент или удаление; для бинарных — blob выбранной стороны) — для снимков `merge-tree` строится с явной базой `conflictState.mergeBase` (`S`) и `ours = expectedHead`, для рабочей копии — `merge-tree(H, W, C)`; создаёт `commit-tree` с шаблонным сообщением (для `kind: 'working-copy'` коммит результата — уже вычисленный `targetCommit` `C`), затем тем же атомарным путём CAS `update-ref` → материализация дерева результата (для снимков — через временный индекс, индекс на коммите, дерево `W'` в рабочей копии; `working-copy` — дерево разрешения в рабочей копии поверх `C`, правки пользователя остаются незакоммиченными) → `mergedAt`/`path: null`/`mergedCommit`/`session:updated`/очистка worktree/ветки/ссылки снимка; для старых записей без снимка — прежний путь `reset --hard`/stash. Ошибки в прежнем формате `{ code, message, details?, stage?, recoverable, jobId? }`, лог `.dev-brain/logs/worktree-merge.log` пополняется; `recoverProjectJobs`/`recoverInterruptedJob` работают и для complete-job'ов.
- CLI `dev-brain worktree merge` при конфликте (`CONFLICT`) печатает в stderr сообщение об ошибке с путями конфликта и `conflict <conflictId>` (из `details.conflictId`) и выходит с кодом 1; сам конфликт не разрешается.
- UI: при `CONFLICT` (и при восстановлении через `GET .../conflict`/`merge-status`) в области контента `WorkspacePage` открывается экран `WorktreeConflictResolver` (чат возвращается после отмены/завершения; бейдж worktree показывает состояние конфликта «Разрешить конфликт»):
  - шапка: `branch → baseBranch`, счётчики конфликтов и разрешённых файлов, кнопки «Принять всё слева/справа (для всех)» с модальным подтверждением, «Завершить слияние» (неактивна при неразрешённых файлах/несохранённых правках) и «Отменить» (модальное подтверждение при наличии правок);
  - подтверждения «Отменить разрешение конфликта?» (`data-conflict-cancel-confirm`, при наличии черновиков/отметок о разрешении) и «Принять всё слева/справа (для всех)?» (`data-conflict-accept-all-confirm`, с указанием стороны и предупреждением, что ручные правки в конфликтах будут заменены, а неконфликтные изменения слияния сохранятся; вместо `window.confirm`) используют общий `WorktreeConflictConfirmDialog` по регламенту 9-1.4: `role="dialog"`, `aria-modal="true"`, `aria-labelledby` на заголовок, `Esc` (capture, `preventDefault`/`stopPropagation`) и клик по фону закрывают как отмену («Продолжить разрешение»/«Отмена»), `Ctrl/Cmd+Enter` подтверждает основное действие (`repeat` игнорируется), фокус при открытии переводится на безопасную кнопку, `Tab`/`Shift+Tab` замкнуты в диалоге, после закрытия фокус возвращается на кнопку-инициатор («Отменить» или «Принять всё …»); на время операции (отмена — `conflictCanceling`, массовое принятие — `conflictSaving`) кнопки disabled, `Esc`/клик по фону и повторное подтверждение игнорируются, в футере видна строка `Ctrl+Enter — подтвердить · Esc — отмена`, хоткеи продублированы в `title` кнопок (см. 9-2);
  - список конфликтных файлов с типом и статусом (`не разрешён`/`разрешён`), отдельный список автоматически слитых неконфликтных файлов; выбор файла открывает выровненные панели;
  - панели Monaco (`WorktreeConflictPanes`, собственные модели и язык по пути файла): слева read-only «Текущая ветка (baseBranch)» (`ours`), опциональная панель «Общий предок (base)» (переключатель «Скрыть/Показать общий предок» в тулбаре панелей, по умолчанию показана; скрытие не пересоздаёт редакторы и не ломает принятие решений), по центру редактируемый «Результат» (`result`), справа read-only «Вливается (branch)» (`theirs`); тема, шрифт, размер, `lineHeight`, `guides` и bracket colorization берутся из `useEditorStore` и обновляются без пересоздания моделей, `minimap` выключен, `folding` отключён (его роль выполняет схлопывание diff);
  - **выровненный diff вместо трёх полных файлов** (`web/src/modules/workspace/conflictDiff.ts`): чистая модель строит чанки `base ↔ ours ↔ theirs ↔ result` по Myers-диффу строк (`base→ours`, `base→theirs`, `base→result`), объединяет пересекающиеся хунки в общие кластеры и сопоставляет конфликтные блоки с точными диапазонами в каждой колонке; неизменённые участки больше порога схлопываются до `context = 3` строк сверху/снизу, скрытые строки убираются через `setHiddenAreas`, вместо них рисуется кликабельный виджет `⋯ N неизменённых строк` (раскрытие по клику); разная длина строк в изменённых чанках выравнивается spacer-зонами Monaco (`changeViewZones`), поэтому чанки визуально совпадают по вертикали; при `truncated`/больших файлах показывается предупреждение в тулбаре панелей, Myers ограничен по `maxD` и деградирует к одному заменяющему чанку без зависаний;
  - **подсветка изменений**: на уровне строк (добавлено — зелёный, изменено — синий, удалено — красный, конфликтные строки результата — янтарный) и на уровне слов/фрагментов внутри изменённых строк (слово-уровневый diff для `base`/`ours`/`theirs`/`result`), маркеры в overview ruler и гуттере (цветные полосы); конфликтные блоки подсвечиваются по реальным диапазонам: в результате — по `blocks.startLine`/`endLine` (живой разбор маркеров), в боковых панелях и `base` — по диапазонам из выровненной diff-модели (поиск внутри соответствующего чанка, без `indexOf` по всему файлу, поэтому повторяющиеся фрагменты подсвечиваются в правильном месте); активный блок синхронно подсвечивается во всех панелях и прокручивается к нужному участку;
  - у каждого конфликтного блока content-widget с кнопками «Принять слева» (`ours`), «Принять справа» (`theirs`), «Принять base» (или «Отклонить»/удалить блок, если `base` пуст) и «Принять оба» (`ours + theirs`); замены выполняются через `executeEdits` с `pushUndoStop` (undo/redo-совместимо), фиксируются в карте решений `blockReplacementsRef` и при исчезновении всех блоков дают авто-отметку файла решённым; навигация «предыдущий/следующий конфликт» и счётчик «Конфликт N из M» в тулбаре резолвера синхронно прокручивают все панели;
  - синхронная вертикальная и горизонтальная прокрутка панелей по пропорции (с учётом скрытых участков и spacer-зон, с защитой от рекурсивных событий и при программном `revealLineInCenterIfOutsideViewport`); diff результата пересчитывается с дебаунсом (~350 мс) при вводе и сразу при принятии блока/замене/внешней синхронизации; при смене файла/конфликта модели, виджеты, зоны и декорации очищаются и освобождаются;
  - кнопки «Применить изменения без конфликтов слева/справа» (варианты `nonConflicting`, сохраняют текущие блоки), «Принять всё слева/справа» для файла, «Отметить решённым»/«Снять отметку»; для бинарных и `modify/delete`/`delete/modify` — заглушка с выбором стороны/удаления без текстового редактора;
  - правки центра автосохраняются черновиком на сервере (дебаунс + переключение файла + `Ctrl+S`) и переживают перезагрузку; ошибки (`CONFLICT_STALE` с кнопкой «Перезапустить слияние») показываются в экране без потери черновиков.

### Detached worker, журнал, mutex и восстановление

- `POST /sessions/:id/worktree/merge` и `POST /worktrees/merge` не выполняют git в
  процессе API: `WorktreeMergeJobsService.startJob` создаёт job и запускает detached
  процесс `merge-worker.ts` (`dist/worktrees/merge-worker.js`; в dev/ts-node — исходник
  через `ts-node/register/transpile-only`), `spawn(..., { detached: true, stdio: 'ignore' })`.
- Файлы состояния — `<DATA_DIR>/merge-jobs/<projectKey>/<jobId>.json`
  (`projectKey` = первые 16 символов sha1 от `path.resolve(projectPath)`), `lock.json` —
  mutex проекта. Запись журнала идёт через temp+rename (`writeJsonAtomic`), но на Windows
  при ошибке `rename` целевой файл предварительно удаляется (`fs.rm`) и `rename`
  повторяется — в этот момент читатель может увидеть отсутствие файла; `readJsonFile`
  трактует любую ошибку чтения/парсинга как `null`. Worker пишет стадию до/после
  необратимого шага (write-ahead). Поля job'а:
  `jobId`, `sessionId`, `projectPath`, `branch`, `baseBranch`, `commitMessage`,
  `worktreePath`, `expectedHead`, `newCommit`, `stashRef`, `stashMessage`,
  `committedChanges`, `fallback`, `baseSnapshot`, `workingTree` (итоговое дерево
  рабочей копии `W'` для восстановления после `update-ref`), `stage`
  (`prepared | squashed | committed | stash_restored | done | failed`), `createdAt`,
  `updatedAt`, `workerPid`, `steps[{ stage, at, detail?, durationMs?, stderr? }]`,
  `result`, `error`, `mode`, `conflictId`.
- Lock `lock.json`: `{ jobId, sessionId, projectPath, pid, createdAt, updatedAt }`;
  создаётся атомарно (`open('wx')`), pid обновляется на PID worker'а. Stale определяется
  по неживому PID, завершённому/пропавшему job'у или TTL (15 мин) и подчищается.
  Повторный запрос той же сессии во время активного job'а присоединяется к нему
  (`waitForJob`), другой сессии того же проекта получает `409 MERGE_IN_PROGRESS` с
  `jobId`/`sessionId`/`branch` в `details`. После завершения job'а lock освобождается.
- Восстановление (`recoverProjectJobs`/`recoverInterruptedJob`) запускается при старте API
  (`SessionsService.onModuleInit`), в `reconcileWorktrees` (`GET /sessions`), перед новым
  мержем и при чтении статуса (без ожидания живого worker'а):
  - живой worker (PID жив) — `GET /sessions`/старт/повторный мерж ждут его результат
    (или для `merge-status` показывают `pending`);
  - `newCommit` создан и `refs/heads/<baseBranch>` уже на нём → доделать
    `reset --hard <newCommit>`, вернуть stash, записать `result { merged: true, ... }` и
    `done` (ошибка возврата stash не отменяет мерж, но попадает в `error`/лог);
  - HEAD на `expectedHead`/коммит не применён → убрать следы fallback `merge --squash`
    (`reset --hard expectedHead`, `SQUASH_MSG`), вернуть stash, пометить job `failed` с
    кодом `INTERRUPTED`, `recoverable: true`, `result: null`; ветка/worktree остаются;
  - если `stashRef` не записан (падение сразу после stash push), stash ищется по
    сообщению `dev-brain: правки основной папки перед squash-мержем <branch>`.
  Терминальный job с `result.merged` (worker успел записать `done` до падения API) тоже
  применяется: `mergedAt` в БД и best-effort cleanup.
- Лог каждой попытки/восстановления — `.dev-brain/logs/worktree-merge.log` (JSON Lines):
  `{ time, jobId, sessionId, branch, baseBranch, stage, steps, durationMs, stderr, result,
  error }`. `.dev-brain/` исключается из `git status`/stash (добавляется в
  `.git/info/exclude`, если ещё не ignored), чтобы служебные файлы не становились
  правками пользователя.
- Атомарный git: `git merge-tree --write-tree --name-only -z <expectedHead> <branch>`
  (конфликт → `CONFLICT`, рабочая копия не тронута), `git commit-tree <tree> -p
  <expectedHead> -m <commitMessage>`, `git update-ref refs/heads/<baseBranch> <newCommit>
  <expectedHead>` (CAS: если ветку успели изменить — `GIT_ERROR` без затирания),
  `git reset --hard <newCommit>`, `git stash pop --index`. Если `merge-tree --write-tree`
  недоступен (git старее/unknown option) — fallback `git merge --squash` с
  `write-tree`/`commit-tree`, сбросом index/рабочей копии к `expectedHead` и очисткой
  `SQUASH_MSG`; fallback фиксируется в журнале (`fallback: 'merge-squash'`) и
  восстанавливается так же по журналу. Проверка пересечения путей пользователя и ветки
  (`BOARD_DIRTY_CONFLICT`) выполняется до любых изменений основной папки.

### Пакетный мерж активных веток

- `GET /api/worktrees/pending?projectId=<id>` (ownerId берётся из JWT) — одним запросом
  список активных (не вмерженных и не потерянных: `mergedAt`/`missingAt` пусты)
  worktree-сессий проекта (без `projectId` — всех сессий владельца): элементы
  `{ sessionId, title, branch, baseBranch, taskId, createdAt, hasChanges, hasConflicts,
  conflicts[], branchConflicts[], workingCopyConflicts[], existingConflictId, previewError? }`,
  отсортированные по `createdAt` (затем `sessionId`). `hasChanges`/`hasConflicts`/конфликты
  — предварительная dry-run оценка по `buildWorktreeMergePreview` (ошибка чтения git не
  ломает список: `hasChanges: null`, `hasConflicts: null`, `previewError`).
- `POST /api/worktrees/merge-all` (JWT, HTTP 200) — тело `{ projectId?, sessionIds?,
  all?, cwd?, failFast?, batchId?, resume? }`:
  - без `batchId` создаёт batch-job в
    `<DATA_DIR>/merge-batches/<projectKey>/<batchId>.json` (`projectKey` = первые 16
    символов sha1 от `path.resolve(projectPath)`, как у merge-jobs; `batchId =
    batch-<timestamp>-<8 hex>`). Проект определяется по `projectId`, иначе по первому
    найденному `sessionId`, иначе по `cwd` (каталог внутри worktree-сессии или путь
    проекта); не найден — `404 NOT_FOUND` (ошибка в формате merge `{ code, message,
    stage, recoverable }`);
  - состав batch: явные `sessionIds` (порядок сортируется по `createdAt` сессии по
    возрастанию, дубли убираются; неизвестный id попадает в `skipped` с `NOT_FOUND`),
    иначе (`all: true` или без `sessionIds`) — все активные worktree-сессии проекта;
  - формат batch-файла: `{ batchId, ownerId, projectId, projectPath, createdAt,
    updatedAt, status: 'running' | 'blocked' | 'completed' | 'failed', failFast,
    entries: [{ sessionId, title, branch, baseBranch, taskId, status: 'pending' |
    'merged' | 'skipped' | 'blocked', code?, message?, conflictId?, conflicts?,
    commitHash?, committedChanges?, alreadyMerged?, jobId?, updatedAt? }], blocked:
    { sessionId, conflictId, conflicts[], details? } | null }`; запись атомарная
    (`writeJsonAtomic`), batch переживает рестарт API;
  - сессии прогоняются строго последовательно через существующий `mergeWorktree`
    (merge-worker проекта, single-flight на проект): следующая сессия видит актуальный
    `HEAD` основной ветки после предыдущей; для каждой сессии сохраняется результат в
    batch-файл до перехода к следующей;
  - чистый мерж (включая идемпотентный `alreadyMerged`) — запись `merged` (с
    `commitHash`/`committedChanges`/`alreadyMerged`/`jobId`), переход к следующей;
  - `CONFLICT` — сессия помечается `blocked` (с `conflictId`, `conflicts`, `message`),
    `blocked` batch заполняется, batch переходит в `status: 'blocked'` и возвращается
    `{ batchId, projectId, status: 'blocked', merged, skipped, conflict, blocked, conflictId,
    remaining, sessions, changed }`; основная ветка не меняется; сессии после
    заблокировавшей остаются `pending`;
  - `ACTIVE_RUN` / `MERGE_IN_PROGRESS` / `BRANCH_NOT_FOUND` (потерянная ветка или
    отсутствие worktree) и прочие ошибки мержа (`NOT_FOUND`, `BOARD_DIRTY_CONFLICT`,
    `BRANCH_MISMATCH`, `GIT_ERROR`, ...) — сессия помечается `skipped` с `code` и
    `message`, batch продолжает следующие; при `failFast: true` batch останавливается
    (`status: 'failed'`, оставшиеся `pending`), продолжить можно тем же `batchId`;
  - итог: `{ batchId, projectId, status: 'completed' | 'blocked' | 'failed', merged:
    [{ sessionId, title, branch, commitHash, committedChanges, alreadyMerged, jobId? }],
    skipped: [{ sessionId, title, branch, code, message }], conflict: blocked-объект с
    `code: 'CONFLICT'` и `message` (или `null`), blocked: blocked-объект | null,
    conflictId: string | null, remaining: число сессий в `pending`/`blocked`, sessions:
    entries[], changed: [{ sessionId, worktree }] }`;
  - `POST .../merge-all` с `batchId` находит batch среди проектов владельца (или по
    `projectId`) и продолжает его; `resume: true` без `batchId` берёт последний
    незавершённый (`status !== 'completed'`) batch проекта (если его нет — `404
    NOT_FOUND`): уже `merged`/`skipped` записи не трогаются и мержи не дублируются
    (идемпотентность); `blocked`-сессия снова прогоняется через `mergeWorktree` (при
    активном конфликте вернёт тот же `conflictId` и batch останется `blocked`);
    завершённый batch возвращает итог без побочных эффектов; неизвестный `batchId` —
    `404 NOT_FOUND`;
  - после `POST /api/sessions/:id/worktree/conflict/complete` для заблокировавшей batch
    сессии batch автоматически продолжается: запись получает `merged`, `blocked`
    очищается, прогоняются оставшиеся сессии (ответ `complete` получает поле `batch?` с
    новым итогом/следующим конфликтом); при отменённом конфликте (`DELETE .../conflict`)
    batch остаётся `blocked` до явного продолжения с `batchId`;
  - батч-операции и `conflict/complete` сериализуются по пути проекта (`batchQueues` —
    один прогон batch на проект), поэтому параллельные запросы не создают дублей мержей;
  - в конце прогона (включая `blocked`/`failed`) выполняется сверка
    `reconcileWorktrees` по сессиям проекта (актуализация `mergedAt`/`missingAt`),
    рассылаются `session:updated` по каждой изменённой сессии и `tasks:changed` в
    проекте (через `setWorktreeMergeNotifier`, регистрируемый gateway) — без
    обязательного ручного `GET /sessions`;
  - восстановление после рестарта API (`recoverWorktreeMergeBatches` в
    `onModuleInit` после восстановления merge-job'ов): незавершённые batch'и
    (`status: 'running'`) продолжаются с места паузы с учётом уже записанных записей
    (вмерженные/пропущенные не дублируются); `blocked` batch продолжается, если
    заблокировавшая сессия уже вмержена (`mergedAt`) или её конфликт отменён/исчез, а
    ветка активна; ошибки восстановления одного batch не ломают остальные;
- CLI `dev-brain worktree merge-all` (короткая форма `dev-brain merge-all`): опции
  `--all`, `--session <id>` (можно несколько), `--project <id>`, `--batch <batchId>`,
  `--cwd <dir>`, `--json`; всегда отправляет вычисленный `cwd`
  (`path.resolve(--cwd ?? process.cwd())`) в `POST /api/worktrees/merge-all` с токеном
  `DEV_BRAIN_TOKEN`; при `--json` печатает в stdout исходный JSON ответа
  (`batchId`, `merged`/`skipped`, `conflict`/`conflictId`, `remaining`); без `--json` —
  человекочитаемую сводку «Вмержено N из M, осталось K» (при конфликте — «…, конфликт в
  сессии …»), строки `batch <batchId>`, `conflict <sessionId> <conflictId>`, список
  оставшихся сессий и подсказку `dev-brain worktree merge-all --batch <batchId>`;
  коды выхода: `0` — `status: completed`, `1` — `status: blocked`/`failed` или ошибка
  API/сети, `2` — неизвестная команда/usage.

### Штатный мерж для harness-агента (CLI)

- Команда `dev-brain worktree merge-all` (пакетный мерж) и её контракт описаны в разделе
  «Пакетный мерж активных веток» выше.
- `OpencodeService.prepareEnvironment` → `ensureCliShim` создаёт в
  `<DATA_DIR>/opencode/bin` обёртки `dev-brain` (sh-скрипт
  `exec "<node>" "<path>/worktrees/dev-brain-cli.js" "$@"`) и `dev-brain.cmd`
  (`@"<node>" "<path>/worktrees/dev-brain-cli.js" %*`) и добавляет каталог в `PATH`
  процесса OpenCode. В окружение прогона передаются `DEV_BRAIN_TOKEN` (краткоживущий JWT
  владельца, 12 ч, `cliToken` из gateway), `DEV_BRAIN_API_URL` (`cliApiUrl`: env
  `DEV_BRAIN_API_URL` или `http://127.0.0.1:<API_PORT>`) и `DEV_BRAIN_SESSION_ID` (id
  app-сессии); `HarnessRunnerService` кладёт их в env detached-воркера, воркер передаёт в
  `OpencodeService.run`, который выставляет переменные в окружении OpenCode.
- Команда `dev-brain worktree merge [опции]` (и короткая форма `dev-brain merge`);
  опции: `--session <id>`/`-s <id>`, `--branch <name>`/`-b <name>`, `--cwd <dir>`,
  значения также принимаются в форме `--opt=value`. Без команды/с неизвестной командой
  CLI печатает usage в stderr и выходит с кодом 2. Если `DEV_BRAIN_TOKEN` пуст — ошибка в
  stderr и код 1. `DEV_BRAIN_API_URL` по умолчанию `http://127.0.0.1:3001`, хвостовые `/`
  обрезаются, к адресу добавляется `/api/worktrees/merge`.
- CLI всегда отправляет в `POST /api/worktrees/merge` вычисленный `cwd`
  (`path.resolve(--cwd ?? process.cwd())`) и, если переданы, `sessionId`/`branch`
  (`Authorization: Bearer <DEV_BRAIN_TOKEN>`). Сервер
  (`WorktreesController.merge` → `SessionsService.mergeWorktreeByLocation`) выбирает сессию
  по приоритету:
  - `sessionId` — сессия владельца; нет worktree у сессии — `400 NOT_FOUND`; неизвестная/
    чужая сессия — `404 NOT_FOUND`;
  - `branch` — точное совпадение `worktree.branch` среди сессий владельца, при нескольких
    совпадениях предпочитается невмерженная (`!mergedAt`); нет совпадений —
    `400 NOT_FOUND` (к `cwd` при заданном `branch` сервер не откатывается);
  - `cwd` — только среди сессий владельца с активным worktree (`path` задан, `mergedAt`
    пуст; у потерянных веток `path: null`/`missingAt`, они не подходят): точное совпадение
    `cwd === worktree.path` или вхождение каталога внутрь `worktree.path`, при нескольких
    совпадениях — самый длинный путь; нет совпадений — `400 NOT_FOUND`;
  - ни `branch`, ни `cwd` (и нет `sessionId`) — `400 NOT_FOUND` с текстом «Укажите сессию,
    ветку worktree или рабочий каталог worktree».
  Найденная сессия мержится тем же `SessionsService.mergeWorktree`; ответ `{ session, merge }`
  (с `merge.jobId`), `WorktreesController.merge` рассылает `session:updated` через
  `notifySessionWorktree`.
- Вывод CLI: в stdout печатается не JSON, а человекочитаемое сообщение на русском. При
  успехе: «Ветка <branch> вмержена в основную squash-коммитом, HEAD <12 симв.>[.
  Незакоммиченные изменения worktree закоммичены.]» (вторая фраза — при
  `merge.committedChanges`), при `alreadyMerged` — «Ветка <branch> уже вмержена в
  основную…»; затем строка «Worktree и ветка удалены; статус сессии обновлён.». Ветка
  берётся из `merge.branch` → `session.worktree.branch` → `--branch`; `merge.jobId` CLI не
  выводит и не сохраняет; при не-JSON/пустом теле сообщение собирается по доступным полям
  без падения.
- Ошибки API печатаются в stderr строкой
  `Ошибка мержа (<HTTP status>): <message> [<code>, job <jobId>, conflict <conflictId>]`
  (в квадратных скобках только присутствующие поля; `conflictId` берётся из
  `details.conflictId`; массив `message` из валидации склеивается через `; `) и выход с
  кодом 1. Сетевая ошибка — `Ошибка: не удалось обратиться к API Dev Brain (<url>):
  <message>` и код 1. Конфликт (`CONFLICT`) на выходе даёт `conflict <conflictId>` в stderr и
  код 1.
- Fast-команда `merge` в `AGENTS.md` (и в шаблоне `AGENTS.md` системных файлов проекта —
  `server/src/projects/project-system-files.templates.ts`) предписывает агенту вызывать
  `dev-brain worktree merge` для одной сессии (из каталога worktree сессия определяется сама,
  из основного проекта нужно указать `--branch <ветка>` или `--session <id>`) или
  `dev-brain worktree merge-all --json` для всех активных worktree-сессий проекта, а не выполнять ручной
  `git merge` / `git worktree remove` / `git branch -d`. Авто-коммит незакоммиченных
  изменений worktree, squash-мерж (один коммит на сессию), удаление worktree/ветки,
  синхронизация статусов и пакетный batch с автопродолжением после `conflict/complete`
  делаются сервером. При конфликте (`blocked`, exit code 1) агент разрешает конфликт по
  skill `.opencode/skills/merge/SKILL.md`: читает `base`/`ours`/`theirs`/`result`, сохраняет
  решения через bulk `PUT .../worktree/conflict/files`, вызывает `POST .../conflict/complete`
  (batch продолжается автоматически) или `dev-brain worktree merge-all --batch <batchId>`,
  затем проверяет статусы сессий/задач и при необходимости актуализирует задачу/спеку. При
  ошибке CLI агент сообщает её пользователю и не обходит штатный мерж ручным git.

### Сверка статуса с git

- `GET /api/sessions` после чтения сессий вызывает `SessionsService.reconcileWorktrees`:
  сначала для активных сессий поднимаются незавершённые merge-job'ы
  (`WorktreeMergeJobsService.recoverProjectJobs`, живого worker'а ждёт, мёртвого —
  восстанавливает по журналу) и применяется их `mergedAt`/cleanup/`session:updated`;
  затем для каждой оставшейся активной записи (`mergedAt` и `missingAt` пусты)
  `WorktreesService.inspect` проверяет наличие ветки, каталога worktree и коммиты ветки:
  для `baseSnapshot` ветка на снимке без коммитов агента (`tip === S`) — «нет работы», а не
  «вмержено»; вмержённой считается, когда коммиты ветки уже содержатся в `baseBranch`
  (`git rev-list --count`); для старых записей без снимка — прежняя логика по `baseCommit`.
- Вмержённой запись считается, только если ветка ушла с базы (`baseSnapshot`/`baseCommit`)
  и её коммиты уже содержатся в `baseBranch` (только что созданный worktree без коммитов
  остаётся активным). При обнаружении мержа запись переводится в `path: null`,
  `mergedAt: now`, выполняется best-effort очистка (включая ссылку снимка), клиенту
  рассылается `session:updated`.
- Если ветка отсутствует, а `mergedAt` пуст — запись получает `missingAt: now`,
  `path: null` (статус «ветка потеряна»), ссылка снимка снимается, рассылается
  `session:updated`.
- Ошибки git при сверке не ломают `GET /sessions`: запись просто остаётся как была.

## Карта кода

### Сервер

| Файл | Роль |
| --- | --- |
| `server/src/worktrees/worktrees.service.ts` | Создание worktree/ветки (`createForSession`: снимок рабочей копии `S` + `baseSnapshot` + ссылка `refs/dev-brain/snapshots/<sessionId>`, slug-имя ветки, `syncTaskFiles` только для старых записей без снимка), сверка с git (`inspect` с учётом `baseSnapshot`), прямой squash-мерж (`merge` через `executeMergeJob` без журнала), очистка (`cleanup`, снимает ссылку снимка) |
| `server/src/worktrees/worktree-snapshot.ts` | Снимки рабочей копии через временный индекс (`createWorkingTreeSnapshot`, `hasWorkingTreeChanges`, `commitTreeObject`, `materializeTreeWithIndex`, `diffNameStatus`, `removeSnapshotRef`, `ensureDevBrainExcluded`, префикс подпапки) |
| `server/src/worktrees/worktree-preview.ts` | Dry-run `buildWorktreeMergePreview` (конфликты ветки с `H` и с `W`, `squashFiles`, `recentCommits`, `existingConflictId`) и `getWorktreeMergePreviewFileDetails` (трёхпанельные данные без сохранения состояния) |
| `server/src/worktrees/worktree-diff.ts` | Diff ветки worktree: `resolveWorktreeDiffRange` (`baseSnapshot` → рабочая копия worktree / `mergedCommit^..mergedCommit`), `getWorktreeDiffSummary`, `getWorktreeFileDiff`, `getWorktreeFileDiffContents` |
| `server/src/worktrees/worktree-merge.engine.ts` | Атомарный merge-движок: `executeMergeJob` (`merge-tree`/`commit-tree`/`update-ref`/`reset`/`stash pop`, fallback `merge --squash`, авто-коммит worktree, проверка пересечений, запись стадий в журнал, создание конфликтного состояния через `ConflictStore`), `executeConflictCompletion` (завершение конфликта через временный `GIT_INDEX_FILE`, stale-проверка `CONFLICT_STALE`, CAS `update-ref`/reset/stash), `recoverInterruptedJob`, `restoreStashIfPresent`, `appendWorktreeMergeLog`, атомарное чтение/запись JSON, git-хелперы |
| `server/src/worktrees/worktree-conflict.ts` | `ConflictStore` (`<DATA_DIR>/merge-conflicts/<projectKey>/<conflictId>.json`), сборка состояния конфликта (`createWorktreeConflictState`: base/ours/theirs/result, diff3-блоки, типы `content`/`add/add`/`modify/delete`/`delete/modify`/`binary`, `autoMerged`-файлы, лимиты/`truncated`; явные `mergeBase`/`oursRef`/`theirsRef`, `kind: 'branch' | 'working-copy'`, `targetCommit`/`workingCopySnapshot`, `skipSave` для предпросмотра), `parseConflictBlocks`, `toConflictSummary`/`toFileDetails`, `saveConflictFile` (черновики/выбор стороны/решён) |
| `server/src/worktrees/worktree-merge-jobs.service.ts` | `WorktreeMergeJobsService`: пути `<DATA_DIR>/merge-jobs` и `<DATA_DIR>/merge-batches/<projectKey>`, job-файлы, lock/mutex проекта, запуск detached worker'а (`spawn(..., { detached: true, stdio: 'ignore' })`), `waitForJob`, `recoverProjectJobs`, `getActiveJob`, `getLatestJobForSession`, `mergeStatus`; batch-файлы (`readBatch`/`writeBatch`/`listBatches`, санитизация `batchId`); обёртки `ConflictStore` (`readConflict`/`saveConflict`/`listConflicts`/`findConflictBySession`/`findConflictByProject`/`removeConflict`), поля job'а `mode`/`conflictId`/`projectId` |
| `server/src/worktrees/merge-worker.ts` | Detached worker мержа: читает job, обновляет PID/lock, вызывает `executeMergeJob` или `executeConflictCompletion` (режим `complete`), передаёт `ConflictStore`, пишет журнал/лог, освобождает lock; тестовые хуки задержки/падения на стадии (`DEV_BRAIN_MERGE_TEST_*`) |
| `server/src/worktrees/worktree-merge.exception.ts` | `WorktreeMergeException` (Nest-исключение с телом `{ code, message, details?, stage?, recoverable, jobId? }`), `mergeErrorException`, `buildMergeErrorBody`, маппинг кодов в HTTP-статусы (`MERGE_IN_PROGRESS` 409, `NOT_FOUND` 404) |
| `server/src/worktrees/worktree.types.ts` | `SessionWorktree` (`baseCommit`, `baseSnapshot`, `mergedCommit`, `missingAt`, `taskTitle`/`taskType`/`taskScope`/`sessionTitle`), `WorktreeCreateInput`, `WorktreeMergeInput`, `WorktreeMergeResult` (`alreadyMerged`, `jobId`), `WorktreeInspection`, `WorktreeMergeJob` (`baseSnapshot`, `workingTree`, `mode`, `conflictId`)/`WorktreeMergeJobStage`/`WorktreeMergeJobStep`, `MergeProjectLock`, `WorktreeMergeErrorCode`/`WorktreeMergeErrorBody`, `WorktreeMergeStatus`, `WorktreeMergePreview`/`WorktreePreviewCommit`/`WorktreePreviewFileEntry`, `WorktreeDiffSummary`/`WorktreeDiffContents`, batch-типы `WorktreeMergeBatch`/`WorktreeMergeBatchEntry`/`WorktreeMergeBatchBlocked`/`WorktreeMergeAllInput`/`WorktreeMergeAllResult`/`WorktreePendingMergeItem`/`WorktreeMergeSessionChange` |
| `server/src/worktrees/worktree-names.ts` | Транслитерация кириллицы, slug для ветки/scope (`slugifyWorktreePart`), безопасная часть ветки (`safeBranchPart`) |
| `server/src/worktrees/worktree-commit-message.ts` | Дефолтный шаблон сообщения мержа, подстановки `{{type}}`/`{{scope}}`/`{{taskTitle}}`/`{{taskId}}`/`{{sessionTitle}}`/`{{branch}}` с трансформациями `|lowerFirst`/`|lower`/`|upper`, очистка пустых скобок |
| `server/src/worktrees/dev-brain-cli.ts` | CLI `dev-brain worktree merge` / `merge` и `merge-all` для harness-агента: разбор аргументов (`--session`/`-s` с повтором для `merge-all`, `--branch`/`-b`, `--cwd`, `--all`, `--project`, `--batch`, `--json`, `--opt=value`), проверка `DEV_BRAIN_TOKEN`, `POST /api/worktrees/merge` (человекочитаемый stdout без `merge.jobId`, stderr с `code`/`jobId`/`conflictId`) и `POST /api/worktrees/merge-all` (JSON при `--json`; сводка «Вмержено N из M, осталось K», `batch`/`conflict` и оставшиеся сессии при конфликте), коды выхода 0/1/2 |
| `server/src/worktrees/worktrees.controller.ts`, `dto/merge-worktree.dto.ts`, `dto/merge-all-worktrees.dto.ts` | `GET /api/worktrees/pending?projectId=` → `SessionsService.pendingWorktreeMerges`; `POST /api/worktrees/merge` (`MergeWorktreeDto`: `sessionId?`/`branch?`/`cwd?`) → `SessionsService.mergeWorktreeByLocation` + broadcast `session:updated`; `POST /api/worktrees/merge-all` (`MergeAllWorktreesDto`: `projectId?`/`sessionIds?`/`all?`/`cwd?`/`failFast?`/`batchId?`/`resume?`) → `SessionsService.mergeAllWorktrees` (уведомления `session:updated`/`tasks:changed` рассылает зарегистрированный gateway-нотификатор) |
| `server/src/worktrees/worktrees.module.ts` | Модуль `WorktreesModule` (импортирует `HarnessModule`, провайдит/экспортирует `WorktreesService`, `WorktreeMergeJobsService`) |
| `server/src/entities/session.entity.ts` | Колонка `sessions.worktree` (jsonb `SessionWorktree \| null`) |
| `server/src/sessions/sessions.gateway.ts` | В конструкторе регистрирует `SessionsService.setWorktreeMergeNotifier` (рассылка `session:updated` по изменённым сессиям и `tasks:changed` после batch-мержа); в `onSend`: ожидание идущей операции с worktree (`waitForWorktreeCreation`), уважение пред-созданного worktree и отказа `worktreeDisabled` (`shouldAutoCreateWorktreeOnSend`), `findReferencedTasks` + гейт статуса задачи (`ready` выполняется, `in-progress` от другой сессии сразу получает ответ `buildTaskInProgressMessage` через `replyWithoutRun` без запуска, `draft` и `done` добавляют в чат сообщение `buildTaskPreparationMessage`, помечают сессию `preparation: true` и получают промпт `buildPreparationPrompt` на каждый прогон независимо от флага worktree), `isTaskReadyForWorktree` (только `worktree: true` + `status === 'ready'`), создание worktree по `origin.tasks`/сохранённому `session.origin.tasks` (в том числе для `draft`/`done` с `worktree: true` в подготовительной сессии), выбор `runProjectPath`, `notifySessionWorktree` (включая `worktreeDisabled`), `notifyTasksChanged` (`tasks:changed` после `createRun` и в `finally`), выпуск `cliToken`/`cliApiUrl` для harness; fallback path в `recoverOrFailRun` |
| `server/src/sessions/sessions.service.ts` | `setSessionWorktree`, `enableWorktree`/`performEnableWorktree` (ручное `taskId: null` и пред-создание по задаче `{ taskId }` с проверкой `isTaskEligibleForTaskWorktree`, снимок метаданных задачи, проверки активного прогона/использованной ветки, сброс `worktreeDisabled`), `cancelWorktree`/`performCancelWorktree` (отмена пред-созданной ветки до первого запуска, удаление worktree/ветки, `disableAuto` → `worktreeDisabled`), очередь операций сессии `enqueueWorktreeOp`/`pendingWorktreeCreations` и `waitForWorktreeCreation`, `remove`/`performRemove` (сериализованное удаление чата: проверка активного merge/конфликта `409`, остановка и ожидание активного прогона, best-effort очистка worktree/ветки, конфликтов, OpenCode-сессий и артефактов `_runs`/`_history`), `mergeWorktree` (проверки `ACTIVE_RUN`/`NOT_FOUND`/активного конфликта, идемпотентность, сообщение по шаблону настроек, single-flight/`MERGE_IN_PROGRESS`, запуск/ожидание detached job, `finalizeMergeJob` с очисткой конфликта), `mergeStatus` (с `hasConflict`/`conflictId`/`conflict`), `getWorktreeConflict`/`getWorktreeConflictFile`/`saveWorktreeConflictFile`/`saveWorktreeConflictFiles` (bulk-сохранение списка файлов одной очередью с предвалидацией)/`completeWorktreeConflict` (после мержа автопродолжает заблокировавший batch, возвращает `batch?`)/`cancelWorktreeConflict` (жизненный цикл разрешения, очередь сохранений черновиков), `mergeWorktreeByLocation`, `pendingWorktreeMerges` (список активных с preview), `mergeAllWorktrees`/`processBatch`/`continueBatchAfterConflict`/`recoverWorktreeMergeBatches`/`reconcileAfterBatch`/`buildBatchResult` (batch-мерж, идемпотентное продолжение по `batchId`, восстановление, сверка и уведомления через `setWorktreeMergeNotifier`), `reconcileWorktrees`, `onModuleInit`/`recoverProjectMerges`/`applyRecoveredMergeJobs` (восстановление прерванных job'ов, `mergedAt`, cleanup, очистка конфликтов и batch'ей) |
| `server/src/sessions/task-worktree.ts` | `isTaskEligibleForTaskWorktree` (`worktree: true` и статус `draft`/`ready`/`done`), `shouldAutoCreateWorktreeOnSend` (нет worktree и не включён `worktreeDisabled`) |
| `server/src/sessions/session-title.ts` | Очистка заголовков сессий от токенов `/.spec/...` и `/.task-manager/...`, заголовок-заглушка, `taskTitle` ручного worktree |
| `server/src/sessions/sessions.controller.ts` | `POST /api/sessions/:id/worktree` (ручное включение или `{ taskId }`), `DELETE /api/sessions/:id/worktree` (`{ disableAuto? }` — отмена пред-созданной ветки/отказ), `POST /api/sessions/:id/worktree/merge` + broadcast `session:updated`, `GET /api/sessions/:id/worktree/merge-status`, `GET /api/sessions/:id/worktree/merge-preview`, `GET /api/sessions/:id/worktree/merge-preview/file?path=`, `GET /api/sessions/:id/worktree/diff`, `GET /api/sessions/:id/worktree/diff/file?path=`, `GET /api/sessions/:id/worktree/diff/file/contents?path=`, `GET/DELETE /api/sessions/:id/worktree/conflict`, `GET/PUT /api/sessions/:id/worktree/conflict/file`, `PUT /api/sessions/:id/worktree/conflict/files` (bulk: `{ files: [...] }` или массив), `POST /api/sessions/:id/worktree/conflict/complete` + broadcast `session:updated` (продолжение batch рассылает нотификатор сервиса); в `GET /sessions` — сверка worktree/восстановление job'ов и рассылка обновлений |
| `server/src/sessions/dto/enable-worktree.dto.ts`, `dto/cancel-worktree.dto.ts`, `dto/save-conflict-file.dto.ts` | DTO тел `POST /sessions/:id/worktree` (`taskId?: string`), `DELETE /sessions/:id/worktree` (`disableAuto?: boolean`) и `PUT /sessions/:id/worktree/conflict/file` (`path`, `content?`, `deleted?`, `resolved?`, `choice?`/`side?`/`take?`) |
| `server/src/sessions/sessions.module.ts` | Импорт `TasksModule` и `WorktreesModule`, регистрация `WorktreesController` |
| `server/src/opencode/opencode.service.ts` | `prepareEnvironment`: генерация PATH-обёрток `dev-brain`/`dev-brain.cmd` в `<DATA_DIR>/opencode/bin`; `run`: проброс `DEV_BRAIN_API_URL`/`DEV_BRAIN_TOKEN`/`DEV_BRAIN_SESSION_ID`; `deleteSession` (`opencode session delete <id> --standalone`) для удаления чата |
| `server/src/opencode/opencode.types.ts` | `OpencodeRunOptions.appSessionId`/`cliApiUrl`/`cliToken` |
| `server/src/opencode/harness-runner.service.ts`, `harness-worker.ts` | Передают CLI-токен и URL API в окружение detached-воркера и в `opencode.run`; `deleteSessionArtifacts` best-effort удаляет `_runs/<sessionId>` и `_history/<sessionId>` при удалении чата |
| `server/src/tasks/task-frontmatter.ts` | Разбор/сериализация `worktree`, `type`, `scope`; `normalizeTaskType`/`normalizeTaskScope`, `setTaskWorktreeInContent`, `setTaskMetaFieldInContent`, `TaskUpdateInput` |
| `server/src/tasks/local-task.provider.ts` | `update` задачи: смена статуса и/или точечная правка `worktree`/`type`/`scope` в frontmatter |
| `server/src/tasks/task.types.ts` | `ProjectTask.worktree`/`type`/`scope`/`hasBody`/`worktreeDone`, `TaskWorktreeDone`, `TaskProvider.update` |
| `server/src/tasks/dto/create-task.dto.ts`, `dto/update-task.dto.ts` | Валидация `worktree?: boolean`, `type?: string`, `scope?: string` (и опционального `status` в update) |
| `server/src/tasks/tasks.controller.ts`, `tasks.service.ts` | Проброс `PATCH /projects/:id/tasks/:taskId` в `TasksService.update` (включая `type`/`scope`); вычисление `worktreeDone` по файлам задач в worktree активных сессий (с кэшем по `mtimeMs`/`size`) |
| `server/src/languages/registry/project-settings.service.ts` | Дефолт `git.worktreeCommitMessageTemplate` в эффективных настройках `.dev-brain/settings.json` |
| `packages/language-core/src/index.cjs` | Схема настроек: `git.worktreeCommitMessageTemplate` (строка 1–500 символов) |

### Клиент

| Файл | Роль |
| --- | --- |
| `web/src/shared/types.ts` | `ProjectTask.worktree`/`type`/`scope`/`hasBody`, `SessionWorktree` (`baseCommit`, `baseSnapshot`, `mergedCommit`, `missingAt`, `taskTitle`/`taskType`/`taskScope`/`sessionTitle`), `SessionWorktreeMergeResult` (`alreadyMerged`), `WorktreeMergePreview`/`WorktreePreviewCommit`/`WorktreePreviewFileEntry`, `WorktreeDiffSummary`/`WorktreeDiffContents`, `Session.worktree` |
| `web/src/shared/api/client.ts` | `ApiError` сохраняет структурированные поля ошибок мержа `code`, `details`, `jobId`, `stage`, `recoverable` |
| `web/src/modules/tasks/taskMeta.ts` | Клиентский разбор `worktree`/`type`/`scope` из frontmatter, `applyTaskContentToMeta` |
| `web/src/modules/tasks/store.ts` | `setTaskWorktree`/`updateTaskMeta`: сохранение буфера, `PATCH`, перечитывание модели из диска, обновление стора |
| `web/src/modules/tasks/components/TaskCardHeader.tsx` | Чекбокс «Отдельная ветка» (`data-task-worktree`), выбор `type` и поле `scope` (`data-task-type`/`data-task-scope`) |
| `web/src/modules/tasks/components/SpecTaskTree.tsx` | Бейдж приоритета и иконка `GitBranch` у задачи с `worktree: true` (в компактном варианте — без чекбокса) |
| `web/src/modules/sessions/sessionPresentation.ts` | `SessionDotKind` с `worktree`, `getSessionWorktreeOrigin`, `describeSession`: `worktree`/`worktreeOrigin`/`worktreeActive`/`worktreeMerged`/`worktreeMissing`, точка `worktree` (фиолетовая/розовая) |
| `web/src/modules/sessions/components/AiSessionsPanel.tsx` | Строка ветки/статуса в списке (`data-session-worktree`: `active`/`missing`/`merged`, `data-session-worktree-origin`: `task`/`manual`); `Delete` и множественный выбор открывают `SessionDeleteConfirmDialog` (`requestDeleteSessions`/`pendingDelete`/`deleteBusy`), корзины на строке нет |
| `web/src/modules/sessions/components/SessionDeleteConfirmDialog.tsx` | Модальное подтверждение удаления чата(ов) (заголовок «Удалить», список заголовков); при активном worktree — предупреждение об удалении worktree/ветки/сессии harness и потере незамёрженных изменений, список веток; `Ctrl/Cmd+Enter` — подтвердить, `Esc`/клик по фону — отмена, фокус и `Tab`-ловушка, блокировка кнопок на время удаления |
| `web/src/modules/sessions/components/SessionPreview.tsx` | Секция «Отдельная ветка (worktree)» в preview (включая «ветка потеряна» и источник включения) |
| `web/src/modules/sessions/composerTaskState.ts` | Чистые хелперы черновика: `extractComposerTaskIds`/`resolveDraftTasks`/`getDraftWorktreeTasks`, `buildComposerTaskWarnings` (предупреждения до отправки), `planAutoDraftWorktree` (план пред-создания/отмены/сброса отказа), `resolveWorktreeToggle` (состояние/действие/`title` тумблера «Ветка» до и после отправки) |
| `web/src/modules/sessions/components/SessionComposer.tsx` | Тумблер отдельной ветки «Ветка» (`data-session-worktree-toggle`: `off`/`active`/`merged`/`missing`, `data-session-worktree-action`: `enable`/`disable`, `data-session-worktree-busy`), `kbd`-бейдж `Alt+W` при удержании `Alt` и хоткей в `title`, клик — включение или отключение пред-созданной ветки до отправки; ошибка операции `data-session-worktree-error` |
| `web/src/modules/sessions/store.ts` | Обработка `session:updated.worktree`/`worktreeDisabled`, раздельные ошибки соединения/действий (`connectionState`/`connectionError`/`actionError`), состояния `worktreeBusy[sessionId]`/`worktreeErrors[sessionId]`/`mergingWorktreeBySession[sessionId]`, действия `enableWorktree(sessionId, { taskId? })`/`cancelWorktree(sessionId, { disableAuto? })`/`mergeWorktree` (single-flight по сессии, опрос `merge-status` после сетевых ошибок/`MERGE_IN_PROGRESS`, восстановление конфликта/успеха/ошибки), `clearActionError`/`clearActionErrorFor`; конфликтное состояние `worktreeConflict`/`conflictFile`/`conflictLoading`/`conflictSaving`/`conflictCompleting`/`conflictCanceling`/`conflictError` и действия `loadWorktreeConflict`/`loadWorktreeConflictFile`/`saveWorktreeConflictFile`/`completeWorktreeConflict`/`cancelWorktreeConflict`/`restartWorktreeConflictMerge`/`acceptAllConflictFiles`/`clearWorktreeConflict`; `mergeWorktree` при `CONFLICT` открывает конфликт через `loadWorktreeConflict` |
| `web/src/modules/sessions/conflictMarkers.ts` | Клиентский разбор маркеров конфликта (`parseConflictBlocks`) и подпись блока (`blockSignature`) для подсветки/подмиксовывания блоков |
| `web/src/modules/workspace/conflictDiff.ts` | Чистая модель трёхстороннего diff конфликта: Myers-дифф строк `base→ours/theirs/result`, выравнивание чанков, слово-уровневый diff, точные диапазоны блоков по слайсам сторон (`prepareConflictDiff`, `buildConflictDiffModel`, `getBlockRangeForSide`, `combineConflictSides`) |
| `web/src/modules/workspace/components/WorktreeConflictPanes.tsx` | Трёхсторонний diff-редактор на панелях Monaco (`ours`/опциональный `base`/`result`/`theirs`) с собственными моделями, выровненными чанками, схлопыванием неизменённых участков (`setHiddenAreas` + виджеты «N неизменённых строк»), spacer-зонами (`changeViewZones`), строковой/слово-уровневой подсветкой, маркерами overview ruler/гуттера, виджетами «Принять слева/справа/base/оба» (undo), синхронной прокруткой/подсветкой активного блока по диапазонам, `Ctrl+S` и настройками из `useEditorStore` |
| `web/src/modules/workspace/components/WorktreeConflictResolver.tsx` | Экран разрешения конфликтов: шапка с ветками/счётчиками/кнопками «Завершить слияние»/«Отменить»/«Принять всё слева/справа (для всех)» (открывают `WorktreeConflictConfirmDialog`, локальная блокировка повторного запуска), список конфликтных и автоматически слитых файлов, тулбар файла («Применить изменения без конфликтов», «Принять всё слева/справа», навигация по блокам, «Отметить решённым»), автосохранение черновиков с дебаунсом и `Ctrl+S`, заглушки для бинарных/удалённых файлов, показ ошибок и перезапуск при `CONFLICT_STALE` |
| `web/src/modules/workspace/components/WorktreeConflictConfirmDialog.tsx` | Общее модальное подтверждение экрана разрешения конфликтов по регламенту 9-1.4: варианты `cancel-resolution` (отмена разрешения) и `accept-all` (принять сторону для всех файлов, с указанием стороны/числа файлов и предупреждением о замене ручных правок); ARIA, `Esc`/фон — отмена, `Ctrl/Cmd+Enter` — подтвердить, фокус/`Tab`-ловушка/возврат, disabled-кнопки и видимые подсказки на время операции |
| `web/src/modules/workspace/pages/WorkspacePage.tsx` | Единый компактный бейдж worktree в тулбаре (иконка `GitBranch`, `data-session-worktree-state`: `active`/`conflict`/`merged`/`missing`, `data-session-worktree-origin`: `task`/`manual`, `data-session-worktree-conflict`, все детали и действие мержа — в `title`; клик по активному открывает `WorktreeMergeModal`, при конфликте — «Разрешить конфликт»), автопред-создание/отмена worktree по `composerTaskPaths` (эффект `planAutoDraftWorktree`, `precreateAttemptsRef`), подхват активного конфликта при смене сессии/перезагрузке (`loadWorktreeConflict`), рендер `WorktreeConflictResolver` вместо чата/дока при активном конфликте (`data-session-conflict-active`), предупреждения по задачам черновика (`data-composer-task-warning`, `data-composer-task-status`, абсолютно над доком), передача worktree-пропсов и колбэков в `SessionComposer` |
| `web/src/modules/workspace/components/WorktreeMergeModal.tsx` | Модалка вмерживания вместо `window.confirm`: предпросмотр (`worktree/merge-preview`), без конфликта — последние коммиты ветки и будущий squash-коммит с просмотром diff через `GitDiffViewer` (text/Monaco) и `worktree/diff/file*`; с конфликтом — список конфликтных файлов и просмотр через `worktree/merge-preview/file` (text/Monaco по base/ours/theirs/result/блокам), кнопка запуска разрешения конфликта; прогресс/ошибки мержа в модалке |

## Контракты

### Данные

```ts
// sessions.worktree (jsonb) и Session.worktree
interface SessionWorktree {
  branch: string;
  path: string | null;        // рабочий каталог проекта в worktree; null после merge/потери
  baseBranch: string | null;  // ветка, от которой создан worktree
  baseCommit?: string | null; // HEAD основной ветки на момент создания
  baseSnapshot?: string | null; // коммит-снимок рабочей копии S на старте (null — clean-старт)
  mergedCommit?: string | null; // хеш squash-коммита после мержа (для diff)
  taskId: string | null;      // задача, чей флаг worktree включил режим; null — включён вручную
  taskTitle?: string | null;  // снимок названия задачи (или ручного worktree) на момент создания
  taskType?: TaskType | null; // feat|fix|docs|chore|refactor|perf|test|style|build|ci|revert
  taskScope?: string | null;  // scope Conventional Commits (slug проекта для ручного worktree)
  sessionTitle?: string | null; // очищенный заголовок сессии (без токенов-чипов)
  createdAt: string;          // ISO
  mergedAt: string | null;    // ISO после вмерживания
  missingAt?: string | null;  // ISO, когда сверка не нашла ветку/worktree без мержа
}

// sessions.worktree_disabled (boolean, default false) и Session.worktreeDisabled
// Явный отказ пользователя от автоветки (тумблер «Ветка» выключен до отправки):
// onSend не создаёт worktree, включение тумблера или удаление задачи из черновика сбрасывает.

// .task-manager/<id>.md (статус — поле status frontmatter) и ProjectTask
worktree: boolean;   // по умолчанию false; в YAML: worktree: true|false
type: TaskType;      // по умолчанию/для старых задач chore
scope: string | null; // допустимые символы [a-z0-9._-]; отсутствие → null, скобки в шаблоне не выводятся

// <DATA_DIR>/merge-jobs/<projectKey>/<jobId>.json и lock.json
type WorktreeMergeJobStage =
  | 'prepared' | 'squashed' | 'committed' | 'stash_restored' | 'done' | 'failed';
interface WorktreeMergeJob {
  jobId: string;
  sessionId: string;
  projectPath: string;
  branch: string;
  baseBranch: string | null;
  commitMessage: string;
  worktreePath: string | null;
  expectedHead: string | null;
  newCommit: string | null;
  stashRef: string | null;
  stashMessage: string | null;
  committedChanges: boolean;
  fallback: 'merge-squash' | null;
  baseSnapshot?: string | null;
  workingTree?: string | null; // итоговое дерево рабочей копии W' (восстановление)
  stage: WorktreeMergeJobStage;
  createdAt: string; updatedAt: string;
  workerPid: number | null;
  steps: Array<{ stage: WorktreeMergeJobStage; at: string; detail?: string; durationMs?: number; stderr?: string }>;
  result: WorktreeMergeResult | null;
  error: WorktreeMergeErrorBody | null;
}
interface MergeProjectLock {
  jobId: string; sessionId: string; projectPath: string;
  pid: number; createdAt: string; updatedAt: string;
}

// Тело ошибки API мержа (WorktreeMergeException)
interface WorktreeMergeErrorBody {
  code: 'ACTIVE_RUN' | 'BRANCH_NOT_FOUND' | 'BRANCH_MISMATCH' | 'BOARD_DIRTY_CONFLICT'
    | 'CONFLICT' | 'CONFLICT_STALE' | 'CONFLICT_NOT_RESOLVED' | 'GIT_ERROR'
    | 'MERGE_IN_PROGRESS' | 'INTERRUPTED' | 'NOT_FOUND';
  message: string;
  details?: unknown;
  stage?: string;
  recoverable: boolean;
  jobId?: string | null;
}

// GET /sessions/:id/worktree/merge-status
interface WorktreeMergeStatus {
  jobId: string | null;
  sessionId: string;
  status: 'idle' | 'pending' | 'done' | 'failed';
  active: boolean;
  stage: WorktreeMergeJobStage | null;
  branch: string | null;
  result: WorktreeMergeResult | null;
  error: WorktreeMergeErrorBody | null;
  recoverable: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  hasConflict?: boolean;
  conflictId?: string | null;
  conflict?: WorktreeConflictSummary | null;
}

// Клиентский стор сессий (web/src/modules/sessions/store.ts)
type ConnectionState = 'connected' | 'reconnecting' | 'offline';
interface ActionError {
  scope: 'merge' | 'worktree' | 'send' | 'session' | 'runtime' | 'other';
  sessionId?: string;
  code?: string | null;
  message: string;
  details?: unknown;
  jobId?: string | null;
}
// state: connectionState, connectionError: string | null, actionError: ActionError | null,
//        mergingWorktreeBySession: Record<sessionId, boolean>
// actions: clearActionError(), clearActionErrorFor(scope, sessionId?)
```

Настройка шаблона сообщения мержа в `.dev-brain/settings.json`:

```json
{
  "git": {
    "worktreeCommitMessageTemplate": "{{type}}({{scope}}): {{taskTitle|lowerFirst}} ({{taskId}})"
  }
}
```

Дефолт `{{type}}({{scope}}): {{taskTitle|lowerFirst}} ({{taskId}})`; подстановки: `{{type}}`,
`{{scope}}`, `{{taskTitle}}`, `{{taskId}}`, `{{sessionTitle}}`, `{{branch}}`.
К любой подстановке можно применить трансформацию через `|`: `lowerFirst` (первая буква
в нижний регистр, остальное без изменений — для конвенции Conventional Commits),
`lower` (всё в нижний регистр), `upper` (всё в верхний регистр); неизвестная
трансформация оставляет значение как есть. Для ручного
worktree без задачи: `type: chore`, `scope` = slug имени проекта, `taskId` = короткий
`sessionId` (первые 8 символов), `taskTitle` = очищенный заголовок сессии или читаемый текст
первого сообщения (`origin.text` без токенов-ссылок), иначе «Изменения сессии»;
`{{sessionTitle}}` — очищенный `Session.title`. Пустой `scope` убирает пустые скобки `()`.

Расположение файлов: worktree — `<DATA_DIR>/worktrees/<projectId>/<sessionId>` (вне
папки проекта, чтобы не попадать в файловый индекс и не конфликтовать с рабочими
каталогами). Ветка — `dev-brain/<slug-задачи>-<taskId>` (для ручного worktree —
`dev-brain/<slug-заголовка>-<sessionId[0..8]>`); slug получается безопасной
транслитерацией кириллицы и очисткой недопустимых для git символов; при коллизии имени
добавляется суффикс `-2`, `-3`, …

### REST (`/api`, JWT)

| Метод и путь | Назначение |
| --- | --- |
| `PATCH /projects/:id/tasks/:taskId` | `{ status?: 'draft' \| 'ready' \| 'in-progress' \| 'done', worktree?: boolean, type?: string, scope?: string }` — обновить статус/флаг worktree/`type`/`scope` задачи; возвращает `ProjectTask` с эффективным статусом и `executingSession` |
| `POST /sessions/:id/worktree` | Включение отдельной ветки: без тела — ручной worktree с `taskId: null`, с телом `{ taskId }` — пред-создание по задаче черновика (`worktree: true`, статус `draft`/`ready`/`done`; метаданные задачи в снимке `SessionWorktree`). Возвращает `{ session: Session, worktree: SessionWorktree }`, сбрасывает `worktreeDisabled`, рассылает `session:updated` (включая `worktreeDisabled`). Для уже активного worktree — идемпотентно возвращает текущую сессию без второй ветки; `400` — активный прогон, ветка уже использовалась (`mergedAt`/`missingAt`), задача не найдена/без флага/в `in-progress`, проект не Git-репозиторий, detached HEAD, нет коммитов, ошибка git |
| `DELETE /sessions/:id/worktree` | Отмена пред-созданного worktree до отправки первого сообщения: тело `{ disableAuto?: boolean }`; удаляет ветку/worktree и сбрасывает `session.worktree: null`; `disableAuto: true` — явный отказ (`worktreeDisabled: true`), `false`/не задано — сброс отказа (удаление задачи из черновика). Возвращает `{ session: Session, worktree: null }`, рассылает `session:updated`. Без активного worktree идемпотентно применяет только `worktreeDisabled`; `400` — сессия уже запускалась (есть `opencodeSessionId`/пользовательские сообщения/активный прогон) или ветка вмержена/потеряна |
| `POST /sessions/:id/worktree/merge` | Вмержить ветку worktree в основную ветку и удалить worktree/ветку; `{ session: Session, merge: { merged: true, branch, commitHash, committedChanges, alreadyMerged, jobId } }`. Для уже вмерженной (`mergedAt` заполнен) — идемпотентный успех с `alreadyMerged: true`. Мерж выполняет detached worker (`merge-worker.ts`) с журналом шагов и восстановлением (см. ниже); повторный запрос той же сессии во время активного job'а присоединяется к нему (single-flight), другой сессии того же проекта — `409 MERGE_IN_PROGRESS` с `jobId`. Вмерживание — squash-коммит (плоская история): для worktree со снимком `baseSnapshot` применяется только дельта ветки `S..B` поверх актуального `H` через `merge-tree --merge-base=S`, проверяется совместимость с текущей рабочей копией `W`, правки пользователя остаются незакоммиченными поверх коммита (без stash и `BOARD_DIRTY_CONFLICT`); для старых записей без снимка — прежний путь со stash. Ошибки структурированные: `{ code, message, details?, stage?, recoverable, jobId? }`, коды `ACTIVE_RUN`, `BRANCH_NOT_FOUND`, `BRANCH_MISMATCH`, `BOARD_DIRTY_CONFLICT`, `CONFLICT`, `GIT_ERROR`, `MERGE_IN_PROGRESS` (409), `INTERRUPTED`, `NOT_FOUND` (нет worktree/сессии/проекта) |
| `GET /sessions/:id/worktree/merge-status` | Статус текущего/последнего merge-job'а сессии (владелец сессии): `{ jobId, sessionId, status: 'idle' / 'pending' / 'done' / 'failed', active, stage, branch, result, error, recoverable, createdAt, updatedAt, hasConflict, conflictId, conflict }` |
| `GET /sessions/:id/worktree/merge-preview` | Dry-run предпросмотра мержа без изменения рабочей копии/индекса/веток: `{ branch, baseBranch, currentHead, baseSnapshot, hasChanges, hasConflicts, conflicts[], branchConflicts[], workingCopyConflicts[], commitMessage, squashFiles[], recentCommits[], existingConflictId }` |
| `GET /sessions/:id/worktree/merge-preview/file?path=` | Данные конфликтного файла для предпросмотра (base/ours/theirs/result, блоки, флаги бинарности/удаления) без сохранения состояния конфликта |
| `GET /sessions/:id/worktree/diff` | Сводка diff ветки worktree от `baseSnapshot`/базы (после мержа — по squash-коммиту `mergedCommit`): `{ available, branch, baseBranch, base, target, merged, mergedCommit, files[] }` |
| `GET /sessions/:id/worktree/diff/file?path=` | Unified diff файла ветки (binary/truncated/additions/deletions/hunks/notice) |
| `GET /sessions/:id/worktree/diff/file/contents?path=` | Две версии файла ветки для Monaco (`oldContent`/`newContent`, binary, truncated, notice) |
| `POST /worktrees/merge` | `{ sessionId?: string, branch?: string, cwd?: string }` — тот же мерж для CLI harness-агента: сервер находит сессию владельца по id/ветке/вхождению `cwd` в `worktree.path` и возвращает тот же `{ session, merge }` (включая `merge.jobId`); ошибки — тот же структурированный формат (`400`/`404`/`409` с `code`) |
| `GET /sessions?projectId=` | Сессии проекта включают `worktree: SessionWorktree \| null`; перед ответом дозавершаются прерванные merge-job'ы, активные worktree сверяются с git (`reconcileWorktrees`), по изменённым рассылается `session:updated` |

### Socket.IO

- `session:updated { sessionId, worktree?: SessionWorktree | null, worktreeDisabled?: boolean }`
  — сервер рассылает владельцу в комнату `user:<ownerId>` после создания worktree (`onSend`,
  ручной/по задаче `POST /sessions/:id/worktree`), после отмены/отказа
  (`DELETE /sessions/:id/worktree`), после вмерживания (`POST /sessions/:id/worktree/merge`
  или `POST /worktrees/merge`) и после сверки на `GET /sessions` (обнаружен мерж или потеря
  ветки). Клиент обновляет сессию в списке, если поля `worktree`/`worktreeDisabled` пришли.
  `session:updated { sessionId, preparation?: boolean }` рассылается в комнату сессии при
  переводе сессии в подготовительный режим (черновик или выполненная задача).

## Как реализовано

### Флаг задачи

- `TaskFrontmatterData.worktree` разбирается из YAML: `true`/строка `'true'` → `true`,
  иначе `false`. `serializeNewTaskFile` пишет `worktree: true`, `type`, `scope`, если поля
  переданы при создании (по умолчанию строки не пишутся).
- `setTaskWorktreeInContent(content, worktree)` в `task-frontmatter.ts` сохраняет переводы
  строк (`\r\n`/`\n`) и остальные поля frontmatter: находит строку `worktree:` и заменяет
  её, либо вставляет перед закрывающим `---`; если frontmatter отсутствует и флаг
  включается — добавляет минимальный frontmatter `--- / worktree: true / ---`. При
  снятии флага без frontmatter файл не меняется. `setTaskMetaFieldInContent` обобщает это
  для `type`/`scope` (включая удаление `scope` при пустом значении).
- `LocalTaskProvider.update` не перемещает файл: при изменении
  `status`/`worktree`/`type`/`scope` он точечно правит поля frontmatter (`path` стабилен), затем при изменении
  `worktree`/`type`/`scope` переписывает файл тем же путём.
- Клиент `setTaskWorktree`/`updateTaskMeta` в `tasks/store.ts`: если файл задачи открыт в
  редакторе, перед `PATCH` сохраняет буфер (`documentService.saveUri`; при конфликте
  показывает ошибку и не продолжает), после `PATCH` обновляет задачу в сторе и
  перечитывает модель из диска (`documentService.reloadFromDisk`), сохраняя `title` вкладки.
- При живой правке md-файла `TasksMainView` → `applyLiveTaskContent` →
  `applyTaskContentToMeta` подхватывает `worktree`, `type`, `scope`, `hasBody` из буфера и
  обновляет шапку/дерево.

### Создание worktree в `onSend`

- `SessionsGateway.onSend` на первом сообщении (`isFirstUserMessage`) вычисляет `origin`
  через `buildSessionOrigin(content)` и сохраняет его. Токены задач для проверки worktree
  берутся из `origin.tasks` первого сообщения либо из сохранённого `session.origin.tasks`
  (последующие сообщения — после причёсывания задачи).
- `findReferencedTasks(user.id, project.id, taskTokens)` извлекает id задач из токенов
  `/.task-manager/.../<id>.md`, вызывает `TasksService.list` и возвращает найденные задачи.
  `isTaskReadyForWorktree(task)` требует `worktree: true` и `status === 'ready'`.
  Не-`ready` задачи обрабатываются гейтом статуса: `in-progress` от другой сессии — сразу
  `replyWithoutRun(buildTaskInProgressMessage(task))` без запуска и без ветки (в сообщении
  заголовок и id сессии-исполнителя из `executingSession`; задача в `in-progress` от своей
  сессии пропускается), `draft` и `done` (с флагом и без) — подготовка к
  работе (`session.preparation = true` сохраняется в БД, рассылается `session:updated
  { preparation: true }`, в чат добавляется сообщение `buildTaskPreparationMessage`, затем
  `buildPreparationPrompt` на каждый прогон сессии); harness
  при этом запускается в подготовительном режиме. После `createRun` и в `finally` `onSend`
  рассылает владельцу `tasks:changed { projectId }`, чтобы клиенты перечитали эффективные
  статусы задач.
- Для worktree-задачи (`ready` с `worktree: true` либо `draft`/`done` с `worktree: true` в
  подготовительной сессии) вызывается `WorktreesService.createForSession({ sessionId,
  projectId, projectPath: project.path, taskId, taskTitle, taskType, taskScope,
  sessionTitle, projectName })`, но только если у сессии ещё нет worktree и не установлен
  `session.worktreeDisabled` (`shouldAutoCreateWorktreeOnSend`). Если worktree уже
  пред-создан из черновика (по задаче или вручную) — используется его `path`, второй не
  создаётся; если пользователь выключил тумблер до отправки (`worktreeDisabled = true`) —
  сессия запускается в основном `project.path`. Результат со снимком метаданных пишется в
  БД, в `session.worktree`, рассылается `session:updated`, и `job.projectPath` получает
  `worktree.path`.
- Ветка создаётся от базовой ветки/снимка в корне репозитория командой
  `git worktree add -b <branch> <worktreeRoot> <S|baseBranch>`; перед этим проверяются
  `rev-parse --is-inside-work-tree`, наличие `HEAD`, отказ от detached HEAD; значение
  `HEAD` сохраняется как `baseCommit`. Если в рабочей копии есть незакоммиченные/
  неотслеживаемые (не ignored) правки, `worktree-snapshot.ts` создаёт служебный коммит-снимок
  `S` через временный `GIT_INDEX_FILE` (`read-tree HEAD` → `add -A` → `write-tree` →
  `commit-tree -p HEAD`), закрепляет его ссылкой `refs/dev-brain/snapshots/<sessionId>`
  и сохраняет в `baseSnapshot`; основная ветка/индекс/рабочая копия не меняются.
  Имя ветки — `dev-brain/<slug-задачи>-<taskId>`
  (`slugifyWorktreePart` + `safeBranchPart`, транслитерация кириллицы, коллизии `-2`, `-3`, …).
  Для снимка все неотслеживаемые/незакоммиченные файлы уже в `S`; `syncTaskFiles`
  (`.task-manager/*.md`) применяется только для старых записей без `baseSnapshot`, как и
  `syncTaskFilesIntoWorktree` перед первым запуском. При ошибке
  каталог worktree и ссылка снимка удаляются, наружу бросается `BadRequestException`.
- `runProjectPath` для первого прогона — путь worktree; для последующих сообщений, если
  `session.worktree` активен (`!mergedAt && !missingAt`), `runProjectPath =
  session.worktree.path`; если `mergedAt` или `missingAt` заполнены — `project.path`.
  При отсутствии каталога worktree (удалили вручную) прогон падает с понятным сообщением.
  При смене `runProjectPath` (основной проект → worktree или обратно) `OpencodeService.run`
  сверяет `location.directory` существующей OpenCode-сессии с `cwd` и при расхождении переносит
  её (`POST /api/session/:id/move`), сохраняя историю; если перенести не удалось — создаёт новую
  сессию OpenCode без `id`. Так сессия, впервые созданная при причёсывании задачи в основной
  папке, на втором прогоне в worktree выполняет shell и правки файлов уже в worktree.
- Перед `startRun` gateway выпускает краткоживущий JWT (`cliToken`, 12 ч) и передаёт
  `cliApiUrl` (`DEV_BRAIN_API_URL` или `http://127.0.0.1:<API_PORT>`); `HarnessRunnerService`
  кладёт их в env detached-процесса, воркер пробрасывает в `opencode.run`, а
  `OpencodeService.run` выставляет `DEV_BRAIN_TOKEN`/`DEV_BRAIN_API_URL`/
  `DEV_BRAIN_SESSION_ID` в окружении OpenCode.
- `recoverOrFailRun` при отсутствии `job.projectPath` сначала пробует
  `session.worktree.path`, затем `project.path`.

### Ручное включение

- `SessionsController.enableWorktree` (`POST /sessions/:id/worktree`, `HttpCode(200)`) принимает
  опциональное тело `EnableWorktreeDto { taskId? }`, вызывает `SessionsService.enableWorktree`
  и рассылает `gateway.notifySessionWorktree(user.id, id, session.worktree,
  session.worktreeDisabled)`. `SessionsController.cancelWorktree`
  (`DELETE /sessions/:id/worktree`, `HttpCode(200)`, тело `CancelWorktreeDto { disableAuto? }`)
  вызывает `SessionsService.cancelWorktree` и рассылает то же обновление.
- `SessionsService.enableWorktree`/`cancelWorktree` ставят операцию в очередь сессии
  (`enqueueWorktreeOp` → `pendingWorktreeCreations`, Map `sessionId → Promise`): промис
  регистрируется синхронно, операции одной сессии сериализуются, последний удаляется после
  завершения; `waitForWorktreeCreation(sessionId)` ждёт его и глотает ошибку. Его вызывает
  `SessionsGateway.onSend` до `findOwnedWithProject`, поэтому сообщение, отправленное во время
  создания/отмены ветки, после завершения операции выполняется уже в актуальном
  `session.worktree.path` (или в основном каталоге без гонки с параллельно создаваемой
  веткой).
- `SessionsService.performEnableWorktree` берёт сессию с проектом (`findOwnedWithProject`), для уже
  активного worktree возвращает текущую сессию без изменений, для вмерженного/потерянного
  бросает `400`; при активном прогоне (`findActiveRunBySession`) бросает `400`. При `taskId`
  находит задачу через `TasksService.list` и проверяет `isTaskEligibleForTaskWorktree`
  (`worktree: true` и статус `draft`/`ready`/`done`, иначе `400` с понятным текстом, для
  `in-progress` — с заголовком/id сессии-исполнителя); затем вызывает
  `WorktreesService.createForSession` с метаданными задачи (`taskId`, `taskTitle`, `taskType`,
  `taskScope`, `sessionTitle`, `projectName`), для ручного — с `taskId: null`, сохраняет
  `session.worktree` и `worktreeDisabled = false` через `sessions.save` и возвращает
  `{ session, worktree }`. Если worktree включён до первого сообщения (заголовок ещё «Новая
  сессия», `origin` пуст), `taskTitle` временно равен «Изменения сессии»; после первого
  сообщения/заголовка OpenCode снимок обновляется (`syncManualWorktreeMeta`), пока хранит
  заглушку.
- `SessionsService.performCancelWorktree`: если есть активный `session.worktree` — проверяет,
  что сессия не запускалась (`!session.opencodeSessionId`, нет пользовательских сообщений
  `messages.count({ role: USER })`, нет активного прогона; иначе `400`), для
  вмерженного/потерянного `400`, best-effort вызывает `WorktreesService.cleanup`, сбрасывает
  `session.worktree = null`, ставит `session.worktreeDisabled = disableAuto === true` и
  сохраняет. Если worktree нет — идемпотентно обновляет только флаг `worktreeDisabled`
  (если передан `disableAuto`).
- UI (`WorkspacePage`): `composerTaskPaths` из `SessionComposer` (с привязкой к id сессии)
  даёт `draftTasks`/`draftWorktreeTasks` (`resolveDraftTasks`); эффект по
  `planAutoDraftWorktree` вызывает `enableWorktree(sessionId, { taskId })` для первой
  worktree-задачи черновика (попытки помнятся в `precreateAttemptsRef` по `sessionId:taskId`
  и сбрасываются при удалении чипа), отменяет пред-созданную задачей ветку
  (`cancelWorktree(sessionId, { disableAuto: false })`) при удалении последнего
  worktree-чипа до отправки и сбрасывает `worktreeDisabled` при опустевшем наборе
  worktree-задач. `sessionStarted` = есть `opencodeSessionId`/`origin`/сообщения/`pending`;
  `worktreeBusy[sessionId]` и `worktreeErrors[sessionId]` из стора передаются в композер.
  Тумблер (`resolveWorktreeToggle`): активный worktree до отправки —
  `data-session-worktree-toggle="active"` и кликабелен (`action="disable"` →
  `cancelWorktree(..., { disableAuto: true })`), после отправки — включён и заблокирован;
  выключенный тумблер кликабелен
  (`action="enable"` → `enableWorktree(sessionId, { taskId: первая worktree-задача черновика
  ?? null })`); хоткей `Alt+W` в `WorkspacePage` (`getSessionToolbarShortcut` → `'worktree'`)
  вызывает те же `enableWorktree`/`cancelWorktree` через `resolveWorktreeToggle` (при
  `action === null` — ничего); во время операции — `Loader2`/`data-session-worktree-busy` и
  блокировка отправки. Предупреждения по задачам черновика (`buildComposerTaskWarnings`:
  `preparation` для `draft`/`done`, `in-progress` другой сессии, `missing`) обновляются по
  `useTasksStore` и `composerTaskPaths` и рендерятся абсолютно позиционированным слоем
  (`data-composer-task-warnings`, элементы `data-composer-task-warning` / `data-composer-task-
  status` / `data-composer-task-id`) в правом нижнем углу области контента над доком
  композера — не участвуют в скролле ленты и не сдвигают layout.
- `WorktreesService.createForSession` при `taskId: null` подставляет метаданные
  (`taskType: 'chore'`, `taskScope` = `slugifyWorktreePart(projectName)`, `taskTitle` =
  `resolveManualWorktreeTaskTitle` по очищенному `Session.title`/`origin.text`, иначе
  «Изменения сессии», `sessionTitle` = очищенный `Session.title`), формирует ветку
  `dev-brain/<slug-taskTitle>-<sessionId[0..8]>` (с суффиксом при коллизии), worktree — в
  `<DATA_DIR>/worktrees/<projectId>/<sessionId>`; при ошибке git каталог удаляется, наружу
  летит `BadRequestException`.
- В `onSend` ручной worktree ничем не отличается от задачного: активный `session.worktree`
  даёт `runProjectPath = worktree.path`.

### Вмерживание

- `SessionsController.mergeWorktree` (`POST /sessions/:id/worktree/merge`,
  `HttpCode(200)`) вызывает `SessionsService.mergeWorktree` и затем
  `gateway.notifySessionWorktree(user.id, id, session.worktree)`.
- `WorktreesController.merge` (`POST /worktrees/merge`, тело `MergeWorktreeDto`:
  `sessionId?`/`branch?`/`cwd?`) вызывает `SessionsService.mergeWorktreeByLocation`:
  селектор `sessionId` (неизвестная/чужая — `404 NOT_FOUND`, нет worktree —
  `400 NOT_FOUND`) → `branch` (точное совпадение ветки среди сессий владельца, предпочтение
  невмерженной; нет — `400 NOT_FOUND`) → `cwd` (вхождение в `worktree.path` активной сессии
  без `mergedAt`/`missingAt`, при нескольких — самый длинный путь; нет — `400 NOT_FOUND`);
  без `branch`/`cwd`/`sessionId` — `400 NOT_FOUND` «Укажите сессию, ветку worktree или
  рабочий каталог worktree». Найденная сессия мержится тем же `SessionsService.mergeWorktree`,
  после чего контроллер рассылает `session:updated`.
- `SessionsService.mergeWorktree`:
  1. `findOwnedForMerge` (неизвестная/чужая сессия → `NOT_FOUND`, 404), нет `worktree` →
     `400 NOT_FOUND`, `worktree.mergedAt` заполнен → идемпотентный
     `alreadyMergedResult(branch)` (`{ merged: true, branch, alreadyMerged: true, ... }`) без
     проверки прогона и без job'а;
  2. активный прогон (`findActiveRunBySession`) → `ACTIVE_RUN` (в т.ч. агент не может
     вмержить свою же активную worktree-сессию), проект не найден → `NOT_FOUND`;
  3. `mergeJobs.recoverProjectJobs(project.path, { waitAlive: false })` +
     `applyRecoveredMergeJobs` — дозавершает/подчищает прерванные и терминальные
     `result.merged` job'ы проекта (после рестарта API/падения worker'а) и применяет их к БД;
     затем сессия перечитывается и `mergedAt` проверяется повторно;
  4. активный конфликт проекта (`findConflictByProject`): для этой же сессии —
     `WorktreeMergeException` `CONFLICT` (`details.conflicts`/`unresolved`/`conflictId`, статус
     `conflictId` как `jobId` в теле), для другой сессии — `409 MERGE_IN_PROGRESS` с
     `details.conflictId`/`sessionId`/`branch`;
  5. `getActiveJob(project.path)`: активный job другой сессии → `409 MERGE_IN_PROGRESS` с
     `jobId`/`sessionId`/`branch` в `details`; job той же сессии — присоединение
     (single-flight); иначе `buildCommitMessage` читает
     `ProjectSettingsService.getEffective(project.path)` (`git.worktreeCommitMessageTemplate`,
     при ошибке/пустом значении — дефолт
     `{{type}}({{scope}}): {{taskTitle|lowerFirst}} ({{taskId}})`) и рендерит
     `renderWorktreeCommitMessage(buildWorktreeCommitMessageVars(worktree, session,
     project.name))`: тип/scope/title/id берутся из снимка `SessionWorktree`, `sessionTitle` —
     из снимка или очищенного `session.title`, ручной worktree получает
     `taskId = sessionId.slice(0, 8)`, `scope` = slug проекта; пустой scope убирает `()`,
     неизвестные подстановки → пустая строка. Это же сообщение передаётся как `commitMessage`
     и для авто-коммита, и для squash-коммита (fallback-дозаполнение снимка ручного worktree
     после первого сообщения/заголовка OpenCode — `nextManualWorktreeMeta`/
     `syncManualWorktreeMeta` в `onSend`/`applyOpencodeTitle`). Далее
     `mergeJobs.startJob({ sessionId, projectId, projectPath, worktree, commitMessage })`
     захватывает lock, пишет журнал и спавнит detached `merge-worker.ts`; гонка
     `MERGE_IN_PROGRESS` из `startJob` для той же сессии — присоединение к появившемуся
     job'у (`readJob`/`waitForJobFile`), для другой — `409`;
  6. `waitForJob` (poll журнала каждые 100 мс, при мёртвом worker'е —
     `recoverInterruptedJob`) → `finalizeMergeJob`.
- `WorktreesService.merge` — внутренний/тестовый синхронный вход: собирает `direct-*` job с
  `baseSnapshot` и вызывает `executeMergeJob` напрямую (без lock/журнала/worker'а), HTTP API
  его не использует.
- `WorktreeMergeJobsService` управляет журналом/job'ами в
  `<DATA_DIR>/merge-jobs/<projectKey>/`: `startJob` атомарно захватывает `lock.json`
  (`open('wx')`, stale по неживому PID/завершённому job'у/TTL 15 мин), пишет
  `<jobId>.json` и запускает `merge-worker.ts` detached-процессом. `waitForJob` опрашивает
  журнал, при мёртвом worker'е вызывает `recoverInterruptedJob`; `recoverProjectJobs`
  поднимает все незавершённые job'ы проекта (или ждёт живых при `waitAlive`).
- `executeMergeJob` (`worktree-merge.engine.ts`) выполняет шаги и после каждого пишет
  журнал через temp+rename (write-ahead); при `baseSnapshot` уходит в
  `executeSnapshotMergeJob`:
  - при `baseSnapshot` (`executeSnapshotMergeJob`): проверка ветки (`BRANCH_NOT_FOUND`),
    корень worktree и авто-коммит `git add -A` + `git commit -m <commitMessage>` при непустом
    `git status --porcelain` (`committedChanges`), проверка основной папки на `baseBranch`
    (`BRANCH_MISMATCH`/`BRANCH_NOT_FOUND`), `H` — актуальный tip `baseBranch` (не обязан
    совпадать с `baseCommit`); пустая работа (`S..B` пуст или деревья совпадают) →
    `alreadyMerged: true`; `git merge-tree --write-tree --name-only -z --merge-base=<S> <H>
    <B>` (fallback — синтетический коммит с деревом `H` и родителем `S`) → `commit-tree -p
    <H>` → коммит `C` (`stage: 'squashed'`); конфликт с `H` → `CONFLICT` до любых изменений
    основной папки; снимок `W` рабочей копии от `H` и проверка `merge-tree --write-tree
    --merge-base=<H> <W> <C>` → `CONFLICT` до `update-ref`; чисто — CAS
    `update-ref refs/heads/<baseBranch> <C> <H>` (`stage: 'committed'`), `workingTree` (`W'`)
    в журнал, материализация дерева `W'` через временный индекс
    (`materializeTreeWithIndex`), реальный индекс остаётся на `C`, `stage: 'done'`,
    `result { merged: true, branch, commitHash, committedChanges, alreadyMerged, jobId }`;
  - без `baseSnapshot` (старые записи) — прежний путь: авто-коммит worktree, проверка
    `baseBranch` и `git rev-list --count refs/heads/<branch> ^refs/heads/<baseBranch>` (0 →
    `alreadyMerged`), проверка пересечения путей пользователя (`git status --porcelain=v1 -z
    --untracked-files=all --no-renames`) и ветки (`git diff --name-only -z --no-renames` от
    merge-base) → `BOARD_DIRTY_CONFLICT` до изменений, `git stash push --include-untracked
    --message "dev-brain: правки основной папки перед squash-мержем <branch>"` (`stashRef`/
    `stashMessage` сразу в журнал), `git merge-tree --write-tree --name-only -z <expectedHead>
    <branch>` (fallback `git merge --squash` + `write-tree` с откатом index/рабочей копии к
    `expectedHead` и удалением `SQUASH_MSG`, `fallback: 'merge-squash'`), `git commit-tree
    <tree> -p <expectedHead> -m <commitMessage>` (`stage: 'squashed'`), CAS `update-ref`
    (`stage: 'committed'`), `git reset --hard <newCommit>`, `git stash pop --index` (top-stash
    сверяется по hash; при успехе stash удаляется, при конфликте остаётся),
    `stage: 'stash_restored'` → `done`; при ошибке до `update-ref` основная папка
    откатывается к `expectedHead`, stash возвращается, job → `failed` с `result: null`;
    ошибка возврата stash сохраняет stash и дополняет сообщение инструкцией `git stash pop`;
    worktree/ветка остаются. Ignored-файлы в stash не попадают и в проверке пересечений не
    учитываются;
  - в обоих режимах ошибки/логи пишутся в `.dev-brain/logs/worktree-merge.log`, а конфликт
    сохраняется `ConflictStore` (`<DATA_DIR>/merge-conflicts/<projectKey>/<conflictId>.json`):
    job получает `failed` с ошибкой `CONFLICT`, `details.conflicts` и `details.conflictId`;
  - `POST .../worktree/conflict/complete` запускает тот же `startJob` в режиме
    `mode: 'complete'` с `conflictId`/`expectedHead`; worker вызывает
    `executeConflictCompletion` (подробности — «Разрешение merge-конфликтов»), затем
    `finalizeMergeJob` доводит `mergedAt`/cleanup/удаление конфликта.
- `finalizeMergeJob(projectPath, sessionId, job)`: при `job.result.merged` и ещё не
  заполненном `mergedAt` обновляет `session.worktree` на `{ ...worktree, path: null,
  mergedAt: now, missingAt: null, mergedCommit: job.result.commitHash ?? job.newCommit }` через
  `sessions.update` и только затем best-effort вызывает `WorktreesService.cleanup` (`git
  worktree remove --force`/fallback `fs.rm` + `git worktree prune`, `git branch -D`, снятие
  ссылки снимка); затем удаляет конфликт (`removeConflict` по `job.conflictId` или
  `removeConflictsForSession`); ошибки cleanup/удаления конфликта уже зафиксированный мерж не
  отменяют. При `stage === 'failed'`/`job.error` бросает `WorktreeMergeException` с телом
  `{ code, message, details?, stage?, recoverable, jobId }`; без `result` — `GIT_ERROR`;
  иначе возвращает `{ session, merge: { ...job.result, jobId: job.jobId } }`.
- Восстановление/старт: `SessionsService.onModuleInit` проходит проекты и вызывает
  `recoverProjectMerges` → `recoverProjectJobs(..., { waitAlive: true })` →
  `applyRecoveredMergeJobs` (фиксирует `mergedAt`/cleanup для `result.merged`, включая
  терминальные job'ы, завершившиеся до падения API). Та же логика срабатывает в
  `reconcileWorktrees` до `WorktreesService.inspect` и в `mergeWorktree` перед запуском
  нового job'а. `recoverInterruptedJob`: если `newCommit` уже на ветке — доделывает
  `reset --hard`/stash pop/result (для снимков — материализует сохранённый `workingTree`),
  если ветка на `expectedHead` — убирает следы fallback/stash и помечает job `failed` с
  `INTERRUPTED` (`recoverable: true`); отсутствие `stashRef` восстанавливается поиском stash
  по сообщению.
- `SessionsService.mergeStatus` (для `GET /sessions/:id/worktree/merge-status`) без
  ожидания живого worker'а подчищает/восстанавливает мёртвые job'ы и возвращает
  `WorktreeMergeStatus` по последнему job'у сессии (или `status: 'idle'`, `jobId: null`).
- Сверка `SessionsService.reconcileWorktrees(sessions)` вызывается в
  `SessionsController.findAll` после `SessionsService.findAll`; изменённые сессии
  возвращаются в контроллер для рассылки `session:updated`. `WorktreesService.inspect`
  смотрит `refs/heads/<branch>`, `existsSync(worktree.path)`, `rev-list --count` и
  `baseCommit`; при мерже/потере ветки запись обновляется в БД через `sessions.update`.
- Клиент `mergeWorktree(sessionId)` в `web/src/modules/sessions/store.ts` — single-flight по
  сессии (`mergingWorktreeBySession[sessionId]` + in-flight промис на сессию): повторный
  вызов той же сессии не шлёт второй POST и не блокирует мерж другой сессии. При успехе
  заменяет сессию ответом, снимает флаг и merge-ошибку этой сессии; при `CONFLICT` снимает
  флаг, очищает merge-ошибку и открывает конфликт через `loadWorktreeConflict`; при
  `ACTIVE_RUN` — понятное сообщение «Сессия ещё выполняется — мерж будет доступен после
  завершения» и снятие флага; при `MERGE_IN_PROGRESS` (409) — не окончательная ошибка, а
  опрос `GET /sessions/:id/worktree/merge-status`; при сетевой ошибке/`Failed to fetch`/5xx
  (рестарт API, обрыв) — перепроверка фактического состояния через `merge-status` и при
  необходимости `GET /sessions?projectId=...`:
  - `hasConflict`/`conflict` → экран конфликта через `loadWorktreeConflict`, без ошибки мержа;
  - `result.merged`/`status === 'done'` → сессия обновляется (`mergedAt`/`path: null`),
    `Loader2` снимается, ошибки нет;
  - `status === 'pending'`/`active` → `mergingWorktreeBySession[sessionId]` остаётся,
    опрос `merge-status` каждые 1.5 с до терминального статуса (один таймер на сессию;
    останавливается при уходе с сессии, `reset` и на время обрыва связи, возобновляется
    при возврате на сессию/reconnect);
  - `status === 'failed'`/`error` → структурированная ошибка с `code`/`message` в
    `actionError` scope `merge`;
  - `idle` и сессия не вмержена → ошибка мержа с предложением повторить.
  Обрыв сокета (`disconnect`/`connect_error`) и `connect` не сбрасывают
  `mergingWorktreeBySession` и `actionError`; после `connect` незавершённые опросы
  возобновляются. `ApiError` сохраняет `code`, `details`, `jobId`, `stage`, `recoverable`
  из структурированного тела ошибки.
- Контракт клиентского стора сессий для мержа и ошибок:
  `connectionState: 'connected' | 'reconnecting' | 'offline'`,
  `connectionError: string | null`,
  `actionError: { scope: 'merge' | 'worktree' | 'send' | 'session' | 'runtime' | 'other';
  sessionId?: string; code?: string | null; message: string; details?: unknown;
  jobId?: string | null } | null`,
  `mergingWorktreeBySession: Record<string, boolean>`, действия
  `clearActionError()`/`clearActionErrorFor(scope, sessionId?)`. События соединения
  меняют только `connectionState`/`connectionError`; `actionError` очищается явным
  действием/успешным повтором. `worktreeErrors[sessionId]` (композер) и `conflictError`
  (экран разрешения конфликтов) остаются отдельными и не дублируются в UI.

### UI

- `TaskCardHeader`: кнопка-чекбокс `role="checkbox"` с `aria-checked={task.worktree}`,
  стили фиолетовые при включении, подсказка объясняет режим. При переключении вызывает
  `setTaskWorktree(task.id, !task.worktree)`. Рядом — `select` типа (`data-task-type`,
  `updateTaskMeta(task.id, { type })`) и `input` scope (`data-task-scope`, сохранение по
  blur/Enter, очистка сбрасывает поле).
- `SpecTaskTree`: у задачи с `worktree` — фиолетовая иконка `GitBranch` с подсказкой, рядом
  с названием — бейдж приоритета (`priorityToneClass`). В компактном варианте (`SpecPicker`)
  текстовой подписи «отдельная ветка» и чекбокса `TaskCheckbox` нет.
- `sessionPresentation.ts`: `DOT_WORKTREE` (фиолетовая точка `bg-violet-400`,
  label «Отдельная ветка (не вмержена)») добавляется в `dots` при активном worktree;
  `DOT_WORKTREE_MISSING` (розовая `bg-rose-400`, label «Отдельная ветка (ветка
  потеряна)») — при `missingAt` без `mergedAt`; при `mergedAt` точки нет. Добавлены
  поля `worktreeOrigin` (`getSessionWorktreeOrigin`: `task` при заполненном `taskId`, иначе
  `manual`), `worktreeActive`/`worktreeMerged`/`worktreeMissing`.
- `AiSessionsPanel`: под `SessionChips` рендерит строку ветки; `data-session-worktree`
  равен `active`/`missing`/`merged`; цвета violet/rose/slate; после статуса — компактный
  источник `· <название/taskId задачи>` / `· вручную` (`data-session-worktree-origin`,
  полный текст в `title`). Preview-тултип
  `SessionPreview` показывает секцию с веткой, статусом («не вмержена» / «ветка
  потеряна» / «вмержена»), источником («Включена задачей `<taskId>` (флаг «Отдельная
  ветка»)» / «Включена вручную пользователем в композере», `data-session-worktree-origin`)
  и `baseBranch`; в списке задач добавляет пометку «отдельная ветка».
- `SessionComposer`: тумблер «Ветка» (`role="switch"`, `aria-label="Отдельная ветка
  (worktree)"`, `data-session-worktree-toggle="off|active|merged|missing"`,
  `data-session-worktree-action="enable|disable"`, `data-session-worktree-busy`, иконка
  `GitBranch`/`Loader2`) рядом с safe mode; состояние/действие/`title` вычисляет
  `resolveWorktreeToggle({ worktree, sessionStarted, busy, canEnable, worktreeDisabled })`.
  До отправки активный (в т.ч. пред-созданный по задаче) worktree можно выключить кликом
  (`onDisableWorktree` → `cancelWorktree(..., { disableAuto: true })`); выключенный тумблер
  включает ветку (`onEnableWorktree` → `enableWorktree(sessionId, { taskId })`); после
  отправки активный worktree disabled, вмерженный/потерянный disabled. `busy = disabled ||
  sending || enablingWorktree` (`enablingWorktree` = `worktreeBusy[sessionId]`): пока идёт
  создание/отмена, поле и кнопка отправки disabled, `Enter`/клик не отправляют сообщение
  (после ошибки `worktreeBusy` сбрасывается и отправка снова доступна). Ошибка операции
  показывается красным блоком `data-session-worktree-error` (`worktreeError` из
  `worktreeErrors[sessionId]`).
- `store.ts`: `enableWorktree(sessionId, { taskId? })`/`cancelWorktree(sessionId,
  { disableAuto? })` поднимают `worktreeBusy[sessionId]`, шлют `POST` (с телом `{ taskId }`
  при задаче) или `DELETE /sessions/:id/worktree` с `{ disableAuto }`, заменяют сессию
  ответом (`{ ...session, ...response.session }`), сбрасывают флаг занятости; при ошибке
  пишут текст в `worktreeErrors[sessionId]` (показывается в композере; не задевает другие
  сессии) и пробрасывают ошибку. `session:updated` обновляет `worktree` и
  `worktreeDisabled`.
- `WorkspacePage`: в тулбаре активной сессии при наличии worktree — один компактный
  бейдж только с иконкой `GitBranch` (`data-session-worktree-state="active|merged|missing"`,
  `data-session-worktree-origin="task|manual"`); полный `title` (строки через `\n`) содержит
  ветку/основную ветку, статус, источник и подсказку о мерже. При активном worktree
  (`!mergedAt && !missingAt`) это кнопка, открывающая `WorktreeMergeModal`; disabled при
  мерже этой сессии (`mergingWorktreeBySession[activeSession.id]`) или активном прогоне
  (`pending` для активной, `busySessionIds[activeSession.id]` после реконнекта); `title`
  объясняет причину недоступности («Вмерживание уже выполняется» / «Сессия выполняется —
  мерж будет доступен после завершения»), `Loader2` показывается только у своей сессии;
  при `mergedAt` — приглушённая иконка без клика; при `missingAt` — розовая иконка без
  клика. Ошибка мержа (`actionError` со `scope: 'merge'` и `sessionId` активной сессии)
  показывается адресно рядом с бейджем (`data-session-merge-error`, `code` в подсказке,
  кнопка закрытия → `clearActionErrorFor('merge', sessionId)`) и в ленте чата; при активном
  `worktreeConflict` ошибка мержа поверх экрана `WorktreeConflictResolver` не показывается.
  В `SessionComposer` передаются `worktree`, `worktreeDisabled`, `sessionStarted`,
  `onEnableWorktree` (с `taskId` первой worktree-задачи черновика), `onDisableWorktree`,
  `enablingWorktree={Boolean(worktreeBusy[activeSession.id])}`, `worktreeError`.
- `WorktreeMergeModal` использует `mergingWorktreeBySession[sessionId]` (не глобальный
  `mergingWorktree`) и `actionError` scope `merge` для ошибок/прогресса, закрывается при
  появлении `worktree.mergedAt` (в т.ч. после фонового восстановления и reconnect).

## Ограничения и не реализовано

- Один worktree на сессию: ветка создаётся по сообщению с задачей `worktree: true`
  (в статусе `ready` — «Готово к работе» — для выполнения, либо в статусе `draft`/`done` —
  для подготовительной сессии «Подготовка к работе») либо вручную тумблером «Ветка» в
  композере до/во время работы сессии (если worktree ещё не было и нет активного прогона);
  после вмерживания или потери ветки повторно worktree в той же сессии не создаётся (нужна
  новая сессия). Автоматически по флагу задачи режим включается по токенам задач из первого
  сообщения или сохранённого `session.origin.tasks`, пока worktree ещё не создан.
- UI настроек для `git.worktreeCommitMessageTemplate` нет — шаблон правится в
  `.dev-brain/settings.json` (эффективное значение читает сервер при мерже).
- В worktree через снимок рабочей копии `S` (`baseSnapshot`) переносятся все
  незакоммиченные/неотслеживаемые (не ignored) файлы основной папки на момент создания —
  для ручного и пред-созданного worktree одинаково; ignored-файлы (`.env`, `node_modules`,
  …) в снимок не попадают. Отдельная синхронизация `.task-manager/*.md`
  (`syncTaskFiles`/`syncTaskFilesIntoWorktree`) остаётся только для старых записей без
  `baseSnapshot`.
- Удаление сессии с активным прогоном выполняется только после остановки и завершения
  воркера; если прогон не удалось остановить/дождаться или идёт мерж/разрешение конфликта,
  удаление отклоняется `409`, а сессия, worktree и ветка остаются нетронутыми. После
  успешного удаления каталог worktree и ветка очищаются best-effort — ошибки git не
  отменяют удаление записи чата (повторно очистить можно вручную).
- Merge не делает `push` и использует только squash-стратегию (rebase/merge-коммиты не
  поддерживаются). Конфликты реализованы: при `CONFLICT` создаётся сохраняемое состояние
  разрешения (`conflictId`, файл `<DATA_DIR>/merge-conflicts/<projectKey>/<conflictId>.json`),
  основная папка и ветка/worktree не меняются, а разрешение идёт через экран
  `WorktreeConflictResolver` / `POST .../worktree/conflict/complete` (подробно — «Разрешение
  merge-конфликтов»). Отмена разрешения (`DELETE .../conflict`) удаляет состояние и
  черновики, ветку/worktree не трогает. Работа без UI (например, из CLI) конфликт
  автоматически не разрешает — требуется разрешение в резолвере.
- Для старых записей без `baseSnapshot` (и только для них) незакоммиченные
  (staged/unstaged/untracked) изменения основной папки, пересекающиеся с путями ветки,
  по-прежнему отклоняются `400 BOARD_DIRTY_CONFLICT` до каких-либо изменений; пользователь
  сам коммитит/убирает/переименовывает пересекающиеся правки и повторяет мерж. Для
  worktree со снимком пересечение с правками пользователя проверяется 3-way
  (`merge-tree` с снимком рабочей копии `W`) и при конфликте даёт сохраняемое состояние
  `CONFLICT` с разрешением через конфликт-резолвер. Ignored-файлы не сохраняются в stash и
  не участвуют в проверках пересечений.
- Журналы/логи мержа хранятся без ротации: `<DATA_DIR>/merge-jobs/<projectKey>/` и
  `.dev-brain/logs/worktree-merge.log` копят файлы/строки по всем попыткам (очистка
  старых записей не автоматизирована). Если API упал, а worker ещё жив, на
  `GET /sessions`/повторном запросе сервер ждёт его завершения; `worktree/merge-status`,
  наоборот, не блокируется на живом worker'е. Ложный `NOT_FOUND` при чтении только что
  созданного/перезаписываемого job-файла — задача `t-20261231-024927`.
- Сверка с git на `GET /sessions` ленивая (при чтении списка), фонового watcher нет.
  Если ветку удалили вручную уже после того, как её коммиты были вмержены, отличить это
  от потери ветки нельзя: запись получает `missingAt` («ветка потеряна»), а не `mergedAt`.
- CLI-мерж работает от имени пользователя-владельца сессии и не может вмержить
  worktree-сессию с активным прогоном (включая вызов из самой этой сессии): для мержа
  нужна завершённая сессия, запущенная из основной ветки/другой сессии. После мержа
  worktree-каталог удаляется, поэтому продолжать работу в той же сессии нужно уже в
  основном проекте.
- Авто-коммит включает все изменения worktree, включая неотслеживаемые файлы (по
  правилам `.gitignore` проекта); пустые/неотслеживаемые служебные файлы в worktree не
  исключаются специально.
- В основной папке в момент squash-мержа допускаются незакоммиченные изменения (staged,
  unstaged, неотслеживаемые, кроме ignored). Для снимков `baseSnapshot` stash не
  используется: снимок `W` рабочей копии от `H` сливается 3-way с коммитом `C`, дерево `W'`
  материализуется в рабочую копию поверх нового коммита (реальный индекс остаётся на `C`,
  правки пользователя — незакоммиченными); конфликт ветки с `W` даёт `CONFLICT` до
  `update-ref`. В squash-коммит правки пользователя не попадают. Для старых записей без
  снимка правки сохраняются через `git stash push --include-untracked` и возвращаются
  `git stash pop --index` поверх нового HEAD без потери раздельного состояния индекса;
  при неожиданном конфликте `stash pop` stash сохраняется, а ошибка содержит инструкцию по
  ручному возврату. Требуется, чтобы основная папка была на той же ветке `baseBranch`, от
  которой создавался worktree.
- До отправки первого сообщения пред-созданный worktree (ручной или по задаче) можно
  отменить тумблером «Ветка» или удалением worktree-чипа из черновика; после отправки
  созданная ветка/каталог живут до squash-мержа (отменить/переключить ветку из UI нельзя),
  удалять/переключать ветки, выбирать базовую ветку или имя ветки UI не умеет; Git-панель
  по-прежнему не управляет ветками (см. 7-1). Включение вручную в сессии с уже открытыми
  сообщениями тоже создаёт снимок текущей рабочей копии (включая незакоммиченные/
  неотслеживаемые файлы) — дальнейшие прогоны идут в новом worktree от текущей ветки.
- При недоступном Git или отсутствии коммитов/ветки/DATA_DIR создание worktree
  завершается ошибкой, сессия остаётся в основном проекте без отдельной ветки.
- Если OpenCode-сессию не удалось перенести в каталог worktree (ошибка `/api/session/:id/move`
  или сессия не найдена), создаётся новая OpenCode-сессия в worktree: id обновляется в БД, но
  внутренняя история OpenCode-диалога не переносится (сообщения остаются в чате Dev Brain).

## Где менять

- Флаг задачи и его хранение: `server/src/tasks/task-frontmatter.ts`
  (`worktree`/`type`/`scope`, `setTaskWorktreeInContent`, `setTaskMetaFieldInContent`,
  `normalizeTaskType`/`normalizeTaskScope`, `TaskUpdateInput`),
  `server/src/tasks/local-task.provider.ts` (`update`), `server/src/tasks/task.types.ts`,
  DTO `server/src/tasks/dto/*`, `web/src/modules/tasks/taskMeta.ts`,
  `web/src/modules/tasks/store.ts` (`setTaskWorktree`, `updateTaskMeta`),
  `web/src/modules/tasks/components/TaskCardHeader.tsx`, `SpecTaskTree.tsx`.
- Создание/вмерживание worktree: `server/src/worktrees/worktrees.service.ts`
  (`createForSession`, `syncTaskFiles`, `inspect`, `merge`, `cleanup`),
  `server/src/worktrees/worktree-merge.engine.ts` (`executeMergeJob`,
  `executeConflictCompletion`, `recoverInterruptedJob`, `appendWorktreeMergeLog`),
  `server/src/worktrees/worktree-conflict.ts`, `worktree-preview.ts`, `worktree-diff.ts`,
  `server/src/worktrees/worktree-merge-jobs.service.ts`, `server/src/worktrees/merge-worker.ts`,
  `server/src/worktrees/worktree-merge.exception.ts`,
  `server/src/worktrees/worktree.types.ts`, `server/src/worktrees/worktree-names.ts`,
  `server/src/worktrees/worktree-commit-message.ts`,
  `server/src/sessions/session-title.ts`,
  `server/src/sessions/sessions.gateway.ts` (`onSend`, `findReferencedTasks`,
  `isTaskReadyForWorktree`, `buildPreparationPrompt`, `buildTaskPreparationMessage`,
  `replyWithoutRun`, `notifySessionWorktree`, выпуск `cliToken`/`cliApiUrl`),
  `server/src/sessions/sessions.service.ts` (`setSessionWorktree`, `enableWorktree`,
  `remove`/`performRemove`, `mergeWorktree`, `mergeStatus`, `mergeWorktreeByLocation`,
  `reconcileWorktrees`, восстановление merge-job'ов при старте),
  `server/src/opencode/opencode.service.ts` (`deleteSession`),
  `server/src/opencode/harness-runner.service.ts` (`deleteSessionArtifacts`),
  шаблон мержа в настройках — `packages/language-core/src/index.cjs`,
  `server/src/languages/registry/project-settings.service.ts`,
  `server/src/sessions/sessions.controller.ts` (маршруты `POST`/`DELETE /sessions/:id/worktree`,
  `/sessions/:id/worktree/merge`, `/sessions/:id/worktree/merge-status` и сверка в
  `GET /sessions`), `server/src/sessions/dto/enable-worktree.dto.ts`,
  `server/src/sessions/dto/cancel-worktree.dto.ts`, `server/src/sessions/task-worktree.ts`,
  `server/src/worktrees/worktrees.controller.ts`,
  `server/src/worktrees/dto/merge-worktree.dto.ts` (`POST /worktrees/merge`),
  `server/src/entities/session.entity.ts` (`worktree`).
- CLI и окружение harness: `server/src/worktrees/dev-brain-cli.ts`,
  `server/src/opencode/opencode.service.ts` (`ensureCliShim`, проброс env в `run`, проверка и
  перенос `location.directory` сессии OpenCode в каталог прогона),
  `server/src/opencode/opencode-session-location.ts`, `server/src/opencode/harness-runner.service.ts`
  (`startRun`: cwd = `projectPath`), `server/src/opencode/harness-worker.ts` (диагностика cwd),
  `server/test/opencode-session-directory.test.ts`, `AGENTS.md` (fast-команда `merge`).
- Статус в списке/UI: `web/src/modules/sessions/sessionPresentation.ts` (`getSessionWorktreeOrigin`),
  `AiSessionsPanel.tsx`, `SessionDeleteConfirmDialog.tsx` (подтверждение удаления),
  `SessionPreview.tsx`, `SessionComposer.tsx` (тумблер включения/отмены),
  `web/src/modules/sessions/composerTaskState.ts` (предупреждения, план автопред-создания,
  состояние тумблера), `web/src/modules/workspace/pages/WorkspacePage.tsx` (бейдж-источник,
  автопред-создание/отмена, предупреждения над доком),
  `web/src/modules/sessions/store.ts` (`enableWorktree`, `cancelWorktree`, `worktreeBusy`,
  `worktreeErrors`, `mergeWorktree`, `session:updated.worktree`/`worktreeDisabled`),
  `web/src/shared/types.ts` (`SessionWorktree`, `ProjectTask.type/scope/hasBody`),
  `web/src/shared/api/client.ts` (`ApiError` со структурированными полями ошибок).
- Новая логика/команды Git — в `WorktreesService`; при изменении пути хранения или
  шаблона имени ветки обновите этот файл и `8-6` (там описан `projectPath` в job).
- Шаблон сообщения мержа и его подстановки — `worktree-commit-message.ts`,
  `DEFAULT_SETTINGS.git.worktreeCommitMessageTemplate` в `project-settings.service.ts`,
  схема `packages/language-core/src/index.cjs`.
