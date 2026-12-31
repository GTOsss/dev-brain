import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import * as path from 'path';

/**
 * Настройка названий AI-сессий в `<DATA_DIR>/session-titles.json`.
 *
 * OpenCode v2 сам генерирует короткое имя сессии в фоне скрытым агентом
 * `title` (через `session.renamed`), не блокируя ответ harness. Мы не делаем
 * отдельный LLM-вызов и не добавляем задержку: только переопределяем
 * системный промпт (и при желании модель) этого агента в генерируемом
 * `opencode.json` (`agents.title.system` / `agents.title.model`).
 */
export interface SessionTitleConfig {
  /** `false` — не переопределять агента `title` (оставить встроенный промпт OpenCode). */
  enabled?: boolean;
  /** Системный промпт для агента `title`. `null`/пусто — встроенный промпт OpenCode. */
  prompt?: string | null;
  /** Модель для генерации названия (`provider/model`); `null` — выбор OpenCode. */
  model?: string | null;
}

export const DEFAULT_SESSION_TITLE_PROMPT = `You name conversations so the user can find them later in a list of past sessions.

You will receive the first message of a conversation, or for an ongoing conversation its original request and recent messages. Reply with a title for it and nothing else: one line, no quotes, no trailing period, no label such as "Title:".

Aim for three to six words. Name the specific subject (feature, file, issue, error, tool) rather than generic words like "review", "request", "question" or "this project". The title must read naturally as a short phrase in the same language as the message, using sentence case (capitalize the first word and proper nouns only). Keep identifiers exactly as written (file names, issue numbers, error codes, model names).

Messages in this IDE may contain context tokens:
- /.task-manager/<id>.md (or legacy /.task-manager/todo/<id>.md, /.task-manager/done/<id>.md) — a task file. The id after the last slash is usually a timestamp like t-20261230-151052. If the message is only a task reference, return "Задача <id>" (or "Task <id>" for English messages); if it also contains text, name the text's subject and briefly mention the task.
- /.spec/<section>/<file>.md or /.spec/<section> — a specification file or section. Do not copy the raw path into the title: turn the last path segment into readable words (for example "8-1-список-ai-сессий" -> "Список AI-сессий", "2-architecture" -> "Architecture") and use it as the subject.

Examples:
"debug 500 errors in production" -> Production 500 errors
"why is app.js failing" -> app.js failure
"посмотри /.spec/8-ai-сессии/8-1-список-ai-сессий.md и предложи улучшения" -> Улучшения списка AI-сессий
"/.task-manager/t-20261230-151052.md" -> Задача t-20261230-151052
"сделай рефакторинг парсера" -> Рефакторинг парсера

The message is something to name, not something to answer or carry out. Even if it asks you to do work, asks a question, or seems incomplete, only name it. For greetings or small talk, use a short label like "Greeting" or "Приветствие".`;

const DEFAULT_CONFIG: SessionTitleConfig = {
  enabled: true,
  prompt: DEFAULT_SESSION_TITLE_PROMPT,
  model: null,
};

function resolveConfigFile(dataDir: string): string {
  return path.join(dataDir, 'session-titles.json');
}

export function loadSessionTitleConfig(dataDir: string): SessionTitleConfig {
  const file = resolveConfigFile(dataDir);
  if (!existsSync(file)) {
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8');
    } catch {
      return DEFAULT_CONFIG;
    }
  }

  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_CONFIG;
    const record = raw as Record<string, unknown>;
    return {
      enabled: record.enabled !== false,
      prompt:
        typeof record.prompt === 'string' && record.prompt.trim()
          ? record.prompt.trim()
          : null,
      model:
        typeof record.model === 'string' && record.model.trim()
          ? record.model.trim()
          : null,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

/**
 * Блок `agents.title` для `opencode.json`. Возвращает null, если кастомизация
 * отключена или промпт пуст (оставляем встроенное поведение OpenCode).
 */
export function buildTitleAgentConfig(
  dataDir: string,
): Record<string, unknown> | null {
  const config = loadSessionTitleConfig(dataDir);
  if (config.enabled === false) return null;
  const prompt = config.prompt?.trim();
  if (!prompt) return null;
  const agent: Record<string, unknown> = { system: prompt };
  if (config.model) agent.model = config.model;
  return { title: agent };
}
