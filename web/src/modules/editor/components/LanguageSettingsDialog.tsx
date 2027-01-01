import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import {
  AlertTriangle,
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

interface LanguageConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  busyLabel: string;
  tone?: 'danger' | 'primary';
  /** Идёт выполнение подтверждённой операции: кнопки заблокированы, закрытие игнорируется. */
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Локальное модальное подтверждение внутри диалога «Языки и языковые серверы»
 * (регламент модальных окон — 9-1.4): `Esc`/клик по фону — отмена, `Ctrl/Cmd+Enter` —
 * подтверждение, фокус внутрь (на «Отмена») и возврат после закрытия.
 */
function LanguageConfirmDialog({
  title,
  message,
  confirmLabel,
  busyLabel,
  tone = 'primary',
  busy = false,
  onCancel,
  onConfirm,
}: LanguageConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  const busyRef = useRef(busy);
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  busyRef.current = busy;
  const locked = busy || submitting;

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus({ preventScroll: true });
    const isLocked = () => busyRef.current || submittingRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!isLocked()) onCancelRef.current();
        return;
      }
      if (
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat || isLocked()) return;
        submittingRef.current = true;
        setSubmitting(true);
        onConfirmRef.current();
        return;
      }
      if (event.key === 'Tab') {
        const root = dialogRef.current;
        if (!root) return;
        const focusables = root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) {
          event.preventDefault();
          root.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || active === root || !root.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !root.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const restore = restoreFocusRef.current;
      if (restore?.isConnected) {
        restore.focus?.({ preventScroll: true });
      } else {
        document
          .querySelector<HTMLElement>('[data-language-settings-dialog="true"]')
          ?.focus({ preventScroll: true });
      }
    };
    // Фокус ставится и возвращается один раз за жизнь подтверждения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    event.stopPropagation();
    if (busyRef.current || submittingRef.current) return;
    onCancelRef.current();
  };

  const handleConfirm = () => {
    if (busyRef.current || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    onConfirmRef.current();
  };

  const danger = tone === 'danger';
  const Icon = danger ? Trash2 : AlertTriangle;
  return (
    <div
      data-language-confirm-backdrop="true"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="language-confirm-title"
        aria-describedby="language-confirm-message"
        data-language-confirm-dialog="true"
        tabIndex={-1}
        className="w-[min(460px,94vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Icon size={16} className={`shrink-0 ${danger ? 'text-rose-400' : 'text-amber-400'}`} />
          <span id="language-confirm-title">{title}</span>
        </div>

        <p
          id="language-confirm-message"
          className="mb-3 break-words text-xs leading-relaxed text-slate-300"
        >
          {message}
        </p>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-language-confirm-cancel="true"
            title="Отмена (Esc)"
            disabled={locked}
            onClick={() => {
              if (busyRef.current || submittingRef.current) return;
              onCancelRef.current();
            }}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-language-confirm-submit="true"
            title={`${confirmLabel} (Ctrl+Enter)`}
            disabled={locked}
            onClick={handleConfirm}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold text-white transition disabled:cursor-default disabled:opacity-50 ${
              danger ? 'bg-rose-600 hover:bg-rose-500' : 'bg-blue-600 hover:bg-blue-500'
            }`}
          >
            {locked ? (
              <Loader2 size={12} className="animate-spin" />
            ) : danger ? (
              <Trash2 size={12} />
            ) : (
              <Download size={12} />
            )}
            {locked ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

type LanguageConfirmRequest =
  | { kind: 'remove-pack'; packId: string }
  | { kind: 'install-server'; server: any };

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
  const [confirmRequest, setConfirmRequest] = useState<LanguageConfirmRequest | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const setOpenRef = useRef(setOpen);
  const confirmOpenRef = useRef(false);
  const busyRef = useRef(false);
  setOpenRef.current = setOpen;
  confirmOpenRef.current = confirmRequest !== null;
  busyRef.current = busy !== null;

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    setError(null);
    setAssociationsError(null);
    setAssociationsText(JSON.stringify(snapshot?.settings?.files?.associations ?? {}, null, 2));
  }, [open, snapshot?.version]);

  useEffect(() => {
    if (!open) return;
    void loadServers();
  }, [open]);

  // Регламент модальных окон (9-1.4): фокус внутрь, Tab-ловушка, Esc/клик по фону —
  // закрытие (кроме времени выполнения операции), возврат фокуса после закрытия.
  // Пока открыто подтверждение (верхний слой), клавиши обрабатывает только оно.
  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (confirmOpenRef.current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) setOpenRef.current(false);
        return;
      }
      if (event.key === 'Tab') {
        const root = dialogRef.current;
        if (!root) return;
        const focusables = root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) {
          event.preventDefault();
          root.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || active === root || !root.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !root.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const restore = restoreFocusRef.current;
      if (restore?.isConnected) {
        restore.focus?.({ preventScroll: true });
      } else {
        document
          .querySelector<HTMLElement>('[data-language-settings-trigger="true"]')
          ?.focus({ preventScroll: true });
      }
    };
    // Фокус ставится и возвращается один раз за событие открытия/закрытия.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const deletePack = async (packId: string) => {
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

  const requestRemovePack = (packId: string) => {
    if (busy) return;
    setConfirmRequest({ kind: 'remove-pack', packId });
  };

  const requestInstallServer = (server: any) => {
    if (busy) return;
    setConfirmRequest({ kind: 'install-server', server });
  };

  const confirmBusy =
    confirmRequest?.kind === 'remove-pack'
      ? busy === `remove:${confirmRequest.packId}`
      : confirmRequest?.kind === 'install-server'
        ? busy === `server:${confirmRequest.server.id}`
        : false;

  const handleConfirmAction = async () => {
    const request = confirmRequest;
    if (!request) return;
    try {
      if (request.kind === 'remove-pack') {
        await deletePack(request.packId);
      } else {
        await installServer(request.server);
      }
    } finally {
      setConfirmRequest(null);
    }
  };

  const dismissMainOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (busyRef.current || confirmOpenRef.current) return;
    setOpenRef.current(false);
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
    <div
      data-language-settings-backdrop="true"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={dismissMainOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="language-settings-dialog-title"
        data-language-settings-dialog="true"
        tabIndex={-1}
        className="flex h-full max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#2c2c3b] shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-black/40 px-4">
          <Globe2 size={17} className="text-blue-400" />
          <span id="language-settings-dialog-title" className="text-sm font-semibold text-white">
            Языки и языковые серверы
          </span>
          <span className="ml-2 text-[11px] text-slate-500">
            {projectId ? `LSP: ${lspState}` : 'Проект не открыт'}
          </span>
          <span className="ml-auto text-[11px] text-slate-500">Esc — закрыть</span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
            title="Закрыть (Esc)"
            aria-label="Закрыть"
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
                                onClick={() => requestRemovePack(pack.id)}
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
                      onClick={() => requestInstallServer(server)}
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
      {confirmRequest && (
        <LanguageConfirmDialog
          title={
            confirmRequest.kind === 'remove-pack'
              ? 'Удалить языковой пак?'
              : 'Установить языковой сервер?'
          }
          message={
            confirmRequest.kind === 'remove-pack'
              ? `Удалить пользовательский языковой пак «${confirmRequest.packId}»?`
              : `Установить «${confirmRequest.server.name}» в DATA_DIR/language-servers/${confirmRequest.server.id}? Потребуется сеть и npm.`
          }
          confirmLabel={confirmRequest.kind === 'remove-pack' ? 'Удалить пак' : 'Установить'}
          busyLabel={confirmRequest.kind === 'remove-pack' ? 'Удаление…' : 'Установка…'}
          tone={confirmRequest.kind === 'remove-pack' ? 'danger' : 'primary'}
          busy={confirmBusy}
          onCancel={() => setConfirmRequest(null)}
          onConfirm={() => void handleConfirmAction()}
        />
      )}
    </div>
  );
}
