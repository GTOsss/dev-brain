# Changelog и релизные заметки

Автоматическая генерация версий, релизных заметок и общего `CHANGELOG.md` из Conventional Commits,
а также выдача истории релизов в runtime-режиме и её отображение в `Help → About`.
Сам `release.mjs` сетевых вызовов не делает и готовит локальные файлы; внешняя доставка
архивов/проверка обновлений по настроенному источнику выполняются updater'ом
(`scripts/updater.mjs`, см. `.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md`).

Связанные спеки: `.spec/2-архитектура-и-запуск/2-архитектура-и-запуск.md`,
`.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md`,
`.spec/4-рабочая-область/4-рабочая-область.md`.

## Функционал

- Расчёт следующей semver-версии релиза:
  - первый релиз (нет выпущенных версий) фиксирует текущую `version` корневого `package.json`;
  - последующие — по Conventional Commits среза (`!`/`BREAKING CHANGE` → `major`, `feat` → `minor`,
    иначе `patch`) от максимума последней выпущенной и текущей версии `package.json`;
  - явные `--bump auto|major|minor|patch` и `--version X.Y.Z` (только валидный semver, строго
    больше выпущенных и не меньше текущей версии `package.json`).
- Общий `CHANGELOG.md` в корне — вся история релизов, включая технические коммиты.
- Пользовательские заметки `release-notes/<version>.md` — отфильтрованный список изменений для
  пользователя; существующий непустой файл не перезаписывается (правки вручную сохраняются).
  После сборки релиза заметки вычитываются вручную: в About должно попадать только то, что
  изменилось для пользователя в IDE; технические строки (рефакторинг, тесты, спека/задачи,
  внутренние детали) удаляются. Правки подхватываются в About без пересборки (`GET /runtime/releases`
  читает файлы при каждом запросе, `inspectRelease` приоритезирует свежий `.md`) — правило
  закреплено в `AGENTS.md`, блок `release`.
- Машиночитаемый срез `release-notes/<version>.json` — версия, диапазон коммитов, все коммиты
  с путями и признаками `type`/`scope`/`breaking`/`technical`.
- История релизов `GET /runtime/releases` и просмотр в `Help → About → Changelog`: окно
  фиксированного размера; слева вертикальный сайдбар со списком релизов (версия/тег, дата,
  отметки активного релиза и доступного обновления), справа шапка выбранного релиза и
  прокручиваемый markdown-список изменений; ссылки на коммиты GitHub, копирование id коммита;
  поддержка markdown, отредактированного вручную, и совместимость со старыми релизами без `version`.
- Публикация тегов/GitHub Release не выполняется (см. ограничения); доставка готовых
  архивов по внешнему источнику/каналу реализована updater'ом.

## Карта кода

