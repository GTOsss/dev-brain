# История Git

Отдельное окно IDE «История Git» (хоткей `Alt+9` и кнопка History в activity bar):
список коммитов репозитория, детали выбранного коммита (hash, автор, дата, сообщение) и
состав его изменений — список файлов и diff выбранного файла. Режим коммита (`Ctrl+K`) описан
в `.spec/7-git/7-1-режим-коммита.md`, подсветка изменений в редакторе — в
`.spec/7-git/7-2-git-в-редакторе.md`.

Связанные спеки: `.spec/4-рабочая-область/4-рабочая-область.md` (панель, сайдбар, главная
область, `sidebarWidths`), `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md` (хоткеи и конфликты).

## Функционал

- Вход: `Alt+9` (только при открытом проекте) — открывает панель `history` и ставит фокус в
  список коммитов; повторное нажатие при фокусе в списке скрывает сайдбар (`togglePanel`);
  кнопка History в activity bar — открывает/скрывает панель и фокусирует список. Кнопка
  `disabled` без активного проекта. Панель — элемент `WorkspacePanel` (`explorer | ai | tasks |
  commit | history`), её активное состояние и `sidebarVisible` сохраняются как у обычных панелей.
- Сайдбар `GitHistoryPanel`: заголовок с веткой (`branch`/`detached @ hash`), кнопки обновления
  (`F5`) и закрытия (`Esc`); список коммитов (`role="listbox"`, `[data-git-history-list="true"]`)
  показывает `shortHash`, subject, автора, короткую дату, метку `merge` и первую ref-декорацию;
  выбранный коммит подсвечивается.
- Главная область `GitHistoryMainView` (при `activePanel === 'history' && sidebarVisible`):
  шапка выбранного коммита (subject, тело сообщения, `shortHash`/полный hash с кнопкой
  копирования, автор, дата, родители, метка `merge`, refs) и две колонки: список изменённых
  файлов коммита (`[data-git-history-files="true"]`, статус `A/M/D/R/...`, переименование
  `oldPath → path`) и diff выбранного файла (`GitDiffViewer`: текстовые hunks с лимитами и
  переключатель «Monaco Diff» через `git-commit-diff-contents`).
- Навигация по списку коммитов: `↑/↓`, `PageUp/PageDown`, `Home/End` (шаг страницы —
  `listKeyboard.ts`) меняют выбранный коммит и обновляют файлы/diff, фокус остаётся в списке;
  `Enter` — перевести фокус в список файлов коммита; `Space` — перечитать файлы и diff
  выбранного коммита; `Esc` — скрыть панель (в главной области `Esc` сначала возвращает фокус
  в список коммитов); `F5` — принудительно обновить историю и выбранный коммит. В списке файлов
  работают `↑/↓`, `PageUp/PageDown`, `Home/End`.
- Состояния: загрузка, ошибка с кнопкой «Повторить», «Проект не является Git-репозиторием»
  (история недоступна, инициализация — в режиме коммита), «В репозитории пока нет коммитов»
  (репозиторий без HEAD), пустой список файлов (коммит без изменений/merge без отличий от
  первого родителя), бинарные и слишком большие файлы (сообщения/notice).
- Пагинация: первые 50 коммитов, кнопка «Показать ещё» внизу списка догружает следующую
  порцию (`skip = commits.length`, `hasMore`).
- Обновление списка: при открытии панели и смене проекта (`openHistory` в `AppLayout`),
  по `F5`/кнопке, тихим опросом раз в 5 с и по `focus`/`visibilitychange`, пока панель открыта
  и окно видимо, а также `syncAfterCommit(projectId)` из `useGitCommitStore.commit` после
  успешного коммита (если история открыта для того же проекта). При тихом обновлении
  выбранный коммит и выбранный файл сохраняются, если ещё существуют.
- `Ctrl/Cmd+Alt+Z` при фокусе вне списка коммитов (например, в списке файлов коммита)
  откатывает **локальные** изменения выбранного файла в рабочей копии через общую модалку
  подтверждения (см. `.spec/7-git/7-1-режим-коммита.md`,
  `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`); действия над самими коммитами
  (revert/reset/checkout) не выполняются.
- Ширина сайдбара — `sidebarWidths.history` (по умолчанию 288, диапазон 200–560), меняется
  `Ctrl/Cmd+Shift+Alt+←/→` (фокус в списке коммитов считается списком сайдбара) и хранится в
  `.dev-brain/settings.json` (секция `workspace.sidebarWidths.history`) с кэшем в
  `localStorage['dev-brain:sidebar-widths']`.
- Клиентский стор `useGitHistoryStore` (zustand): `history`, `selectedHash`, `files`,
  `activePath`, `diff`, состояния загрузки/ошибок; счётчики запросов `historyRequestSeq`,
  `filesRequestSeq`, `diffRequestSeq` отбрасывают устаревшие ответы (смена проекта/коммита/
  файла во время запроса).

