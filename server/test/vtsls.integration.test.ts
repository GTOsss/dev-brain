import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { URI } from 'vscode-uri';
import { CancellationToken } from 'vscode-jsonrpc/node';
import { LanguagePackLoader } from '../src/languages/registry/language-pack.loader';
import { DocumentStore } from '../src/languages/documents/document-store';
import { ExternalLspProvider } from '../src/languages/providers/external-lsp.provider';
import type { ProviderContext } from '../src/languages/providers/provider.types';
import type { Diagnostic } from 'vscode-languageserver-protocol';

/**
 * Интеграционный тест реального vtsls через ExternalLspProvider:
 * completion, hover, definition, diagnostics, rename, code actions, formatting.
 * Запуск: npm run test:language -w server
 */
test('vtsls: полный интеллисенс на фикстурном TS-проекте', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dev-brain-vtsls-'));
  await mkdir(path.join(root, 'src', 'lib'), { recursive: true });
  await writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          baseUrl: '.',
          paths: { '@lib/*': ['src/lib/*'] },
        },
        include: ['src'],
      },
      null,
      2,
    ),
  );
  const utilsSource = 'export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n';
  await writeFile(path.join(root, 'src', 'lib', 'utils.ts'), utilsSource);
  const mainSource = [
    "import { greet } from './lib/utils';",
    '',
    'const message = greet("world");',
    'const broken: number = "not a number";',
    'console.log(message, broken);',
    '',
  ].join('\n');
  await writeFile(path.join(root, 'src', 'main.ts'), mainSource);

  const documents = new DocumentStore();
  const diagnostics = new Map<string, Diagnostic[]>();
  const statuses: string[] = [];
  const mainUri = URI.file(path.join(root, 'src', 'main.ts')).toString();
  const utilsUri = URI.file(path.join(root, 'src', 'lib', 'utils.ts')).toString();
  const loader = new LanguagePackLoader(new ConfigService());
  await loader.reload();

  const ctx: ProviderContext = {
    projectId: 'test-project',
    projectPath: root,
    rootUri: URI.file(root).toString(),
    documents,
    settings: () => ({}),
    getSettings: async () => ({}),
    resolvePackFile: (packId, assetPath) => loader.resolvePackFile(packId, assetPath),
    dataDir: path.join(root, '.data'),
    listProjectFiles: async () => [],
    publishDiagnostics: (uri, items) => {
      diagnostics.set(uri, items);
    },
    setStatus: (_packId, _providerId, status) => {
      statuses.push(status);
    },
    applyWorkspaceEdit: async () => ({ applied: true }),
    notifyClient: () => undefined,
    log: () => undefined,
  };

  const pack = await loader.getPack('js-ts');
  assert.ok(pack, 'пак js-ts должен существовать');
  const server = pack!.manifest.servers?.find((item) => item.id === 'typescript');
  assert.ok(server, 'сервер typescript должен быть объявлен');
  const provider = new ExternalLspProvider(
    ctx,
    'js-ts',
    server!,
    ['javascript', 'javascriptreact', 'typescript', 'typescriptreact'],
  );

  t.after(async () => {
    await provider.shutdown().catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  await provider.initialize();
  assert.equal(provider.status, 'ready', `ожидался ready, получено ${provider.status} (${provider.statusMessage})`);
  const mainDoc = documents.open(mainUri, 'typescript', 1, mainSource);
  provider.didOpen(mainDoc);
  const utilsDoc = documents.open(utilsUri, 'typescript', 1, utilsSource);
  provider.didOpen(utilsDoc);

  // Диагностика должна прийти push-нотификацией.
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if ((diagnostics.get(mainUri) ?? []).some((item) => item.severity === 1)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok((diagnostics.get(mainUri) ?? []).length > 0, 'ожидалась диагностика типа');

  const hover = await provider.request(
    'textDocument/hover',
    { textDocument: { uri: mainUri }, position: { line: 0, character: 10 } },
    CancellationToken.None,
  );
  assert.ok(hover, 'hover по импорту greet');

  const definition = await provider.request(
    'textDocument/definition',
    { textDocument: { uri: mainUri }, position: { line: 2, character: 18 } },
    CancellationToken.None,
  );
  const definitions = Array.isArray(definition) ? definition : definition ? [definition] : [];
  assert.ok(definitions.length > 0, 'definition для greet должен находить utils.ts');

  const completion = await provider.request(
    'textDocument/completion',
    {
      textDocument: { uri: mainUri },
      position: { line: 2, character: 22 },
      context: { triggerKind: 1 },
    },
    CancellationToken.None,
  );
  const completionCount = Array.isArray(completion)
    ? completion.length
    : completion?.items?.length ?? 0;
  assert.ok(completionCount > 0, 'completion для message');

  const rename = await provider.request(
    'textDocument/rename',
    {
      textDocument: { uri: utilsUri },
      position: { line: 0, character: 17 },
      newName: 'welcome',
    },
    CancellationToken.None,
  );
  assert.ok(rename, 'rename должен вернуть WorkspaceEdit');

  const actions = await provider.request(
    'textDocument/codeAction',
    {
      textDocument: { uri: mainUri },
      range: { start: { line: 3, character: 0 }, end: { line: 3, character: 36 } },
      context: {
        diagnostics: diagnostics.get(mainUri) ?? [],
        triggerKind: 1,
      },
    },
    CancellationToken.None,
  );
  assert.ok(Array.isArray(actions) && actions.length > 0, 'ожидались quick fixes');

  const formatting = await provider.request(
    'textDocument/formatting',
    {
      textDocument: { uri: mainUri },
      options: { tabSize: 2, insertSpaces: true },
    },
    CancellationToken.None,
  );
  assert.ok(Array.isArray(formatting), 'formatting должен вернуть TextEdit[]');
});
