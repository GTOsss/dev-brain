# Многозадачность: отдельные ветки задач через git-worktree

Поддержка параллельной работы без конфликтов: задача может быть помечена флагом
`worktree`, и AI-сессия, запущенная по такой задаче, выполняется в отдельной git-ветке и
отдельном рабочем каталоге (git worktree). Сессия получает в списке отдельный статус
отдельной ветки, пока та не вмержена обратно в основную ветку проекта.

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
  помечается иконкой ветки (в компактном дереве — подписью «отдельная ветка»).
- Флаг означает: сессия, первое сообщение которой ссылается на эту задачу
  (`/.task-manager/...`), должна выполняться в отдельной ветке, а не в рабочей копии
  основной ветки.

### Создание отдельной ветки (worktree) для сессии

- При первом пользовательском сообщении в сессии `SessionsGateway.onSend` разбирает
  `origin.tasks` (уникальные токены `/.task-manager/...` из первого сообщения), через
  `TasksService.list` находит задачу и проверяет её `worktree: true`.
- Если флаг включён, сервер до запуска harness вызывает
  `WorktreesService.createForSession`:
  - определяет корень Git-репозитория, префикс папки проекта в репозитории и текущую ветку;
  - создаёт ветку `dev-brain/<taskId|session>-<первые 8 символов sessionId>` от текущей
    ветки (`git worktree add -b <branch> <worktreeDir> <baseBranch>`);
  - размещает worktree вне проекта в
    `<DATA_DIR>/worktrees/<projectId>/<sessionId>`;
  - возвращает `SessionWorktree`: `branch`, `path` (рабочий каталог проекта внутри
    worktree с учётом префикса подпапки), `baseBranch`, `taskId`, `createdAt`,
    `mergedAt: null`.
- Результат сохраняется в `sessions.worktree` (jsonb) через
  `SessionsService.setSessionWorktree`, владельцу рассылается
  `session:updated { sessionId, worktree }`.
- Дальше detached-воркер harness запускается с `projectPath = worktree.path` (OpenCode
  работает в каталоге worktree). Все последующие сообщения этой же сессии, пока ветка не
  вмержена (`mergedAt` пуст), тоже идут в `session.worktree.path`.
- После вмерживания (`mergedAt` заполнен) новые сообщения сессии снова выполняются в
  основном `project.path`.
- Если worktree создать нельзя (проект не Git-репозиторий, detached HEAD, нет коммитов),
  прогон не запускается: в чат сохраняется сообщение об ошибке
  (`Не удалось запустить harness: …`).

### Статус сессии в списке

- `describeSession` (`sessionPresentation.ts`) отдаёт `worktree`, `worktreeActive`
  (ветка есть и `mergedAt` пуст) и `worktreeMerged`.
- Пока ветка не вмержена, сессия в списке `AiSessionsPanel`:
  - получает фиолетовую точку-классификатор (`kind: 'worktree'`,
    `data-session-dot="worktree"`);
  - под заголовком/чипами показывает строку с иконкой ветки, именем ветки и меткой
    `· не вмержена` (`data-session-worktree="active"`);
  - в preview-тултипе (`SessionPreview`) показывает секцию «Отдельная ветка (worktree)»:
    ветка, статус, основная ветка, id задачи.
- После вмерживания строка становится приглушённой (`data-session-worktree="merged"`,
  метка `· вмержена`), фиолетовая точка исчезает.
- В списке задач/в preview задач у задачи с флагом показывается признак отдельной ветки.

### Вмерживание обратно в основную ветку

- В тулбаре активной AI-сессии (`WorkspacePage`) при активной ветке worktree показывается
  кнопка `<branch> · Вмержить`; после вмерживания — приглушённый бейдж
  `<branch> · вмержена`.
- Клик с подтверждением вызывает `POST /api/sessions/:id/worktree/merge`
  (`mergeWorktree` в сторе сессий). Кнопка недоступна во время активного прогона
  (`pending`) или операции merge.