## REST-контракт (`/api`, JWT, `AuthGuard`)

| Метод и путь | Назначение |
| --- | --- |
| `GET /projects/:id/git-history?limit=&skip=` | `ProjectGitHistory`: `{ isGitRepository, hasHead, branch, detached, commits: [{ hash, shortHash, authorName, authorEmail, authorDate, commitDate, subject, body, parents[], refs[], isMerge }], hasMore, limit, skip }`; `limit` по умолчанию 50, максимум 200; `skip` ≥ 0; `HEAD` |
| `GET /projects/:id/git-commit-files?hash=` | `ProjectGitCommitFiles`: `{ isGitRepository, hash, files: [{ path, oldPath?, status }] }`; `status` — `modified/added/deleted/renamed/conflict`, пути относительно папки проекта |
| `GET /projects/:id/git-commit-diff?hash=&path=` | `ProjectGitFileDiff`: `{ path, oldPath?, status, binary, truncated, additions, deletions, hunks: [{ header, oldStart, newStart, lines }], notice }` — diff файла коммита |
| `GET /projects/:id/git-commit-diff-contents?hash=&path=` | `ProjectGitCommitDiffContents`: `{ path, oldPath?, status, binary, truncated, oldContent, newContent, notice }` — версии файла «родитель → коммит» для Monaco Diff |

Типы продублированы в `web/src/shared/types.ts` (`ProjectGitHistory`,
`ProjectGitHistoryCommit`, `ProjectGitCommitFileEntry`, `ProjectGitCommitFiles`,
`ProjectGitCommitDiffContents`). Ошибки: `400` — неверный хеш/путь или git-ошибка, `404` —
коммит или файл в коммите не найдены.

## Карта кода

Сервер:

| Файл | Роль |
| --- | --- |
| `server/src/projects/projects.controller.ts` | `GET /projects/:id/git-history`, `git-commit-files`, `git-commit-diff`, `git-commit-diff-contents` под `AuthGuard` |
| `server/src/projects/project-git.service.ts` | `getHistory`, `getCommitFiles`, `getCommitFileDiff`, `getCommitFileDiffContents`; `resolveCommit`, `listCommitFilesInternal`, парсеры `parseHistoryLog`, `parseNameStatusZ`, лимиты истории/содержимого |

Клиент:

| Файл | Роль |
| --- | --- |
| `web/src/modules/git/historyStore.ts` | `useGitHistoryStore`: загрузка истории/файлов/diff, пагинация, выбор коммита/файла, `refresh`, `syncAfterCommit`, sequence-защита |
| `web/src/modules/git/historyFormat.ts` | `formatGitCommitDate`, `formatGitCommitDateTime` |
| `web/src/modules/git/components/GitHistoryPanel.tsx` | Сайдбар: шапка с веткой, список коммитов, клавиатура (`↑/↓/PageUp/PageDown/Home/End`, `Enter`, `Space`, `Esc`, `F5`), «Показать ещё», пустые состояния |
| `web/src/modules/git/components/GitHistoryMainView.tsx` | Главная область: шапка коммита, копирование hash, список файлов коммита, `GitDiffViewer`, `Esc`/`F5`, тихий опрос |
| `web/src/modules/git/components/GitDiffViewer.tsx` | Общий просмотр diff одного файла (hunks + переключатель Monaco Diff), используется историей и режимом коммита |
| `web/src/modules/git/components/CommitDiffViewer.tsx` | Тонкая обёртка `GitDiffViewer` над `useGitCommitStore` |
| `web/src/modules/git/components/CommitChangesPanel.tsx` / `CommitMainView.tsx` | Режим коммита (`Ctrl+K`), не изменён по поведению |
| `web/src/modules/editor/components/MonacoDiffViewer.tsx` | Read-only side-by-side Monaco diff |
| `web/src/modules/workspace/store.ts` | `WorkspacePanel` включает `'history'`; `sidebarWidths.history`, `REGULAR_PANELS`/`SIDEBAR_PANELS` |
| `web/src/modules/workspace/pages/WorkspacePage.tsx` | Показ `GitHistoryMainView` при `activePanel === 'history' && sidebarVisible` (после режима коммита) |
| `web/src/app/layout/AppLayout.tsx` | Кнопка History в activity bar, `Alt+9`, синхронизация `openHistory/closeHistory`, рендер `GitHistoryPanel`, фокус списка, ширина сайдбара |
| `web/src/shared/types.ts` | Типы REST-ответов истории |

## Как реализовано

- `getHistory`: проверяет `git rev-parse --is-inside-work-tree`, наличие `HEAD`
  (`rev-parse --verify HEAD`) и ветку (`symbolic-ref --short HEAD`, fallback — короткий hash
  с `detached`). При отсутствии репозитория возвращает `isGitRepository: false`, без коммитов —
  `hasHead: false`. Коммиты читаются `git log -z --skip=N -n limit+1 --format=<поля>` с
  разделителями `\x1f` (hash, shortHash, authorName, authorEmail, authorDate `%aI`,
  commitDate `%cI`, parents `%P`, decorations `%D`, subject `%s`, body `%b`); лишняя запись
  определяет `hasMore`. `isMerge = parents.length > 1`.
