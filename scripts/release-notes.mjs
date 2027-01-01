import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Чистые помощники релизного процесса Dev Brain:
 * - semver-версионирование по Conventional Commits;
 * - генерация общего CHANGELOG.md и пользовательских release-notes/<version>.md;
 * - фильтрация технических коммитов из пользовательской части релизных заметок;
 * - единое определение базового URL GitHub-репозитория.
 *
 * Модуль не запускает git и не пишет файлы — это делает scripts/release.mjs;
 * так правила легко покрываются unit-тестами (tests/release.test.mjs).
 */

export const DEFAULT_REPOSITORY_URL = 'https://github.com/GTOsss/dev-brain';

export const PRODUCT_TYPES = new Set(['feat', 'fix', 'perf', 'revert']);

/**
 * Типы коммитов, которые всегда считаются служебными для пользовательских заметок.
 * `chore` обрабатывается отдельно: служебный chore без продуктовых путей исключается,
 * но chore с реальными продуктовыми изменениями (и не chore(tasks)) остаётся.
 */
export const TECHNICAL_TYPES = new Set(['test', 'style', 'docs', 'refactor', 'ci', 'build']);

/**
 * Пути, изменения в которых сами по себе не являются продуктовой функцией:
 * задачи, спецификация, документация, CI, тесты и сгенерированные релизные файлы.
 */
const TECHNICAL_PATH_PREFIXES = [
  '.task-manager/',
  '.spec/',
  'docs/',
  '.github/',
  'tests/',
  'release-notes/',
  'temp/',
];

const PRODUCT_PATH_PREFIXES = [
  'server/src/',
  'web/src/',
  'web/src-tauri/',
  'packages/',
  'scripts/',
  'language-packs/',
];

const TECHNICAL_ROOT_FILES = new Set(['CHANGELOG.md']);

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

export function normalizeSemver(value) {
  return String(value ?? '')
    .trim()
    .replace(/^v/i, '');
}

export function parseSemver(value) {
  const normalized = normalizeSemver(value);
  const match = SEMVER_RE.exec(normalized);
  if (!match) return null;
  return {
    raw: normalized,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    build: match[5] ?? '',
  };
}

export function isValidSemver(value) {
  return parseSemver(value) !== null;
}

function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum) return -1;
  if (bNum) return 1;
  return a.localeCompare(b);
}

