/**
 * Происхождение AI-сессии: по первому пользовательскому сообщению определяем,
 * что за сессия (просто текст, задача/задачи, ссылки на спеку), и храним
 * выжимку для списка сессий, точек-индикаторов и preview-тултипа.
 */
export interface SessionOrigin {
  /** Первое пользовательское сообщение (с токенами `/.spec/...`/`/.task-manager/...`). */
  text: string;
  /** Уникальные токены задач `/.task-manager/...` из первого сообщения. */
  tasks: string[];
  /** Уникальные токены спецификаций `/.spec/...` из первого сообщения. */
  specs: string[];
}

const MAX_ORIGIN_TEXT_LENGTH = 4000;
const ORIGIN_REF_TOKEN_RE =
  /\/\.spec\/(?:[^\s]*?\.md|[^\s]+)|\/\.task-manager\/[^\s]+?\.md/g;

export function buildSessionOrigin(content: string): SessionOrigin {
  const text = (content ?? '').slice(0, MAX_ORIGIN_TEXT_LENGTH);
  const tasks: string[] = [];
  const specs: string[] = [];
  const seenTasks = new Set<string>();
  const seenSpecs = new Set<string>();
  for (const match of text.matchAll(ORIGIN_REF_TOKEN_RE)) {
    const token = match[0];
    if (token.startsWith('/.task-manager/')) {
      if (seenTasks.has(token)) continue;
      seenTasks.add(token);
      tasks.push(token);
    } else {
      if (seenSpecs.has(token)) continue;
      seenSpecs.add(token);
      specs.push(token);
    }
  }
  return { text, tasks, specs };
}
