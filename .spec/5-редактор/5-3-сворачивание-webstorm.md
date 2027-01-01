# WebStorm: сворачивание и разворачивание (горячие клавиши и поведение)

Общая логика хоткеев, реестр реализованных сочетаний и карта конфликтов —
`.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`. Этот файл — полный справочник целевого поведения
WebStorm по сворачиванию и статус его реализации в редакторе Dev Brain.

## Статус реализации в Dev Brain

Ниже — справочник целевого поведения WebStorm. В текущей реализации Dev Brain сворачивание
кода основано на стандартном folding Monaco Editor:

- включено `folding: true` и `showFoldingControls: 'mouseover'` в опциях редактора —
  `web/src/modules/editor/components/EditorArea.tsx`;
- folding ranges приходят из LSP (`textDocument/foldingRange`) через
  `registerFolding` в `web/src/modules/editor/lsp/providers.ts` (подключается по capability
  `folding` в `registerLspProvidersForLanguage`, клиент объявляет `foldingRange` в
  `web/src/modules/editor/lsp/client.ts`); для языков без LSP folding может давать
  `BaselineLanguageProvider` (`server/src/languages/providers/baseline.provider.ts`,
  `folding.scm` языкового пака);
- language configuration паков (folding markers, offSide) переносится в Monaco в
  `web/src/modules/editor/languages/languageFeatures.ts`;
- клавиатурные действия WebStorm из этого справочника (переназначение `Ctrl+Numpad ±`,
  `Ctrl+Alt+...`, уровни, ручные регионы `Ctrl+.`) **пока не реализованы**; используются
  встроенные команды Monaco (например, `Ctrl+Shift+[` / `Ctrl+Shift+]` и контекстное меню);
- отдельная связка `Ctrl+Shift+±` (`getFoldAllShortcut` в `web/src/shared/ui/shortcuts.ts`)
  в Dev Brain управляет не кодом, а раскрытием/сворачиванием деталей harness в чате
  AI-сессии — объединяющих аккордеонов сообщений (`HarnessDetailsAccordion.tsx`) и вложенных
  вызовов инструментов/рассуждений (`web/src/modules/sessions/components/SessionMessageList.tsx`,
  `web/src/modules/workspace/pages/WorkspacePage.tsx` и
  `web/src/modules/sessions/actionFolding.ts`);
- логика деревьев `Ctrl+±` (`getTreeFoldAllShortcut`) реализована для `SpecPicker`
  (`web/src/modules/sessions/components/SpecPicker.tsx`); остальные деревья Dev Brain её пока не
  используют.

Справочник по поведению WebStorm **2026.3.2** для Windows/Linux со стандартной раскладкой клавиш
(`Default for XWin` / `$default`). Проверено по ресурсам установленного WebStorm:
`keymaps/$default.xml`, `idea/*.xml`, `messages/ActionsBundle.properties` и реализациям
обработчиков действий.

В WebStorm одна и та же комбинация может означать разные действия в зависимости от контекста:
редактор кода, дерево (Project View, Structure, Changes и т. п.) или раскрываемый UI-компонент.
Ниже эти контексты разделены.

## 1. Главная матрица для редактора кода

| Область действия | Развернуть | Свернуть |
| --- | --- | --- |
| Один блок под курсором (локально) | `Ctrl + Numpad +` или `Ctrl + =` | `Ctrl + Numpad -` или `Ctrl + -` |
| Блок под курсором + все вложенные блоки (рекурсивно) | `Ctrl + Alt + Numpad +` или `Ctrl + Alt + =` | `Ctrl + Alt + Numpad -` или `Ctrl + Alt + -` |
| Все блоки в файле (или в выделении) | `Ctrl + Shift + Numpad +` или `Ctrl + Shift + =` | `Ctrl + Shift + Numpad -` или `Ctrl + Shift + -` |
| До уровня N (1–5) от текущего блока | `Ctrl + Numpad *`, затем `1`…`5` | — |
| До уровня N (1–5) по всему файлу | `Ctrl + Shift + Numpad *`, затем `1`…`5` | — |

Обозначения клавиш из keymap:

- `Numpad +`, `Numpad -`, `Numpad *` — клавиши цифрового блока (`ADD`, `SUBTRACT`, `MULTIPLY`).
- `=` и `-` — клавиши основного ряда (`EQUALS`, `MINUS`), а не `+`/`_` с Shift.
- `Ctrl + Shift + =` — именно `Ctrl`, `Shift` и клавиша `=` основного ряда.
- Alt используется **только** вместе с Ctrl (`Ctrl + Alt + ...`) для рекурсивных действий.
  Отдельных сочетаний с просто `Alt` или `Alt + Shift` для сворачивания в стандартной
  раскладке нет.

