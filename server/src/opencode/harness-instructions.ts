/**
 * Дополнительные инструкции Dev Brain, которые OpenCode подключает к
 * системному промпту каждой сессии через поле `instructions` в генерируемом
 * `opencode.json`. Файл лежит в `<DATA_DIR>/opencode/_system` и не требует
 * правки `AGENTS.md` пользователя.
 */
export const HARNESS_INSTRUCTIONS_FILE_NAME = 'harness-instructions.md';

export const HARNESS_INSTRUCTIONS = `# Инструкции harness Dev Brain

## Поиск файлов в скрытых каталогах (glob)

Инструмент \`glob\` OpenCode по умолчанию пропускает скрытые файлы и каталоги
(начинающиеся с точки): \`.spec\`, \`.task-manager\`, \`.opencode\`, \`.dev-brain\` и другие.

Чтобы найти файлы в скрытом каталоге:
- передавай \`hidden: true\` и указывай каталог в параметре \`path\`, а шаблон — относительно него:
  например, \`{ "pattern": "**/*.md", "path": ".spec", "hidden": true }\` или
  \`{ "pattern": "*.md", "path": ".task-manager", "hidden": true }\`;
- либо используй shell/read для чтения конкретных файлов.

Без \`hidden: true\` шаблоны вроде \`.spec/**/*.md\` возвращают пустой результат — это не значит,
что файлов нет.
`;
