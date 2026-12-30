import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { WebSocket, WebSocketServer } from 'ws';
import { URI } from 'vscode-uri';
import { LanguagePackLoader } from '../src/languages/registry/language-pack.loader';
import { ProjectSettingsService } from '../src/languages/registry/project-settings.service';
import { LanguageRegistryService } from '../src/languages/registry/language-registry.service';
import { ProviderStatusService } from '../src/languages/providers/provider-status.service';
import { WorkspaceFilesService } from '../src/languages/workspace/workspace-files.service';
import { LanguageSessionRegistry } from '../src/languages/gateway/language-session-registry.service';
import { GatewaySession } from '../src/languages/gateway/gateway-session';

/**
 * Интеграционный тест шлюза: WebSocket + JSON-RPC (один объект на кадр),
 * initialize, didOpen, диагностика, запросы и маршрутизация в vtsls.
 */
test('LSP-шлюз + vtsls: initialize, диагностика, hover, completion, symbols, definition', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dev-brain-gw-'));
  await writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' },
      include: ['*.ts'],
    }),
  );
  const filePath = path.join(root, 'main.ts');
  const source = 'const value: number = 1;\nconst broken: number = "x";\nvalue.toFixed();\n';
  await writeFile(filePath, source);

  const loader = new LanguagePackLoader(new ConfigService());
  await loader.reload();
  const settingsService = new ProjectSettingsService();
  const statuses = new ProviderStatusService();
  const registry = new LanguageRegistryService(loader, settingsService, statuses);
  const workspaceFiles = new WorkspaceFilesService();
  const sessions = new LanguageSessionRegistry();
  const project = { id: 'test-project', name: 'test-project', path: root } as any;
  const user = { id: 'u1', username: 'tester', role: 'admin' } as any;

  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const address = wss.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  wss.on('connection', (ws) => {
    new GatewaySession(ws, {
      project,
      user,
      registry,
      loader,
      settings: settingsService,
      workspaceFiles,
      statuses,
      sessions,
      logger: new Logger('gateway-test'),
    });
  });

  const client = new WebSocket(`ws://127.0.0.1:${port}/ws/languages`);
  t.after(async () => {
    try {
      client.close();
    } catch {
      // уже закрыт
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await workspaceFiles.onModuleDestroy().catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  let nextId = 1;
  const pending = new Map<number, (message: any) => void>();
  const notifications: any[] = [];
  const sendRequest = (method: string, params: any) =>
    new Promise<any>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      client.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  const sendNotification = (method: string, params: any) =>
    client.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  client.on('message', (data) => {
    const message = JSON.parse(data.toString());
    if (typeof message.id === 'number' && pending.has(message.id)) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else {
      notifications.push(message);
    }
  });
  await new Promise<void>((resolve) => client.once('open', () => resolve()));

  const rootUri = URI.file(root).toString();
  const init = await sendRequest('initialize', {
    processId: null,
    rootUri,
    capabilities: {},
    workspaceFolders: [{ uri: rootUri, name: 'test-project' }],
  });
  assert.ok(init.result?.capabilities?.textDocumentSync, 'initialize должен вернуть capabilities');
  assert.equal(init.result.capabilities.positionEncoding, 'utf-16');
  sendNotification('initialized', {});

  const uri = URI.file(filePath).toString();
  sendNotification('textDocument/didOpen', {
    textDocument: { uri, languageId: 'typescript', version: 1, text: source },
  });

  let diagnostics: any[] = [];
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    const published = notifications.filter(
      (message) => message.method === 'textDocument/publishDiagnostics' && message.params?.uri === uri,
    );
    if (published.length > 0) {
      diagnostics = published[published.length - 1].params.diagnostics ?? [];
      if (diagnostics.length > 0) break;
    }
  }
  assert.ok(diagnostics.length > 0, 'диагностика типа должна прийти через шлюз');

  const hover = await sendRequest('textDocument/hover', {
    textDocument: { uri },
    position: { line: 2, character: 1 },
  });
  assert.ok(hover.result?.contents, 'hover должен вернуть содержимое');

  const completion = await sendRequest('textDocument/completion', {
    textDocument: { uri },
    position: { line: 2, character: 10 },
    context: { triggerKind: 1 },
  });
  const completionCount = Array.isArray(completion.result)
    ? completion.result.length
    : completion.result?.items?.length ?? 0;
  assert.ok(completionCount > 0, 'completion должен вернуть элементы');

  const symbols = await sendRequest('textDocument/documentSymbol', { textDocument: { uri } });
  assert.ok(Array.isArray(symbols.result) && symbols.result.length > 0, 'documentSymbol работает');

  const definition = await sendRequest('textDocument/definition', {
    textDocument: { uri },
    position: { line: 2, character: 1 },
  });
  const definitions = Array.isArray(definition.result)
    ? definition.result
    : definition.result
      ? [definition.result]
      : [];
  assert.ok(definitions.length > 0, 'definition работает');

  await sendRequest('shutdown', null);
});