## 2. Действия редактора кода подробно

| Action ID | Название в WebStorm | Клавиши | Что делает |
| --- | --- | --- | --- |
| `ExpandRegion` | Expand | `Ctrl + Numpad +`, `Ctrl + =` | Разворачивает свёрнутый folding-регион под курсором |
| `CollapseRegion` | Collapse | `Ctrl + Numpad -`, `Ctrl + -` | Сворачивает развёрнутый folding-регион под курсором |
| `ExpandRegionRecursively` | Expand Recursively | `Ctrl + Alt + Numpad +`, `Ctrl + Alt + =` | Разворачивает блок под курсором и все вложенные в него регионы |
| `CollapseRegionRecursively` | Collapse Recursively | `Ctrl + Alt + Numpad -`, `Ctrl + Alt + -` | Сворачивает блок под курсором и все вложенные в него регионы |
| `ExpandAllRegions` | Expand All | `Ctrl + Shift + Numpad +`, `Ctrl + Shift + =` | Разворачивает все folding-регионы (с учётом выделения) |
| `CollapseAllRegions` | Collapse All | `Ctrl + Shift + Numpad -`, `Ctrl + Shift + -` | Сворачивает все folding-регионы (с учётом выделения) |
| `ExpandToLevel1`…`ExpandToLevel5` | Expand to Level 1…5 | `Ctrl + Numpad *`, затем `1`…`5` | Разворачивает вложенность внутри текущего блока до уровня N |
| `ExpandAllToLevel1`…`ExpandAllToLevel5` | Expand All to Level 1…5 | `Ctrl + Shift + Numpad *`, затем `1`…`5` | Разворачивает все блоки файла до уровня N |
| `CollapseSelection` | Fold Selection / Remove Region | `Ctrl + .` | Сворачивает выделенный фрагмент в регион `...`; повторное применение к ручному региону удаляет его |
| `CollapseBlock` | Fold Code Block | `Ctrl + Shift + .` | Сворачивает текущий блок кода (через язык-специфичный `CollapseBlockHandler`) |
| `ExpandCollapseToggleAction` | Toggle Folding | по умолчанию нет | Переключает состояние региона под курсором / на текущей строке |
| `ExpandDocComments` | Expand Doc Comments | по умолчанию нет | Разворачивает все doc-комментарии |
| `CollapseDocComments` | Collapse Doc Comments | по умолчанию нет | Сворачивает все doc-комментарии |

Действия без клавиш по умолчанию доступны через Find Action (`Ctrl + Shift + A`) и могут быть
назначены в `Settings | Keymap`.

### Как выбирается «блок под курсором»

Для `ExpandRegion` / `CollapseRegion`:

1. Сначала ищется folding-регион, который **начинается на строке курсора**
   (`findFoldRegionStartingAtLine`). Если такой регион один, он и считается целевым.
2. Если региона на строке нет (либо на строке неоднозначно), берутся все регионы,
   содержащие смещение курсора, в порядке от самых вложенных к внешним:
   - Expand разворачивает первый свёрнутый;
   - Collapse сворачивает первый развёрнутый.
3. Если подходящего региона нет, действие ничего не делает.
4. Для `Ctrl + Numpad +` / `Ctrl + Numpad -` обрабатываются все кареты (мультикурсор).

### Рекурсивные действия (`Ctrl + Alt + ...`)

`Expand Recursively` / `Collapse Recursively`:

1. Находят корневой регион у курсора: регион, начинающийся на строке курсора; иначе регион,
   содержащий курсор (для Collapse — только развёрнутый).
2. Собирают **все** регионы, целиком вложенные в корневой (включая сам корневой).
3. Одной batch-операцией разворачивают или сворачивают их все.

То есть Alt превращает локальное действие в действие над всем поддеревом текущего блока.
Это не «свернуть/развернуть весь файл» — для файла используется `Ctrl + Shift + ...`.

### Глобальные действия (`Ctrl + Shift + ...`) и выделение

`Expand All` / `Collapse All`:

- Если есть выделение и в нём есть folding-регионы, **полностью** попадающие в выделение,
  обрабатываются только они.
- Если выделения нет или в выделении нет целиком попавших регионов, обрабатываются **все**
  folding-регионы файла.
