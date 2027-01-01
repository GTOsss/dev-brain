import { readFileSync, statSync } from 'fs';
import * as path from 'path';

/**
 * Дополнительные инструкции Dev Brain, которые OpenCode подключает к
 * системному промпту каждой сессии через поле `instructions` в генерируемом
 * `opencode.json`. Файл лежит в `<DATA_DIR>/opencode/_system` и не требует
 * правки `AGENTS.md` пользователя.
 */
export const HARNESS_INSTRUCTIONS_FILE_NAME = 'harness-instructions.md';

/** Директория пользовательских настроек Dev Brain в корне проекта. */
export const PROJECT_HARNESS_INSTRUCTIONS_DIR = '.dev-brain';

/** Файл пользовательских инструкций harness в `.dev-brain/` проекта. */
export const PROJECT_HARNESS_INSTRUCTIONS_FILE_NAME = HARNESS_INSTRUCTIONS_FILE_NAME;

export const PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH =
  `${PROJECT_HARNESS_INSTRUCTIONS_DIR}/${PROJECT_HARNESS_INSTRUCTIONS_FILE_NAME}`;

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

/**
 * Читает пользовательские инструкции harness из `.dev-brain/harness-instructions.md`
 * основного каталога проекта. Отсутствие файла, пустой/пробельный текст или ошибка
 * чтения возвращают null — вызывающий код использует встроенный `HARNESS_INSTRUCTIONS`.
 */
export function loadProjectHarnessInstructions(projectRoot: string | null | undefined): string | null {
  if (!projectRoot) return null;
  try {
    const file = path.join(
      projectRoot,
      PROJECT_HARNESS_INSTRUCTIONS_DIR,
      PROJECT_HARNESS_INSTRUCTIONS_FILE_NAME,
    );
    if (!statSync(file).isFile()) return null;
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}
