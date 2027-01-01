import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_REPOSITORY_URL,
  buildChangelogBlock,
  buildReleaseNotesMarkdown,
  buildReleaseSidecar,
  bumpSemver,
  compareSemver,
  computeNextVersion,
  deriveBumpFromCommits,
  extractChangelogVersions,
  formatCommitUrl,
  isCommitVisibleInReleaseNotes,
  parseConventionalCommit,
  readReleasesState,
  resolveRepositoryUrl,
  updateChangelog,
} from '../scripts/release-notes.mjs';

const REPO = 'https://github.com/GTOsss/dev-brain';

function commit(overrides = {}) {
  return {
    hash: 'a'.repeat(40),
    shortHash: 'aaaaaaa',
    subject: 'feat(ui): новая кнопка',
    body: '',
    author: 'Dev',
    date: '2027-01-01T00:00:00.000Z',
    paths: ['web/src/ui/Button.tsx'],
    ...overrides,
  };
}

test('semver: сравнение и повышение версий', () => {
  assert.equal(compareSemver('1.0.0', '0.9.9') > 0, true);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.0-beta.1') > 0, true);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.1') > 0, true);
  assert.equal(bumpSemver('0.1.0', 'patch'), '0.1.1');
  assert.equal(bumpSemver('0.1.0', 'minor'), '0.2.0');
  assert.equal(bumpSemver('0.1.0', 'major'), '1.0.0');
  assert.equal(bumpSemver('1.2.0-beta.1', 'patch'), '1.2.0');
});

test('conventional commits: type/scope/breaking и правило bump', () => {
  assert.deepEqual(parseConventionalCommit('feat(ui)!: сломали API'), {
    type: 'feat',
    scope: 'ui',
    breaking: true,
    description: 'сломали API',
    hasType: true,
  });
  assert.equal(
    parseConventionalCommit('fix: x', 'BREAKING CHANGE: изменили контракт').breaking,
    true,
  );
  assert.equal(deriveBumpFromCommits([commit({ subject: 'fix: bug' })]), 'patch');
  assert.equal(deriveBumpFromCommits([commit({ subject: 'feat: new' })]), 'minor');
  assert.equal(
    deriveBumpFromCommits([commit({ subject: 'feat: new' }), commit({ subject: 'feat!: break' })]),
    'major',
  );
});

test('computeNextVersion: первый релиз фиксирует версию package.json, дальше bump', () => {
  assert.equal(
    computeNextVersion({
      currentVersion: '0.1.0',
      releasedVersions: [],
      commits: [commit({ subject: 'feat: new' })],
    }),
    '0.1.0',
  );
  assert.equal(
    computeNextVersion({
      currentVersion: '0.1.0',
      releasedVersions: ['0.1.0'],
      commits: [commit({ subject: 'fix: bug' })],
    }),
    '0.1.1',
  );
  assert.equal(
    computeNextVersion({
      currentVersion: '0.1.1',
      releasedVersions: ['0.1.0', '0.1.1'],
      commits: [commit({ subject: 'feat: new' })],
    }),
    '0.2.0',
  );
  assert.equal(
    computeNextVersion({
      currentVersion: '0.2.0',
      releasedVersions: ['0.2.0'],
      commits: [commit({ subject: 'chore: x' })],
      bump: 'major',
    }),
    '1.0.0',
  );
  assert.throws(() =>
    computeNextVersion({
      currentVersion: '0.1.0',
      releasedVersions: ['0.1.0'],
      requestedVersion: '0.1.0',
    }),
  );
  assert.throws(() =>
    computeNextVersion({
      currentVersion: '0.1.0',
      releasedVersions: ['0.1.1'],
      requestedVersion: '0.1.0',
    }),
  );
  assert.equal(
    computeNextVersion({
      currentVersion: '0.1.0',
      releasedVersions: ['0.1.0'],
      requestedVersion: '1.0.0',
    }),
    '1.0.0',
  );
  assert.throws(() =>
    computeNextVersion({
      currentVersion: '0.2.0',
      releasedVersions: ['0.1.0'],
      requestedVersion: '0.1.5',
    }),
  );
});

test('фильтрация технических коммитов: явные правила и смешанные пути', () => {
  assert.equal(isCommitVisibleInReleaseNotes(commit()), true);
  // fix, затронувший и код, и .spec/.task-manager, не теряется из-за смешанных путей
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({
        subject: 'fix(sessions): починили чат [t-1]',
        paths: ['server/src/sessions/x.ts', '.spec/8.md', '.task-manager/t-1.md'],
      }),
    ),
    true,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'fix(docs): только спека', paths: ['.spec/2.md'] }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'chore(tasks): задача', paths: ['.task-manager/t-1.md'] }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'chore: убрать мусор', paths: ['.spec/2.md'] }),
    ),
    false,
  );
  // chore с реальными продуктовыми изменениями не теряется (кроме chore(tasks))
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'chore: поправить поведение чата', paths: ['web/src/chat.tsx'] }),
    ),
    true,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({
        subject: 'chore(tasks): задача + код',
        paths: ['.task-manager/t-1.md', 'web/src/chat.tsx'],
      }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'refactor(ui): переписали', paths: ['web/src/a.tsx'] }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'test: добавили тест', paths: ['tests/x.test.mjs'] }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'docs: README', paths: ['README.md'] }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'ci: workflow', paths: ['.github/workflows/ci.yml'] }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'feat(tasks): только task-файл', paths: ['.task-manager/t-2.md'] }),
    ),
    false,
  );
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'fix(perf): улучшили рендер', paths: ['web/src/App.tsx'] }),
    ),
    true,
  );
  // коммит без conventional-типа с продуктовыми путями остаётся
  assert.equal(
    isCommitVisibleInReleaseNotes(
      commit({ subject: 'правка кнопки', paths: ['web/src/App.tsx'] }),
    ),
    true,
  );
});