- Сервер (`SessionsService.mergeWorktree` → `WorktreesService.merge`):
  1. проверяет, что сессия не выполняется (`session_runs` без завершения) и ветка ещё не
     вмержена;
  2. проверяет, что основная папка проекта всё ещё находится на `baseBranch` (иначе
     просит переключиться);
  3. если в worktree есть незакоммиченные изменения (`git status --porcelain`), делает
     `git add -A` и `git commit -m "Dev Brain: сессия «<title>»"`;
  4. проверяет наличие новых коммитов (`git rev-list --count <branch> ^HEAD`);
  5. выполняет `git merge --no-edit <branch>` в основной папке; при ошибке делает
     `git merge --abort`, оставляет worktree/ветку и возвращает текст ошибки;
  6. при успехе удаляет worktree (`git worktree remove --force`, fallback — `fs.rm` +
     `git worktree prune`) и ветку (`git branch -D <branch>`);
  7. обновляет `sessions.worktree`: `path: null`, `mergedAt: now`, сохраняет сессию,
     рассылает `session:updated { sessionId, worktree }` и возвращает
     `{ session, merge: { merged, branch, commitHash, committedChanges } }`.

## Карта кода

### Сервер

| Файл | Роль |
| --- | --- |
| `server/src/worktrees/worktrees.service.ts` | Создание worktree/ветки (`createForSession`), вмерживание с авто-коммитом и очисткой (`merge`), вызовы `git` |
| `server/src/worktrees/worktree.types.ts` | `SessionWorktree`, `WorktreeCreateInput`, `WorktreeMergeInput`, `WorktreeMergeResult` |
| `server/src/worktrees/worktrees.module.ts` | Модуль `WorktreesModule` (импортирует `HarnessModule`, экспортирует `WorktreesService`) |
| `server/src/entities/session.entity.ts` | Колонка `sessions.worktree` (jsonb `SessionWorktree \| null`) |
| `server/src/sessions/sessions.gateway.ts` | В `onSend`: `findWorktreeTask`, создание worktree на первом сообщении, выбор `runProjectPath`, `notifySessionWorktree`; fallback path в `recoverOrFailRun` |
| `server/src/sessions/sessions.service.ts` | `setSessionWorktree`, `mergeWorktree` (проверки, вызов `WorktreesService.merge`, сохранение `mergedAt`) |
| `server/src/sessions/sessions.controller.ts` | `POST /api/sessions/:id/worktree/merge` + broadcast `session:updated` |
| `server/src/sessions/sessions.module.ts` | Импорт `TasksModule` и `WorktreesModule` |
| `server/src/tasks/task-frontmatter.ts` | Разбор/сериализация `worktree`, `setTaskWorktreeInContent`, `TaskUpdateInput` |
| `server/src/tasks/local-task.provider.ts` | `update` задачи: смена статуса и/или точечная правка `worktree` в frontmatter |
| `server/src/tasks/task.types.ts` | `ProjectTask.worktree`, `TaskProvider.update` |
| `server/src/tasks/dto/create-task.dto.ts`, `dto/update-task.dto.ts` | Валидация `worktree?: boolean` (и опционального `status` в update) |
| `server/src/tasks/tasks.controller.ts`, `tasks.service.ts` | Проброс `PATCH /projects/:id/tasks/:taskId` в `TasksService.update` |
| `server/src/opencode/harness-runner.service.ts`, `harness-worker.ts` | Без изменений контракта: получают уже готовый `projectPath` (каталог worktree) в `job.json` |

### Клиент

| Файл | Роль |
| --- | --- |
| `web/src/shared/types.ts` | `ProjectTask.worktree`, `SessionWorktree`, `SessionWorktreeMergeResult`, `Session.worktree` |
| `web/src/modules/tasks/taskMeta.ts` | Клиентский разбор `worktree` из frontmatter, `applyTaskContentToMeta` |
| `web/src/modules/tasks/store.ts` | `setTaskWorktree`: сохранение буфера, `PATCH`, перечитывание модели из диска, обновление стора |
| `web/src/modules/tasks/components/TaskCardHeader.tsx` | Чекбокс «Отдельная ветка» (`data-task-worktree`) |
| `web/src/modules/tasks/components/SpecTaskTree.tsx` | Иконка/подпись отдельной ветки у задачи с `worktree: true` |
| `web/src/modules/sessions/sessionPresentation.ts` | `SessionDotKind` с `worktree`, `describeSession`: `worktree`/`worktreeActive`/`worktreeMerged`, точка `worktree` |
| `web/src/modules/sessions/components/AiSessionsPanel.tsx` | Строка ветки/статуса в списке (`data-session-worktree`) |
| `web/src/modules/sessions/components/SessionPreview.tsx` | Секция «Отдельная ветка (worktree)» в preview |
| `web/src/modules/sessions/store.ts` | Обработка `session:updated.worktree`, состояние `mergingWorktree`, действие `mergeWorktree` |
| `web/src/modules/workspace/pages/WorkspacePage.tsx` | Кнопка «Вмержить»/бейдж «вмержена» в тулбаре активной сессии |

