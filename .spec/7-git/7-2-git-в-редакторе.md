# Git-изменения в редакторе

Подсветка отличий текущего буфера от `HEAD` прямо в редакторе: gutter-маркеры, overview ruler,
hover-превью и навигация по изменениям. Сам режим коммита, staging и diff-вьюер описаны в
`.spec/7-git/7-1-режим-коммита.md`; редактор — в `.spec/5-редактор/5-1-редактор-кода.md`.
Общая логика и конфликты хоткеев — `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`.

## Функционал

- Для активного файла запрашивается содержимое из `HEAD`
  (`GET /api/projects/:id/git-head-content?path=...`); для `ignored`-файлов не запрашивается.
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
- В статус-баре — строка «Git: N изм.» или «нет изменений».
- Если файл не в Git-репозитории/нет в `HEAD` — изменений нет (новый файл показывается как
  полностью добавленный, если сервер вернул пустой `HEAD`).
- `MonacoDiffViewer` (read-only side-by-side diff) используется в режиме коммита, а не в
  самом редакторе.

## Карта кода

| Файл | Роль |
| --- | --- |
| `web/src/modules/editor/git/gitChanges.ts` | Построчный Myers diff (`maxD = 600`), `computeGitChangeBlocks` |
| `web/src/modules/editor/git/gitDecorations.ts` | Построение Monaco-декораций gutter/overview и hover-превью |
| `web/src/modules/editor/components/EditorArea.tsx` | Запрос `git-head-content`, пересчёт блоков, декорации, навигация, статус-бар «Git: N изм.» |
| `web/src/modules/editor/components/MonacoDiffViewer.tsx` | Read-only Monaco diff для `CommitDiffViewer` |
| `web/src/styles.css` | CSS-стили gutter-маркеров (`git-diff-added/modified/deleted-gutter`) |
| `web/src/app/layout/AppLayout.tsx` | Глобальный хоткей `Ctrl+Shift+Alt+стрелки`: `↑/↓` и `←/→` в редакторе → событие `dev-brain:git-change`, `←/→` вне редактора → ширина панелей |
| `server/src/projects/project-git.service.ts` | `getHeadFileContent`: `git show HEAD:<path>`, бинарность/отсутствие в HEAD |
| `server/src/projects/projects.controller.ts` | `GET /projects/:id/git-head-content?path=` |

## Как реализовано

1. При смене активного файла (или после сохранения/возврата фокуса) `EditorArea` вызывает
   `GET /projects/:id/git-head-content?path=<relativePath>`.
   Ответ: `{ isGitRepository, existsInHead, binary, content }`.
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
   HEAD-контент запрашивается заново.
5. `AppLayout` слушает `Ctrl+Shift+Alt+Arrow*`: `↑/↓` и `←/→` при фокусе в Monaco отправляют
   `CustomEvent('dev-brain:git-change', { detail: { direction: 'next' | 'prev' } })`; `EditorArea`
   переходит к следующему/предыдущему блоку и раскрывает позицию в редакторе. `←/→` вне
   редактора меняют ширину оглавления спецификации или сайдбара активной панели.
6. Статус-бар получает число блоков и показывает «Git: N изм.» / «нет изменений».

## Ограничения и не реализовано

- Diff считается с `HEAD`, а не с индексом или staged-версией; отдельной подсветки
  staged/unstaged в редакторе нет.
- При больших diff (`maxD > 600`) — грубая замена одним блоком.
- Удалённые строки не занимают virtual space; маркируется только строка-маркер.
- Нет inline-действий (откат отдельного блока, stage hunk) из gutter/hover.
- Нет отдельной панели Git/diff внутри `EditorArea` — только декорации и навигация.

## Где менять

- Алгоритм diff/блоки: `web/src/modules/editor/git/gitChanges.ts`.
- Декорации, hover, gutter-стили: `web/src/modules/editor/git/gitDecorations.ts`,
  `web/src/styles.css`.
- Запрос HEAD и интеграция/хоткей/статус-бар: `web/src/modules/editor/components/EditorArea.tsx`,
  `web/src/app/layout/AppLayout.tsx`.
- Серверная отдача содержимого HEAD: `server/src/projects/project-git.service.ts`
  (`getHeadFileContent`), `projects.controller.ts`.