- В реализации используется двухшаговый алгоритм (`twoStepFoldToggling`), чтобы учитывать
  регионы со специальными флагами (collapsed by default, keep expanded on first collapse all).
  Для обычного кода результат соответствует названию: Expand All раскрывает файл, Collapse All
  сворачивает его.

### Уровни (`Ctrl + Numpad *` → `1…5`)

`ExpandToLevelN` (локальный):

- Работает только если курсор находится внутри folding-региона; иначе ничего не происходит.
- Считает уровень вложенности регионов относительно корневого блока под курсором.
- Регионы с относительной глубиной `< N` разворачиваются, регионы на глубине `N` сворачиваются.
- Более глубокие регионы отдельно не меняются, но оказываются скрыты под свёрнутым родителем.

`ExpandAllToLevelN` (глобальный):

- То же самое, но отсчёт идёт от верхнего уровня файла (глубина 0).
- Уровни ограничены значениями 1–5; для других чисел сочетание не назначено.
- Ввод — последовательность из двух нажатий: сначала `Ctrl + Numpad *` (или
  `Ctrl + Shift + Numpad *`), затем цифра `1`–`5` (подходят и цифры верхнего ряда, и цифры
  цифрового блока).

### Ручное сворачивание

- `Ctrl + .` (`CollapseSelection`):
  - при наличии выделения создаёт пользовательский регион сворачивания с текстом `...`;
  - если такой регион уже есть и он не сгенерирован языком — удаляет его;
  - если пересекается с существующими регионами — спрашивает подтверждение и удаляет
    пересекающиеся ручные регионы;
  - без выделения переключает/удаляет регион под курсором (аналогично Toggle Folding).
- `Ctrl + Shift + .` (`CollapseBlock`) сворачивает текущий синтаксический блок средствами языка
  (например, тело функции/класса/условия), а не произвольный диапазон.

## 3. Деревья и Project View

В деревьях действуют отдельные действия, не связанные с folding-регионами редактора.
Они работают в панели Project (Project View), Structure, списках изменений Git и других
древовидных представлениях.

| Клавиши | Обычное дерево (Structure, Changes, TODO и т. п.) | Project View (новое поведение по умолчанию) |
| --- | --- | --- |
| `Numpad +` | Expand Tree Node: развернуть выбранный узел на один уровень | То же |
| `Numpad -` | Collapse Tree Node: свернуть выбранный узел | То же |
| `Numpad *` | Fully Expand Tree Node: рекурсивно развернуть выбранный узел (или корень, если ничего не выбрано) | То же |
| `Ctrl + Numpad +` / `Ctrl + =` | Expand All: развернуть всё дерево | Expand Recursively / Expand Selected: рекурсивно развернуть выбранные узлы |
| `Ctrl + Shift + Numpad +` / `Ctrl + Shift + =` | Не назначено | Expand All: развернуть всё дерево от корня |
| `Ctrl + Numpad -` / `Ctrl + -` | Collapse All: свернуть всё дерево до верхнего уровня | То же |
| `Ctrl + Shift + Numpad -` / `Ctrl + Shift + -` | Не назначено | Не назначено |
| `Ctrl + Alt + Numpad ±` / `Ctrl + Alt + = / -` | Не назначено (это действия редактора) | Не назначено |
| `Left` / `Right` | Штатная навигация по дереву: `Left` сворачивает раскрытый узел или переходит к родителю, `Right` раскрывает свёрнутый узел или переходит к первому дочернему | То же |

Подробности по деревьям:

- `Numpad +` / `Numpad -` / `Numpad *` — действия `ExpandTreeNode`, `CollapseTreeNode`,
  `FullyExpandTreeNode`. Они работают с **выбранным** узлом, а не со всем деревом.
- `Numpad *` (`FullyExpandTreeNode`) разворачивает поддерево выбранного узла рекурсивно
  (если ничего не выбрано — от корня). В реализации есть защита от зависания на огромных
  деревьях: лимит около 300 раскрытий и 10 уровней вложенности за один вызов.
- `Collapse All` (`Ctrl + Numpad -` / `Ctrl + -`) сворачивает дерево до верхнего видимого
  уровня, поднимает выделение на первый уровень (`keepSelectionLevel = 1`) и прокручивает
  его в видимую область. Это действие над **всем деревом**, а не над выбранной веткой.
- При сворачивании узла `Numpad -` потомки также сворачиваются, если включена advanced
  настройка `ide.tree.collapse.recursively` (по умолчанию `true`).
- В обычных деревьях `Ctrl + Numpad +` вызывает `ExpandAll` и раскрывает всё дерево
  (`TreeUtil.promiseExpandAll`, с ленивой догрузкой, если дерево её поддерживает).
