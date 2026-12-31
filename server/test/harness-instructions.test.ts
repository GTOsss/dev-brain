import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { HarnessPresetsService } from '../src/harness/harness-presets.service';
import {
  HARNESS_INSTRUCTIONS,
  HARNESS_INSTRUCTIONS_FILE_NAME,
} from '../src/opencode/harness-instructions';
import { OpencodeService } from '../src/opencode/opencode.service';
import { PROJECT_SYSTEM_FILES } from '../src/projects/project-system-files.templates';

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
  const dataDir = path.join(root, 'data');
  await fs.mkdir(projectDir, { recursive: true });
  const config = new ConfigService({ DATA_DIR: dataDir });
  const presets = new HarnessPresetsService(config);
  const service = new OpencodeService(config, presets);
  const prepared = await (
    service as unknown as {
      prepareEnvironment(
        projectPath: string,
        options?: { warmLocalModels?: boolean },
      ): Promise<{ configPath: string; env: NodeJS.ProcessEnv }>;
    }
  ).prepareEnvironment(projectDir, { warmLocalModels: false });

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
