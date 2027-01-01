# Git-изменения в редакторе

Подсветка отличий текущего буфера от `HEAD` прямо в редакторе: gutter-маркеры, overview ruler,
hover-превью и навигация по изменениям. Работает в основной области редактора (`EditorArea`,
включая файлы задач `.task-manager/**`) и в исходнике спецификации (`SpecSourceEditor`).
Сам режим коммита, staging и diff-вьюер описаны в
`.spec/7-git/7-1-режим-коммита.md`; редактор — в `.spec/5-редактор/5-1-редактор-кода.md`.
Общая логика и конфликты хоткеев — `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`.

## Функционал

- Для активного файла в `EditorArea` и для открытой модели файла спецификации в `SpecMainView`
  запрашивается содержимое из `HEAD` (`GET /api/projects/:id/git-head-content?path=...`); для
  `ignored`-файлов (включая пути внутри ignored-каталога) не запрашивается.
- Блоки изменений считаются inline-Myers diff между `HEAD` и текущим буфером (независимо от
  индекса/рабочего дерева); дебаунс пересчёта 180 мс при вводе и при возврате фокуса окна.
- В gutter отображаются маркеры: добавлено (зелёный), изменено (синий), удалено (красный);
  они же дублируются на overview ruler.
- Hover над изменением показывает превью исходных (HEAD) и текущих строк: до 20 строк, строки
  обрезаются до 160 символов, удалённые строки показываются маркером `~~~`.
- Переход по изменениям: `Ctrl+Shift+Alt+стрелки` — `Down`/`Right` к следующему,
  `Up`/`Left` к предыдущему (событие `dev-brain:git-change` из `AppLayout`). Вне фокуса
  Monaco-редактора `Ctrl+Shift+Alt+←/→` отданы изменению ширины панелей (см.
  `.spec/4-рабочая-область/4-рабочая-область.md`); `↑/↓` работают всегда.
- В статус-баре `EditorArea` и в шапке `SpecMainView` — строка «Git: N изм.» или
  «нет изменений».
- `Ctrl/Cmd+Alt+Z` при фокусе в редакторе откатывает локальные изменения активного файла
  (общая модалка подтверждения и механизм — `.spec/7-git/7-1-режим-коммита.md`); подсказка
  про хоткей есть в `title` индикатора Git.
- В дереве спецификации и задач (`SpecTaskTree`) изменённые файлы дополнительно подсвечиваются
  Git-статусами, как в дереве проекта (`Alt+1`).
- Если файл не в Git-репозитории/нет в `HEAD` — изменений нет (новый файл показывается как
  полностью добавленный, если сервер вернул пустой `HEAD`).
- `MonacoDiffViewer` (read-only side-by-side diff) используется в режиме коммита, а не в
  самом редакторе.

## Карта кода

| Файл | Роль |
| --- | --- |
| `web/src/modules/editor/git/gitChanges.ts` | Построчный Myers diff (`maxD = 600`), `computeGitChangeBlocks` |
| `web/src/modules/editor/git/gitDecorations.ts` | Построение Monaco-декораций gutter/overview и hover-превью |
| `web/src/modules/editor/git/useGitDecorations.ts` | Общий React-хук: запрос `git-head-content`, пересчёт блоков (дебаунс 180 мс), декорации модели, перезапрос HEAD при фокусе окна, навигация `navigateChange`; очищает свои декорации при смене файла/закрытии модели/размонтировании |
| `web/src/modules/editor/components/EditorArea.tsx` | Использует `useGitDecorations`, навигация по событию `dev-brain:git-change`, статус-бар «Git: N изм.» |
| `web/src/modules/spec/components/SpecMainView.tsx` | Вызывает `useGitDecorations` для открытой модели файла спецификации (включая режим «Превью») и показывает число Git-изменений в шапке |
| `web/src/modules/spec/components/SpecSourceEditor.tsx` | Исходник файла спецификации: `glyphMargin`/`overviewRulerLanes`, навигация по `dev-brain:git-change` через `navigateGitChange` из `useGitDecorations` (декорации уже навешены на модель) |
| `web/src/modules/editor/components/MonacoDiffViewer.tsx` | Read-only Monaco diff для `CommitDiffViewer` |
| `web/src/styles.css` | CSS-стили gutter-маркеров (`git-diff-added/modified/deleted-gutter`) |
| `web/src/app/layout/AppLayout.tsx` | Глобальный хоткей `Ctrl+Shift+Alt+стрелки`: `↑/↓` и `←/→` в редакторе → событие `dev-brain:git-change`, `←/→` вне редактора → ширина панелей; `Ctrl+Alt+Z` в редакторе → откат активного файла (`resolveRollbackTarget`/`GitRollbackConfirmDialog`) |
| `server/src/projects/project-git.service.ts` | `getHeadFileContent`: `git show HEAD:<path>`, бинарность/отсутствие в HEAD |
| `server/src/projects/projects.controller.ts` | `GET /projects/:id/git-head-content?path=` |
| `web/src/modules/editor/documents/documentService.ts` | `prepareForRollback`/`syncAfterRollback` — отмена автосохранения, перечитывание открытых моделей и закрытие вкладок удалённых файлов после отката |