## Контракты

### Данные

```ts
// sessions.worktree (jsonb) и Session.worktree
interface SessionWorktree {
  branch: string;
  path: string | null;        // рабочий каталог проекта в worktree; null после merge
  baseBranch: string | null;  // ветка, от которой создан worktree
  taskId: string | null;      // задача, чей флаг worktree включил режим
  createdAt: string;          // ISO
  mergedAt: string | null;    // ISO после вмерживания
}

// .task-manager/todo|done/<id>.md (frontmatter) и ProjectTask
worktree: boolean; // по умолчанию false; в YAML: worktree: true|false
```

Расположение файлов: worktree — `<DATA_DIR>/worktrees/<projectId>/<sessionId>` (вне
папки проекта, чтобы не попадать в файловый индекс и не конфликтовать с рабочими
каталогами). Ветка — `dev-brain/<taskId|session>-<sessionId[0..8]>`, при коллизии имени
добавляется суффикс `-2`, `-3`, …

### REST (`/api`, JWT)

| Метод и путь | Назначение |
| --- | --- |
| `PATCH /projects/:id/tasks/:taskId` | `{ status?: 'todo' \| 'done', worktree?: boolean }` — обновить статус и/или флаг worktree задачи; возвращает `ProjectTask` |
| `POST /sessions/:id/worktree/merge` | Вмержить ветку worktree в основную ветку и удалить worktree/ветку; `{ session: Session, merge: { merged: true, branch, commitHash, committedChanges } }`. Ошибки: `400` — нет/уже вмержена ветка, активный прогон, не та ветка в основной папке, конфликт merge, отсутствие Git-репозитория |
| `GET /sessions?projectId=` | Сессии проекта теперь включают `worktree: SessionWorktree \| null` |

### Socket.IO

- `session:updated { sessionId, worktree?: SessionWorktree | null }` — сервер рассылает
  владельцу в комнату `user:<ownerId>` после создания worktree (`onSend`) и после
  вмерживания (`POST /sessions/:id/worktree/merge`). Клиент обновляет сессию в списке,
  если поле `worktree` пришло.

## Как реализовано

### Флаг задачи

- `TaskFrontmatterData.worktree` разбирается из YAML: `true`/строка `'true'` → `true`,
  иначе `false`. `serializeNewTaskFile` пишет `worktree: true`, если поле передано при
  создании (по умолчанию строка не пишется).
- `setTaskWorktreeInContent(content, worktree)` в `task-frontmatter.ts` сохраняет переводы
  строк (`\r\n`/`\n`) и остальные поля frontmatter: находит строку `worktree:` и заменяет
  её, либо вставляет перед закрывающим `---`; если frontmatter отсутствует и флаг
  включается — добавляет минимальный frontmatter `--- / worktree: true / ---`. При
  снятии флага без frontmatter файл не меняется.
- `LocalTaskProvider.update` сначала при необходимости переносит файл между `todo/` и
  `done/` (`409 TASK_EXISTS` при существующей цели), затем при изменении `worktree`
  переписывает файл тем же путём.
- Клиент `setTaskWorktree` в `tasks/store.ts`: если файл задачи открыт в редакторе, перед
  `PATCH` сохраняет буфер (`documentService.saveUri`; при конфликте показывает ошибку и
  не продолжает), после `PATCH` обновляет задачу в сторе и перечитывает модель из диска
  (`documentService.reloadFromDisk`), сохраняя `title` вкладки.
