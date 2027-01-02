import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildChangelogBlock,
  buildReleaseNotesMarkdown,
  buildReleaseSidecar,
  computeNextVersion,
  readReleasesState,
  resolveRepositoryUrl,
  updateChangelog,
} from './release-notes.mjs';
import {
  DEFAULT_CHANNEL,
  SUPPORTED_CHANNELS,
  buildLocalReleaseManifest,
} from './release-manifest.mjs';

/**
 * Сборка версионируемого релиза Dev Brain.
 *
 * Компилирует language-core, server и web в изолированный временный каталог
 * .dev-brain/releases/.tmp-<id>/, пишет manifest.json (с semver-версией и
 * changelog) последним и атомарно переименовывает каталог в
 * .dev-brain/releases/<id>/. После публикации обновляет корневой CHANGELOG.md,
 * release-notes/<version>.md + .json и версию в корневом package.json.
 * Работающие dev-процессы и server/dist, web/dist при этом не затрагиваются.
 *
 * Использование:
 *   npm run release
 *   npm run release -- --keep 3 --reason manual
 *   npm run release -- --bump minor
 *   npm run release -- --version 1.2.3
 *   node scripts/release.mjs --reason merge --session <id> --commit <hash>
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devBrainDir = path.join(root, '.dev-brain');
const releasesDir = path.join(devBrainDir, 'releases');
const logsDir = path.join(devBrainDir, 'logs');
const activeFile = path.join(devBrainDir, 'runtime', 'active.json');
const releaseLogFile = path.join(logsDir, 'release-build.log');
const schemaVersionFile = path.join(root, 'server', 'src', 'database', 'schema-version.json');
const packageJsonFile = path.join(root, 'package.json');
const changelogFile = path.join(root, 'CHANGELOG.md');
const releaseNotesDir = path.join(root, 'release-notes');

const DEFAULT_KEEP = 5;
const STORAGE_REASONS = ['manual', 'merge'];
const MAX_LOG_STDERR = 64000;

function logLine(message, level = 'info') {
  const out = level === 'error' ? console.error : console.log;
  out(`[release] ${message}`);
}

function failUsage(message) {
  console.error(`[release] ${message}`);
  console.error(
    'Использование: node scripts/release.mjs [--keep N] [--reason manual|merge] [--session ID] [--commit HASH] [--bump auto|major|minor|patch] [--version X.Y.Z] [--channel stable|beta]',
  );
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    keep: DEFAULT_KEEP,
    reason: 'manual',
    sessionId: '',
    requestedCommit: '',
    bump: 'auto',
    version: '',
    channel: DEFAULT_CHANNEL,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '--help' || raw === '-h') {
      options.help = true;
      continue;
    }
    if (!raw.startsWith('--')) {
      failUsage(`Неизвестный аргумент: ${raw}`);
    }
    const eqIndex = raw.indexOf('=');
    const name = eqIndex === -1 ? raw.slice(2) : raw.slice(2, eqIndex);
    let value;
    if (eqIndex !== -1) {
      value = raw.slice(eqIndex + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined) failUsage(`Для --${name} не указано значение`);
      i += 1;
    }
    switch (name) {
      case 'keep': {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1) {
          failUsage(`--keep должен быть целым числом >= 1, получено: ${value}`);
        }
        options.keep = parsed;
        break;
      }
      case 'reason': {
        const normalized = String(value).trim().toLowerCase();
        if (!STORAGE_REASONS.includes(normalized)) {
          failUsage(`--reason должен быть manual или merge, получено: ${value}`);
        }
        options.reason = normalized;
        break;
      }
      case 'session':
        options.sessionId = String(value).trim();
        break;
      case 'commit':
        options.requestedCommit = String(value).trim();
        break;
      case 'bump': {
        const normalized = String(value).trim().toLowerCase();
        if (!['auto', 'major', 'minor', 'patch'].includes(normalized)) {
          failUsage(`--bump должен быть auto, major, minor или patch, получено: ${value}`);
        }
        options.bump = normalized;
        break;
      }
      case 'version':
        options.version = String(value).trim();
        break;
      case 'channel': {
        const normalized = String(value).trim().toLowerCase();
        if (!SUPPORTED_CHANNELS.includes(normalized)) {
          failUsage(`--channel должен быть ${SUPPORTED_CHANNELS.join(' или ')}, получено: ${value}`);
        }
        options.channel = normalized;
        break;
      }
      default:
        failUsage(`Неизвестный аргумент: --${name}`);
    }
  }

  return options;
}

function formatUtcStamp(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

function runGit(args) {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const details = result.error?.message || (result.stderr || '').trim() || 'неизвестная ошибка';
    throw new Error(`git ${args.join(' ')}: ${details}`);
  }
  return (result.stdout || '').trim();
}

function runGitOptional(args) {
  try {
    return runGit(args);
  } catch {
    return '';
  }
}

function readCommitSlice(fromHash, toHash) {
  const range = fromHash ? `${fromHash}..${toHash}` : toHash;
  const format = '%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b%x1e';
  const raw = runGit(['log', '--no-merges', '--reverse', `--format=${format}`, range]);
  const commits = [];
  for (const chunk of raw.split('\x1e')) {
    const record = chunk.replace(/^\r?\n/, '');
    if (!record.trim()) continue;
    const parts = record.split('\x1f');
    if (parts.length < 5) continue;
    const hash = parts[0].trim();
    const shortHash = parts[1].trim();
    const author = parts[2].trim();
    const date = parts[3].trim();
    const subject = parts[4].trim();
    const body = parts.slice(5).join('\x1f').trim();
    let paths = [];
    try {
      paths = runGitOptional([
        'diff-tree',
        '--no-commit-id',
        '--name-only',
        '-r',
        '--root',
        hash,
      ])
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      paths = [];
    }
    commits.push({ hash, shortHash, author, date, subject, body, paths });
  }
  return commits;
}

function persistReleaseFiles(entries) {
  const backups = [];
  try {
    for (const entry of entries) {
      if (entry.skipIfExists && existsSync(entry.file)) continue;
      const existed = existsSync(entry.file);
      const previous = existed ? readFileSync(entry.file) : null;
      mkdirSync(path.dirname(entry.file), { recursive: true });
      writeFileSync(entry.file, entry.content, 'utf8');
      backups.push({ file: entry.file, existed, previous });
    }
  } catch (error) {
    for (const backup of [...backups].reverse()) {
      try {
        if (backup.existed && backup.previous !== null) {
          writeFileSync(backup.file, backup.previous);
        } else {
          rmSync(backup.file, { force: true });
        }
      } catch {
        // стараемся восстановить максимум возможного
      }
    }
    throw error;
  }
}

function readJsonFile(file) {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function ensureDirs() {
  mkdirSync(releasesDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
}

function appendBuildLog(entry) {
  try {
    ensureDirs();
    appendFileSync(releaseLogFile, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch (error) {
    console.error(`[release] Не удалось записать ${path.relative(root, releaseLogFile)}: ${error.message}`);
  }
}

function cleanStaleTempDirs() {
  if (!existsSync(releasesDir)) return 0;
  let removed = 0;
  let entries = [];
  try {
    entries = readdirSync(releasesDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.name.startsWith('.tmp-')) continue;
    const target = path.join(releasesDir, entry.name);
    try {
      rmSync(target, { recursive: true, force: true });
      removed += 1;
    } catch (error) {
      logLine(`Не удалось удалить временный каталог ${entry.name}: ${error.message}`, 'error');
    }
  }
  return removed;
}

function resolveNpmInvocation(args) {
  const execPath = process.env.npm_execpath;
  if (execPath && /\.[cm]?js$/i.test(execPath) && existsSync(execPath)) {
    return { command: process.execPath, args: [execPath, ...args], shell: false };
  }
  if (process.platform === 'win32') {
    return { command: 'npm.cmd', args, shell: true };
  }
  return { command: 'npm', args, shell: false };
}

function createBuildRunner(collectedStderr) {
  return function runStep(label, command, args, options = {}) {
    const startedAt = Date.now();
    const result = spawnSync(command, args, {
      cwd: options.cwd ?? root,
      env: { ...process.env, ...(options.env ?? {}) },
      encoding: 'utf8',
      shell: Boolean(options.shell),
      windowsHide: true,
      maxBuffer: 128 * 1024 * 1024,
    });

    const stdout = result.stdout ?? '';
    const stderr = result.stderr ?? '';
    if (stderr.trim()) {
      collectedStderr.push(`### ${label}\n${stderr.trim()}`);
    }

    if (result.error) {
      const error = new Error(`шаг "${label}" не запустился: ${result.error.message}`);
      error.step = label;
      error.stderr = stderr;
      error.stdout = stdout;
      throw error;
    }
    if (result.status !== 0) {
      const code = result.status ?? result.signal ?? '?';
      const error = new Error(`шаг "${label}" завершился с ошибкой (код ${code})`);
      error.step = label;
      error.stderr = stderr;
      error.stdout = stdout;
      throw error;
    }

    logLine(`${label}: OK (${((Date.now() - startedAt) / 1000).toFixed(1)} с)`);
    return { stdout, stderr };
  };
}

function inspectReadyRelease(entryName) {
  const dir = path.join(releasesDir, entryName);
  try {
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  const manifest = readJsonFile(path.join(dir, 'manifest.json'));
  if (!manifest || typeof manifest !== 'object' || manifest.status !== 'ready') return null;
  return {
    id: typeof manifest.id === 'string' && manifest.id ? manifest.id : entryName,
    dirName: entryName,
    dir,
    builtAt: typeof manifest.builtAt === 'string' ? manifest.builtAt : '',
  };
}

function compareReleasesDesc(a, b) {
  const ta = Date.parse(a.builtAt || '');
  const tb = Date.parse(b.builtAt || '');
  const va = Number.isNaN(ta) ? 0 : ta;
  const vb = Number.isNaN(tb) ? 0 : tb;
  if (va !== vb) return vb - va;
  return String(b.id).localeCompare(String(a.id));
}

/**
 * Удаляет старые ready-релизы, оставляя N последних и всегда сохраняя активный
 * релиз из .dev-brain/runtime/active.json. Не-ready каталоги не трогает.
 */
