import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ExternalLink,
  Loader2,
  MessageCircleQuestion,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type {
  OpencodeForm,
  OpencodeFormAnswer,
  OpencodeFormField,
  OpencodeFormValue,
  OpencodeFormWhen,
} from '@/shared/types';
import { useWorkspaceStore } from '@/modules/workspace/store';

interface SessionFormPanelProps {
  form: OpencodeForm;
  formsCount: number;
  formError: { formId: string | null; message: string } | null;
  onSubmit: (formId: string, answer: OpencodeFormAnswer) => Promise<void>;
  onCancel: (formId: string, message?: string) => Promise<void>;
}

type DraftValue = string | boolean | string[];

function initialDraftValue(field: OpencodeFormField): DraftValue {
  if (field.type === 'boolean') {
    return typeof field.default === 'boolean' ? field.default : false;
  }
  if (field.type === 'multiselect') {
    return Array.isArray(field.default) ? [...field.default] : [];
  }
  if (field.type === 'external') {
    return false;
  }
  if (typeof field.default === 'string' || typeof field.default === 'number') {
    return String(field.default);
  }
  return '';
}

function buildInitialDraft(form: OpencodeForm): Record<string, DraftValue> {
  const draft: Record<string, DraftValue> = {};
  for (const field of form.fields) {
    draft[field.key] = initialDraftValue(field);
  }
  return draft;
}

function isConditionMet(
  condition: OpencodeFormWhen,
  answer: Record<string, OpencodeFormValue>,
): boolean {
  const raw = answer[condition.key];
  if (raw === undefined) return false;
  const matched = Array.isArray(raw)
    ? raw.some((item) => item === condition.value)
    : raw === condition.value;
  return condition.op === 'eq' ? matched : !matched;
}

function isFieldActive(
  field: OpencodeFormField,
  answer: Record<string, OpencodeFormValue>,
): boolean {
  if (!field.when || field.when.length === 0) return true;
  return field.when.every((condition) => isConditionMet(condition, answer));
}

/** Какие поля показывать с учётом текущих значений (условия `when`). */
function computeVisibleMap(
  form: OpencodeForm,
  draft: Record<string, DraftValue>,
): Record<string, boolean> {
  const visible: Record<string, boolean> = {};
  const present: Record<string, OpencodeFormValue> = {};
  for (const field of form.fields) {
    const active = isFieldActive(field, present);
    visible[field.key] = active && !field.hidden;
    if (!active) continue;
    if (field.hidden) {
      if (field.default !== undefined) present[field.key] = field.default;
      continue;
    }
    const value = draft[field.key];
    if (field.type === 'external') {
      if (value === true) present[field.key] = true;
    } else if (field.type === 'boolean') {
      present[field.key] = value === true;
    } else if (field.type === 'multiselect') {
      present[field.key] = Array.isArray(value) ? value : [];
    } else {
      present[field.key] = typeof value === 'string' ? value : '';
    }
  }
  return visible;
}

