import { createHash } from 'crypto';
import { promises as fs, existsSync } from 'fs';
import * as path from 'path';
import { URI } from 'vscode-uri';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type { CancellationToken, Diagnostic, ServerCapabilities } from 'vscode-languageserver-protocol';
import type { ProjectSettings } from '@dev-brain/language-core';
import type { ProviderStatusValue } from './provider-status.service';
import type { LanguageProvider, ProviderContext } from './provider.types';

const esmImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<any>;

const PACKAGE_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'package.json',
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Имя пакета (npm package name)' },
    version: { type: 'string', description: 'Версия пакета в формате semver' },
    private: { type: 'boolean', description: 'Запрещает публикацию пакета в npm' },
    description: { type: 'string', description: 'Краткое описание пакета' },
    main: { type: 'string', description: 'Точка входа пакета (CommonJS)' },
    module: { type: 'string', description: 'Точка входа пакета (ESM)' },
    types: { type: 'string', description: 'Файл деклараций TypeScript' },
    type: { type: 'string', enum: ['commonjs', 'module'], description: 'Тип модулей пакета' },
    scripts: {
      type: 'object',
      description: 'Скрипты npm',
      additionalProperties: { type: 'string' },
    },
    dependencies: {
      type: 'object',
      description: 'Зависимости времени выполнения',
      additionalProperties: { type: 'string' },
    },
    devDependencies: {
      type: 'object',
      description: 'Зависимости разработки',
      additionalProperties: { type: 'string' },
    },
    peerDependencies: {
      type: 'object',
      description: 'Peer-зависимости',
      additionalProperties: { type: 'string' },
    },
    optionalDependencies: {
      type: 'object',
      description: 'Опциональные зависимости',
      additionalProperties: { type: 'string' },
    },
    workspaces: {
      description: 'Workspace-пакеты (массив путей или { packages: [] })',
      oneOf: [
        { type: 'array', items: { type: 'string' } },
        {
          type: 'object',
          properties: {
            packages: { type: 'array', items: { type: 'string' } },
            nohoist: { type: 'array', items: { type: 'string' } },
          },
        },
      ],
    },
    engines: {
      type: 'object',
      description: 'Требования к окружению',
      properties: {
        node: { type: 'string' },
        npm: { type: 'string' },
      },
      additionalProperties: { type: 'string' },
    },
    exports: { description: 'Карта экспортов пакета' },
    bin: { description: 'Исполняемые файлы пакета' },
    files: { type: 'array', items: { type: 'string' }, description: 'Файлы, попадающие в пакет' },
    keywords: { type: 'array', items: { type: 'string' } },
    license: { type: 'string', description: 'Лицензия пакета' },
    author: { description: 'Автор пакета' },
    repository: { description: 'Репозиторий пакета' },
    bugs: { description: 'Трекер ошибок' },
    homepage: { type: 'string', description: 'Домашняя страница пакета' },
  },
};

