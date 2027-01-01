/**
 * Локальный CLI Dev Brain для harness-агента (подключается в PATH процесса
 * OpenCode через `OpencodeService.prepareEnvironment`).
 *
 * Команда `dev-brain worktree merge` вызывает серверный REST-метод мержа
 * (`POST /api/worktrees/merge`), а `dev-brain worktree merge-all` — пакетный
 * мерж активных worktree-сессий проекта (`POST /api/worktrees/merge-all`).
 * Поэтому статус сессии, авто-коммит, очистка и broadcast `session:updated`
 * идут через единый доменный код сервера.
 */
import * as path from 'path';

type CliCommand = 'merge' | 'merge-all' | null;

interface ParsedArgs {
  command: CliCommand;
  sessionId?: string;
  sessionIds: string[];
  branch?: string;
  cwd?: string;
  all: boolean;
  projectId?: string;
  batchId?: string;
  json: boolean;
}

interface MergeAllResponse {
  batchId?: string;
  status?: string;
  projectId?: string;
  merged?: Array<{
    sessionId: string;
    title?: string;
    branch?: string | null;
    commitHash?: string | null;
    committedChanges?: boolean;
    alreadyMerged?: boolean;
  }>;
  skipped?: Array<{
    sessionId: string;
    title?: string;
    branch?: string | null;
    code?: string;
    message?: string;
  }>;
  conflict?: {
    sessionId?: string;
    conflictId?: string | null;
    conflicts?: string[];
    code?: string;
    message?: string | null;
  } | null;
  blocked?: {
    sessionId?: string;
    conflictId?: string | null;
    conflicts?: string[];
  } | null;
  conflictId?: string | null;
  remaining?: number;
  sessions?: Array<{
    sessionId: string;
    title?: string;
    branch?: string | null;
    status?: string;
    code?: string | null;
    message?: string | null;
  }>;
}

function parseBooleanFlag(inlineValue: string | undefined): boolean {
  if (inlineValue === undefined) return true;
  const normalized = inlineValue.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0' && normalized !== 'no';
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice();
  // Допускаем и `dev-brain worktree merge[-all]`, и короткий `dev-brain merge[-all]`.
  if (args[0] === 'worktree') args.shift();
  const first = args[0];
  const command: CliCommand = first === 'merge' || first === 'merge-all' ? first : null;
  if (command) args.shift();

  const result: ParsedArgs = {
    command,
    sessionIds: [],
    all: false,
    json: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const [flag, inlineValue] = arg.includes('=')
      ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
      : [arg, undefined];
    const readValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return undefined;
      i += 1;
      return next;
    };
    if (flag === '--session' || flag === '-s') {
      const value = readValue();
      if (value) {
        result.sessionIds.push(value);
        result.sessionId = value;
      }
    } else if (flag === '--branch' || flag === '-b') {
      result.branch = readValue();
    } else if (flag === '--cwd') {
      result.cwd = readValue();
    } else if (flag === '--all') {
      result.all = parseBooleanFlag(inlineValue);
    } else if (flag === '--project') {
      result.projectId = readValue();
    } else if (flag === '--batch') {
      result.batchId = readValue();
    } else if (flag === '--json') {
      result.json = parseBooleanFlag(inlineValue);
    }
  }
  return result;
}

function extractErrorMessage(raw: string, fallback: string): string {
  try {
    const parsed = JSON.parse(raw) as {
      message?: unknown;
      code?: unknown;
      jobId?: unknown;
      details?: { conflictId?: unknown } | null;
    };
    let message = '';
    if (Array.isArray(parsed.message)) {
      message = parsed.message.filter((item) => typeof item === 'string').join('; ');
    } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
      message = parsed.message.trim();
    }
    if (message) {
      const extra: string[] = [];
      if (typeof parsed.code === 'string' && parsed.code) extra.push(parsed.code);
      if (typeof parsed.jobId === 'string' && parsed.jobId) extra.push(`job ${parsed.jobId}`);
      const conflictId = parsed.details?.conflictId;
      if (typeof conflictId === 'string' && conflictId) extra.push(`conflict ${conflictId}`);
      return extra.length ? `${message} [${extra.join(', ')}]` : message;
    }
  } catch {
    // ответ не JSON — используем текст как есть
  }
  return raw.trim() || fallback;
}

