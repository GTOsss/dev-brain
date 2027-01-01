import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { HarnessPresetsService } from '../src/harness/harness-presets.service';
import {
  HARNESS_INSTRUCTIONS,
  HARNESS_INSTRUCTIONS_FILE_NAME,
  PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH,
  loadProjectHarnessInstructions,
} from '../src/opencode/harness-instructions';
import { OpencodeService } from '../src/opencode/opencode.service';
import { PROJECT_SYSTEM_FILES } from '../src/projects/project-system-files.templates';

interface PreparedEnvironment {
  configPath: string;
  env: NodeJS.ProcessEnv;
}

function prepare(
  service: OpencodeService,
  projectPath: string,
  options?: {
    config?: Record<string, unknown>;
    configPath?: string;
    warmLocalModels?: boolean;
    userInstructionsProjectRoot?: string | null;
  },
): Promise<PreparedEnvironment> {
  return (
    service as unknown as {
      prepareEnvironment(
        projectPath: string,
        options?: {
          config?: Record<string, unknown>;
          configPath?: string;
          warmLocalModels?: boolean;
          userInstructionsProjectRoot?: string | null;
        },
      ): Promise<PreparedEnvironment>;
    }
  ).prepareEnvironment(projectPath, options);
}

async function makeService(root: string, extraConfig: Record<string, unknown> = {}) {
  const dataDir = path.join(root, 'data');
  const config = new ConfigService({ DATA_DIR: dataDir, ...extraConfig });
  const presets = new HarnessPresetsService(config);
  const service = new OpencodeService(config, presets);
  return { dataDir, service };
}

test('harness-instructions: правило про glob и скрытые каталоги', () => {
  assert.match(HARNESS_INSTRUCTIONS, /hidden: true/);
  assert.match(HARNESS_INSTRUCTIONS, /"path": "\.spec"/);
  assert.match(HARNESS_INSTRUCTIONS, /\.task-manager/);
  assert.match(HARNESS_INSTRUCTIONS, /\.opencode/);
  const agents = PROJECT_SYSTEM_FILES.find((file) => file.path === 'AGENTS.md');
  assert.ok(agents?.content.includes('hidden: true'));
  assert.ok(agents?.content.includes('.spec'));
});

test('OpencodeService: генерируемый opencode.json подключает инструкции harness', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-harness-instructions-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });
  const projectDir = path.join(root, 'project');
  await fs.mkdir(projectDir, { recursive: true });
  const { dataDir, service } = await makeService(root);
  const prepared = await prepare(service, projectDir, { warmLocalModels: false });

  const configJson = JSON.parse(await fs.readFile(prepared.configPath, 'utf8')) as {
    instructions?: string[];
  };
  const instructionsPath = path.join(
    dataDir,
    'opencode',
    '_system',
    HARNESS_INSTRUCTIONS_FILE_NAME,
  );
  assert.deepEqual(configJson.instructions, [instructionsPath]);
  assert.equal(await fs.readFile(instructionsPath, 'utf8'), HARNESS_INSTRUCTIONS);
});

test('harness-instructions: пользовательский файл .dev-brain/harness-instructions.md заменяет встроенный текст', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-harness-custom-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });
  const projectDir = path.join(root, 'project');
  const customText = '# Мои правила\n\n- Всегда проверяй .spec через hidden: true.\n';
  await fs.mkdir(path.join(projectDir, '.dev-brain'), { recursive: true });
  await fs.writeFile(
    path.join(projectDir, PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH),
    customText,
    'utf8',
  );
  assert.equal(loadProjectHarnessInstructions(projectDir), customText);

  const { dataDir, service } = await makeService(root);
  const prepared = await prepare(service, projectDir, {
    warmLocalModels: false,
    userInstructionsProjectRoot: projectDir,
  });
  const configJson = JSON.parse(await fs.readFile(prepared.configPath, 'utf8')) as {
    instructions?: string[];
  };
  const builtinPath = path.join(dataDir, 'opencode', '_system', HARNESS_INSTRUCTIONS_FILE_NAME);
  assert.equal(configJson.instructions?.length, 1);
  const instructionsPath = configJson.instructions![0];
  assert.notEqual(instructionsPath, builtinPath);
  assert.match(path.basename(instructionsPath), /^harness-instructions-[0-9a-f]{16}\.md$/);
  assert.equal(await fs.readFile(instructionsPath, 'utf8'), customText);
  assert.equal(existsSync(builtinPath), false);
});

