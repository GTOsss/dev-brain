# Встроенные языковые пакеты

Здесь лежат декларативные языковые паки Dev Brain. Код ядра не знает о конкретных
языках: всё, что описывает язык (расширения, грамматики TextMate, сниппеты,
tree-sitter WASM, параметры LSP-сервера), находится в `pack.json` и ассетах
рядом с ним.

## Источник ассетов

Грамматики TextMate, `language-configuration.json` и сниппеты для пакетов
`js-ts`, `json` и `markdown` взяты из репозитория
[microsoft/vscode](https://github.com/microsoft/vscode) (расширения
`typescript-basics`, `javascript`, `json`, `markdown-basics`) под лицензией MIT.
Копия лицензии — в `language-packs/LICENSE`.

## Формат пака

См. `docs/language-packs.md`.