function printUsage(): void {
  console.error(
    [
      'Использование:',
      '  dev-brain worktree merge [опции]',
      '    --session <id>     id AI-сессии',
      '    --branch <name>    имя ветки worktree',
      '    --cwd <dir>        каталог внутри worktree (по умолчанию текущий)',
      '  dev-brain worktree merge-all [опции]',
      '    --all              вмержить все активные worktree-сессии проекта',
      '    --session <id>     id сессии (можно несколько раз)',
      '    --project <id>     id проекта',
      '    --batch <batchId>  продолжить сохранённый batch',
      '    --cwd <dir>        каталог проекта или worktree (по умолчанию текущий)',
      '    --json             машиночитаемый JSON-вывод',
      'Без явных опций сессия/проект определяются по текущему каталогу.',
    ].join('\n'),
  );
}

function resolveCliContext(): { token: string; apiUrl: string } {
  const token = process.env.DEV_BRAIN_TOKEN?.trim();
  if (!token) {
    console.error(
      'Ошибка: переменная DEV_BRAIN_TOKEN не задана (CLI доступен только из harness Dev Brain).',
    );
    process.exit(1);
  }
  const apiUrl = (process.env.DEV_BRAIN_API_URL?.trim() || 'http://127.0.0.1:3001').replace(
    /\/+$/,
    '',
  );
  return { token, apiUrl };
}