| Файл | Роль |
| --- | --- |
| `scripts/release-notes.mjs` | Чистые помощники: semver, разбор Conventional Commits, фильтрация технических коммитов, генерация `CHANGELOG.md`/`release-notes/*.md`/`.json`, `readReleasesState`, URL репозитория |
| `scripts/release.mjs` | Берёт git-срез, вызывает помощники, готовит тексты в памяти, публикует релиз (манифест с `channel`/`schemaVersion`/`minSchemaVersion`) и записывает `CHANGELOG.md`, `release-notes/<version>.md`/`.json`, `package.json` (сборка релиза — `.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md`) |
| `scripts/release-manifest.mjs` | Формат манифеста (включая обратную совместимость), каналы/версии, совместимость схемы при apply/rollback |
| `package.json` | Источник истины `version` корневого пакета; скрипты `release`, `test:release`, `updater`, `update:check`, `test:updater` |
| `CHANGELOG.md` | Сгенерированная полная история релизов проекта |
| `release-notes/<version>.md` | Пользовательские релизные заметки (редактируются вручную) |
| `release-notes/<version>.json` | Sidecar-срез коммитов релиза; также используется для даты/тега/URL в истории |
| `tests/release.test.mjs` | Unit-тесты правил semver, фильтрации, changelog/sidecar/state |
| `scripts/runtime.mjs` | `readReleaseNoteMarkdown`, `readReleaseNotesHistory`, `GET /runtime/releases`; приоритет свежего `release-notes/<version>.md` в `inspectRelease` |
| `web/src/modules/runtime/types.ts` | `RuntimeReleaseNote`, `RuntimeReleasesResponse`, необязательные `version`/`changelog` в `RuntimeRelease` |
| `web/src/modules/runtime/api.ts` | `requestRuntimeReleases`, `parseReleaseNote`, `parseRuntimeStatus`/`parseRelease` (необязательные `version`/`changelog`) |
| `web/src/modules/runtime/releaseNotes.ts` | Сортировка версий, выбор релиза по умолчанию, `parseReleaseMarkdown` (записи `commit`/`text`, markdown-заголовки и сохранение вложенности продолжений) |
| `web/src/modules/runtime/index.ts` | Реэкспорт типов и помощников истории |
| `web/src/app/layout/AboutDialog.tsx` | Фиксированное окно About, компактная верхняя полоса «Текущий релиз»/«Обновления», загрузка истории при открытии/проверке обновлений, fallback на `manifest.changelog`, секция Changelog на оставшуюся высоту |
| `web/src/app/layout/ReleaseHistory.tsx` | UI истории: сайдбар релизов (версия/тег, дата, отметки active/update), шапка выбранного релиза, markdown-рендер записей, ссылки на коммиты, копирование sha |

## Как реализовано

### Semver и следующий номер версии

- Источник истины версии релиза — поле `version` корневого `package.json` (обновляется при
  успешном релизе и попадает в `manifest.json`, заголовок `release-notes/<version>.md` и блок
  `CHANGELOG.md`); `version` в `web/package.json` — версия npm-пакета, в UI не показывается.
- `parseSemver` понимает `X.Y.Z[-prerelease][+build]` (с необязательным ведущим `v`),
  `compareSemver` сравнивает major/minor/patch и prerelease по semver-правилам (числовые
  идентификаторы как числа, отсутствие prerelease новее prerelease).
- Выпущенные версии собирает `readReleasesState` (см. ниже) из `release-notes/*.json`/`*.md` с
  валидным semver в имени и заголовков `## [<version>]` файла `CHANGELOG.md`.
- `computeNextVersion`:
  - явный `--version`: нормализуется (снимается ведущий `v`), проверяется как semver, запрещается
    повтор уже выпущенной версии, значение `<=` последней выпущенной и меньше текущей версии
    `package.json`;
  - нет выпущенных версий: возвращается текущая `version` `package.json` (невалидная —
    ошибка с подсказкой указать `--version`), `--bump` не действует;
  - есть выпущенные: база — максимум из semver выпущенных версий и текущей версии
    `package.json`; `--bump auto` выводит тип из коммитов (`breaking` → `major`, иначе `feat` →
    `minor`, иначе `patch`), явный `--bump` переопределяет; результат обязан быть строго больше
    последней выпущенной;
  - `bumpSemver` для prerelease-базы даёт следующий стабильный релиз (`major`/`minor`/`patch`
    снимают prerelease, увеличивая major/minor/patch соответственно; `patch` у `X.Y.Z-pre`
    возвращает `X.Y.Z`).
- `parseConventionalCommit` разбирает заголовок `type(scope)!: description`: `type`/`scope`
    в нижнем регистре, `breaking` — `!` или строка `BREAKING CHANGE:`/`BREAKING-CHANGE:` в
    теле/заголовке; без распознанного префикса `description` равен исходному заголовку,
    `hasType=false`.

### Срез коммитов и sidecar