const TSCONFIG_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'tsconfig.json',
  type: 'object',
  properties: {
    $schema: { type: 'string' },
    extends: {
      description: 'Путь к базовому tsconfig или имя пакета',
      oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    },
    compilerOptions: {
      type: 'object',
      description: 'Опции компилятора TypeScript',
      properties: {
        target: {
          type: 'string',
          enum: ['es3', 'es5', 'es6', 'es2015', 'es2016', 'es2017', 'es2018', 'es2019', 'es2020', 'es2021', 'es2022', 'esnext'],
          description: 'Целевая версия ECMAScript для JS-вывода',
        },
        module: {
          type: 'string',
          enum: ['none', 'commonjs', 'amd', 'system', 'umd', 'es6', 'es2015', 'es2020', 'es2022', 'esnext', 'node16', 'nodenext', 'preserve'],
          description: 'Формат модулей в выводе',
        },
        moduleResolution: {
          type: 'string',
          enum: ['classic', 'node', 'node16', 'nodenext', 'bundler'],
          description: 'Стратегия разрешения модулей',
        },
        strict: { type: 'boolean', description: 'Включает все строгие проверки типов' },
        noImplicitAny: { type: 'boolean', description: 'Запрещает неявный any' },
        strictNullChecks: { type: 'boolean', description: 'Строгая проверка null и undefined' },
        strictFunctionTypes: { type: 'boolean' },
        strictPropertyInitialization: { type: 'boolean' },
        noUnusedLocals: { type: 'boolean', description: 'Ошибка на неиспользуемые локальные переменные' },
        noUnusedParameters: { type: 'boolean', description: 'Ошибка на неиспользуемые параметры' },
        esModuleInterop: { type: 'boolean', description: 'Совместимость импорта CommonJS' },
        allowSyntheticDefaultImports: { type: 'boolean' },
        resolveJsonModule: { type: 'boolean', description: 'Импорт JSON-модулей' },
        jsx: { type: 'string', enum: ['preserve', 'react', 'react-jsx', 'react-jsxdev', 'react-native'], description: 'Режим обработки JSX' },
        sourceMap: { type: 'boolean' },
        declaration: { type: 'boolean' },
        declarationMap: { type: 'boolean' },
        outDir: { type: 'string', description: 'Директория вывода' },
        rootDir: { type: 'string', description: 'Корневая директория исходников' },
        baseUrl: { type: 'string', description: 'Базовая директория для импортов' },
        paths: {
          type: 'object',
          description: 'Псевдонимы путей (path mapping)',
          additionalProperties: { type: 'array', items: { type: 'string' } },
        },
        lib: { type: 'array', items: { type: 'string' } },
        types: { type: 'array', items: { type: 'string' } },
        typeRoots: { type: 'array', items: { type: 'string' } },
        skipLibCheck: { type: 'boolean' },
        incremental: { type: 'boolean' },
        composite: { type: 'boolean' },
        isolatedModules: { type: 'boolean' },
        allowJs: { type: 'boolean' },
        checkJs: { type: 'boolean' },
        noEmit: { type: 'boolean' },
        experimentalDecorators: { type: 'boolean' },
        emitDecoratorMetadata: { type: 'boolean' },
      },
      additionalProperties: true,
    },
    include: { type: 'array', items: { type: 'string' }, description: 'Файлы, включаемые в проект' },
    exclude: { type: 'array', items: { type: 'string' }, description: 'Исключаемые файлы' },
    files: { type: 'array', items: { type: 'string' }, description: 'Точный список файлов проекта' },
    references: {
      type: 'array',
      description: 'Project references',
      items: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  },
};

const ESLINTRC_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: '.eslintrc',
  type: 'object',
  properties: {
    root: { type: 'boolean', description: 'Корневая конфигурация (останавливает поиск выше)' },
    extends: { description: 'Базовые конфигурации', oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
    plugins: { type: 'array', items: { type: 'string' } },
    parser: { type: 'string' },
    parserOptions: { type: 'object', additionalProperties: true },
    env: { type: 'object', additionalProperties: { type: 'boolean' } },
    globals: { type: 'object', additionalProperties: true },
    rules: { type: 'object', additionalProperties: true, description: 'Правила ESLint' },
    ignorePatterns: { type: 'array', items: { type: 'string' } },
    overrides: { type: 'array', items: { type: 'object', additionalProperties: true } },
  },
};

const DOCKER_COMPOSE_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'docker-compose.yml',
  type: 'object',
  properties: {
    version: { type: 'string' },
    name: { type: 'string' },
    services: {
      type: 'object',
      description: 'Описание сервисов',
      additionalProperties: {
        type: 'object',
        properties: {
          image: { type: 'string' },
          build: {},
          ports: { type: 'array', items: { type: ['string', 'number'] } },
          environment: { type: ['object', 'array'] },
          volumes: { type: 'array', items: { type: 'string' } },
          depends_on: {},
          command: {},
          restart: { type: 'string' },
          container_name: { type: 'string' },
          networks: {},
        },
        additionalProperties: true,
      },
    },
    volumes: { type: 'object' },
    networks: { type: 'object' },
  },
};

const BUILTIN_SCHEMAS: Array<{ uri: string; fileMatch: string[]; schema: unknown }> = [
  { uri: 'dev-brain://schemas/package.json', fileMatch: ['package.json'], schema: PACKAGE_SCHEMA },
  {
    uri: 'dev-brain://schemas/tsconfig.json',
    fileMatch: ['tsconfig.json', 'tsconfig.*.json', 'jsconfig.json', 'jsconfig.*.json'],
    schema: TSCONFIG_SCHEMA,
  },
  {
    uri: 'dev-brain://schemas/eslintrc.json',
    fileMatch: ['.eslintrc', '.eslintrc.json'],
    schema: ESLINTRC_SCHEMA,
  },
  {
    uri: 'dev-brain://schemas/docker-compose.json',
    fileMatch: ['docker-compose.json', 'docker-compose.*.json'],
    schema: DOCKER_COMPOSE_SCHEMA,
  },
];