async function runMerge(parsed: ParsedArgs): Promise<void> {
  const { token, apiUrl } = resolveCliContext();
  const cwd = path.resolve(parsed.cwd || process.cwd());
  const payload: Record<string, string> = { cwd };
  if (parsed.sessionId) payload.sessionId = parsed.sessionId;
  if (parsed.branch) payload.branch = parsed.branch;

  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetch(`${apiUrl}/api/worktrees/merge`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Ошибка: не удалось обратиться к API Dev Brain (${apiUrl}): ${message}`);
    process.exit(1);
  }

  const raw = await response.text();
  if (!response.ok) {
    console.error(`Ошибка мержа (${response.status}): ${extractErrorMessage(raw, 'запрос отклонён')}`);
    process.exit(1);
  }

  let result: {
    session?: { id?: string; title?: string; worktree?: { branch?: string } | null };
    merge?: {
      branch?: string;
      commitHash?: string | null;
      committedChanges?: boolean;
      alreadyMerged?: boolean;
    };
  } = {};
  try {
    result = raw ? (JSON.parse(raw) as typeof result) : {};
  } catch {
    // ignore malformed body
  }
  const branch = result.merge?.branch ?? result.session?.worktree?.branch ?? parsed.branch;
  const commit = result.merge?.commitHash ? `, HEAD ${result.merge.commitHash.slice(0, 12)}` : '';
  if (result.merge?.alreadyMerged) {
    console.log(`Ветка ${branch} уже вмержена в основную${commit}.`);
  } else {
    const autoCommit = result.merge?.committedChanges
      ? ' Незакоммиченные изменения worktree закоммичены.'
      : '';
    console.log(`Ветка ${branch} вмержена в основную squash-коммитом${commit}.${autoCommit}`);
  }
  console.log('Worktree и ветка удалены; статус сессии обновлён.');
}

function printMergeAllHuman(result: MergeAllResponse, requestedBatchId?: string): void {
  const merged = result.merged ?? [];
  const skipped = result.skipped ?? [];
  const sessions = result.sessions ?? [];
  const remaining = typeof result.remaining === 'number' ? result.remaining : 0;
  const total = sessions.length || merged.length + skipped.length + remaining;
  const batchId = result.batchId ?? requestedBatchId ?? '';
  const conflict = result.conflict ?? result.blocked ?? null;
  const conflictSessionId = conflict?.sessionId ?? null;
  const conflictEntry = conflictSessionId
    ? sessions.find((session) => session.sessionId === conflictSessionId)
    : undefined;
  const conflictLabel = conflictSessionId
    ? `${conflictEntry?.title || conflictEntry?.branch || conflictSessionId} (${conflictSessionId})`
    : '';

  if (result.status === 'completed') {
    console.log(`Вмержено ${merged.length} из ${total}, осталось ${remaining}.`);
  } else if (result.status === 'blocked') {
    console.log(
      `Вмержено ${merged.length} из ${total}, осталось ${remaining}, конфликт в сессии ${conflictLabel}.`,
    );
  } else {
    console.log(
      `Вмержено ${merged.length} из ${total}, осталось ${remaining}, пакетный мерж остановлен.`,
    );
  }

  if (skipped.length > 0) {
    console.log('Пропущено:');
    for (const item of skipped) {
      const name = item.title ? `${item.title} (${item.sessionId})` : item.sessionId;
      const reason = item.message || item.code || 'причина не указана';
      const code = item.code ? ` [${item.code}]` : '';
      console.log(`- ${name}: ${reason}${code}`);
    }
  }

  if (result.status === 'blocked' || result.status === 'failed') {
    if (batchId) console.log(`batch ${batchId}`);
    if (result.status === 'blocked' && conflictSessionId) {
      const conflictId = conflict?.conflictId ?? result.conflictId ?? '';
      console.log(`conflict ${conflictSessionId} ${conflictId}`);
    }
    const remainingSessions = sessions.filter(
      (session) => session.status === 'pending' || session.status === 'blocked',
    );
    if (remainingSessions.length > 0) {
      console.log('Оставшиеся сессии:');
      for (const session of remainingSessions) {
        const label = session.title || session.branch || session.sessionId;
        const branch = session.branch && session.title ? ` (${session.branch})` : '';
        const suffix = session.status === 'blocked' ? ' [конфликт]' : '';
        console.log(`- ${session.sessionId} ${label}${branch}${suffix}`);
      }
    }
    if (batchId) {
      console.log(`Продолжить: dev-brain worktree merge-all --batch ${batchId}`);
    }
  }
}

async function runMergeAll(parsed: ParsedArgs): Promise<void> {
  const { token, apiUrl } = resolveCliContext();
  const cwd = path.resolve(parsed.cwd || process.cwd());
  const payload: Record<string, unknown> = { cwd };
  if (parsed.sessionIds.length > 0) payload.sessionIds = parsed.sessionIds;
  if (parsed.all) payload.all = true;
  if (parsed.projectId) payload.projectId = parsed.projectId;
  if (parsed.batchId) payload.batchId = parsed.batchId;

  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetch(`${apiUrl}/api/worktrees/merge-all`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Ошибка: не удалось обратиться к API Dev Brain (${apiUrl}): ${message}`);
    process.exitCode = 1;
    return;
  }

  const raw = await response.text();
  if (!response.ok) {
    console.error(
      `Ошибка пакетного мержа (${response.status}): ${extractErrorMessage(raw, 'запрос отклонён')}`,
    );
    process.exitCode = 1;
    return;
  }

  let result: MergeAllResponse = {};
  try {
    result = raw ? (JSON.parse(raw) as MergeAllResponse) : {};
  } catch {
    // ignore malformed body
  }

  if (parsed.json) {
    console.log(raw.trim() || JSON.stringify(result));
  } else {
    printMergeAllHuman(result, parsed.batchId);
  }
  process.exitCode = result.status === 'completed' ? 0 : 1;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.command === 'merge') {
    await runMerge(parsed);
    return;
  }
  if (parsed.command === 'merge-all') {
    await runMergeAll(parsed);
    return;
  }
  printUsage();
  process.exit(2);
}

void main().catch((error) => {
  console.error(`Ошибка: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
