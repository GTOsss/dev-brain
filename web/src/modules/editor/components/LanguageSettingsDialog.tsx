import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  FolderOpen,
  Globe2,
  Loader2,
  Package,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/shared/api/client';
import { useProjectsStore } from '@/modules/projects/store';
import type { ProjectSettings } from '@dev-brain/language-core';
import { useLanguageRegistryStore, providerStatusKey } from '../languages/languageRegistryStore';
import { useLanguageSettingsDialogStore } from '../languages/languageSettingsStore';
import { useEditorStore } from '../store';
import { editorModelService } from '../monaco/modelService';
import { languageRuntime } from '../languages/languageRuntime';

const CAPABILITY_LABELS: Record<string, string> = {
  highlight: 'подсветка',
  diagnostics: 'диагностика',
  completion: 'автодополнение',
  hover: 'hover',
  signatureHelp: 'сигнатуры',
  definition: 'переходы',
  references: 'ссылки',
  rename: 'переименование',
  codeActions: 'code actions',
  formatting: 'форматирование',
  semanticTokens: 'semantic tokens',
  inlayHints: 'inlay hints',
  folding: 'сворачивание',
  symbols: 'символы',
  workspaceSymbols: 'поиск символов',
  documentLinks: 'ссылки в файлах',
  codeLens: 'code lens',
  selectionRange: 'выделение',
  linkedEditing: 'linked editing',
  callHierarchy: 'иерархия вызовов',
  typeHierarchy: 'иерархия типов',
};

function pickSettings(settings: ProjectSettings | undefined): ProjectSettings {
  return {
    files: settings?.files,
    languages: settings?.languages,
    json: settings?.json,
    markdown: settings?.markdown,
    typescript: settings?.typescript,
  };
}