test('resolveRepositoryUrl: ssh/https/фолбэк и ссылка на коммит', () => {
  assert.equal(resolveRepositoryUrl('git@github.com:GTOsss/dev-brain.git'), REPO);
  assert.equal(resolveRepositoryUrl('https://github.com/GTOsss/dev-brain.git'), REPO);
  assert.equal(resolveRepositoryUrl('', ''), DEFAULT_REPOSITORY_URL);
  assert.equal(resolveRepositoryUrl('git@github.com:other/repo.git', ''), 'https://github.com/other/repo');
  assert.equal(resolveRepositoryUrl('', 'https://github.com/env/repo.git'), 'https://github.com/env/repo');
  assert.equal(formatCommitUrl(REPO, 'abc1234'), `${REPO}/commit/abc1234`);
});

test('CHANGELOG.md: полный блок коммитов, вставка сверху без дублей', () => {
  const block1 = buildChangelogBlock({
    version: '0.1.0',
    date: '2027-01-01',
    commits: [
      commit({ hash: '1'.repeat(40), shortHash: '1111111', subject: 'feat: first', body: 'Подробности\nвторая строка' }),
      commit({
        hash: '2'.repeat(40),
        shortHash: '2222222',
        subject: 'chore(tasks): task',
        paths: ['.task-manager/t.md'],
      }),
    ],
    repositoryUrl: REPO,
  });
  assert.match(block1, /^## \[0\.1\.0\] - 2027-01-01/);
  assert.match(block1, /\[`1111111`\]\(https:\/\/github\.com\/GTOsss\/dev-brain\/commit\/1{40}\)/);
  assert.match(block1, /Подробности/);
  assert.match(block1, /chore\(tasks\): task/);

  const initial = updateChangelog('', block1, '0.1.0');
  assert.match(initial, /^# Changelog/);
  assert.deepEqual(extractChangelogVersions(initial), ['0.1.0']);

  const block2 = buildChangelogBlock({
    version: '0.2.0',
    date: '2027-01-02',
    commits: [commit({ subject: 'feat: second' })],
    repositoryUrl: REPO,
  });
  const updated = updateChangelog(initial, block2, '0.2.0');
  assert.deepEqual(extractChangelogVersions(updated), ['0.2.0', '0.1.0']);
  assert.match(updated, /feat: first/);
  assert.match(updated, /feat: second/);
  // повторная вставка той же версии — идемпотентна, без дублей
  assert.equal(updateChangelog(updated, block2, '0.2.0'), updated);
});

test('release notes md: только продуктовые изменения, версия/дата/ссылка/описание', () => {
  const markdown = buildReleaseNotesMarkdown({
    version: '1.2.3',
    date: '2027-03-04',
    commits: [
      commit({
        hash: 'b'.repeat(40),
        shortHash: 'bbbbbbb',
        subject: 'fix(runtime): обновили About',
        body: 'Подробное описание бага',
        paths: ['web/src/app/layout/AboutDialog.tsx', '.spec/4.md'],
      }),
      commit({
        hash: 'c'.repeat(40),
        shortHash: 'ccccccc',
        subject: 'chore(tasks): задача',
        paths: ['.task-manager/t-1.md'],
      }),
    ],
    repositoryUrl: REPO,
  });
  assert.match(markdown, /^# v1\.2\.3 — 2027-03-04/);
  assert.match(markdown, /\*\*Обновили About\*\* — \[bbbbbbb\]\(https:\/\/github\.com\/GTOsss\/dev-brain\/commit\/b{40}\)/);
  assert.match(markdown, /Подробное описание бага/);
  assert.doesNotMatch(markdown, /задача/);
});

test('readReleasesState: версии из sidecar/md/CHANGELOG и граница последнего релиза', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-brain-release-state-'));
  try {
    fs.mkdirSync(path.join(dir, 'release-notes'), { recursive: true });
    const sidecar = buildReleaseSidecar({
      version: '0.1.0',
      date: '2027-01-01',
      previousVersion: null,
      range: { from: null, to: 'f'.repeat(40) },
      commits: [commit()],
      repositoryUrl: REPO,
    });
    fs.writeFileSync(path.join(dir, 'release-notes', '0.1.0.json'), JSON.stringify(sidecar));
    fs.writeFileSync(path.join(dir, 'release-notes', '0.1.0.md'), '# v0.1.0 — 2027-01-01\n');
    fs.writeFileSync(
      path.join(dir, 'CHANGELOG.md'),
      '# Changelog\n\n## [0.0.9] - 2026-12-31\n\n- old\n\n## [0.1.0] - 2027-01-01\n\n- new\n',
    );
    const state = readReleasesState(dir);
    assert.deepEqual(state.versions, ['0.0.9', '0.1.0']);
    assert.equal(state.latestVersion, '0.1.0');
    assert.equal(state.latestHead, 'f'.repeat(40));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