/**
 * Встроенный провайдер JSON/JSONC на vscode-json-languageservice:
 * валидация по схемам, автодополнение, hover, символы, folding, ссылки, форматирование.
 */
export class JsonLanguageProvider implements LanguageProvider {
  readonly kind = 'builtin' as const;
  readonly id: string;
  readonly packId: string;
  readonly providerKey: string;
  readonly languageIds: string[];
  status: ProviderStatusValue = 'stopped';
  statusMessage?: string;
  capabilities: ServerCapabilities = {
    completionProvider: { triggerCharacters: ['"', ':', ',', ' ', '{', '['] },
    hoverProvider: true,
    documentSymbolProvider: true,
    foldingRangeProvider: true,
    selectionRangeProvider: true,
    documentFormattingProvider: true,
    documentRangeFormattingProvider: true,
    documentLinkProvider: { resolveProvider: false },
    workspaceSymbolProvider: true,
  };

  private service: any = null;
  private mod: any = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private documents = new Map<string, { version: number; jsonDoc: any }>();
  private validationTimers = new Map<string, NodeJS.Timeout>();
  private schemaConfigs: any[] = [];
  private schemaCatalogLoaded = false;
  private disposed = false;

  constructor(
    private readonly ctx: ProviderContext,
    packId: string,
    serverId: string,
    languageIds: string[],
  ) {
    this.id = serverId;
    this.packId = packId;
    this.providerKey = `${packId}:${serverId}`;
    this.languageIds = languageIds;
  }

  isInitialized() {
    return this.initialized;
  }

  private setStatus(status: ProviderStatusValue, message?: string) {
    this.status = status;
    this.statusMessage = message;
    this.ctx.setStatus(this.packId, this.id, status, message, this.languageIds);
  }

