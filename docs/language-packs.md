# Языковые паки (Language Packs)

Языковая поддержка в Dev Brain полностью декларативная: ядро (`packages/language-core`,
LSP-шлюз, клиент LSP, редактор) не содержит логики под конкретный язык. Язык
описывается паком-директорией с манифестом `pack.json` и ассетами.

## Где лежат паки

- встроенные — `language-packs/<id>/` в репозитории (`js-ts`, `json`, `markdown`);
- пользовательские — `DATA_DIR/language-packs/<id>/` (устанавливаются через REST/UI,
  пользовательский пак с тем же `id` имеет приоритет над встроенным).

Пак — это только данные: никакой исполняемый код пака не запускается. Внешние
LSP-серверы запускаются только по описанию из манифеста/настроек проекта.

## Формат `pack.json`

```json
{
  "id": "my-language",
  "name": "My Language",
  "version": "1.0.0",
  "description": "Необязательное описание",
  "engine": ">=1.0.0",
  "languages": [
    {
      "id": "mylang",
      "aliases": ["MyLang", "mylang"],
      "extensions": [".ml", ".mylang"],
      "filenames": ["Makefile.ml"],
      "filenamePatterns": ["*.mylang.*"],
      "firstLine": "^#!.*\\bmylang\\b",
      "configuration": "language-configuration.json",
      "grammar": "syntaxes/mylang.tmLanguage.json",
      "snippets": ["snippets/mylang.json"],
      "treeSitter": {
        "grammar": "tree-sitter/mylang.wasm",
        "tags": "tree-sitter/tags.scm",
        "folding": "tree-sitter/folding.scm"
      },
      "comments": { "lineComment": "//", "blockComment": ["/*", "*/"] }
    }
  ],
  "grammars": [
    {
      "language": "mylang",
      "scopeName": "source.mylang",
      "path": "syntaxes/mylang.tmLanguage.json",
      "embeddedLanguages": { "meta.embedded.js": "javascript" }
    }
  ],
  "snippets": [
    { "language": "mylang", "path": "snippets/mylang.json" }
  ],
  "servers": [
    {
      "id": "mylang-lsp",
      "name": "MyLang LSP",
      "languages": ["mylang"],
      "command": "mylang-lsp",
      "args": ["--stdio"],
      "provider": "lsp",
      "rootMarkers": ["mylang.json"],
      "capabilities": ["diagnostics", "completion", "hover", "definition", "references", "rename", "symbols"],
      "defaultSettings": {},
      "required": false
    }
  ]
}
```

### Поля

| Поле | Назначение |
| --- | --- |
| `id`, `name`, `version`, `description` | Идентификация пака |
| `engine` | Минимальная совместимая версия протокола (`>=1.0.0`, `^1.0.0` и т.п.) |
| `languages[]` | Описание языков: расширения, имена файлов, `firstLine`, конфигурация, грамматика, сниппеты, tree-sitter |
| `grammars[]` | TextMate-грамматики. `injectTo` позволяет подключать инъекции (например, JSDoc к TS) |
| `snippets[]` | Сниппеты VS Code формата `.code-snippets` |
| `servers[]` | Провайдеры языка: внешний LSP (`provider: "lsp"`, по умолчанию) или встроенные (`json`, `markdown`) |
| `languages[].treeSitter` | Файлы `*.wasm`, `tags.scm`, `folding.scm` для baseline-провайдера |

Схема валидируется zod-схемой `packSchema` из `@dev-brain/language-core`. Невалидные
манифесты и паки с несовместимым `engine` пропускаются с записью в лог.

## Как добавить подсветку для нового языка `*.foo`

Достаточно положить рядом с проектом (или в `DATA_DIR/language-packs/foo/`):

```
foo/
  pack.json
  syntaxes/foo.tmLanguage.json
  language-configuration.json
```

`pack.json`:

```json
{
  "id": "foo",
  "name": "Foo",
  "version": "1.0.0",
  "engine": ">=1.0.0",
  "languages": [
    {
      "id": "foo",
      "extensions": [".foo"],
      "configuration": "language-configuration.json",
      "grammar": "syntaxes/foo.tmLanguage.json"
    }
  ],
  "grammars": [
    { "language": "foo", "scopeName": "source.foo", "path": "syntaxes/foo.tmLanguage.json" }
  ]
}
```

