import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import * as path from 'path';

export interface HarnessPresetProvider {
  id: string;
  npm?: string;
  name?: string;
  options?: Record<string, unknown>;
  models?: Record<string, unknown>;
}

export interface HarnessPreset {
  id: string;
  name: string;
  description?: string;
  model: string;
  provider?: HarnessPresetProvider;
}

export interface PublicHarnessPreset {
  id: string;
  name: string;
  description?: string;
  model: string;
}

export interface PublicHarnessPresets {
  defaultPresetId: string;
  presets: PublicHarnessPreset[];
}

interface HarnessPresetsFile {
  defaultPresetId?: string;
  presets?: HarnessPreset[];
}

const DEFAULT_PRESETS_FILE: HarnessPresetsFile = {
  defaultPresetId: 'local',
  presets: [
    {
      id: 'local',
      name: 'Локальный',
      description: 'Локальная модель LM Studio (http://localhost:1235/v1)',
      model: 'lmstudio/local-model',
      provider: {
        id: 'lmstudio',
        npm: '@ai-sdk/openai-compatible',
        name: 'LM Studio',
        options: {
          baseURL: 'http://localhost:1235/v1',
          apiKey: 'lm-studio',
        },
        models: {
          'local-model': { name: 'Локальная модель' },
        },
      },
    },
    {
      id: 'cloud',
      name: 'Облачный',
      description: 'DeepSeek v4.1 Flash 1214',
      model: 'opencode-go/deepseek-v4.1-flash',
    },
  ],
};

/**
 * Хранит пресеты harness в `<DATA_DIR>/harness-presets.json`.
 * По умолчанию DATA_DIR — это `../data` относительно server (корневая `/data` проекта).
 */
@Injectable()
export class HarnessPresetsService {
  private readonly dataDir: string;
  private readonly presetsFile: string;
  private readonly localModelCache = new Map<string, { id: string; expiresAt: number }>();

  constructor(private readonly config: ConfigService) {
    this.dataDir = this.resolveDataDir();
    this.presetsFile = path.join(this.dataDir, 'harness-presets.json');
  }

  private resolveDataDir() {
    const configured = this.config.get<string>('DATA_DIR')?.trim();
    if (configured) return path.resolve(process.cwd(), configured);

    const candidates = [
      path.resolve(process.cwd(), '..', 'data'),
      path.resolve(process.cwd(), 'data'),
    ];
    const existing = candidates.find((dir) => existsSync(path.join(dir, 'harness-presets.json')));
    if (existing) return existing;

    const serverDir = path.resolve(process.cwd(), '..');
    if (path.basename(process.cwd()) === 'server' || existsSync(path.join(serverDir, 'server'))) {
      return path.resolve(process.cwd(), '..', 'data');
    }
    return path.resolve(process.cwd(), 'data');
  }

  getDataDir() {
    return this.dataDir;
  }

  private loadPresetsFile(): HarnessPresetsFile {
    if (!existsSync(this.presetsFile)) {
      try {
        mkdirSync(this.dataDir, { recursive: true });
        writeFileSync(
          this.presetsFile,
          JSON.stringify(DEFAULT_PRESETS_FILE, null, 2) + '\n',
          'utf8',
        );
      } catch {
        return DEFAULT_PRESETS_FILE;
      }
    }

    try {
      const raw = JSON.parse(readFileSync(this.presetsFile, 'utf8')) as
        | HarnessPresetsFile
        | HarnessPreset[];
      const parsed = Array.isArray(raw) ? { presets: raw } : raw;
      if (!parsed || !Array.isArray(parsed.presets)) return DEFAULT_PRESETS_FILE;
      const presets = parsed.presets
        .filter(
          (preset): preset is HarnessPreset =>
            Boolean(preset) &&
            typeof preset.id === 'string' &&
            preset.id.trim().length > 0 &&
            typeof preset.model === 'string' &&
            preset.model.trim().length > 0,
        )
        .map((preset) => ({
          ...preset,
          id: preset.id.trim(),
          name: (preset.name || preset.id).trim(),
          model: preset.model.trim(),
        }));
      if (presets.length === 0) return DEFAULT_PRESETS_FILE;
      return { defaultPresetId: parsed.defaultPresetId, presets };
    } catch {
      return DEFAULT_PRESETS_FILE;
    }
  }

  listPresets(): HarnessPreset[] {
    return this.loadPresetsFile().presets ?? [];
  }