  private dataCacheDir() {
    return path.join(this.ctx.dataDir, 'cache', 'json-schemas');
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInitialize().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async doInitialize(): Promise<void> {
    this.disposed = false;
    this.setStatus('starting');
    try {
      this.mod = await esmImport('vscode-json-languageservice');
      this.service = this.mod.getLanguageService({
        schemaRequestService: async (uri: string) => this.fetchSchemaText(uri),
        clientCapabilities: {
          textDocument: {
            completion: {
              completionItem: {
                documentationFormat: ['markdown', 'plaintext'],
                snippetSupport: true,
                commitCharactersSupport: true,
              },
            },
            hover: { contentFormat: ['markdown', 'plaintext'] },
          },
        },
      });
      await this.reconfigure();
      if (this.disposed || !this.service) return;
      this.initialized = true;
      this.setStatus('ready');
    } catch (error) {
      if (this.disposed) return;
      this.setStatus('error', `Не удалось запустить JSON Language Service: ${String(error)}`);
      this.ctx.log('error', `JSON provider: ${String(error)}`);
    }
  }

  private async fetchSchemaText(uri: string): Promise<string> {
    if (uri.startsWith('dev-brain://')) {
      const builtin = BUILTIN_SCHEMAS.find((item) => item.uri === uri);
      if (builtin) return JSON.stringify(builtin.schema);
      throw new Error(`Неизвестная схема ${uri}`);
    }
    const cacheDir = this.dataCacheDir();
    const key = createHash('sha1').update(uri).digest('hex');
    const cacheFile = path.join(cacheDir, `${key}.json`);
    try {
      const response = await fetch(uri, {
        headers: { 'User-Agent': 'dev-brain', Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      JSON.parse(text);
      try {
        await fs.mkdir(cacheDir, { recursive: true });
        await fs.writeFile(cacheFile, text, 'utf8');
      } catch {
        // кэш недоступен — не критично
      }
      return text;
    } catch (error) {
      try {
        return await fs.readFile(cacheFile, 'utf8');
      } catch {
        throw new Error(
          `Не удалось загрузить схему ${uri}${error instanceof Error ? `: ${error.message}` : ''}`,
        );
      }
    }
  }

  private async loadStoreCatalog(): Promise<any[]> {
    if (this.schemaCatalogLoaded) return [];
    this.schemaCatalogLoaded = true;
    const cacheDir = path.join(this.dataCacheDir(), 'catalog');
    const cacheFile = path.join(cacheDir, 'schemastore.json');
    let catalog: any = null;
    try {
      const stat = await fs.stat(cacheFile);
      if (Date.now() - stat.mtimeMs < 24 * 60 * 60 * 1000) {
        catalog = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
      }
    } catch {
      catalog = null;
    }
    if (!catalog) {
      try {
        const response = await fetch('https://www.schemastore.org/api/json/catalog.json', {
          headers: { 'User-Agent': 'dev-brain', Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
        if (response.ok) {
          catalog = await response.json();
          try {
            await fs.mkdir(cacheDir, { recursive: true });
            await fs.writeFile(cacheFile, JSON.stringify(catalog), 'utf8');
          } catch {
            // кэш недоступен
          }
        }
      } catch {
        try {
          catalog = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
        } catch {
          catalog = null;
        }
      }
    }
    return Array.isArray(catalog?.schemas) ? catalog.schemas : [];
  }

  private async reconfigure(): Promise<void> {
    const service = this.service;
    if (!service || this.disposed) return;
    const settings = await this.ctx.getSettings();
    if (this.disposed || this.service !== service) return;
    const jsonSettings = settings.json ?? {};
    const configs: any[] = [];
    const userSchemas = Array.isArray(jsonSettings.schemas) ? jsonSettings.schemas : [];
    for (let index = 0; index < userSchemas.length; index += 1) {
      const entry = userSchemas[index];
      if (!entry) continue;
      const fileMatch = Array.isArray(entry.fileMatch) ? entry.fileMatch : [];
      if (!fileMatch.length) continue;
      if (entry.schema && typeof entry.schema === 'object') {
        configs.push({
          uri: `dev-brain://schemas/user-${index}.json`,
          fileMatch,
          schema: entry.schema,
        });
      } else if (entry.url) {
        configs.push({ uri: entry.url, fileMatch });
      }
    }
    for (const builtin of BUILTIN_SCHEMAS) {
      configs.push(builtin);
    }
    if (jsonSettings.schemaDownload?.enable) {
      const catalog = await this.loadStoreCatalog();
      for (const entry of catalog) {
        if (!entry?.url || !Array.isArray(entry.fileMatch) || entry.fileMatch.length === 0) continue;
        configs.push({ uri: entry.url, fileMatch: entry.fileMatch });
      }
    }
    if (this.disposed || this.service !== service) return;
    this.schemaConfigs = configs;
    service.configure({
      validate: jsonSettings.validate !== false,
      allowComments: true,
      schemas: configs,
    });
    // Сбрасываем кэш разобранных документов и перепроверяем открытые.
    for (const document of this.ctx.documents.list()) {
      if (!this.languageIds.includes(document.languageId)) continue;
      this.documents.set(document.uri, {
        version: document.version,
        jsonDoc: service.parseJSONDocument(document),
      });
      this.scheduleValidation(document.uri);
    }
  }

  private scheduleValidation(uri: string) {
    const existing = this.validationTimers.get(uri);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.validationTimers.delete(uri);
      void this.validate(uri).catch((error) => {
        this.ctx.log('warn', `JSON validation ${uri}: ${String(error)}`);
      });
    }, 80);
    this.validationTimers.set(uri, timer);
  }

  private async validate(uri: string) {
    if (!this.service || this.disposed) return;
    const document = this.ctx.documents.get(uri);
    const entry = this.documents.get(uri);
    if (!document || !entry) return;
    const settings = await this.ctx.getSettings();
    if (!this.service || this.disposed) return;
    const isJsonc = document.languageId === 'jsonc';
    const diagnostics: Diagnostic[] = await this.service.doValidation(
      document,
      entry.jsonDoc,
      {
        comments: isJsonc ? 'ignore' : 'error',
        trailingCommas: isJsonc ? 'warning' : 'error',
        schemaValidation: settings.json?.validate === false ? 'ignore' : 'warning',
        schemaRequest: 'warning',
      },
    );
    if (this.documents.get(uri)?.version !== document.version) return;
    this.ctx.publishDiagnostics(uri, diagnostics ?? [], document.version);
  }

  private parse(uri: string): any | null {
    if (!this.service) return null;
    const document = this.ctx.documents.get(uri);
    if (!document) return null;
    const existing = this.documents.get(uri);
    if (existing && existing.version === document.version) return existing.jsonDoc;
    const jsonDoc = this.service.parseJSONDocument(document);
    this.documents.set(uri, { version: document.version, jsonDoc });
    return jsonDoc;
  }

  private closeUri(uri: string) {
    const timer = this.validationTimers.get(uri);
    if (timer) clearTimeout(timer);
    this.validationTimers.delete(uri);
    this.documents.delete(uri);
  }

  didOpen(document: TextDocument) {
    if (!this.service) return;
    this.documents.set(document.uri, {
      version: document.version,
      jsonDoc: this.service.parseJSONDocument(document),
    });
    this.scheduleValidation(document.uri);
  }

  didChange(event: { uri: string; version: number; changes: any[] }) {
    const document = this.ctx.documents.get(event.uri);
    if (!document || !this.service) return;
    this.documents.set(event.uri, {
      version: document.version,
      jsonDoc: this.service.parseJSONDocument(document),
    });
    this.scheduleValidation(event.uri);
  }

  didClose(uri: string) {
    this.closeUri(uri);
    this.ctx.publishDiagnostics(uri, []);
  }

  didChangeWatchedFiles(changes: Array<{ uri: string; type: number }>) {
    if (changes.length === 0) return;
    void this.reconfigure();
  }

  didChangeConfiguration() {
    void this.reconfigure();
  }

  supports(method: string): boolean {
    switch (method) {
      case 'textDocument/completion':
      case 'completionItem/resolve':
      case 'textDocument/hover':
      case 'textDocument/documentSymbol':
      case 'textDocument/foldingRange':
      case 'textDocument/selectionRange':
      case 'textDocument/formatting':
      case 'textDocument/rangeFormatting':
      case 'textDocument/documentLink':
      case 'workspace/symbol':
        return true;
      default:
        return false;
    }
  }

  async notify(): Promise<void> {
    // push-диагностика, отдельных нотификаций нет
  }

  async request(method: string, params: any): Promise<any> {
    if (!this.service) return null;
    if (method === 'workspace/symbol') {
      const query = String(params?.query ?? '').toLowerCase();
      const result: any[] = [];
      for (const document of this.ctx.documents.list()) {
        if (!this.languageIds.includes(document.languageId)) continue;
        const jsonDoc = this.parse(document.uri);
        if (!jsonDoc) continue;
        const symbols: any[] = this.service.findDocumentSymbols2(document, jsonDoc) ?? [];
        const walk = (items: any[]) => {
          for (const symbol of items) {
            if (!query || String(symbol.name).toLowerCase().includes(query)) {
              result.push({
                name: symbol.name,
                kind: symbol.kind,
                location: { uri: document.uri, range: symbol.range ?? symbol.selectionRange },
                containerName: symbol.detail,
              });
            }
            if (symbol.children) walk(symbol.children);
          }
        };
        walk(symbols);
      }
      return result;
    }
    const uri = params?.textDocument?.uri;
    if (!uri) return null;
    const document = this.ctx.documents.get(uri);
    if (!document) return null;
    const jsonDoc = this.parse(uri);
    if (!jsonDoc) return null;

    switch (method) {
      case 'textDocument/completion': {
        const list = await this.service.doComplete(document, params.position, jsonDoc);
        return list ?? { isIncomplete: false, items: [] };
      }
      case 'completionItem/resolve':
        return this.service.doResolve(params);
      case 'textDocument/hover':
        return this.service.doHover(document, params.position, jsonDoc);
      case 'textDocument/documentSymbol':
        return this.service.findDocumentSymbols2(document, jsonDoc) ?? [];
      case 'textDocument/foldingRange':
        return this.service.getFoldingRanges(document, { lineFoldingOnly: true }) ?? [];
      case 'textDocument/selectionRange':
        return (
          this.service.getSelectionRanges(
            document,
            Array.isArray(params.positions) ? params.positions : [params.position],
            jsonDoc,
          ) ?? []
        );
      case 'textDocument/formatting':
      case 'textDocument/rangeFormatting': {
        const options = params.options ?? { tabSize: 2, insertSpaces: true };
        return (
          this.service.format(
            document,
            method === 'textDocument/rangeFormatting' ? params.range : undefined,
            options,
          ) ?? []
        );
      }
      case 'textDocument/documentLink':
        return this.service.findLinks(document, jsonDoc) ?? [];
      case 'documentLink/resolve':
        return params;
      default:
        return null;
    }
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    for (const timer of this.validationTimers.values()) clearTimeout(timer);
    this.validationTimers.clear();
    this.documents.clear();
    this.initialized = false;
    this.service = null;
    this.setStatus('stopped');
  }
}