## Как реализовано

1. При смене активного файла (или после сохранения/возврата фокуса) `useGitDecorations` вызывает
   `GET /projects/:id/git-head-content?path=<relativePath>`.
   Ответ: `{ isGitRepository, existsInHead, binary, content }`. Хук общий для `EditorArea` и
   `SpecMainView`: модель берётся из `editorModelService`, для ignored-путей запрос не идёт.
2. `computeGitChangeBlocks(headContent, currentContent)` в `gitChanges.ts` считает построчный
   Myers diff. При превышении лимита `maxD = 600` возвращается один блок замены. Блоки имеют
   тип `added | modified | deleted` и диапазоны строк в текущем/исходном тексте.
3. `gitDecorations.ts` превращает блоки в Monaco-декорации:
   - `glyphMargin` с классами `git-diff-added-gutter` / `git-diff-modified-gutter` /
     `git-diff-deleted-gutter`;
   - `overviewRuler`;
   - hover-сообщения с исходными и текущими строками (до 20 строк по 160 символов).
   Удалённые строки маркируются на предыдущей строке (в этой реализации — одной строкой-маркером,
   без virtual-space diff).
4. Пересчёт запускается по `onDidChangeModelContent` с дебаунсом 180 мс; при возврате фокуса окна
   и при переоткрытии модели HEAD-контент запрашивается/пересчитывается заново.
5. `AppLayout` слушает `Ctrl+Shift+Alt+Arrow*`: `↑/↓` и `←/→` при фокусе в Monaco отправляют
   `CustomEvent('dev-brain:git-change', { detail: { direction: 'next' | 'prev' } })`; и
   `EditorArea`, и `SpecSourceEditor` переходят к следующему/предыдущему блоку и раскрывают
   позицию в редакторе. `←/→` вне редактора меняют ширину оглавления спецификации или сайдбара
   активной панели.
6. Статус-бар `EditorArea` получает число блоков; `SpecMainView` использует `useGitDecorations`
   для модели открытого файла и показывает «Git: N изм.» / «нет изменений» в шапке, а
   `SpecSourceEditor` только отдаёт свой экземпляр Monaco для навигации.
7. Git-статусы дерева спецификации/задач (`SpecTaskTree`) строятся из `useFileTreeStore.gitEntries`
   через `buildGitTreeLookup`/`resolvePathGitStatus` и визуал `getGitStatusVisual`; обновляются по
   `F5`, фокусу и polling панели задач, а `AppLayout` инициализирует Git-статусы и без
   смонтированного `ProjectExplorer`.

## Ограничения и не реализовано

- Diff считается с `HEAD`, а не с индексом или staged-версией; отдельной подсветки
  staged/unstaged в редакторе нет.
- При больших diff (`maxD > 600`) — грубая замена одним блоком.
- Удалённые строки не занимают virtual space; маркируется только строка-маркер.
- Нет inline-действий (откат отдельного блока, stage hunk) из gutter/hover.
- Нет отдельной панели Git/diff внутри `EditorArea` — только декорации и навигация.
- В режиме «Превью» `SpecMainView` маркеры Git не видны (исходник Monaco не смонтирован),
  но декорации навешиваются на модель и счётчик в шапке работает; при переключении в
  «Исходник»/«Оба» маркеры уже на месте.

## Где менять

- Алгоритм diff/блоки: `web/src/modules/editor/git/gitChanges.ts`.
- Декорации, hover, gutter-стили: `web/src/modules/editor/git/gitDecorations.ts`,
  `web/src/styles.css`.
- Запрос HEAD и интеграция/хоткей/статус-бар: `web/src/modules/editor/git/useGitDecorations.ts`,
  `web/src/modules/editor/components/EditorArea.tsx`,
  `web/src/modules/spec/components/SpecMainView.tsx`,
  `web/src/modules/spec/components/SpecSourceEditor.tsx`,
  `web/src/app/layout/AppLayout.tsx`.
- Серверная отдача содержимого HEAD: `server/src/projects/project-git.service.ts`
  (`getHeadFileContent`), `projects.controller.ts`.