/** Сравнение semver: >0 если a новее b. */
export function compareSemver(a, b) {
  const pa = typeof a === 'string' ? parseSemver(a) : a;
  const pb = typeof b === 'string' ? parseSemver(b) : b;
  if (!pa || !pb) {
    return String(a ?? '').localeCompare(String(b ?? ''));
  }
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] - pb[key];
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const length = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const left = pa.prerelease[i];
    const right = pb.prerelease[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const diff = compareIdentifiers(left, right);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function maxSemver(values) {
  let max = null;
  for (const value of values) {
    const parsed = parseSemver(value);
    if (!parsed) continue;
    if (!max || compareSemver(parsed, max) > 0) max = parsed;
  }
  return max ? max.raw : null;
}

export function bumpSemver(version, kind) {
  const parsed = parseSemver(version);
  if (!parsed) throw new Error(`Некорректная semver-версия: ${version}`);
  if (!['major', 'minor', 'patch'].includes(kind)) {
    throw new Error(`Неизвестный тип повышения версии: ${kind}`);
  }
  // Снятие pre-release: следующая стабильная версия строго больше pre-release.
  if (parsed.prerelease.length > 0) {
    if (kind === 'major') return `${parsed.major + 1}.0.0`;
    if (kind === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
    return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  }
  if (kind === 'major') return `${parsed.major + 1}.0.0`;
  if (kind === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
  return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
}

export function parseConventionalCommit(subject, body = '') {
  const rawSubject = String(subject ?? '').trim();
  const rawBody = String(body ?? '');
  const match = /^([A-Za-z][A-Za-z0-9-]*)(?:\(([^)]+)\))?(!)?:\s*(.*)$/.exec(rawSubject);
  const type = match ? match[1].toLowerCase() : '';
  const scope = match && match[2] ? match[2].trim().toLowerCase() : '';
  const bang = Boolean(match && match[3]);
  const breaking =
    bang || /(^|\n)BREAKING[ -]CHANGE:\s*/.test(rawBody) || /(^|\n)BREAKING[ -]CHANGE:\s*/.test(rawSubject);
  const description = match ? match[4].trim() : rawSubject;
  return {
    type,
    scope,
    breaking,
    description,
    hasType: Boolean(match),
  };
}

export function normalizeRepoPath(value) {
  return String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

export function isProductPath(filePath) {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized) return false;
  return PRODUCT_PATH_PREFIXES.some(
    (prefix) => normalized === prefix.slice(0, -1) || normalized.startsWith(prefix),
  );
}

export function isTechnicalOnlyPath(filePath) {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized) return true;
  if (isProductPath(normalized)) return false;
  if (TECHNICAL_ROOT_FILES.has(normalized)) return true;
  if (TECHNICAL_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  // Корневые markdown-документы (README.md, AGENTS.md и т.п.) — не продукт.
  if (/^[^/]+\.(md|markdown)$/i.test(normalized)) return true;
  return false;
}

/**
 * Явные правила фильтрации пользовательских релизных заметок:
 * 1. Служебные типы test/style/docs/refactor/ci/build и коммиты `chore(tasks)` исключаются
 *    всегда.
 * 2. `chore` исключается, если он не затрагивает продуктовые пути; chore с продуктовыми
 *    изменениями (и не scope tasks) остаётся.
 * 3. Продуктовые типы (feat/fix/perf/revert) остаются, но если коммит меняет только
 *    технические пути (.task-manager, .spec, docs, CI, tests, release-notes) — исключается.
 * 4. Смешанный коммит (например, fix + .spec + .task-manager) остаётся, потому что
 *    в нём есть продуктовые пути (server/src, web/src, packages, scripts, language-packs).
 * 5. Коммит без распознанного conventional-типа остаётся, если он затрагивает
 *    продуктовые пути; чисто технические/документационные — исключается.
 */
export function isCommitVisibleInReleaseNotes(commit) {
  const parsed = parseConventionalCommit(commit.subject, commit.body);
  const paths = Array.isArray(commit.paths) ? commit.paths.map(normalizeRepoPath) : [];
  const hasProductPaths = paths.some(isProductPath);
  const hasPaths = paths.length > 0;
  const onlyTechnicalPaths = hasPaths && !hasProductPaths;

  if (parsed.type === 'chore') {
    if (parsed.scope === 'tasks') return false;
    return hasProductPaths;
  }
  if (TECHNICAL_TYPES.has(parsed.type)) return false;
  if (PRODUCT_TYPES.has(parsed.type)) {
    if (onlyTechnicalPaths) return false;
    return true;
  }
  if (onlyTechnicalPaths) return false;
  return true;
}

export function stripConventionalPrefix(subject) {
  const raw = String(subject ?? '').trim();
  const parsed = parseConventionalCommit(raw);
  return parsed.hasType ? parsed.description : raw;
}

export function formatReadableTitle(subject) {
  const text = stripConventionalPrefix(subject).trim();
  if (!text) return String(subject ?? '').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function escapeMarkdownLinkText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export function resolveRepositoryUrl(remoteUrl, envUrl) {
  const candidate = String(envUrl ?? '').trim() || String(remoteUrl ?? '').trim();
  if (!candidate) return DEFAULT_REPOSITORY_URL;
  let normalized = candidate.trim();
  const sshMatch = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/i.exec(normalized);
  if (sshMatch) {
    normalized = `https://${sshMatch[1]}/${sshMatch[2]}`;
  } else if (normalized.startsWith('git://')) {
    normalized = `https://${normalized.slice('git://'.length)}`;
  }
  if (/^https?:\/\//i.test(normalized)) {
    normalized = normalized.replace(/\.git$/i, '').replace(/\/+$/, '');
    return normalized;
  }
  return DEFAULT_REPOSITORY_URL;
}

export function formatCommitUrl(repositoryUrl, hash) {
  const base = String(repositoryUrl ?? '').trim().replace(/\/+$/, '') || DEFAULT_REPOSITORY_URL;
  return `${base}/commit/${encodeURIComponent(String(hash ?? '').trim())}`;
}

function indentBody(body) {
  const lines = String(body ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .split('\n');
  return lines.map((line) => (line.trim() ? `  ${line}` : '')).join('\n');
}

/** Блок версии для общего CHANGELOG.md (вся история, включая технические коммиты). */
export function buildChangelogBlock({ version, date, commits, repositoryUrl }) {
  const lines = [`## [${version}] - ${date}`, ''];
  const list = Array.isArray(commits) ? commits : [];
  if (list.length === 0) {
    lines.push('- Изменений нет.');
  } else {
    for (const commit of list) {
      const hash = String(commit.hash ?? '').trim();
      const shortHash = String(commit.shortHash ?? hash.slice(0, 7)).trim();
      const subject = String(commit.subject ?? '').trim();
      const url = formatCommitUrl(repositoryUrl, hash || shortHash);
      lines.push(`- [\`${shortHash}\`](${url}) — ${subject}`);
      const body = indentBody(commit.body);
      if (body) {
        lines.push(body);
      }
    }
  }
  return lines.join('\n');
}

export function extractChangelogVersions(changelog) {
  const versions = [];
  for (const line of String(changelog ?? '').split(/\r?\n/)) {
    const match = /^## \[([^\]]+)\]/.exec(line.trim());
    if (match) versions.push(match[1].trim());
  }
  return versions;
}

/**
 * Вставляет новый блок версии в начало секции релизов, сохраняя старые блоки.
 * Если блок этой версии уже есть — возвращает исходный текст без дублей.
 */
export function updateChangelog(existing, newBlock, version) {
  const content = String(existing ?? '').replace(/\r\n/g, '\n');
  const versions = extractChangelogVersions(content);
  if (version && versions.includes(String(version))) return content;

  const block = String(newBlock ?? '').trim();
  if (!content.trim()) {
    return `# Changelog\n\n${block}\n`;
  }
  const lines = content.split('\n');
  let insertIndex = lines.findIndex((line) => /^## \[/.test(line.trim()));
  if (insertIndex === -1) {
    const trimmed = content.replace(/\s+$/, '');
    return `${trimmed}\n\n${block}\n`;
  }
  const before = lines.slice(0, insertIndex).join('\n').replace(/\s+$/, '');
  const after = lines.slice(insertIndex).join('\n').replace(/\s+$/, '');
  return `${before ? `${before}\n\n` : ''}${block}\n\n${after}\n`;
}

/**
 * Пользовательский markdown релиза (release-notes/<version>.md).
 * Генерируется один раз и дальше может редактироваться вручную.
 */
export function buildReleaseNotesMarkdown({ version, date, commits, repositoryUrl }) {
  const visible = (Array.isArray(commits) ? commits : []).filter(isCommitVisibleInReleaseNotes);
  const lines = [`# v${normalizeSemver(version)} — ${date}`, ''];
  if (visible.length === 0) {
    lines.push('_Нет изменений, видимых пользователю._');
    return `${lines.join('\n')}\n`;
  }
  for (const commit of visible) {
    const hash = String(commit.hash ?? '').trim();
    const shortHash = String(commit.shortHash ?? hash.slice(0, 7)).trim();
    const title = escapeMarkdownLinkText(formatReadableTitle(commit.subject));
    const url = formatCommitUrl(repositoryUrl, hash || shortHash);
    lines.push(`- **${title}** — [${shortHash}](${url})`);
    const body = indentBody(commit.body);
    if (body) {
      lines.push(body);
    }
    lines.push('');
  }
  return `${lines.join('\n').replace(/\s+$/, '')}\n`;
}

export function buildCommitRecord(commit) {
  const parsed = parseConventionalCommit(commit.subject, commit.body);
  return {
    hash: commit.hash,
    shortHash: commit.shortHash,
    subject: commit.subject,
    body: commit.body ?? '',
    author: commit.author ?? '',
    date: commit.date ?? '',
    paths: Array.isArray(commit.paths) ? commit.paths : [],
    type: parsed.type || null,
    scope: parsed.scope || null,
    breaking: parsed.breaking,
    technical: !isCommitVisibleInReleaseNotes(commit),
  };
}

export function buildReleaseSidecar({
  version,
  date,
  previousVersion,
  range,
  commits,
  repositoryUrl,
}) {
  return {
    version: normalizeSemver(version),
    date,
    tag: `v${normalizeSemver(version)}`,
    repositoryUrl: String(repositoryUrl || DEFAULT_REPOSITORY_URL).replace(/\/+$/, ''),
    previousVersion: previousVersion || null,
    range: {
      from: range?.from ?? null,
      to: range?.to ?? null,
    },
    commits: (Array.isArray(commits) ? commits : []).map(buildCommitRecord),
  };
}

export function deriveBumpFromCommits(commits) {
  let bump = 'patch';
  for (const commit of Array.isArray(commits) ? commits : []) {
    const parsed = parseConventionalCommit(commit.subject, commit.body);
    if (parsed.breaking) return 'major';
    if (parsed.type === 'feat') bump = 'minor';
  }
  return bump;
}

/**
 * Детерминированное правило следующей версии:
 * - первая версия (нет выпущенных релизов) — текущая версия корневого package.json;
 * - далее — bump по Conventional Commits (breaking → major, feat → minor, иначе patch)
 *   от максимума из последней выпущенной и текущей версии package.json;
 * - явный --version должен быть валидным semver строго больше всех выпущенных версий;
 * - явный --bump (major/minor/patch) переопределяет вывод из коммитов.
 */
export function computeNextVersion({
  currentVersion,
  releasedVersions = [],
  commits = [],
  requestedVersion = '',
  bump = 'auto',
}) {
  const validReleased = releasedVersions
    .map((version) => parseSemver(version))
    .filter(Boolean)
    .map((parsed) => parsed.raw);
  const latestReleased = maxSemver(validReleased);
  const requested = String(requestedVersion ?? '').trim();

  if (requested) {
    const parsed = parseSemver(requested);
    if (!parsed) throw new Error(`--version должен быть корректной semver-версией: ${requested}`);
    if (validReleased.includes(parsed.raw)) {
      throw new Error(`Версия ${parsed.raw} уже выпущена — повторное использование запрещено`);
    }
    if (latestReleased && compareSemver(parsed, latestReleased) <= 0) {
      throw new Error(
        `Версия ${parsed.raw} не больше последней выпущенной ${latestReleased} — уменьшение запрещено`,
      );
    }
    const current = parseSemver(currentVersion);
    if (current && compareSemver(parsed, current) < 0) {
      throw new Error(
        `Версия ${parsed.raw} меньше текущей версии package.json (${current.raw}) — уменьшение запрещено`,
      );
    }
    return parsed.raw;
  }

  if (validReleased.length === 0) {
    const current = parseSemver(currentVersion);
    if (!current) {
      throw new Error(
        `Некорректная версия в корневом package.json (${currentVersion}); укажите --version`,
      );
    }
    return current.raw;
  }

  const current = parseSemver(currentVersion);
  const base = maxSemver([...validReleased, ...(current ? [current.raw] : [])]) || latestReleased;
  const resolvedBump =
    String(bump || 'auto').trim().toLowerCase() === 'auto'
      ? deriveBumpFromCommits(commits)
      : String(bump).trim().toLowerCase();
  if (!['major', 'minor', 'patch'].includes(resolvedBump)) {
    throw new Error(`--bump должен быть auto|major|minor|patch, получено: ${bump}`);
  }
  const next = bumpSemver(base, resolvedBump);
  if (latestReleased && compareSemver(next, latestReleased) <= 0) {
    throw new Error(`Следующая версия ${next} должна быть строго больше ${latestReleased}`);
  }
  return next;
}

export function readReleasesState(rootDir) {
  const notesDir = path.join(rootDir, 'release-notes');
  const versions = new Map();
  let latestHead = null;
  let latestVersion = null;
  let latestDate = null;

  if (existsSync(notesDir)) {
    let entries = [];
    try {
      entries = readdirSync(notesDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const sidecars = new Map();
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const version = normalizeSemver(entry.name.slice(0, -'.json'.length));
      if (!isValidSemver(version)) continue;
      try {
        const raw = JSON.parse(readFileSync(path.join(notesDir, entry.name), 'utf8').replace(/^\uFEFF/, ''));
        if (raw && typeof raw === 'object') {
          sidecars.set(version, raw);
          versions.set(version, raw);
        }
      } catch {
        // повреждённый sidecar игнорируем
      }
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const version = normalizeSemver(entry.name.slice(0, -'.md'.length));
      if (isValidSemver(version) && !versions.has(version)) versions.set(version, null);
    }
    const sorted = [...versions.keys()].sort(compareSemver);
    if (sorted.length > 0) {
      latestVersion = sorted[sorted.length - 1];
      const latestSidecar = sidecars.get(latestVersion);
      latestHead =
        (latestSidecar && typeof latestSidecar.range?.to === 'string' && latestSidecar.range.to) ||
        (latestSidecar &&
          Array.isArray(latestSidecar.commits) &&
          latestSidecar.commits.length > 0 &&
          latestSidecar.commits[latestSidecar.commits.length - 1].hash) ||
        null;
      latestDate =
        latestSidecar && typeof latestSidecar.date === 'string' ? latestSidecar.date : null;
    }
  }

  const changelogPath = path.join(rootDir, 'CHANGELOG.md');
  if (existsSync(changelogPath)) {
    try {
      const changelog = readFileSync(changelogPath, 'utf8');
      for (const version of extractChangelogVersions(changelog)) {
        if (isValidSemver(version)) versions.set(normalizeSemver(version), versions.get(version) ?? null);
      }
    } catch {
      // ignore
    }
  }

  const allVersions = [...versions.keys()].sort(compareSemver);
  return {
    versions: allVersions,
    latestVersion: allVersions.length > 0 ? allVersions[allVersions.length - 1] : latestVersion,
    latestHead,
    latestDate,
  };
}

export const TECHNICAL_FILTER_RULES = Object.freeze({
  technicalTypes: [...TECHNICAL_TYPES, 'chore'],
  productTypes: [...PRODUCT_TYPES],
  technicalPathPrefixes: [...TECHNICAL_PATH_PREFIXES],
  productPathPrefixes: [...PRODUCT_PATH_PREFIXES],
});