test('harness-instructions: при отсутствии/пустом/нечитаемом пользовательском файле используется встроенный текст', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-harness-fallback-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  const scenarios: Array<{
    name: string;
    setup: (projectDir: string) => Promise<void>;
  }> = [
    { name: 'missing', setup: async () => undefined },
    {
      name: 'empty',
      setup: async (projectDir) => {
        await fs.mkdir(path.join(projectDir, '.dev-brain'), { recursive: true });
        await fs.writeFile(
          path.join(projectDir, PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH),
          '   \n\t  \n',
          'utf8',
        );
      },
    },
    {
      name: 'unreadable-directory',
      setup: async (projectDir) => {
        await fs.mkdir(path.join(projectDir, PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH), {
          recursive: true,
        });
      },
    },
  ];

  for (const scenario of scenarios) {
    const scenarioRoot = path.join(root, scenario.name);
    const projectDir = path.join(scenarioRoot, 'project');
    await fs.mkdir(projectDir, { recursive: true });
    await scenario.setup(projectDir);
    assert.equal(loadProjectHarnessInstructions(projectDir), null, scenario.name);

    const { dataDir, service } = await makeService(scenarioRoot);
    const prepared = await prepare(service, projectDir, {
      warmLocalModels: false,
      userInstructionsProjectRoot: projectDir,
    });
    const configJson = JSON.parse(await fs.readFile(prepared.configPath, 'utf8')) as {
      instructions?: string[];
    };
    const builtinPath = path.join(dataDir, 'opencode', '_system', HARNESS_INSTRUCTIONS_FILE_NAME);
    assert.deepEqual(configJson.instructions, [builtinPath], scenario.name);
    assert.equal(await fs.readFile(builtinPath, 'utf8'), HARNESS_INSTRUCTIONS, scenario.name);
  }
});

test('harness-instructions: worktree-прогон читает .dev-brain из основного проекта (projectRoot)', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-harness-worktree-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });
  const mainDir = path.join(root, 'main');
  const worktreeDir = path.join(root, 'worktrees', 'session-1');
  const customText = '# Инструкции основного проекта\n\n- Для worktree тоже действуют.\n';
  await fs.mkdir(path.join(mainDir, '.dev-brain'), { recursive: true });
  await fs.writeFile(
    path.join(mainDir, PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH),
    customText,
    'utf8',
  );
  await fs.mkdir(worktreeDir, { recursive: true });

  // В каталоге worktree `.dev-brain/` нет (исключается из снимка рабочей копии).
  assert.equal(loadProjectHarnessInstructions(worktreeDir), null);
  assert.equal(loadProjectHarnessInstructions(mainDir), customText);

  const { service } = await makeService(root);
  const prepared = await prepare(service, worktreeDir, {
    warmLocalModels: false,
    userInstructionsProjectRoot: mainDir,
  });
  const configJson = JSON.parse(await fs.readFile(prepared.configPath, 'utf8')) as {
    instructions?: string[];
  };
  assert.equal(configJson.instructions?.length, 1);
  assert.equal(await fs.readFile(configJson.instructions![0], 'utf8'), customText);
  assert.equal(path.resolve(prepared.env.OPENCODE_WORKDIR ?? ''), path.resolve(worktreeDir));
});

test('harness-instructions: служебные вызовы с реальным projectPath не подключают пользовательские инструкции', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-harness-service-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  });
  const projectDir = path.join(root, 'project');
  await fs.mkdir(path.join(projectDir, '.dev-brain'), { recursive: true });
  await fs.writeFile(
    path.join(projectDir, PROJECT_HARNESS_INSTRUCTIONS_RELATIVE_PATH),
    '# Пользовательские инструкции\n',
    'utf8',
  );
  const { dataDir, service } = await makeService(root, {
    // Несуществующий бинарник: prepareEnvironment всё равно выполняется, а
    // последующий запуск CLI быстро завершается ошибкой.
    OPENCODE_BIN: path.join(root, 'missing-opencode-bin'),
  });

  assert.equal(await service.deleteSession('ses_test', { projectPath: projectDir }), false);
  assert.equal(
    await service.recoverSessionAnswer('ses_test', { projectPath: projectDir }),
    null,
  );

  const systemDir = path.join(dataDir, 'opencode', '_system');
  const builtinPath = path.join(systemDir, HARNESS_INSTRUCTIONS_FILE_NAME);
  const configJson = JSON.parse(
    await fs.readFile(path.join(systemDir, 'opencode.json'), 'utf8'),
  ) as { instructions?: string[] };
  assert.deepEqual(configJson.instructions, [builtinPath]);
  assert.equal(await fs.readFile(builtinPath, 'utf8'), HARNESS_INSTRUCTIONS);
  const systemEntries = await fs.readdir(systemDir);
  assert.equal(
    systemEntries.some((entry) => /^harness-instructions-[0-9a-f]{16}\.md$/.test(entry)),
    false,
  );
});