export function LanguageSettingsDialog() {
  const open = useLanguageSettingsDialogStore((state) => state.open);
  const setOpen = useLanguageSettingsDialogStore((state) => state.setOpen);
  const projectId = useProjectsStore((state) => state.activeProjectId);
  const snapshot = useLanguageRegistryStore((state) => state.snapshot);
  const providerStatuses = useLanguageRegistryStore((state) => state.providerStatuses);
  const lspState = useLanguageRegistryStore((state) => state.lspState);
  const editorSettings = useEditorStore((state) => state.settings);
  const updateSettings = useEditorStore((state) => state.updateSettings);
  const activeUri = useEditorStore((state) => state.activeUri);
  const setWordWrapForLanguage = useEditorStore((state) => state.setWordWrapForLanguage);
  const activeLanguageId = useMemo(() => {
    if (!activeUri) return null;
    return (
      editorModelService.getModel(activeUri)?.getLanguageId() ??
      editorModelService.getMeta(activeUri)?.languageId ??
      'plaintext'
    );
  }, [activeUri, snapshot?.version]);
  const activeLanguageName =
    snapshot?.languages.find((language) => language.id === activeLanguageId)?.name ??
    activeLanguageId;

  const [servers, setServers] = useState<any[]>([]);
  const [serversLoading, setServersLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [packPath, setPackPath] = useState('');
  const [associationsText, setAssociationsText] = useState('{}');
  const [associationsError, setAssociationsError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    setError(null);
    setAssociationsError(null);
    setAssociationsText(JSON.stringify(snapshot?.settings.files?.associations ?? {}, null, 2));
  }, [open, snapshot?.version]);

  useEffect(() => {
    if (!open) return;
    void loadServers();
  }, [open]);

  const loadServers = async () => {
    setServersLoading(true);
    try {
      const result = await api<{ servers: any[] }>('/language-servers');
      setServers(result.servers ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить список серверов');
    } finally {
      setServersLoading(false);
    }
  };

  const settings = snapshot?.settings ?? {};

  const saveSettings = async (patch: Partial<ProjectSettings>, reconnect = true) => {
    if (!projectId) return;
    setBusy('settings');
    setError(null);
    try {
      const next = { ...pickSettings(settings), ...patch };
      if (patch.languages) {
        next.languages = { ...(settings.languages ?? {}), ...patch.languages };
      }
      if (patch.files) {
        next.files = { ...(settings.files ?? {}), ...patch.files };
      }
      const response = await api<{ ok: boolean; effective: ProjectSettings }>(
        `/projects/${projectId}/language-settings`,
        { method: 'PUT', body: JSON.stringify(next) },
      );
      if (response?.effective) {
        useLanguageRegistryStore.getState().setSettings(response.effective);
        const lang = response.effective.languages;
        if (lang) {
          updateSettings({
            ...(lang.semanticHighlighting !== undefined
              ? { semanticHighlighting: lang.semanticHighlighting }
              : {}),
            ...(lang.inlayHints !== undefined ? { inlayHints: lang.inlayHints } : {}),
            ...(lang.formatOnSave !== undefined ? { formatOnSave: lang.formatOnSave } : {}),
            ...(lang.codeActionsOnSave !== undefined
              ? { codeActionsOnSave: lang.codeActionsOnSave }
              : {}),
          });
        }
      }
      if (reconnect) {
        await languageRuntime.refreshRegistry(true);
      }
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить настройки');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const togglePack = async (packId: string, enabled: boolean) => {
    const packs = { ...(settings.languages?.packs ?? {}), [packId]: enabled };
    const ok = await saveSettings({ languages: { ...(settings.languages ?? {}), packs } });
    if (ok) setMessage(`${enabled ? 'Пак включён' : 'Пак отключён'}: ${packId}`);
  };

  const installFromPath = async () => {
    if (!packPath.trim()) return;
    setBusy('install');
    setError(null);
    try {
      const result = await api<any>('/language-packs/install', {
        method: 'POST',
        body: JSON.stringify({ path: packPath.trim() }),
      });
      setMessage(`Установлен пак ${result.pack?.name ?? result.pack?.id ?? ''}`);
      setPackPath('');
      await languageRuntime.refreshRegistry(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось установить пак');
    } finally {
      setBusy(null);
    }
  };

  const installFromZip = async (file: File) => {
    setBusy('install');
    setError(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result ?? '');
          resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
        };
        reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
        reader.readAsDataURL(file);
      });
      const result = await api<any>('/language-packs/install', {
        method: 'POST',
        body: JSON.stringify({ zipBase64: base64, filename: file.name }),
      });
      setMessage(`Установлен пак ${result.pack?.name ?? file.name}`);
      await languageRuntime.refreshRegistry(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось установить zip-пак');
    } finally {
      setBusy(null);
    }
  };

  const removePack = async (packId: string) => {
    if (!window.confirm(`Удалить пользовательский языковой пак «${packId}»?`)) return;
    setBusy(`remove:${packId}`);
    setError(null);
    try {
      await api(`/language-packs/${packId}`, { method: 'DELETE' });
      setMessage(`Пак удалён: ${packId}`);
      await languageRuntime.refreshRegistry(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось удалить пак');
    } finally {
      setBusy(null);
    }
  };

  const reloadPacks = async () => {
    setBusy('reload');
    setError(null);
    try {
      const result = await api<{ packs: number }>('/language-packs/reload', { method: 'POST' });
      setMessage(`Реестр перезагружен, паков: ${result.packs}`);
      await languageRuntime.refreshRegistry(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось перезагрузить реестр');
    } finally {
      setBusy(null);
    }
  };

  const installServer = async (server: any) => {
    if (
      !window.confirm(
        `Установить «${server.name}» в DATA_DIR/language-servers/${server.id}? Потребуется сеть и npm.`,
      )
    ) {
      return;
    }
    setBusy(`server:${server.id}`);
    setError(null);
    try {
      await api(`/language-servers/${server.id}/install`, {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      setMessage(`Сервер установлен: ${server.name}`);
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось установить сервер');
    } finally {
      setBusy(null);
    }
  };

  const saveAssociations = async () => {
    let parsed: Record<string, string>;
    try {
      parsed = JSON.parse(associationsText || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Ожидается JSON-объект вида {"*.foo": "languageId"}');
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value !== 'string') {
          throw new Error(`Значение для «${key}» должно быть строкой (id языка)`);
        }
      }
    } catch (err) {
      setAssociationsError(err instanceof Error ? err.message : 'Некорректный JSON');
      return;
    }
    setAssociationsError(null);
    const ok = await saveSettings({
      files: {
        ...(settings.files ?? {}),
        associations: parsed,
      },
    });
    if (ok) setMessage('Привязки файлов сохранены');
  };

  const sortedLanguages = useMemo(
    () => (snapshot?.languages ?? []).slice().sort((a, b) => a.packId.localeCompare(b.packId) || a.id.localeCompare(b.id)),
    [snapshot],
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4">
      <div className="flex h-full max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#2c2c3b] shadow-2xl">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-black/40 px-4">
          <Globe2 size={17} className="text-blue-400" />
          <span className="text-sm font-semibold text-white">Языки и языковые серверы</span>
          <span className="ml-2 text-[11px] text-slate-500">
            {projectId ? `LSP: ${lspState}` : 'Проект не открыт'}
          </span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="ml-auto rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
            title="Закрыть"
          >
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {message && (
            <div className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300">
              <Check size={14} />
              {message}
            </div>
          )}
          {error && (
            <div className="mb-3 rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <section className="mb-5">
            <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Package size={14} /> Возможности языка и настройки
            </h3>
            <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-700/60 bg-[#1d1d26] p-3 text-xs">
              <label className="flex items-center gap-2 text-slate-300">
                <span className="w-28 shrink-0 text-slate-500">Тема</span>
                <select
                  value={editorSettings.theme}
                  onChange={(event) =>
                    updateSettings({ theme: event.target.value as 'dev-brain-dark' | 'dev-brain-contrast' })
                  }
                  className="min-w-0 flex-1 rounded border border-slate-700 bg-[#2c2c3b] px-2 py-1 text-slate-200 outline-none"
                >
                  <option value="dev-brain-dark">WebStorm Dark Purple</option>
                  <option value="dev-brain-contrast">WebStorm Dark Purple (High Contrast)</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-slate-300">
                <span className="w-28 shrink-0 text-slate-500">Шрифт, px</span>
                <input
                  type="number"
                  min={10}
                  max={24}
                  value={editorSettings.fontSize}
                  onChange={(event) =>
                    updateSettings({ fontSize: Math.max(10, Math.min(24, Number(event.target.value) || 13)) })
                  }
                  className="w-20 rounded border border-slate-700 bg-[#2c2c3b] px-2 py-1 text-slate-200 outline-none"
                />
              </label>
              <label className="flex items-center gap-2 text-slate-300">
                <span className="w-28 shrink-0 text-slate-500">Отступ, пробелов</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={editorSettings.tabSize}
                  onChange={(event) =>
                    updateSettings({ tabSize: Math.max(1, Math.min(8, Number(event.target.value) || 2)) })
                  }
                  className="w-20 rounded border border-slate-700 bg-[#2c2c3b] px-2 py-1 text-slate-200 outline-none"
                />
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={editorSettings.insertSpaces}
                  onChange={(event) => updateSettings({ insertSpaces: event.target.checked })}
                />
                Отступы пробелами (иначе табы)
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={editorSettings.minimap}
                  onChange={(event) => updateSettings({ minimap: event.target.checked })}
                />
                Minimap (по умолчанию выключен)
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={editorSettings.bracketPairColorization}
                  onChange={(event) =>
                    updateSettings({ bracketPairColorization: event.target.checked })
                  }
                />
                Парная раскраска скобок
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={editorSettings.guides}
                  onChange={(event) => updateSettings({ guides: event.target.checked })}
                />
                Направляющие отступов
              </label>
              <label
                className={`flex items-center gap-2 text-slate-300 ${
                  activeLanguageId ? 'cursor-pointer' : 'cursor-default opacity-50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={
                    activeLanguageId
                      ? Boolean(editorSettings.wordWrapByLanguage[activeLanguageId])
                      : false
                  }
                  disabled={!activeLanguageId}
                  onChange={(event) => {
                    if (!activeLanguageId) return;
                    setWordWrapForLanguage(activeLanguageId, event.target.checked);
                  }}
                />
                Перенос длинных строк (Word Wrap) —{' '}
                {activeLanguageId
                  ? `для типа файлов «${activeLanguageName}»`
                  : 'откройте файл'}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={editorSettings.stickyScroll}
                  onChange={(event) => updateSettings({ stickyScroll: event.target.checked })}
                />
                Sticky scroll
              </label>
              {(
                [
                  ['semanticHighlighting', 'Semantic highlighting (LSP semantic tokens)'],
                  ['inlayHints', 'Inlay hints'],
                  ['formatOnSave', 'Форматировать при сохранении'],
                  ['codeActionsOnSave', 'Code actions при сохранении (organize imports / fix all)'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={Boolean(editorSettings[key])}
                    onChange={(event) => {
                      const value = event.target.checked;
                      updateSettings({ [key]: value } as any);
                      if (key === 'semanticHighlighting') {
                        void import('../lsp/providers').then((module) => module.fireSemanticTokensChanged());
                      }
                      if (key === 'inlayHints') {
                        void import('../lsp/providers').then((module) => module.fireInlayHintsChanged());
                      }
                      void saveSettings({ languages: { ...(settings.languages ?? {}), [key]: value } }, false);
                    }}
                  />
                  {label}
                </label>
              ))}
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={settings.json?.schemaDownload?.enable !== true}
                  onChange={(event) =>
                    void saveSettings(
                      {
                        json: {
                          ...(settings.json ?? {}),
                          schemaDownload: { enable: !event.target.checked },
                        },
                      },
                      false,
                    )
                  }
                />
                Не загружать каталог Schema Store (офлайн-режим JSON-схем)
              </label>
            </div>
          </section>

          <section className="mb-5">
            <div className="mb-2 flex items-center gap-2">
              <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                <Package size={14} /> Языковые паки
              </h3>
              <button
                type="button"
                onClick={() => void reloadPacks()}
                disabled={busy === 'reload'}
                className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 transition hover:bg-white/5 disabled:opacity-40"
              >
                {busy === 'reload' ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                Перезагрузить реестр
              </button>
            </div>
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-slate-700/60 bg-[#1d1d26] p-2">
              <input
                value={packPath}
                onChange={(event) => setPackPath(event.target.value)}
                placeholder="Путь к директории пака на сервере"
                className="min-w-[220px] flex-1 rounded-md border border-slate-700 bg-[#2c2c3b] px-2 py-1.5 text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-blue-500"
              />
              <button
                type="button"
                disabled={busy === 'install' || !packPath.trim()}
                onClick={() => void installFromPath()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-40"
              >
                {busy === 'install' ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={12} />}
                Установить из папки
              </button>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 transition hover:bg-white/5">
                <Download size={12} />
                Установить из zip
                <input
                  type="file"
                  accept=".zip"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void installFromZip(file);
                  }}
                />
              </label>
            </div>
            <div className="overflow-hidden rounded-lg border border-slate-700/60">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#232528] text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Пак</th>
                    <th className="px-3 py-2">Тип</th>
                    <th className="px-3 py-2">Языки</th>
                    <th className="px-3 py-2 text-right">Статус</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {(snapshot?.packs ?? []).map((pack) => {
                    const isEnabled = pack.enabled;
                    return (
                      <tr key={pack.id} className="bg-[#1d1d26]">
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-200">{pack.name}</div>
                          <div className="text-[10px] text-slate-500">
                            {pack.id} · v{pack.version}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-slate-400">
                          {pack.builtin ? 'встроенный' : 'пользовательский'}
                        </td>
                        <td className="px-3 py-2 text-slate-400">
                          {pack.languageIds.join(', ')}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center justify-end gap-2">
                            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                              <input
                                type="checkbox"
                                checked={isEnabled}
                                onChange={(event) => void togglePack(pack.id, event.target.checked)}
                              />
                              вкл
                            </label>
                            {!pack.builtin && (
                              <button
                                type="button"
                                title="Удалить пользовательский пак"
                                disabled={busy === `remove:${pack.id}`}
                                onClick={() => void removePack(pack.id)}
                                className="rounded p-1 text-slate-400 transition hover:bg-red-500/20 hover:text-red-300 disabled:opacity-40"
                              >
                                {busy === `remove:${pack.id}` ? (
                                  <Loader2 size={13} className="animate-spin" />
                                ) : (
                                  <Trash2 size={13} />
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="mb-5">
            <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Server size={14} /> Матрица возможностей языков
            </h3>
            <div className="flex flex-col gap-2">
              {sortedLanguages.map((language) => {
                const capabilities = Object.entries(language.capabilities).filter(([, value]) => value);
                const serverStatuses = language.servers.map((server) => {
                  const live = providerStatuses[providerStatusKey(server.packId, server.id)];
                  return live ? { ...server, status: live.status, message: live.message } : server;
                });
                return (
                  <div
                    key={`${language.packId}:${language.id}`}
                    className="rounded-lg border border-slate-700/50 bg-[#1d1d26] p-2.5"
                  >
                    <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-medium text-slate-200">{language.name}</span>
                      <span className="text-[10px] text-slate-500">
                        {language.id} · пак {language.packId}
                      </span>
                      {serverStatuses.map((server) => (
                        <span
                          key={server.id}
                          title={server.message}
                          className={`ml-auto rounded border px-1.5 py-0.5 text-[10px] ${
                            server.status === 'ready'
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                              : server.status === 'starting'
                                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                                : server.status === 'missing' || server.status === 'error'
                                  ? 'border-red-500/40 bg-red-500/10 text-red-300'
                                  : 'border-slate-600 text-slate-400'
                          }`}
                        >
                          {server.name}: {server.status}
                          {server.message ? ` — ${server.message}` : ''}
                        </span>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {capabilities.map(([key]) => (
                        <span
                          key={key}
                          className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[10px] text-blue-300"
                        >
                          {CAPABILITY_LABELS[key] ?? key}
                        </span>
                      ))}
                      {capabilities.length === 0 && (
                        <span className="text-[10px] text-slate-500">Возможности недоступны</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="mb-5">
            <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Server size={14} /> Внешние языковые серверы
            </h3>
            <div className="flex flex-col gap-2">
              {serversLoading && <div className="text-xs text-slate-500">Загрузка…</div>}
              {servers.map((server) => (
                <div
                  key={server.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-700/50 bg-[#1d1d26] p-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-slate-200">{server.name}</div>
                    <div className="text-[10px] text-slate-500">{server.description}</div>
                    {server.installedPath && (
                      <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                        {server.installedPath}
                      </div>
                    )}
                  </div>
                  {server.installed ? (
                    <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                      установлен
                    </span>
                  ) : server.bundled ? (
                    <span className="text-[10px] text-slate-500">встроен</span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy === `server:${server.id}` || server.installing}
                      onClick={() => void installServer(server)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-300 transition hover:bg-white/5 disabled:opacity-40"
                    >
                      {busy === `server:${server.id}` || server.installing ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Download size={12} />
                      )}
                      Установить
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              files.associations (JSON)
            </h3>
            <textarea
              value={associationsText}
              onChange={(event) => setAssociationsText(event.target.value)}
              spellCheck={false}
              rows={5}
              className="w-full rounded-lg border border-slate-700 bg-[#1d1d26] p-2 font-mono text-xs text-slate-200 outline-none focus:border-blue-500"
            />
            {associationsError && (
              <div className="mt-1 text-[11px] text-red-300">{associationsError}</div>
            )}
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void saveAssociations()}
                disabled={busy === 'settings'}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-40"
              >
                {busy === 'settings' && <Loader2 size={12} className="animate-spin" />}
                Сохранить привязки
              </button>
              <span className="text-[10px] text-slate-500">
                Например: {'{"*.foo": "typescript", "*.myjson": "jsonc"}'}
              </span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