- `resolveCommit`: валидирует хеш (`4–64` hex-символа), проверяет репозиторий и
  `rev-parse --verify <hash>^{commit}`, получает родителей (`rev-list --parents -n 1`) и
  `--show-prefix` проекта.
- `listCommitFilesInternal`: `git diff-tree --no-commit-id -r -M --name-status -z <parent> <hash>`
  для обычных и merge-коммитов (merge сравнивается с первым родителем), для корневого —
  `--root <hash>`. Статусы `A/M/D/R/C/T/U` мапятся в `GitFileStatus`; для проекта в подпапке
  репозитория пути фильтруются по префиксу и приводятся к относительным путям проекта.
- `getCommitFileDiff`: для файла из списка коммита запускает
  `git diff --unified=3 <parent> <hash> -- <paths>` (для корневого — `git show --format= ...
  <hash> -- <path>`), для переименования передаёт оба пути; парсит существующим
  `parseUnifiedDiff` (бинарники по `Binary files ... differ`/`GIT binary patch`, обрезка на
  2 МБ символов с `notice`, таймаут 15 с, `maxBuffer` 32 МБ, `--no-ext-diff`).
- `getCommitFileDiffContents`: размер версии проверяется `git cat-file -s <rev>:<path>`; файлы
  больше 2 МБ не читаются (`truncated: true`), содержимое — `git show <parent>:<oldPath>` и
  `git show <hash>:<path>`; NUL-байт помечает файл бинарным (содержимое пустое), строки длиннее
  2 МБ символов обрезаются (файлы больше 16 МБ не читаются); для добавленных/удалённых файлов
  отсутствующая сторона — пустая.
- `GitDiffViewer` вынесен из `CommitDiffViewer` в общий компонент с пропсами `diff`, `diffError`,
  `loadContents`, `resetKey`; `CommitDiffViewer` и `GitHistoryMainView` используют один и тот же
  рендер hunks и Monaco-переключение. `GitHistoryMainView` сбрасывает Monaco-режим по
  `resetKey = <selectedHash>:<activePath>`.
- `useGitHistoryStore`: запросы `git-history`, `git-commit-files`, `git-commit-diff` защищены
  счётчиками; при смене выбранного коммита старые ответы отбрасываются, автоматически
  выбирается первый файл и грузится его diff. При `refresh`/тихом обновлении выбранный файл
  сохраняется (`loadCommitFiles({ preserveActivePath: true })`), а diff перезагружается тихо.
- `AppLayout` синхронизирует стор с оболочкой: при открытой панели и активном проекте вызывает
  `openHistory(projectId)` (если проект/состояние не совпадают), иначе `closeHistory()`;
  без активного проекта панель `history` сбрасывается на `explorer`.

## Ограничения

- Действия над коммитами (revert/reset/checkout) отсутствуют; `Ctrl+Alt+Z` работает только с
  локальными изменениями выбранного файла в рабочей копии (см. выше и 7-1).
- История читается только с `HEAD` (текущая ветка); отдельных списков по веткам/тегам и
  поиска/фильтра по автору, дате или файлу нет.
- Merge-коммиты показываются как diff с первым родителем (не combined diff), поэтому файлы
  изменений самого merge-конфликта относительно второго родителя не видны.
- Нет действий над коммитами (checkout, revert, reset, cherry-pick, создание веток/тегов) и
  перехода к файлу/строке в рабочей копии или blame из истории.
- Нет Speed Search по коммитам и drag/resize-разделителя списка файлов (ширина колонки файлов
  фиксированная — 18rem).
- Лимиты: страница истории 50 коммитов (`limit` ≤ 200), diff — 2 МБ символов, содержимое
  файла для Monaco — 2 МБ символов (файлы больше 16 МБ не читаются; больше — `truncated`/notice),
  бинарные файлы не отображаются.
- Тихий опрос — раз в 5 с только при открытой и видимой панели; файлового watcher нет.

## Где менять

- Новые git-запросы истории: `server/src/projects/project-git.service.ts` +
  `projects.controller.ts` (+ тип в `web/src/shared/types.ts`).
- Состояние/загрузка истории: `web/src/modules/git/historyStore.ts`.
- UI списка коммитов: `web/src/modules/git/components/GitHistoryPanel.tsx`; детали коммита —
  `GitHistoryMainView.tsx`; рендер diff — `GitDiffViewer.tsx`.
- Вход/панель/хоткей/ширина: `AppLayout.tsx`, `workspace/store.ts`, `WorkspacePage.tsx`,
  схема `packages/language-core/src/index.cjs` и дефолты `project-settings.service.ts`.