- Граница предыдущего релиза — `latestHead` из `readReleasesState` (sidecar последней версии:
    `range.to` или хеш последнего коммита из `commits[]`). Перед срезом хеш проверяется
    `git rev-parse --verify <hash>^{commit}`; если не найден — предупреждение и срез от начала
    истории. Для первого релиза границы нет — срез всей истории до HEAD.
- `readCommitSlice` вызывает `git log --no-merges --reverse` от `from..to` (или `to`), формат
    полей: полный хеш, короткий хеш, автор, дата ISO, subject, body. `paths` каждого коммита —
    `git diff-tree --no-commit-id --name-only -r --root <hash>` (при ошибке — пустой список).
    Merge-коммиты исключены; коммиты идут от старых к новым.
- `buildReleaseSidecar` сохраняет `version` (нормализованная), `date`, `tag: "v<version>"`,
    `repositoryUrl`, `previousVersion` (или `null`), `range: { from, to }` (`from: null` у первого
    релиза), `commits[]` — записи `hash`, `shortHash`, `subject`, `body`, `author`, `date`,
    `paths`, `type` (или `null`), `scope` (или `null`), `breaking`, `technical` (обратное к
    видимости в пользовательских заметках).

### Состояние релизов (`readReleasesState`)

- Читает `release-notes/*.json`: файлы с валидным semver в имени, повреждённый JSON пропускается;
    валидные sidecar попадают в карту версий.
- Добавляет `release-notes/*.md` с валидным semver в имени (если версии ещё нет).
- Добавляет версии из заголовков `## [version]` файла `CHANGELOG.md` (с проверкой semver).
- Возвращает: `versions` (отсортированы `compareSemver`), `latestVersion` (максимальная semver),
    `latestHead` (только из sidecar `latestVersion`: `range.to` либо последний коммит), `latestDate`
    (из `sidecar.date`).

### Фильтрация пользовательских релизных заметок

