---
name: Merge
description: Пакетный и одиночный мерж worktree-сессий через штатный Dev Brain CLI/API — без ручного git, с разрешением merge-конфликтов и продолжением batch
---

# Мерж worktree-веток (штатный путь Dev Brain)

Никогда не выполняй ручной `git merge`, `git worktree remove`, `git branch -d` и не
разрешай конфликты в основной рабочей копии вручную: мерж, авто-коммит незакоммиченных
изменений worktree, squash-коммит, очистка worktree/ветки/ссылки снимка и обновление
статусов — ответственность сервера Dev Brain.

## Когда что использовать

- **Одна сессия** — `dev-brain worktree merge [--session <id>] [--branch <name>] [--cwd <dir>]`
  (из каталога worktree сессия определяется сама; из основного проекта — укажи
  `--session <id>` или `--branch <name>`).
- **Все активные worktree-сессии проекта** — `dev-brain worktree merge-all --json`
  (короткая форма `dev-brain merge-all`). Из каталога worktree проект определяется по
  текущему каталогу; при необходимости укажи `--project <id>`, `--session <id>` (можно
  несколько раз) или `--cwd <dir>`.
- Перед пакетным мержем можно посмотреть список активных веток:
  `GET /api/worktrees/pending?projectId=<id>` — вернёт `sessionId`, `title`, `branch`,
  `baseBranch`, `taskId`, `createdAt`, `hasChanges`, `hasConflicts`, `conflicts`,
  `existingConflictId`.

## Регламент пакетного мержа

1. Вызови CLI:
   ```
   dev-brain worktree merge-all --json
   ```
   При необходимости ограничь набор: `--all`, `--project <id>`, `--session <id>` (можно
   несколько), `--cwd <dir>`, `--batch <batchId>` (продолжить сохранённый batch).
   `--json` печатает машиночитаемый ответ: `batchId`, `status`, `merged`, `skipped`,
   `conflict`/`blocked`, `conflictId`, `remaining`, `sessions`.
   Коды выхода: `0` — batch завершён (`completed`), `1` — `blocked` (конфликт) или
   `failed` (`failFast`/ошибка), `2` — неверная команда.

2. Разбери ответ:
   - `status: "completed"` — все сессии вмержены или пропущены; переходи к шагу 6.
   - `status: "failed"` — batch остановлен (`failFast`); посмотри `skipped` (код и
     причина) и при необходимости продолжи `dev-brain worktree merge-all --json --batch <batchId>`.
   - `status: "blocked"` — сессия `conflict.sessionId` (он же `blocked.sessionId`)
     заблокировала batch из-за конфликта `conflict.conflictId`; основная ветка не
     изменена, остальные сессии ещё впереди (`remaining`). Переходи к шагу 3.

3. Разреши конфликт через API (JWT берётся из `DEV_BRAIN_TOKEN`, базовый URL — из
   `DEV_BRAIN_API_URL`, по умолчанию `http://127.0.0.1:3001`; все запросы с заголовком
   `Authorization: Bearer <DEV_BRAIN_TOKEN>`):
   - `GET /api/sessions/<sessionId>/worktree/conflict` — сводка: `conflictId`, `files[]`
     со статусами `unresolved`/`resolved` и числом конфликтов.
   - Для каждого конфликтного файла:
     `GET /api/sessions/<sessionId>/worktree/conflict/file?path=<path>` — `base`, `ours`,
     `theirs`, `result` (с маркерами конфликтов), `blocks[]`, признаки бинарности/удаления,
     `nonConflicting.ours/theirs`.
   - Прими корректное решение: объедини изменения с учётом контекста (`base`/`ours`/
     `theirs`), при необходимости сохрани готовый текст целиком либо выбери сторону/удаление
     для бинарных и `modify/delete`/`delete/modify` файлов.
   - Сохрани все файлы одним bulk-запросом:
     ```
     PUT /api/sessions/<sessionId>/worktree/conflict/files
     { "files": [
       { "path": "путь/файла", "content": "итоговый текст", "resolved": true },
       { "path": "картинка.png", "choice": "ours", "resolved": true }
     ] }
     ```
     Поля элемента те же, что у одиночного `conflict/file`: `path`, `content?`,
     `deleted?`, `resolved?`, `choice?` (`ours`/`theirs`/`delete`). Для ручной отметки
     без изменения текста достаточно `{ "path": "...", "resolved": true }`. Ошибки
     (`NOT_FOUND`, неконфликтный файл) возвращаются до частичного применения.

4. Заверши разрешение:
   ```
   POST /api/sessions/<sessionId>/worktree/conflict/complete
   ```
   Сервер создаст squash-коммит, вмержит ветку, очистит worktree/ветку и вернёт
   `{ session, merge, batch? }`. Если эта сессия была частью batch, batch
   **продолжается автоматически**: в ответе может прийти обновлённый `batch` (следующая
   сессия вмержена или снова `blocked` с новым `conflictId`). Если `batch` не пришёл,
   продолжи явно:
   ```
   dev-brain worktree merge-all --json --batch <batchId>
   ```
   (повторный вызов с `--batch`/`batchId` идемпотентен: уже вмерженные и пропущенные
   сессии не дублируются).

5. Повторяй шаги 3–4, пока batch не станет `completed` (или `failed`). При
   `CONFLICT_STALE` перечитай конфликт заново и прими решение по актуальным `ours`/`theirs`;
   при `CONFLICT_NOT_RESOLVED` проверь, что все конфликтные файлы отмечены `resolved`.

6. Проверь статусы после завершения:
   - сервер рассылает `session:updated` по каждой сессии и `tasks:changed` в конце batch,
     а также сверяет worktree с git (вмержена/потеряна); при необходимости обнови список
     сессий `GET /api/sessions` и задач `GET /api/projects/<projectId>/tasks`;
   - если задача/ветка требует актуализации задачи или спецификации — сделай это по
     skill `task`/`spec` (переведи задачу в `done` только если критерии выполнены);
   - верни пользователю краткую сводку: `batchId`, сколько вмержено из скольких и сколько
     осталось, список пропущенных с причинами (`skipped[].code`/`message`), какие конфликты
     разрешены вручную, какие задачи/спеки актуализированы.

## Ошибки и ограничения

- `ACTIVE_RUN` — сессия ещё выполняется: дождись завершения/останови генерацию; в batch
  такая сессия помечается `skipped` с кодом и причиной, остальные продолжают мержиться.
- `MERGE_IN_PROGRESS` — в проекте уже идёт другой merge поток; дождись завершения или
  повтори позже.
- `CONFLICT_STALE` — основная ветка или ветка worktree изменились во время разрешения
  конфликта: перечитай конфликт и повтори решение (черновики не теряются).
- Потерянная ветка (`missingAt`) — сессия пропускается с `NOT_FOUND`; не восстанавливай её
  ручным git.
- Одиночный `dev-brain worktree merge` при конфликте печатает `conflict <conflictId>` и
  выходит с кодом 1 — конфликт разрешается тем же API (шаги 3–4), затем можно повторить
  одиночный `merge`.
- Не обходи ошибки CLI/API ручным git — сообщи пользователю причину.