  listPublicPresets(): PublicHarnessPreset[] {
    return this.listPresets().map((preset) => ({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      model: preset.model,
    }));
  }

  /** Публичный список пресетов для UI (`GET /harness/presets`). */
  getPresets(): PublicHarnessPresets {
    const presets = this.listPublicPresets();
    const defaultPresetId =
      this.getDefaultPreset()?.id ?? presets[0]?.id ?? 'local';
    return { defaultPresetId, presets };
  }

  getPreset(id?: string | null): HarnessPreset | null {
    if (!id) return null;
    return this.listPresets().find((preset) => preset.id === id) ?? null;
  }

  findPreset(id?: string | null): HarnessPreset | undefined {
    return this.getPreset(id) ?? this.getDefaultPreset() ?? undefined;
  }

  getDefaultPreset(): HarnessPreset | null {
    const file = this.loadPresetsFile();
    const presets = file.presets ?? [];
    if (file.defaultPresetId) {
      const configured = presets.find((preset) => preset.id === file.defaultPresetId);
      if (configured) return configured;
    }
    return presets[0] ?? null;
  }

  resolvePresetId(id?: string | null): string | null {
    return this.getPreset(id)?.id ?? this.getDefaultPreset()?.id ?? null;
  }

  requirePresetId(id?: string | null): string {
    const preset = this.getPreset(id);
    if (!preset) throw new BadRequestException('Пресет harness не найден');
    return preset.id;
  }

  private isAutoLocalModel(preset: HarnessPreset) {
    const provider = preset.provider;
    if (!provider?.options || typeof provider.options.baseURL !== 'string') return false;
    const modelId = preset.model.includes('/')
      ? preset.model.slice(preset.model.indexOf('/') + 1)
      : preset.model;
    return modelId === 'local-model';
  }

  /** Определяет реальный id загруженной модели LM Studio по `GET /models`. */
  private async detectLocalModel(baseURL: string): Promise<string | null> {
    const cached = this.localModelCache.get(baseURL);
    if (cached && cached.expiresAt > Date.now()) return cached.id;
    try {
      const response = await fetch(`${baseURL.replace(/\/$/, '')}/models`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as { data?: Array<{ id?: string }> };
      const first = payload.data?.find((item) => typeof item?.id === 'string' && item.id.trim());
      if (!first?.id) return null;
      const id = first.id.trim();
      this.localModelCache.set(baseURL, { id, expiresAt: Date.now() + 30000 });
      return id;
    } catch {
      return null;
    }
  }

  /** Прогревает кэш локальной модели, чтобы buildOpencodeProviders добавил её в конфиг. */
  async warmLocalModels(): Promise<void> {
    for (const preset of this.listPresets()) {
      if (!this.isAutoLocalModel(preset)) continue;
      const baseURL = preset.provider?.options?.baseURL;
      if (typeof baseURL === 'string') await this.detectLocalModel(baseURL);
    }
  }

  /** Итоговая модель для запуска OpenCode с учётом автоопределения локальной модели. */
  async resolveModel(preset: HarnessPreset | null): Promise<string | null> {
    if (!preset) return null;
    const provider = preset.provider;
    if (!this.isAutoLocalModel(preset) || !provider?.id) return preset.model;
    const baseURL = provider.options?.baseURL as string;
    const detected = await this.detectLocalModel(baseURL);
    return detected ? `${provider.id}/${detected}` : preset.model;
  }

  /** Все кастомные провайдеры из пресетов для opencode.json. */
  buildOpencodeProviders(): Record<string, unknown> {
    const providers: Record<string, unknown> = {};
    for (const preset of this.listPresets()) {
      const provider = preset.provider;
      if (!provider?.id) continue;
      const { id, ...rest } = provider;
      const baseURL = provider.options?.baseURL;
      let models = { ...(provider.models ?? {}) };
      if (this.isAutoLocalModel(preset) && typeof baseURL === 'string') {
        const detected = this.localModelCache.get(baseURL)?.id;
        if (detected) {
          models = {
            ...models,
            [detected]: models[detected] ?? { name: `LM Studio (${detected})` },
          };
        }
      }
      const existing =
        providers[id] && typeof providers[id] === 'object'
          ? (providers[id] as Record<string, unknown>)
          : {};
      providers[id] = {
        ...existing,
        ...rest,
        models: {
          ...((existing.models as Record<string, unknown> | undefined) ?? {}),
          ...models,
        },
      };
    }
    return providers;
  }
}