После установки пака (UI «Языки» → установить из папки/zip, либо
`POST /api/language-packs/install` с `{ "path": "..." }` или `{ "zipBase64": "..." }`)
и перезагрузки реестра (`POST /api/language-packs/reload`) клиент получает новый
реестр, регистрирует язык и грамматику TextMate в воркере. Пересборка фронтенда и
изменения кода не требуются.

Дополнительно можно добавить `tree-sitter` (outline/folding даже без LSP), сниппеты
и внешний сервер.

## LSP-сервер

Внешний сервер запускается как дочерний процесс по stdio (`vscode-jsonrpc`),
работает с UTF-16 позициями и реальными `file://` URI проекта. Сервер получает
`workspace/configuration` из `.dev-brain/settings.json`; `workspace/applyEdit`
пробрасывается в редактор; `workspace/didChangeWatchedFiles` генерируется
файловым watcher'ом проекта.

Параметры запуска можно переопределить в настройках проекта:

```json
{
  "languages": {
    "servers": {
      "mylang-lsp": {
        "enabled": true,
        "path": "C:/tools/mylang-lsp.exe",
        "args": ["--stdio"],
        "settings": {}
      }
    }
  }
}
```

Известные серверы (`yaml-language-server`, `bash-language-server`) можно
установить по кнопке в разделе «Внешние языковые серверы» — они ставятся в
`DATA_DIR/language-servers/<id>/`.

## Настройки проекта `.dev-brain/settings.json`

Файл содержит общие настройки Dev Brain для проекта: `editor`, `workspace`, `tasks`,
`spec`, `git` и языковые секции `files`, `languages`, `json`, `markdown`, `typescript`.
Для старых проектов без `.dev-brain/settings.json` читается как fallback
`.ai-ide/settings.json`; запись всегда идёт в `.dev-brain/settings.json`.

```json
{
  "editor": {
    "theme": "dev-brain-dark",
    "fontSize": 13,
    "tabSize": 2,
    "semanticHighlighting": true,
    "inlayHints": true,
    "formatOnSave": false,
    "codeActionsOnSave": false,
    "markdownPreviewMode": "split",
    "markdownScrollSync": true
  },
  "workspace": {
    "autoScroll": true,
    "sidebarWidths": { "explorer": 288, "ai": 288, "commit": 288, "tasks": 288, "history": 288 }
  },
  "tasks": {
    "sort": "created",
    "statusFilter": "all",
    "defaults": {
      "priority": 5,
      "worktree": false,
      "type": "feat",
      "scope": "tasks",
      "body": "## Цель\n\n## Критерии готовности"
    }
  },
  "spec": { "viewMode": "preview" },
  "git": { "commitViewMode": "tree" },
  "files": {
    "associations": { "*.myjson": "jsonc" }
  },
  "languages": {
    "packs": { "foo": false },
    "servers": {
      "typescript": { "enabled": true }
    }
  },
  "json": {
    "validate": true,
    "schemas": [
      { "fileMatch": ["my-config.json"], "url": "https://example.com/schema.json" }
    ],
    "schemaDownload": { "enable": false }
  },
  "markdown": {
    "validateLinks": true,
    "suggestPaths": true
  },
  "typescript": {
    "tsdk": "./node_modules/typescript/lib",
    "preferences": { "quoteStyle": "single" },
    "inlayHints": { "parameterNames": "literals" }
  }
}
```

## Отладка

- `languages.logLevel`: `off | error | info | debug | trace` — уровень логов
  LSP-трафика на сервере.
- `GET /api/languages?projectId=<id>` — текущий реестр с матрицей возможностей и
  статусами провайдеров.
- `GET /api/projects/<id>/settings` — `{ raw, effective }` из `.dev-brain/settings.json`;
  `PUT` — сохранить патч настроек. `language-settings` остаётся совместимым алиасом.
- `GET /api/projects/<id>/language-status` — статусы провайдеров проекта.
- `GET /api/language-servers` — каталог известных серверов и их наличие.
- Нотификации шлюза: `dev-brain/languageStatus`, `dev-brain/registryChanged`,
  `dev-brain/fileChanged`, `dev-brain/settingsChanged`.
