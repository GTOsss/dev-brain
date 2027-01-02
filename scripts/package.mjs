import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Сборка Windows-инсталлятора Dev Brain (NSIS + MSI) и публикация в GitHub Releases.
 *
 * Что делает:
 *  1. собирает версионируемый runtime-релиз (`scripts/release.mjs`, если не передан
 *     --skip-release) и берёт готовый `.dev-brain/releases/<id>/`;
 *  2. собирает `web/dist` (нужен Tauri для встроенного fallback-UI);
 *  3. готовит самодостаточный runtime в `.dev-brain/package/runtime/`: встроенный
 *     Node.js, production-зависимости сервера (включая better-sqlite3, LSP и
 *     TypeScript), скрипты runtime/gateway, релизные заметки, языковые паки,
 *     пресеты и активный релиз;
 *  4. копирует runtime в ресурсы Tauri (`web/src-tauri/resources/runtime`) и
 *     запускает `tauri build` с целями NSIS и MSI;
 *  5. раскладывает артефакты в `.dev-brain/installer/<version>/`, считает sha256
 *     (`SHA256SUMS.txt`) и по флагу `--publish` создаёт/обновляет GitHub Release
 *     по тегу `v<version>` через GitHub CLI (`gh`).
 *
 * Артефакты и `.dev-brain/` не коммитятся в git.
 *
 * Использование:
 *   npm run package:windows
 *   npm run package:windows -- --skip-release
 *   npm run package:windows -- --skip-tauri
 *   npm run publish:windows          # то же + публикация через gh
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const devBrainDir = path.join(root, '.dev-brain');
const releasesDir = path.join(devBrainDir, 'releases');
const packageDir = path.join(devBrainDir, 'package');
const stagingDir = path.join(packageDir, 'runtime');
const installerDir = path.join(devBrainDir, 'installer');
const tauriDir = path.join(root, 'web', 'src-tauri');
const tauriResourcesDir = path.join(tauriDir, 'resources');
const tauriRuntimeResourcesDir = path.join(tauriResourcesDir, 'runtime');
const packageConfigFile = path.join(tauriDir, 'tauri.package.conf.json');
const tauriCli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');

function log(message) {
  console.log(`[package] ${message}`);
}

function failUsage(message) {
  console.error(`[package] ${message}`);
  console.error(
    'Использование: node scripts/package.mjs [--skip-release] [--skip-tauri] [--publish] [--release-id ID] [--version X.Y.Z]',
  );
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    skipRelease: false,
    skipTauri: false,
    publish: false,
    releaseId: '',
    version: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Сборка Windows-инсталлятора Dev Brain (NSIS + MSI)',
          '',
          'Опции:',
          '  --skip-release      не запускать scripts/release.mjs (использовать готовый релиз)',
          '  --release-id ID     конкретный релиз из .dev-brain/releases/<id>',
          '  --version X.Y.Z     переопределить версию инсталлятора',
          '  --skip-tauri        только подготовить runtime-пакет без tauri build',
          '  --publish           опубликовать артефакты в GitHub Release v<version> через gh',
        ].join('\n'),
      );
      process.exit(0);
    }
    if (arg === '--skip-release') options.skipRelease = true;
    else if (arg === '--skip-tauri') options.skipTauri = true;
    else if (arg === '--publish') options.publish = true;
    else if (arg === '--release-id') options.releaseId = String(argv[++i] ?? '').trim();
    else if (arg === '--version') options.version = String(argv[++i] ?? '').trim();
    else failUsage(`Неизвестный аргумент: ${arg}`);
  }
  return options;
}

function resolveNpmInvocation(args) {
  const execPath = process.env.npm_execpath;
  if (execPath && /\.[cm]?js$/i.test(execPath) && existsSync(execPath)) {
    return { command: process.execPath, args: [execPath, ...args], shell: false };
  }
  if (process.platform === 'win32') return { command: 'npm.cmd', args, shell: true };
  return { command: 'npm', args, shell: false };
}

