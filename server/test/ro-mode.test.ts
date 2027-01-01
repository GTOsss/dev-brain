import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { HarnessPresetsService } from '../src/harness/harness-presets.service';
import {
  RO_AGENT_ID,
  RO_AGENT_PERMISSIONS,
  RO_AGENT_SYSTEM_PROMPT,
  buildRoAgentConfig,
  buildRoSessionPermissions,
  type OpencodePermissionRule,
} from '../src/harness/ro-agent-config';
import { OpencodeService } from '../src/opencode/opencode.service';

function lastEffect(action: string, rules: OpencodePermissionRule[]): string | null {
  let effect: string | null = null;
  for (const rule of rules) {
    if (rule.action !== '*' && rule.action !== action) continue;
    if (rule.resource !== '*' && rule.resource !== '') continue;
    effect = rule.effect;
  }
  return effect;
}

test('RO-агент: primary-агент с промптом и явными allow/deny правилами', () => {
  const config = buildRoAgentConfig();
  const agent = config[RO_AGENT_ID] as {
    mode?: string;
    system?: string;
    permissions?: OpencodePermissionRule[];
  };
  assert.ok(agent, 'в конфиге должен быть агент dev-brain-ro');
  assert.equal(agent.mode, 'primary');
  assert.equal(agent.system, RO_AGENT_SYSTEM_PROMPT);
  assert.match(agent.system ?? '', /только чтения/i);
  assert.ok(Array.isArray(agent.permissions));
  const rules = agent.permissions!;
  assert.deepEqual(rules, RO_AGENT_PERMISSIONS);

  for (const action of [
    'edit',
    'shell',
    'subagent',
    'execute',
    'opencode_api',
    'external_directory',
    'generate_image',
  ]) {
    assert.equal(lastEffect(action, rules), 'deny', `${action} должен быть запрещён`);
  }
  for (const action of ['read', 'glob', 'grep', 'question', 'skill', 'webfetch', 'websearch']) {
    assert.equal(lastEffect(action, rules), 'allow', `${action} должен быть разрешён`);
  }
});

test('RO permissions сессии: без safe mode чтения без подтверждений, с safe mode — ask и deny на мутации', () => {
  const ro = buildRoSessionPermissions(false);
  assert.equal(lastEffect('read', ro), 'allow');
  assert.equal(lastEffect('grep', ro), 'allow');
  assert.equal(lastEffect('edit', ro), 'deny');
  assert.equal(lastEffect('shell', ro), 'deny');

  const safeRo = buildRoSessionPermissions(true);
  assert.equal(lastEffect('read', safeRo), 'ask');
  assert.equal(lastEffect('glob', safeRo), 'ask');
  assert.equal(lastEffect('question', safeRo), 'allow');
  for (const action of [
    'edit',
    'shell',
    'subagent',
    'execute',
    'opencode_api',
    'external_directory',
    'generate_image',
  ]) {
    assert.equal(lastEffect(action, safeRo), 'deny', `${action} остаётся deny при safeMode + roMode`);
  }
});

test('OpencodeService: сгенерированный opencode.json содержит RO-агента рядом с title', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-ro-agent-'));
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
    agents?: Record<string, { mode?: string; system?: string; permissions?: OpencodePermissionRule[] }>;
  };
  assert.ok(configJson.agents);
  assert.ok(configJson.agents.title, 'title-агент должен остаться в конфиге');
  const ro = configJson.agents[RO_AGENT_ID];
  assert.ok(ro, 'RO-агент должен быть в agents');
  assert.equal(ro.mode, 'primary');
  assert.equal(ro.system, RO_AGENT_SYSTEM_PROMPT);
  assert.equal(lastEffect('edit', ro.permissions ?? []), 'deny');
  assert.equal(lastEffect('read', ro.permissions ?? []), 'allow');
});