- В Project View по умолчанию включён registry-флаг
  `ide.project.view.replace.expand.all.with.expand.recursively = true`:
  - `Ctrl + Numpad +` / `Ctrl + =` — это `Expand Recursively` («Expand Selected»):
    рекурсивно разворачивает **выбранные** узлы (через `ExpandRequest`, с ленивой загрузкой);
    подсказка кнопки прямо говорит: «Press Ctrl+Shift+Numpad+ to expand all nodes»;
  - `Ctrl + Shift + Numpad +` / `Ctrl + Shift + =` — это `ProjectViewExpandAll`
    («Expand All»): разворачивает всё дерево от корня;
  - если флаг выключить, возвращается старое поведение: `Ctrl + Numpad +` = Expand All,
    а `Ctrl + Shift + Numpad +` для дерева не используется.
- В деревьях **нет** рекурсивных действий с `Ctrl + Alt`, и `Ctrl + Shift + Numpad -`
  в дереве ничего не делает — это комбинация только для редактора (`CollapseAllRegions`).

## 4. Раскрываемые UI-компоненты

Для компонентов, реализующих `Expandable` (раскрываемые секции/панели, не деревья и не
редактор), есть отдельная пара действий:

| Action ID | Название | Клавиши | Поведение |
| --- | --- | --- | --- |
| `ExpandExpandableComponent` | Expand Component | `Shift + Enter`, `Ctrl + Numpad +`, `Ctrl + =` | Разворачивает компонент в фокусе |
| `CollapseExpandableComponent` | Collapse Component | `Shift + Enter`, `Ctrl + Numpad -`, `Ctrl + -` | Сворачивает компонент в фокусе |

`Shift + Enter` фактически работает как переключатель: в свёрнутом состоянии активен Expand,
в развёрнутом — Collapse. `Ctrl + Numpad ±` здесь контекстно совпадает с клавишами
редактора/дерева, но применяется к компоненту, который сейчас обрабатывает ввод.

## 5. Частые ловушки

- **Нет Numpad на ноутбуке.** Для основных операций есть дубли на основном ряду:
  `Ctrl + =`, `Ctrl + -`, `Ctrl + Shift + =`, `Ctrl + Shift + -`,
  `Ctrl + Alt + =`, `Ctrl + Alt + -`. Для уровней (`Ctrl + Numpad *`, `Ctrl + Shift + Numpad *`)
  дубля на основном ряду в стандартной раскладке нет.
- **`Ctrl + Shift + Numpad -` в дереве не работает.** Это `CollapseAllRegions` только для
  редактора. В дереве сворачивает всё `Ctrl + Numpad -` (без Shift), а выбранный узел —
  просто `Numpad -`.
- **Разный смысл `Ctrl + Numpad +`.** В редакторе — развернуть один блок; в обычном дереве —
  развернуть всё дерево; в Project View по умолчанию — рекурсивно развернуть выбранные узлы.
- **Alt не является отдельным модификатором сворачивания.** Он работает только в паре с Ctrl
  и только в редакторе: `Ctrl + Alt + Numpad ±` = рекурсивно для текущего блока.
- **Выделение влияет только на `Ctrl + Shift + ...` в редакторе.** Локальные и рекурсивные
  действия ориентируются на курсор, а не на выделенный текст.
- **Одинаковые клавиши в keymap.** В `$default.xml` одна комбинация может быть привязана к
  нескольким action ID (например, `ExpandRegion`, `ExpandAll`, `ExpandExpandableComponent`
  на `Ctrl + Numpad +`). Диспетчер WebStorm выбирает действие по текущему контексту и
  доступности (enabled) действия.

## 6. Сводка Action ID для реализации

Редактор:

- `ExpandRegion`, `CollapseRegion`
- `ExpandRegionRecursively`, `CollapseRegionRecursively`
- `ExpandAllRegions`, `CollapseAllRegions`
- `ExpandToLevel1`…`ExpandToLevel5`, `ExpandAllToLevel1`…`ExpandAllToLevel5`
- `ExpandCollapseToggleAction`, `CollapseSelection`, `CollapseBlock`
- `ExpandDocComments`, `CollapseDocComments`

Деревья:

- `ExpandTreeNode`, `CollapseTreeNode`, `FullyExpandTreeNode`
- `ExpandAll`, `CollapseAll`
- `ExpandRecursively` (Expand Selected), `ProjectViewExpandAll`

Раскрываемые компоненты:

- `ExpandExpandableComponent`, `CollapseExpandableComponent`
