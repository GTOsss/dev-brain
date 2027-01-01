/**
 * Локальный CLI Dev Brain для harness-агента (подключается в PATH процесса
 * OpenCode через `OpencodeService.prepareEnvironment`).
 *
 * Команда `dev-brain worktree merge` вызывает серверный REST-метод мержа
 * (`POST /api/worktrees/merge`), поэтому статус сессии, авто-коммит, очистка
 * и broadcast `session:updated` идут через единый доменный код сервера.
 */
import * as path from 'path';

interface ParsedArgs {
  command: 'merge' | null;
  sessionId?: string;
  branch?: string;
  cwd?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice();
  // Допускаем и `dev-brain worktree merge`, и короткий `dev-brain merge`.
  if (args[0] === 'worktree') args.shift();
  const command = args[0] === 'merge' ? 'merge' : null;
  if (command) args.shift();

  const result: ParsedArgs = { command };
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
    if (flag === '--session' || flag === '-s') result.sessionId = readValue();
    else if (flag === '--branch' || flag === '-b') result.branch = readValue();
    else if (flag === '--cwd') result.cwd = readValue();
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
      'Использование: dev-brain worktree merge [опции]',
      '  --session <id>     id AI-сессии',
      '  --branch <name>    имя ветки worktree',
      '  --cwd <dir>        каталог внутри worktree (по умолчанию текущий)',
      'Без явных опций сессия определяется по текущему каталогу.',
    ].join('\n'),
  );
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.command !== 'merge') {
    printUsage();
    process.exit(2);
  }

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

void main().catch((error) => {
  console.error(`Ошибка: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