- Продуктовые пути (`isProductPath`): `server/src/`, `web/src/`, `web/src-tauri/`, `packages/`,
  `scripts/`, `language-packs/` (нормализация `\` → `/`, удаление ведущих `./` и `/`). Всё
  остальное считается непродуктовым (`.spec/`, `.task-manager/`, `docs/`, `.github/`, `tests/`,
  `release-notes/`, `temp/`, корневые `*.md`/`CHANGELOG.md`, конфиги и т.п.).
- `isCommitVisibleInReleaseNotes`:
  - типы `test`, `style`, `docs`, `refactor`, `ci`, `build` скрываются всегда;
  - `chore` скрывается всегда при `scope === 'tasks'`, иначе виден только при наличии
    продуктового пути;
  - `feat`, `fix`, `perf`, `revert` видны, если у коммита нет путей или есть хотя бы один
    продуктовый путь; коммит только с непродуктовыми путями скрывается;
  - нераспознанный тип виден при продуктовых путях или пустом списке путей, иначе скрывается;
  - смешанный коммит (продукт + `.spec`/`.task-manager`) остаётся, потому что есть продуктовый
    путь.
- Правила и списки префиксов экспортируются (`TECHNICAL_FILTER_RULES`), покрыты
  `tests/release.test.mjs`.

### Формат файлов

- `release-notes/<version>.md` (`buildReleaseNotesMarkdown`):
  - заголовок `# v<version> — <YYYY-MM-DD UTC>`;
  - по каждому видимому коммиту: `- **<Title>** — [<shortHash>](<commitUrl>)`, где `<Title>` —
    описание без conventional-префикса с заглавной буквы (экранируются `\`, `[`, `]`), затем
    тело коммита с отступом в два пробела; записи разделены пустой строкой;
  - если видимых коммитов нет — `_Нет изменений, видимых пользователю._`.
- `CHANGELOG.md` (`buildChangelogBlock` + `updateChangelog`):
  - блок версии: `## [<version>] - <YYYY-MM-DD>` (дефис, не тире), затем все коммиты среза
    (включая технические): `- [\`<shortHash>\`](<commitUrl>) — <subject>` и тело с отступом;
    при пустом срезе — `- Изменений нет.`;
  - при отсутствии файла создаётся `# Changelog` и первый блок; новый блок вставляется перед
    первым заголовком `## [`; если блок этой версии уже есть (по `## [version]`) — текст
    возвращается без изменений (идемпотентность);
  - `extractChangelogVersions` читает версии из строк `## [version]` и используется также
    `readReleasesState`.
- Ссылки: `resolveRepositoryUrl` выбирает `DEV_BRAIN_REPOSITORY_URL` → `GITHUB_REPOSITORY_URL` →
    `git remote get-url origin` → фолбэк `https://github.com/GTOsss/dev-brain`; приводит
    `git@host:path`/`ssh://`/`git://` к `https://`, снимает `.git` и хвостовые `/`;
    `formatCommitUrl` даёт `<repositoryUrl>/commit/<hash>`.

### Публикация файлов при сборке релиза

- Версия, тексты заметок, блок changelog, sidecar и новое содержимое `package.json`
    готовятся в памяти до сборки; при ошибке сборки файлы репозитория не меняются.
- Существующий непустой `release-notes/<version>.md` берётся как есть (используется и в
    `manifest.changelog`), а не перегенерируется.
- После атомарной публикации каталога релиза `persistReleaseFiles` записывает:
  `CHANGELOG.md`, `release-notes/<version>.md` (только если файла нет или он пуст),
  `release-notes/<version>.json` (всегда) и корневой `package.json` с новой `version`.
- При ошибке записи эти файлы откатываются к предыдущему содержимому (созданные удаляются), а
    каталог опубликованного релиза удаляется. Подробности сборки и логов —
    `.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md`.

### История релизов в runtime API

- `GET /runtime/releases` (loopback-only, как остальные `/runtime/*`; см.
    `.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md`) при каждом запросе читает
    `release-notes/*.md`, поэтому ручные правки видны сразу без пересборки/рестарта.
- Для каждого файла: версия из имени (ведущий `v` снимается, невалидный semver — файл
    игнорируется), `markdown` — содержимое как есть; `date` — `sidecar.date`, иначе дата из
    заголовка (`# ... — YYYY-MM-DD`), иначе дата mtime в `YYYY-MM-DD`; `tag` — `sidecar.tag` или
    `v<version>`; `repositoryUrl` — `sidecar.repositoryUrl` или пустая строка.
- Ответ: `{ runtime: true, releases: [{ version, date, tag, markdown, repositoryUrl }] }`,
    отсортированные `compareSemver` от старых к новым. При отсутствии каталога — пустой массив.
- История не зависит от каталогов `.dev-brain/releases/<id>/` (они очищаются `--keep`).
- Для `GET /runtime/status` (`inspectRelease`): `version` берётся из `manifest.version`,
    `changelog` — приоритетно свежий непустой `release-notes/<version>.md`, иначе
    `manifest.changelog`; в публичный объект релиза `version`/`changelog` попадают только если это
    непустые строки (старые манифесты без них валидны).

### Changelog в `Help → About`

- Клиент `requestRuntimeReleases` (`web/src/modules/runtime/api.ts`): `GET /runtime/releases`
    same-origin, без `/api` и `Authorization`, `cache: 'no-store'`, таймаут 8 с; требует `200`,
    JSON-объект с `runtime === true` и массивом `releases`; у каждой записи обязательны непустой
    `version` и строка `markdown`, `tag`/`repositoryUrl` сохраняются только непустыми строками.
    Любая ошибка/невалидный ответ → `null`.
- `AboutDialog.tsx`:
  - модалка имеет фиксированные габариты в пределах вьюпорта
    (`h-[min(86vh,840px)] w-[min(1100px,94vw)]`): заголовок `h-11`, верхняя полоса
    `data-about-section="current"`/`"updates"` фиксированной высоты `h-[208px]` с собственным
    скроллом (на узком экране секции складываются в колонку), секция
    `data-about-section="changelog"` занимает оставшуюся высоту (`flex-1 min-h-0`);
    переключение релизов, загрузка/ошибка истории и блоки обновления не меняют внешние габариты
    окна; состояния-заглушки заполняют ту же область Changelog;
  - запрашивает историю при открытии, только если `enabled === true` (runtime-режим); вне
    runtime показывает заглушку `data-about-changelog-disabled` и запросов не шлёт;
  - состояние истории сбрасывается при открытии/закрытии; во время загрузки — индикатор
    `data-about-changelog-loading`; «Проверить обновления» (`data-about-check`) вызывает
    `refresh()` стора и перезагружает историю;
  - история дополнительно сортируется `sortReleaseNotesAsc` (числовое сравнение core-версии,
    затем нормализованная строка);
  - если история пуста и у доступного обновления или активного релиза есть непустой `changelog`,
    он показывается как единственная запись (fallback, совместимость со старыми релизами):
    `version` — `version` или `id` без ведущего `v`, `date` — `builtAt.slice(0, 10)`,
    `tag` — `v<version>` только при наличии `version`;
  - приоритет выбора релиза в `ReleaseHistory`: доступное обновление (по `version`), иначе
    активный релиз, иначе самый новый из истории; в `ReleaseHistory` передаются версии активного
    релиза и доступного обновления для отметок в сайдбаре/шапке; без истории — заглушка
    `data-about-changelog-empty` («История релизов пока пуста» / «Не удалось загрузить историю
    релизов») с данными активного релиза;
  - `version`/`changelog` в публичных релизах показываются, только если присутствуют (старые
    релизы продолжают работать).
- `parseReleaseMarkdown` (`web/src/modules/runtime/releaseNotes.ts`) разбирает markdown, в том
    числе отредактированный вручную:
  - пропускает вводный заголовок `# ...`, если в нём есть semver или дата `YYYY-MM-DD`;
  - строки внутри fenced code-блоков (```` ``` ````/`~~~`) не считаются пунктами списка и
    сохраняются в `text`-записях как есть;
  - пункты списка (`-`, `*`, `+` в начале строки) с продолжением на строках с отступом:
    общий базовый отступ продолжения снимается с сохранением относительной вложенности
    (вложенные списки/блоки не ломаются); пункт со ссылкой `http(s)://.../commit/<7–40 hex>`
    становится записью `commit` с заголовком (текст до/после ссылки без разделителей и внешних
    обёрток, иначе sha; внутренняя inline-разметка сохраняется для markdown-рендера),
    `descriptionMarkdown` (текст после ссылки и продолжение с сохранёнными отступами),
    `commitSha`, `shortSha` (первые 7), `commitUrl`; пункт без такой ссылки и остальные блоки
    становятся записями `text` с исходным markdown (префикс `-` и относительные отступы
    продолжения сохраняются).
- `ReleaseHistory.tsx`:
  - layout — две колонки: слева вертикальный сайдбар со списком всех релизов (`w-56`,
    собственный вертикальный скролл), справа шапка выбранного релиза и прокручиваемая область
    изменений (`min-h-0 flex-1 overflow-y-auto`); горизонтальная пагинация стрелками
    (`data-about-release-prev`/`next`, `ArrowLeft`/`ArrowRight`) удалена;
  - пункт сайдбара — кнопка с `v<version>` (или `tag`), датой и отметками «Активный» /
    «Обновление» для соответствующих версий; выбранный пункт визуально выделен и получает
    `aria-current="true"`; `ArrowUp`/`ArrowDown`/`Home`/`End` переводят выбор и фокус на соседний
    пункт (выбранный пункт прокручивается в видимую область), `Enter`/`Space` активируют
    кнопку нативно;
  - шапка выбранного релиза показывает `v<version>` (`data-about-release-version`), дату
    (`data-about-release-date`), при необходимости статус
    (`data-about-release-status="active|update"`) и «Релиз i из N»;
  - записи `commit`: заголовок — ссылка на `commitUrl` в новой вкладке
    (`target="_blank" rel="noopener noreferrer"`), внутри ссылки заголовок рендерится
    `MarkdownContent` в инлайн-режиме (`inline`: без блочной обёртки, вложенные ссылки —
    текстом); короткий sha, кнопка «Копировать id коммита» (`navigator.clipboard.writeText`
    копирует sha из ссылки — в сгенерированных заметках это полный хеш; обратная связь
    «Скопировано»/ошибка буфера, сброс через 2 с, `aria-live`); описание рендерится
    `MarkdownContent`;
  - записи `text` рендерятся `MarkdownContent`; при пустом списке записей —
    «Нет изменений, видимых пользователю.»;
  - ключевые data-атрибуты: `data-about-changelog`, `data-about-release-current`,
    `data-about-release-index`, `data-about-release-count`,
    `data-about-release-item="<version>"`, `data-about-release-item-index`,
    `data-about-release-selected="true|false"`, `data-about-release-active`,
    `data-about-release-update`, `data-about-release-entry="commit|text"`, `data-commit-sha`,
    `data-about-commit-link`, `data-about-copy-commit`.
- UI-интеграция About и runtime-обновления в целом —
    `.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md`.

## Ограничения и не реализовано

- Нет сетевых вызовов GitHub: тег `v<version>`, `git push` и GitHub Release — ручные/внешние шаги
    после релиза. Каналы, `sha256`/подпись и доставка архивов описаны в
    `.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md` (updater).
- Нет редактора changelog в UI — правка только через `release-notes/<version>.md` в файловой
    системе.
- Нет разбиения по типам изменений и отдельного раздела Breaking Changes: `breaking` влияет
    только на выбор major-версии; `CHANGELOG.md` содержит плоский список всех коммитов, а
    пользовательские заметки — плоский список отфильтрованных.
- В истории/состоянии учитываются только файлы с валидным semver в имени; повреждённый sidecar
    игнорируется, дата берётся из заголовка/mtime, `repositoryUrl` может быть пустым.
- История релизов и Changelog в About доступны только в runtime-режиме (через gateway);
    в классическом dev/собранном UI показывается заглушка и `/runtime/*` не запрашиваются.
- Changelog более старого релиза не предлагается как обновление (обновлением считается только
    строго более новый релиз, см. `.spec/2-архитектура-и-запуск/2-2-runtime-и-обновление-версии.md`).
- `tests/release.test.mjs` покрывает чистые функции (`scripts/release-notes.mjs`), а
    `tests/updater.test.mjs` — формат манифеста/updater/apply; сквозных тестов `release.mjs`,
    `/runtime/releases` и UI нет.

## Где менять

- Правила semver/Conventional Commits/фильтрации/формата заметок и `CHANGELOG.md`:
    `scripts/release-notes.mjs`; тесты — `tests/release.test.mjs`.
- Git-срез, CLI (`--bump`, `--version`), публикация файлов и откат при ошибке записи:
    `scripts/release.mjs`.
- История релизов в API и приоритет `release-notes/<version>.md` в статусе релиза:
    `scripts/runtime.mjs` (`readReleaseNoteMarkdown`, `readReleaseNotesHistory`,
    `inspectRelease`, маршрут `GET /runtime/releases`).
- Клиентский парсер/сортировка/выбор релиза: `web/src/modules/runtime/releaseNotes.ts`.
- Отображение Changelog и загрузка истории: `web/src/app/layout/AboutDialog.tsx`,
    `web/src/app/layout/ReleaseHistory.tsx`, `web/src/modules/runtime/api.ts`,
    `web/src/modules/runtime/types.ts`.
- Формат хранения: `CHANGELOG.md`, `release-notes/<version>.md`, `release-notes/<version>.json`,
    поле `version` в корневом `package.json`.