- При живой правке md-файла `TasksMainView` → `applyLiveTaskContent` →
  `applyTaskContentToMeta` подхватывает `worktree` из буфера и обновляет шапку/дерево.

### Создание worktree в `onSend`

- `SessionsGateway.onSend` на первом сообщении (`isFirstUserMessage`) вычисляет `origin`
  через `buildSessionOrigin(content)` (сохраняет его как раньше). Внутри запускает
  `findWorktreeTask(user.id, project.id, origin.tasks)`: извлекает id задач из токенов
  `/.task-manager/.../<id>.md`, вызывает `TasksService.list` и возвращает первую задачу с
  `worktree: true`.
- Если задача найдена, вызывается `WorktreesService.createForSession({ sessionId,
  projectId, projectPath: project.path, taskId })`. Результат пишется в БД, в
  `session.worktree`, рассылается `session:updated`, и `job.projectPath` получает
  `worktree.path`.
- Ветка создаётся от `symbolic-ref --short HEAD` в корне репозитория командой
  `git worktree add -b <branch> <worktreeRoot> <baseBranch>`; перед этим проверяются
  `rev-parse --is-inside-work-tree`, наличие `HEAD`, отказ от detached HEAD. При ошибке
  каталог worktree удаляется, наружу бросается `BadRequestException` с текстом git-ошибки.
- `runProjectPath` для первого прогона — путь worktree; для последующих сообщений, если
  `session.worktree` есть и `mergedAt` пуст, `runProjectPath = session.worktree.path`;
  если `mergedAt` заполнен — `project.path`. При отсутствии каталога worktree (удалили
  вручную) прогон падает с понятным сообщением.
- `recoverOrFailRun` при отсутствии `job.projectPath` сначала пробует
  `session.worktree.path`, затем `project.path`.

### Вмерживание

- `SessionsController.mergeWorktree` (`POST /sessions/:id/worktree/merge`,
  `HttpCode(200)`) вызывает `SessionsService.mergeWorktree` и затем
  `gateway.notifySessionWorktree(user.id, id, session.worktree)`.
- `WorktreesService.merge` работает с основной папкой проекта (`projectPath`):
  - проверяет существование ветки (`rev-parse --verify refs/heads/<branch>`) и текущую
    ветку основной папки (`symbolic-ref --short HEAD`); при `baseBranch` и несовпадении
    бросает `BadRequestException` с просьбой переключиться;
  - находит корень worktree через `git -C <worktree.path> rev-parse --show-toplevel`;
  - авто-коммит: `git add -A` + `git commit -m <commitMessage>` в worktree, если
    `git status --porcelain` не пуст;
  - `git rev-list --count <branch> ^HEAD` — если 0, merge не нужен (ветка уже является
    предком HEAD), worktree и ветка просто очищаются;
  - `git -c core.editor=true merge --no-edit <branch>`; при ошибке `git merge --abort`
    (worktree и ветка остаются), ошибка возвращается в UI через `error` в сторе сессий;
  - очистка `git worktree remove --force <worktreeRoot>` (fallback `fs.rm` +
    `git worktree prune`) и `git branch -D <branch>`; ошибки очистки после успешного
    merge не отменяют результат.
- `SessionsService.mergeWorktree` проверяет `findActiveRunBySession(sessionId)` — при
  активном прогоне merge запрещён. После успеха обновляет `session.worktree`:
  `{ ...worktree, path: null, mergedAt: new Date().toISOString() }` и сохраняет сессию.
- Клиент `mergeWorktree` в `web/src/modules/sessions/store.ts` поднимает флаг
  `mergingWorktree`, шлёт POST, заменяет сессию ответом и сбрасывает ошибку; при ошибке
  пишет текст в `error` (показывается в чате/панели).

### UI

- `TaskCardHeader`: кнопка-чекбокс `role="checkbox"` с `aria-checked={task.worktree}`,
  стили фиолетовые при включении, подсказка объясняет режим. При переключении вызывает
  `setTaskWorktree(task.id, !task.worktree)`.
- `SpecTaskTree`: в полном дереве у задачи с `worktree` — фиолетовая иконка `GitBranch`
  с подсказкой; в компактном `TasksPanel`/`session` дереве в подписи добавляется
  «· отдельная ветка».