function buildAnswer(
  form: OpencodeForm,
  draft: Record<string, DraftValue>,
): { answer: OpencodeFormAnswer; errors: string[] } {
  const answer: OpencodeFormAnswer = {};
  const errors: string[] = [];

  for (const field of form.fields) {
    if (!isFieldActive(field, answer)) continue;
    if (field.hidden) {
      if (field.default !== undefined) answer[field.key] = field.default;
      continue;
    }
    const label = field.title || field.key;
    const value = draft[field.key];

    if (field.type === 'external') {
      if (value === true) answer[field.key] = true;
      else if (field.required) errors.push(`Подтвердите действие: ${label}`);
      continue;
    }

    if (field.type === 'boolean') {
      answer[field.key] = value === true;
      continue;
    }

    if (field.type === 'multiselect') {
      const selected = Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string')
        : [];
      const options = field.options ?? [];
      if (field.required && selected.length === 0) {
        errors.push(`Выберите хотя бы один вариант: ${label}`);
      }
      if (field.minItems !== undefined && selected.length < field.minItems) {
        errors.push(`Выберите минимум ${field.minItems}: ${label}`);
      }
      if (field.maxItems !== undefined && selected.length > field.maxItems) {
        errors.push(`Выберите максимум ${field.maxItems}: ${label}`);
      }
      if (!field.custom) {
        if (selected.some((item) => !options.some((option) => option.value === item))) {
          errors.push(`Недопустимый вариант: ${label}`);
        }
      }
      answer[field.key] = selected;
      continue;
    }

    const raw = typeof value === 'string' ? value : '';

    if (field.type === 'number' || field.type === 'integer') {
      if (raw.trim() === '') {
        if (field.required) errors.push(`Заполните поле: ${label}`);
        continue;
      }
      const num = Number(raw.replace(',', '.'));
      if (!Number.isFinite(num)) {
        errors.push(`Введите число: ${label}`);
        continue;
      }
      if (field.type === 'integer' && !Number.isInteger(num)) {
        errors.push(`Введите целое число: ${label}`);
      }
      if (field.minimum !== undefined && num < field.minimum) {
        errors.push(`Минимум ${field.minimum}: ${label}`);
      }
      if (field.maximum !== undefined && num > field.maximum) {
        errors.push(`Максимум ${field.maximum}: ${label}`);
      }
      answer[field.key] = num;
      continue;
    }

    if (raw === '' && field.options && !field.custom) {
      if (field.required) errors.push(`Выберите вариант: ${label}`);
      continue;
    }
    if (raw === '' && field.required) {
      errors.push(`Заполните поле: ${label}`);
      continue;
    }
    if (field.minLength !== undefined && raw.length < field.minLength) {
      errors.push(`Слишком короткий ответ (минимум ${field.minLength}): ${label}`);
    }
    if (field.maxLength !== undefined && raw.length > field.maxLength) {
      errors.push(`Слишком длинный ответ (максимум ${field.maxLength}): ${label}`);
    }
    if (field.pattern) {
      try {
        if (!new RegExp(field.pattern).test(raw)) {
          errors.push(`Ответ не соответствует формату: ${label}`);
        }
      } catch {
        // некорректный pattern от harness игнорируем
      }
    }
    if (field.format === 'email' && raw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
      errors.push(`Введите корректный email: ${label}`);
    }
    if (field.format === 'uri' && raw) {
      try {
        new URL(raw);
      } catch {
        errors.push(`Введите корректную ссылку: ${label}`);
      }
    }
    if (field.options && !field.custom && raw && !field.options.some((o) => o.value === raw)) {
      errors.push(`Недопустимый вариант: ${label}`);
    }
    answer[field.key] = raw;
  }

  return { answer, errors };
}

function fieldInputClass(extra = '') {
  return `w-full rounded-lg border border-slate-700 bg-[#1e1f22] px-3 py-2 text-sm text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:cursor-default disabled:opacity-60 ${extra}`;
}