function runStep(label, command, args, options = {}) {
  const startedAt = Date.now();
  log(`${label}...`);
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    shell: Boolean(options.shell),
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  if (result.status !== 0) {
    const details = options.capture
      ? `\n${(result.stderr || '').trim()}\n${(result.stdout || '').trim()}`
      : '';
    throw new Error(`${label}: код ${result.status ?? result.signal ?? '?'}${details}`);
  }
  log(`${label}: OK (${((Date.now() - startedAt) / 1000).toFixed(1)} с)`);
  return result;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function listReadyReleases() {
  if (!existsSync(releasesDir)) return [];
  const releases = [];
  for (const entry of readdirSync(releasesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(releasesDir, entry.name);
    const manifestFile = path.join(dir, 'manifest.json');
    if (!existsSync(manifestFile)) continue;
    try {
      const manifest = readJson(manifestFile);
      if (manifest?.status !== 'ready') continue;
      releases.push({
        id: typeof manifest.id === 'string' && manifest.id ? manifest.id : entry.name,
        dir,
        manifest,
      });
    } catch {
      // повреждённый релиз пропускаем
    }
  }
  releases.sort((a, b) => {
    const ta = Date.parse(a.manifest.builtAt || '') || 0;
    const tb = Date.parse(b.manifest.builtAt || '') || 0;
    if (ta !== tb) return tb - ta;
    return String(b.id).localeCompare(String(a.id));
  });
  return releases;
}

function chooseRelease(options, version) {
  const releases = listReadyReleases();
  if (releases.length === 0) {
    throw new Error('Нет готовых релизов в .dev-brain/releases. Выполните: npm run release');
  }
  if (options.releaseId) {
    const exact = releases.find((r) => r.id === options.releaseId);
    if (!exact) throw new Error(`Релиз "${options.releaseId}" не найден или не ready`);
    return exact;
  }
  if (version) {
    const byVersion = releases.find((r) => String(r.manifest.version || '') === version);
    if (byVersion) return byVersion;
  }
  return releases[0];
}

function copyFileInto(from, to) {
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
}

function prepareRuntimeStaging(release, version) {
  log(`Подготовка runtime-пакета в ${path.relative(root, stagingDir)}...`);
  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(path.join(stagingDir, 'scripts'), { recursive: true });
  mkdirSync(path.join(stagingDir, 'releases'), { recursive: true });

  const scriptsToCopy = [
    'runtime.mjs',
    'runtime-apply.mjs',
    'release-manifest.mjs',
    'release-notes.mjs',
    'updater.mjs',
    'desktop-entry.mjs',
  ];
  for (const name of scriptsToCopy) {
    const source = path.join(root, 'scripts', name);
    if (!existsSync(source)) throw new Error(`Не найден скрипт ${path.relative(root, source)}`);
    copyFileInto(source, path.join(stagingDir, 'scripts', name));
  }

  for (const dirName of ['release-notes', 'language-packs']) {
    const source = path.join(root, dirName);
    if (existsSync(source)) {
      cpSync(source, path.join(stagingDir, dirName), { recursive: true });
    }
  }

  const dataRoot = path.join(root, 'data');
  if (existsSync(dataRoot)) {
    mkdirSync(path.join(stagingDir, 'data'), { recursive: true });
    for (const entry of readdirSync(dataRoot, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      copyFileInto(path.join(dataRoot, entry.name), path.join(stagingDir, 'data', entry.name));
    }
  }

  // Языковое ядро (workspace-пакет) копируем как локальный file-dependency.
  const coreSource = path.join(root, 'packages', 'language-core');
  if (!existsSync(coreSource)) throw new Error('Не найден пакет packages/language-core');
  cpSync(coreSource, path.join(stagingDir, 'packages', 'language-core'), { recursive: true });

  // Готовый релиз (server + web + manifest.json).
  cpSync(release.dir, path.join(stagingDir, 'releases', release.id), { recursive: true });

  // Встроенный Node.js (та же версия, что собрала проект; ABI совпадает с better-sqlite3).
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const nodeTarget = path.join(stagingDir, nodeName);
  copyFileInto(process.execPath, nodeTarget);

  const serverPackage = readJson(path.join(root, 'server', 'package.json'));
  const stagingPackage = {
    name: 'dev-brain-desktop-runtime',
    version,
    private: true,
    description: 'Bundled Dev Brain runtime (Node.js sidecar for desktop installer)',
    dependencies: {
      ...(serverPackage.dependencies ?? {}),
      '@dev-brain/language-core': 'file:./packages/language-core',
    },
  };
  writeFileSync(
    path.join(stagingDir, 'package.json'),
    `${JSON.stringify(stagingPackage, null, 2)}\n`,
    'utf8',
  );

  // Production-зависимости сервера и runtime устанавливаем изолированно.
  const npm = resolveNpmInvocation(['install', '--omit=dev', '--no-audit', '--no-fund']);
  runStep('npm install (runtime production deps)', npm.command, npm.args, {
    cwd: stagingDir,
    shell: npm.shell,
    env: { NODE_ENV: 'production' },
  });

  const requiredPaths = [
    'scripts/desktop-entry.mjs',
    nodeName,
    'node_modules/@nestjs/core/package.json',
    'node_modules/express/package.json',
    'node_modules/http-proxy-middleware/package.json',
    'node_modules/better-sqlite3/package.json',
    'node_modules/@dev-brain/language-core/package.json',
    'node_modules/@vtsls/language-server/package.json',
    'node_modules/@vscode/tree-sitter-wasm/package.json',
    'node_modules/typescript/package.json',
    path.join('releases', release.id, 'manifest.json'),
    path.join('releases', release.id, 'server', 'main.js'),
    path.join('releases', release.id, 'web', 'index.html'),
  ];
  for (const rel of requiredPaths) {
    if (!existsSync(path.join(stagingDir, rel))) {
      throw new Error(`В runtime-пакете отсутствует обязательный файл: ${rel}`);
    }
  }
  log(`Runtime-пакет готов: ${path.relative(root, stagingDir)}`);
}

function buildTauriInstaller(version, release) {
  if (!existsSync(tauriCli)) {
    throw new Error(`Не найден Tauri CLI: ${path.relative(root, tauriCli)}. Выполните npm install`);
  }
  log('Копирование runtime в ресурсы Tauri...');
  rmSync(tauriRuntimeResourcesDir, { recursive: true, force: true });
  mkdirSync(path.dirname(tauriRuntimeResourcesDir), { recursive: true });
  cpSync(stagingDir, tauriRuntimeResourcesDir, { recursive: true });

  const packageConfig = {
    version,
    bundle: {
      resources: {
        'resources/runtime/': 'runtime/',
      },
    },
  };
  writeFileSync(packageConfigFile, `${JSON.stringify(packageConfig, null, 2)}\n`, 'utf8');

  const bundleRoot = path.join(tauriDir, 'target', 'release', 'bundle');
  // Очищаем прошлые инсталляторы, чтобы в новый релиз не попали чужие версии.
  rmSync(path.join(bundleRoot, 'nsis'), { recursive: true, force: true });
  rmSync(path.join(bundleRoot, 'msi'), { recursive: true, force: true });

  try {
    runStep(
      'tauri build (nsis, msi)',
      process.execPath,
      [tauriCli, 'build', '--config', packageConfigFile, '--bundles', 'nsis,msi'],
      { cwd: path.join(root, 'web') },
    );
  } finally {
    rmSync(tauriResourcesDir, { recursive: true, force: true });
    rmSync(packageConfigFile, { force: true });
  }

  const artifacts = [];
  const collect = (dir, filter) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!filter(entry.name)) continue;
      artifacts.push(path.join(dir, entry.name));
    }
  };
  collect(path.join(bundleRoot, 'nsis'), (name) => /-setup\.exe$/i.test(name) || name.toLowerCase().endsWith('.exe'));
  collect(path.join(bundleRoot, 'msi'), (name) => name.toLowerCase().endsWith('.msi'));
  if (artifacts.length === 0) {
    throw new Error(`Tauri не создал установщики в ${path.relative(root, bundleRoot)}`);
  }
  return artifacts;
}