function cleanupOldReleases(keep, protectedId) {
  if (!existsSync(releasesDir)) {
    return { removed: [], kept: [] };
  }
  let entries = [];
  try {
    entries = readdirSync(releasesDir, { withFileTypes: true });
  } catch {
    return { removed: [], kept: [] };
  }
  const ready = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const info = inspectReadyRelease(entry.name);
    if (info) ready.push(info);
  }
  ready.sort(compareReleasesDesc);

  const activeState = readJsonFile(activeFile);
  const activeId = typeof activeState?.releaseId === 'string' ? activeState.releaseId : '';
  const protectedReleaseId = protectedId || activeId;

  const kept = [];
  const removed = [];
  ready.forEach((release, index) => {
    const isProtected =
      (activeId && release.id === activeId) ||
      (protectedReleaseId && release.id === protectedReleaseId);
    if (index < keep || isProtected) {
      kept.push(release);
      return;
    }
    try {
      rmSync(release.dir, { recursive: true, force: true });
      removed.push(release.id);
    } catch (error) {
      logLine(`Не удалось удалить старый релиз ${release.id}: ${error.message}`, 'error');
    }
  });
  return { removed, kept };
}

function formatErrorDetails(stderr, stdout) {
  const parts = [];
  if (stderr && stderr.trim()) parts.push(stderr.trim());
  if (stdout && stdout.trim()) {
    const lines = stdout.trim().split(/\r?\n/);
    parts.push(lines.slice(-20).join('\n'));
  }
  return parts.join('\n');
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      [
        'Сборка версионируемого релиза Dev Brain в .dev-brain/releases/<id>/',
        '',
        'Опции:',
        `  --keep N            сколько последних готовых релизов хранить (по умолчанию ${DEFAULT_KEEP})`,
        '  --reason VALUE      причина сборки: manual (по умолчанию) или merge',
        '  --session ID        id AI-сессии (для лога, при запуске после merge)',
        '  --commit HASH       ожидаемый commit (для лога; фактический HEAD берётся из git)',
        '  --bump VALUE        правило следующей версии: auto (по умолчанию), major, minor, patch',
        '  --version X.Y.Z     явная semver-версия (строго больше всех выпущенных)',
        '  --channel VALUE     канал релиза: stable (по умолчанию) или beta',
      ].join('\n'),
    );
    return 0;
  }

  ensureDirs();

  const startedAtDate = new Date();
  const startedAt = startedAtDate.toISOString();
  let releaseId = '';
  let tmpDir = '';
  let finalDir = '';
  let commitHash = '';
  let branch = '';
  let shortCommit = '';
  let releaseVersion = '';
  let publishedDir = false;
  const collectedStderr = [];

  try {
    const staleRemoved = cleanStaleTempDirs();
    if (staleRemoved > 0) {
      logLine(`Очищены незавершённые временные каталоги: ${staleRemoved}`);
    }

    commitHash = runGit(['rev-parse', 'HEAD']);
    shortCommit = runGit(['rev-parse', '--short', 'HEAD']);
    branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    const releaseTimestamp = `${formatUtcStamp(startedAtDate)}`;

    const baseId = `${shortCommit}-${releaseTimestamp}`;
    releaseId = baseId;
    let suffix = 1;
    while (existsSync(path.join(releasesDir, releaseId))) {
      suffix += 1;
      releaseId = `${baseId}-${suffix}`;
    }

    if (options.requestedCommit && options.requestedCommit !== commitHash) {
      logLine(
        `Внимание: передан --commit ${options.requestedCommit}, но HEAD сейчас ${commitHash}; релиз собирается из HEAD`,
        'error',
      );
    }

    // ------------------------------------------------------------------
    // Версия, срез коммитов и релизные заметки готовятся в памяти до сборки:
    // при ошибке сборки файлы репозитория и версия не меняются.
    // ------------------------------------------------------------------
    const releasesState = readReleasesState(root);
    const packageJsonRaw = readFileSync(packageJsonFile, 'utf8');
    const packageJson = JSON.parse(packageJsonRaw.replace(/^\uFEFF/, ''));
    const currentVersion = String(packageJson?.version ?? '');
    const repositoryUrl = resolveRepositoryUrl(
      runGitOptional(['remote', 'get-url', 'origin']),
      process.env.DEV_BRAIN_REPOSITORY_URL || process.env.GITHUB_REPOSITORY_URL || '',
    );

    let rangeFrom = '';
    if (releasesState.latestHead) {
      const verified = runGitOptional([
        'rev-parse',
        '--verify',
        `${releasesState.latestHead}^{commit}`,
      ]);
      if (verified) {
        rangeFrom = releasesState.latestHead;
      } else {
        logLine(
          `Внимание: граница предыдущего релиза ${releasesState.latestHead} не найдена в git — срез коммитов берётся от начала истории`,
          'error',
        );
      }
    }

    const commits = readCommitSlice(rangeFrom, commitHash);
    releaseVersion = computeNextVersion({
      currentVersion,
      releasedVersions: releasesState.versions,
      commits,
      requestedVersion: options.version,
      bump: options.bump,
    });
    const releaseDate = startedAtDate.toISOString().slice(0, 10);
    const releaseNotesPath = path.join(releaseNotesDir, `${releaseVersion}.md`);
    const releaseNotesJsonPath = path.join(releaseNotesDir, `${releaseVersion}.json`);

    const generatedNotes = buildReleaseNotesMarkdown({
      version: releaseVersion,
      date: releaseDate,
      commits,
      repositoryUrl,
    });
    const existingNotes = existsSync(releaseNotesPath)
      ? readFileSync(releaseNotesPath, 'utf8')
      : '';
    const releaseNotesMarkdown = existingNotes.trim() ? existingNotes : generatedNotes;
    const changelogBlock = buildChangelogBlock({
      version: releaseVersion,
      date: releaseDate,
      commits,
      repositoryUrl,
    });
    const existingChangelog = existsSync(changelogFile) ? readFileSync(changelogFile, 'utf8') : '';
    const nextChangelog = updateChangelog(existingChangelog, changelogBlock, releaseVersion);
    const sidecar = buildReleaseSidecar({
      version: releaseVersion,
      date: releaseDate,
      previousVersion: releasesState.latestVersion,
      range: { from: rangeFrom || null, to: commitHash },
      commits,
      repositoryUrl,
    });
    const nextPackageJsonRaw = `${JSON.stringify(
      { ...packageJson, version: releaseVersion },
      null,
      2,
    )}\n`;

    tmpDir = path.join(releasesDir, `.tmp-${releaseId}`);
    finalDir = path.join(releasesDir, releaseId);
    const tmpServerDir = path.join(tmpDir, 'server');
    const tmpWebDir = path.join(tmpDir, 'web');

    logLine(
      `Сборка релиза ${releaseId} (версия ${releaseVersion}, commit ${shortCommit}, ветка ${branch}, причина ${options.reason}, коммитов в срезе ${commits.length})`,
    );

    mkdirSync(tmpServerDir, { recursive: true });
    mkdirSync(tmpWebDir, { recursive: true });

    const runStep = createBuildRunner(collectedStderr);
    const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
    const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!existsSync(tscBin)) {
      throw new Error(`не найден компилятор TypeScript: ${path.relative(root, tscBin)}`);
    }
    if (!existsSync(viteBin)) {
      throw new Error(`не найден Vite: ${path.relative(root, viteBin)}`);
    }

    const coreNpm = resolveNpmInvocation(['run', 'build:core']);
    runStep('build:core', coreNpm.command, coreNpm.args, { shell: coreNpm.shell });

    runStep(
      'server (tsc)',
      process.execPath,
      [
        tscBin,
        '-p',
        path.join(root, 'server', 'tsconfig.json'),
        '--outDir',
        tmpServerDir,
        '--incremental',
        'false',
      ],
      { cwd: root },
    );
    if (!existsSync(path.join(tmpServerDir, 'main.js'))) {
      throw new Error('после сборки server не найден server/main.js');
    }

    runStep(
      'web (tsc --noEmit)',
      process.execPath,
      [tscBin, '-p', path.join(root, 'web', 'tsconfig.json'), '--noEmit'],
      { cwd: root },
    );
    runStep(
      'web (vite build)',
      process.execPath,
      [viteBin, 'build', '--outDir', tmpWebDir, '--emptyOutDir'],
      { cwd: path.join(root, 'web') },
    );
    if (!existsSync(path.join(tmpWebDir, 'index.html'))) {
      throw new Error('после сборки web не найден web/index.html');
    }

    // Проверяем, что опубликованный server/main.js сможет разрешить зависимости
    // (включая workspace-пакет @dev-brain/language-core) из корневого node_modules.
    const resolutionScript =
      "const { createRequire } = require('node:module');" +
      `const req = createRequire(${JSON.stringify(path.join(tmpServerDir, 'main.js'))});` +
      "for (const mod of ['@nestjs/core', '@dev-brain/language-core']) { req.resolve(mod); }";
    runStep('проверка зависимостей релиза', process.execPath, ['-e', resolutionScript], { cwd: root });

    const schemaInfo = JSON.parse(readFileSync(schemaVersionFile, 'utf8').replace(/^\uFEFF/, ''));
    if (
      !Number.isInteger(schemaInfo.schemaVersion) ||
      !Number.isInteger(schemaInfo.minSchemaVersion)
    ) {
      throw new Error(
        `не удалось прочитать версии схемы БД из ${path.relative(root, schemaVersionFile)}`,
      );
    }
    const manifest = buildLocalReleaseManifest({
      id: releaseId,
      version: releaseVersion,
      commitHash,
      branch,
      builtAt: new Date().toISOString(),
      changelog: releaseNotesMarkdown,
      channel: options.channel,
      schemaVersion: schemaInfo.schemaVersion,
      minSchemaVersion: schemaInfo.minSchemaVersion,
    });
    writeFileSync(path.join(tmpDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    try {
      renameSync(tmpDir, finalDir);
      publishedDir = true;
    } catch (error) {
      throw new Error(
        `не удалось атомарно опубликовать релиз (${path.relative(root, tmpDir)} -> ${path.relative(root, finalDir)}): ${error.message}`,
      );
    }

    // Репозиторные артефакты публикуем только после успешной сборки; при сбое
    // записи откатываем файлы и убираем уже переименованный каталог релиза.
    try {
      persistReleaseFiles([
        { file: changelogFile, content: nextChangelog },
        { file: releaseNotesPath, content: releaseNotesMarkdown, skipIfExists: Boolean(existingNotes.trim()) },
        { file: releaseNotesJsonPath, content: `${JSON.stringify(sidecar, null, 2)}\n` },
        { file: packageJsonFile, content: nextPackageJsonRaw },
      ]);
    } catch (persistError) {
      try {
        rmSync(finalDir, { recursive: true, force: true });
        publishedDir = false;
      } catch {
        // ignore
      }
      throw new Error(
        `не удалось сохранить CHANGELOG.md/release-notes/version после сборки: ${persistError.message}`,
      );
    }

    const cleanup = cleanupOldReleases(options.keep, releaseId);

    const durationMs = Date.now() - startedAtDate.getTime();
    appendBuildLog({
      time: new Date().toISOString(),
      startedAt,
      finishedAt: new Date().toISOString(),
      id: releaseId,
      version: releaseVersion,
      commit: commitHash,
      shortCommit,
      branch,
      channel: options.channel,
      reason: options.reason,
      sessionId: options.sessionId || null,
      requestedCommit: options.requestedCommit || null,
      durationMs,
      result: 'success',
      error: null,
      stderr: collectedStderr.join('\n').slice(-MAX_LOG_STDERR),
      removedReleases: cleanup.removed,
    });

    logLine(`Готово: релиз ${releaseId} (версия ${releaseVersion}) за ${(durationMs / 1000).toFixed(1)} с`);
    logLine(`Каталог: ${path.relative(root, finalDir)}`);
    logLine(`Changelog: ${path.relative(root, changelogFile)}`);
    logLine(`Релизные заметки: ${path.relative(root, releaseNotesPath)}`);
    logLine(`Запуск backend: node ${path.relative(root, path.join(finalDir, 'server', 'main.js'))}`);
    if (cleanup.removed.length > 0) {
      logLine(`Очищены старые релизы: ${cleanup.removed.join(', ')}`);
    }
    logLine(`Лог сборок: ${path.relative(root, releaseLogFile)}`);
    return 0;
  } catch (error) {
    const durationMs = Date.now() - startedAtDate.getTime();
    const details = error?.stderr ? formatErrorDetails(error.stderr, error.stdout) : '';
    const message = error?.message ?? String(error);

    if (tmpDir) {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // подчистится при следующем запуске
      }
    }
    if (publishedDir && finalDir) {
      try {
        rmSync(finalDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }

    appendBuildLog({
      time: new Date().toISOString(),
      startedAt,
      finishedAt: new Date().toISOString(),
      id: releaseId || null,
      version: releaseVersion || null,
      commit: commitHash || null,
      shortCommit: shortCommit || null,
      branch: branch || null,
      reason: options.reason,
      sessionId: options.sessionId || null,
      requestedCommit: options.requestedCommit || null,
      durationMs,
      result: 'failed',
      step: error?.step || null,
      error: message,
      stderr: (details || collectedStderr.join('\n')).slice(-MAX_LOG_STDERR),
      removedReleases: [],
    });

    logLine(
      `ОШИБКА сборки релиза ${releaseId || '(id не определён)'}${releaseVersion ? ` (версия ${releaseVersion})` : ''}: ${message}`,
      'error',
    );
    if (details) {
      console.error(details);
    }
    logLine('Готовый релиз не создан, временный каталог удалён.', 'error');
    logLine(`Лог сборок: ${path.relative(root, releaseLogFile)}`, 'error');
    return 1;
  }
}

process.exitCode = main();