- `sessionPresentation.ts`: `DOT_WORKTREE` (фиолетовая точка `bg-violet-400`,
  label «Отдельная ветка (не вмержена)») добавляется в `dots` только при
  `worktree && !mergedAt`. `chips`/`dots` остальных типов не меняются.
- `AiSessionsPanel`: под `SessionChips` рендерит строку ветки; `data-session-worktree`
  равен `active`/`merged`. Preview-тултип `SessionPreview` получает `presentation.worktree`
  и показывает секцию с веткой, статусом, `baseBranch` и `taskId`; в списке задач
  добавляет пометку «отдельная ветка».
- `WorkspacePage`: в тулбаре активной сессии при `worktree && !mergedAt` — кнопка с
  `window.confirm` (описание авто-коммита и удаления), disabled при `pending` или
  `mergingWorktree`, показывает `Loader2` при выполнении; при `mergedAt` — приглушённый
  бейдж «вмержена».

## Ограничения и не реализовано

- Один worktree на сессию: ветка создаётся только по первому сообщению, если задача в
  нём имеет `worktree: true`; после вмерживания повторно worktree в той же сессии не
  создаётся (нужна новая сессия). Если первое сообщение не содержит токена задачи,
  режим не включится задним числом.
- Удаление сессии не останавливает detached-воркер и не удаляет активный worktree/ветку
  (ветка и каталог в `<DATA_DIR>/worktrees` остаются; очистить можно вручную).
- Merge не делает `push`, не разрешает конфликты и не спрашивает выбор стратегии: при
  конфликте выполняется `merge --abort`, ветка и worktree сохраняются; пользователь
  разрешает конфликт вручную и повторяет merge.
- Авто-коммит включает все изменения worktree, включая неотслеживаемые файлы (по
  правилам `.gitignore` проекта); пустые/неотслеживаемые служебные файлы в worktree не
  исключаются специально.
- В основной папке в момент merge не должно быть незакоммиченных изменений тех же
  файлов (git вернёт ошибку и merge откатится); также требуется, чтобы основная папка
  была на той же ветке `baseBranch`, от которой создавался worktree.
- Нет UI для ручного создания/удаления worktree, переключения ветки, выбора базовой
  ветки или имени ветки; Git-панель по-прежнему не управляет ветками (см. 7-1).
- При недоступном Git или отсутствии коммитов/ветки/DATA_DIR создание worktree
  завершается ошибкой, сессия остаётся в основном проекте без отдельной ветки.

## Где менять

- Флаг задачи и его хранение: `server/src/tasks/task-frontmatter.ts`
  (`worktree`, `setTaskWorktreeInContent`, `TaskUpdateInput`),
  `server/src/tasks/local-task.provider.ts` (`update`), `server/src/tasks/task.types.ts`,
  DTO `server/src/tasks/dto/*`, `web/src/modules/tasks/taskMeta.ts`,
  `web/src/modules/tasks/store.ts` (`setTaskWorktree`),
  `web/src/modules/tasks/components/TaskCardHeader.tsx`, `SpecTaskTree.tsx`.
- Создание/вмерживание worktree: `server/src/worktrees/worktrees.service.ts`
  (`createForSession`, `merge`), `server/src/worktrees/worktree.types.ts`,
  `server/src/sessions/sessions.gateway.ts` (`onSend`, `findWorktreeTask`,
  `notifySessionWorktree`), `server/src/sessions/sessions.service.ts`
  (`setSessionWorktree`, `mergeWorktree`), `server/src/sessions/sessions.controller.ts`
  (маршрут merge), `server/src/entities/session.entity.ts` (`worktree`).
- Статус в списке/UI: `web/src/modules/sessions/sessionPresentation.ts`,
  `AiSessionsPanel.tsx`, `SessionPreview.tsx`, `web/src/modules/workspace/pages/WorkspacePage.tsx`,
  `web/src/modules/sessions/store.ts` (`mergeWorktree`, `session:updated.worktree`),
  `web/src/shared/types.ts` (`SessionWorktree`).
- Новая логика/команды Git — в `WorktreesService`; при изменении пути хранения или
  шаблона имени ветки обновите этот файл и `8-6` (там описан `projectPath` в job).