function sha256File(file) {
  const hash = createHash('sha256');
  hash.update(readFileSync(file));
  return hash.digest('hex');
}

function collectArtifacts(version, release, installerArtifacts) {
  const outDir = path.join(installerDir, version);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const files = [];
  for (const artifact of installerArtifacts) {
    const target = path.join(outDir, path.basename(artifact));
    copyFileInto(artifact, target);
    files.push(target);
  }

  // Runtime-архив tar.gz для внешнего updater (source: "remote").
  const archiveName = `dev-brain-${version}-runtime.tar.gz`;
  const archivePath = path.join(outDir, archiveName);
  try {
    // Относительный путь без буквы диска: GNU tar на Windows иначе считает `C:` хостом.
    const archiveFromRelease = path.relative(release.dir, archivePath).split(path.sep).join('/');
    const tarResult = spawnSync(
      'tar',
      ['-czf', archiveFromRelease, 'manifest.json', 'server', 'web'],
      { cwd: release.dir, encoding: 'utf8', windowsHide: true },
    );
    if (tarResult.status === 0 && existsSync(archivePath)) {
      files.push(archivePath);
    } else {
      log('Предупреждение: не удалось собрать runtime tar.gz (tar недоступен)');
      console.warn(tarResult.stderr || '');
    }
  } catch (error) {
    log(`Предупреждение: не удалось собрать runtime tar.gz: ${error.message}`);
  }

  const checksumLines = files
    .map((file) => `${sha256File(file)}  ${path.basename(file)}`)
    .sort();
  const checksumFile = path.join(outDir, 'SHA256SUMS.txt');
  writeFileSync(checksumFile, `${checksumLines.join('\n')}\n`, 'utf8');

  const info = {
    version,
    releaseId: release.id,
    channel: release.manifest.channel || 'stable',
    commitHash: release.manifest.commitHash || '',
    builtAt: new Date().toISOString(),
    artifacts: files.map((file) => ({
      name: path.basename(file),
      size: statSync(file).size,
      sha256: sha256File(file),
    })),
    checksumsFile: 'SHA256SUMS.txt',
  };
  writeFileSync(path.join(outDir, 'release-info.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8');
  files.push(checksumFile, path.join(outDir, 'release-info.json'));
  return { outDir, files };
}

function publishToGitHub(version, release, files) {
  const ghCheck = spawnSync('gh', ['--version'], { encoding: 'utf8', windowsHide: true });
  if (ghCheck.error || ghCheck.status !== 0) {
    throw new Error('Для публикации нужен GitHub CLI (gh): https://cli.github.com/ и авторизация gh auth login');
  }
  const tag = `v${version}`;
  const notesFile = path.join(root, 'release-notes', `${version}.md`);
  const notes = existsSync(notesFile)
    ? readFileSync(notesFile, 'utf8')
    : String(release.manifest.changelog || `Dev Brain ${tag}`);

  const exists = spawnSync('gh', ['release', 'view', tag], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  const uploadFiles = files.filter((file) => existsSync(file));
  if (exists.status === 0) {
    runStep('gh release upload', 'gh', ['release', 'upload', tag, ...uploadFiles, '--clobber'], {
      cwd: root,
    });
    return tag;
  }
  const args = [
    'release',
    'create',
    tag,
    ...uploadFiles,
    '--title',
    `Dev Brain ${tag}`,
    '--notes-file',
  ];
  let notesPath = notesFile;
  if (!existsSync(notesPath)) {
    notesPath = path.join(packageDir, `release-notes-${version}.md`);
    writeFileSync(notesPath, notes, 'utf8');
  }
  args.push(notesPath);
  if (release.manifest.commitHash) args.push('--target', release.manifest.commitHash);
  if ((release.manifest.channel || 'stable') === 'beta') args.push('--prerelease');
  runStep('gh release create', 'gh', args, { cwd: root });
  return tag;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  mkdirSync(devBrainDir, { recursive: true });

  let version = options.version;
  if (!options.skipRelease && !options.releaseId) {
    runStep('release', process.execPath, [path.join(root, 'scripts', 'release.mjs')], { cwd: root });
  }

  const packageJson = readJson(path.join(root, 'package.json'));
  if (!version) version = String(packageJson.version || '');
  if (!/^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Некорректная версия релиза: ${version || '(пусто)'}`);
  }

  const release = chooseRelease(options, version);
  if (!version || version === String(packageJson.version || '')) {
    version = String(release.manifest.version || version);
  }
  log(`Релиз ${release.id}, версия ${version}, канал ${release.manifest.channel || 'stable'}`);

  prepareRuntimeStaging(release, version);

  if (options.skipTauri) {
    log(`Пропущен tauri build (--skip-tauri). Runtime-пакет: ${path.relative(root, stagingDir)}`);
    return 0;
  }

  // Tauri встраивает web/dist как fallback-UI, поэтому собираем фронтенд.
  const coreNpm = resolveNpmInvocation(['run', 'build:core']);
  runStep('build:core', coreNpm.command, coreNpm.args, { cwd: root, shell: coreNpm.shell });
  const frontNpm = resolveNpmInvocation(['run', 'build:front']);
  runStep('build:front', frontNpm.command, frontNpm.args, { cwd: root, shell: frontNpm.shell });

  const installerArtifacts = buildTauriInstaller(version, release);
  const { outDir, files } = collectArtifacts(version, release, installerArtifacts);
  log(`Артефакты: ${path.relative(root, outDir)}`);
  for (const file of files) {
    const rel = path.relative(root, file);
    if (file.endsWith('SHA256SUMS.txt')) {
      console.log(readFileSync(file, 'utf8').trim());
    } else if (!file.endsWith('release-info.json')) {
      console.log(`  ${rel}`);
    }
  }

  if (options.publish) {
    const tag = publishToGitHub(version, release, files);
    log(`Опубликовано в GitHub Releases: ${tag}`);
  } else {
    log(`Публикация не выполнялась. Запустите: npm run publish:windows (или --publish)`);
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`[package] ОШИБКА: ${error?.message ?? error}`);
  process.exitCode = 1;
}