export function SessionFormPanel({
  form,
  formsCount,
  formError,
  onSubmit,
  onCancel,
}: SessionFormPanelProps) {
  const [draft, setDraft] = useState<Record<string, DraftValue>>(() =>
    buildInitialDraft(form),
  );
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const visibleMap = computeVisibleMap(form, draft);
  const busy = submitting || cancelling;

  const serverError =
    formError && (formError.formId === null || formError.formId === form.id)
      ? formError.message
      : null;

  useEffect(() => {
    if (!serverError) return;
    setSubmitting(false);
    setCancelling(false);
  }, [serverError]);

  useEffect(() => {
    const node = panelRef.current?.querySelector<HTMLElement>(
      'input, textarea, button[data-form-autofocus="true"]',
    );
    node?.focus({ preventScroll: true });
  }, [form.id]);

  const updateValue = (key: string, value: DraftValue) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setLocalError(null);
  };

  const toggleMultiselectOption = (field: OpencodeFormField, optionValue: string) => {
    const current = draft[field.key];
    const selected = Array.isArray(current) ? current : [];
    const next = selected.includes(optionValue)
      ? selected.filter((item) => item !== optionValue)
      : [...selected, optionValue];
    updateValue(field.key, next);
  };

  const addCustomMultiselectValue = (field: OpencodeFormField) => {
    const raw = (customInputs[field.key] ?? '').trim();
    if (!raw) return;
    const current = draft[field.key];
    const selected = Array.isArray(current) ? current : [];
    if (!selected.includes(raw)) updateValue(field.key, [...selected, raw]);
    setCustomInputs((previous) => ({ ...previous, [field.key]: '' }));
  };

  const removeMultiselectValue = (field: OpencodeFormField, value: string) => {
    const current = draft[field.key];
    const selected = Array.isArray(current) ? current : [];
    updateValue(
      field.key,
      selected.filter((item) => item !== value),
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const { answer, errors } = buildAnswer(form, draft);
    if (errors.length > 0) {
      setLocalError(errors.join('\n'));
      return;
    }
    setLocalError(null);
    setSubmitting(true);
    try {
      await onSubmit(form.id, answer);
    } catch (error) {
      setSubmitting(false);
      setLocalError(
        error instanceof Error ? error.message : 'Не удалось отправить ответ',
      );
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setLocalError(null);
    setCancelling(true);
    try {
      await onCancel(form.id);
    } catch (error) {
      setCancelling(false);
      setLocalError(
        error instanceof Error ? error.message : 'Не удалось отменить вопрос',
      );
    }
  };

  const errorText = localError || serverError;
  const visibleFields = form.fields.filter((field) => visibleMap[field.key]);
  const fullWidth = useWorkspaceStore((s) => s.fullWidth);

  return (
    <div className="shrink-0 border-t border-black/40 bg-[#2b2d30] px-4 py-3">
      <div className={`mx-auto w-full ${fullWidth ? 'max-w-none' : 'max-w-3xl'}`}>
        <div
          ref={panelRef}
          role="region"
          aria-label="Вопрос OpenCode harness"
          className="overflow-hidden rounded-xl border border-slate-700/80 bg-[#25272b] shadow-lg shadow-black/20"
        >
          <form onSubmit={handleSubmit}>
            <div className="flex items-start gap-3 border-b border-slate-700/70 px-3.5 py-3">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600/20 text-blue-400">
                <MessageCircleQuestion size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <span>OpenCode задаёт вопрос</span>
                  {formsCount > 1 && (
                    <span className="rounded bg-white/10 px-1.5 py-0.5 normal-case tracking-normal text-slate-300">
                      ещё вопросов: {formsCount - 1}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 break-words text-sm font-semibold text-slate-100">
                  {form.title || 'Нужно уточнение'}
                </div>
              </div>
            </div>

            <div className="max-h-[42vh] space-y-4 overflow-y-auto px-3.5 py-3">
              {visibleFields.length === 0 && (
                <div className="text-sm text-slate-400">
                  У вопроса нет полей для ответа. Можно продолжить выполнение.
                </div>
              )}

              {visibleFields.map((field) => {
                const label = field.title || field.key;
                const value = draft[field.key];
                const options = field.options ?? [];
                const stringValue = typeof value === 'string' ? value : '';
                const selectedValues = Array.isArray(value) ? value : [];
                const customValues = selectedValues.filter(
                  (item) => !options.some((option) => option.value === item),
                );
                const customInput = customInputs[field.key] ?? '';

                return (
                  <div key={field.key} className="space-y-1.5">
                    <div>
                      <div className="text-sm font-medium text-slate-100">
                        {label}
                        {field.required && <span className="ml-1 text-red-400">*</span>}
                      </div>
                      {field.description && (
                        <div className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-400">
                          {field.description}
                        </div>
                      )}
                    </div>

                    {field.type === 'boolean' && (
                      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-700 bg-[#1e1f22] px-3 py-2 text-sm text-slate-200 transition hover:border-slate-600">
                        <input
                          type="checkbox"
                          checked={value === true}
                          onChange={(event) => updateValue(field.key, event.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-blue-500"
                        />
                        <span>{field.placeholder || 'Да'}</span>
                      </label>
                    )}

                    {field.type === 'external' && (
                      <div className="space-y-2 rounded-lg border border-slate-700 bg-[#1e1f22] p-3">
                        {field.url && (
                          <a
                            href={field.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 underline decoration-blue-400/40 underline-offset-2 transition hover:text-blue-300"
                          >
                            Открыть ссылку
                            <ExternalLink size={13} />
                          </a>
                        )}
                        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-200">
                          <input
                            type="checkbox"
                            checked={value === true}
                            onChange={(event) => updateValue(field.key, event.target.checked)}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-blue-500"
                          />
                          <span>Подтверждаю</span>
                        </label>
                      </div>
                    )}

                    {field.type === 'number' || field.type === 'integer' ? (
                      <input
                        type="number"
                        value={stringValue}
                        min={field.minimum}
                        max={field.maximum}
                        step={field.type === 'integer' ? 1 : 'any'}
                        placeholder={field.placeholder}
                        disabled={busy}
                        onChange={(event) => updateValue(field.key, event.target.value)}
                        className={fieldInputClass()}
                      />
                    ) : field.type === 'string' ? (
                      <div className="space-y-2">
                        {options.length > 0 && (
                          <div className="flex flex-col gap-1.5">
                            {options.map((option) => {
                              const selected = stringValue === option.value;
                              return (
                                <button
                                  key={option.value}
                                  type="button"
                                  disabled={busy}
                                  onClick={() => updateValue(field.key, option.value)}
                                  className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-sm transition disabled:cursor-default disabled:opacity-60 ${
                                    selected
                                      ? 'border-blue-500/70 bg-blue-600/20 text-slate-100'
                                      : 'border-slate-700 bg-[#1e1f22] text-slate-300 hover:border-slate-600 hover:bg-[#25272b]'
                                  }`}
                                >
                                  <span
                                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                      selected
                                        ? 'border-blue-400 bg-blue-500'
                                        : 'border-slate-600'
                                    }`}
                                  >
                                    {selected && (
                                      <span className="h-1.5 w-1.5 rounded-full bg-white" />
                                    )}
                                  </span>
                                  <span className="min-w-0 flex-1">
                                    <span className="block font-medium">{option.label}</span>
                                    {option.description && (
                                      <span className="mt-0.5 block text-xs leading-relaxed text-slate-400">
                                        {option.description}
                                      </span>
                                    )}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {(options.length === 0 || field.custom) && (
                          <input
                            type="text"
                            value={stringValue}
                            placeholder={
                              options.length > 0
                                ? 'Свой вариант ответа…'
                                : field.placeholder || 'Введите ответ…'
                            }
                            disabled={busy}
                            onChange={(event) => updateValue(field.key, event.target.value)}
                            className={fieldInputClass()}
                          />
                        )}
                      </div>
                    ) : field.type === 'multiselect' ? (
                      <div className="space-y-2">
                        {options.length > 0 && (
                          <div className="flex flex-col gap-1.5">
                            {options.map((option) => {
                              const selected = selectedValues.includes(option.value);
                              return (
                                <button
                                  key={option.value}
                                  type="button"
                                  disabled={busy}
                                  onClick={() => toggleMultiselectOption(field, option.value)}
                                  className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-sm transition disabled:cursor-default disabled:opacity-60 ${
                                    selected
                                      ? 'border-blue-500/70 bg-blue-600/20 text-slate-100'
                                      : 'border-slate-700 bg-[#1e1f22] text-slate-300 hover:border-slate-600 hover:bg-[#25272b]'
                                  }`}
                                >
                                  <span
                                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                      selected
                                        ? 'border-blue-400 bg-blue-500'
                                        : 'border-slate-600'
                                    }`}
                                  >
                                    {selected && (
                                      <svg
                                        viewBox="0 0 16 16"
                                        className="h-3 w-3 text-white"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2.5"
                                      >
                                        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                                      </svg>
                                    )}
                                  </span>
                                  <span className="min-w-0 flex-1">
                                    <span className="block font-medium">{option.label}</span>
                                    {option.description && (
                                      <span className="mt-0.5 block text-xs leading-relaxed text-slate-400">
                                        {option.description}
                                      </span>
                                    )}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {field.custom && (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={customInput}
                              placeholder="Свой вариант ответа…"
                              disabled={busy}
                              onChange={(event) =>
                                setCustomInputs((previous) => ({
                                  ...previous,
                                  [field.key]: event.target.value,
                                }))
                              }
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  addCustomMultiselectValue(field);
                                }
                              }}
                              className={fieldInputClass()}
                            />
                            <button
                              type="button"
                              disabled={busy || !customInput.trim()}
                              title="Добавить свой вариант"
                              onClick={() => addCustomMultiselectValue(field)}
                              className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-[#1e1f22] px-2.5 text-xs text-slate-300 transition hover:border-slate-600 hover:text-white disabled:cursor-default disabled:opacity-40"
                            >
                              <Plus size={14} />
                              Добавить
                            </button>
                          </div>
                        )}

                        {customValues.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {customValues.map((item) => (
                              <span
                                key={item}
                                className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-600/20 px-2 py-1 text-xs text-blue-100"
                              >
                                <span className="truncate">{item}</span>
                                <button
                                  type="button"
                                  disabled={busy}
                                  title="Убрать вариант"
                                  onClick={() => removeMultiselectValue(field, item)}
                                  className="shrink-0 rounded p-0.5 text-blue-300 transition hover:bg-white/10 hover:text-white"
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {errorText && (
                <div className="whitespace-pre-wrap rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs leading-relaxed text-red-300">
                  {errorText}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-700/70 bg-[#2b2d30] px-3.5 py-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCancel()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-50"
              >
                {cancelling ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                Отменить вопрос
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-md shadow-blue-900/30 transition hover:bg-blue-500 disabled:cursor-default disabled:bg-slate-600 disabled:shadow-none"
              >
                {submitting ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Send size={15} />
                )}
                {submitting ? 'Отправка…' : 'Ответить'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
