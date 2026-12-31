import type { RuntimeRelease } from './types';

export function shortCommit(commit: string | null | undefined): string {
  const value = (commit ?? '').trim();
  if (!value) return '—';
  return value.slice(0, 7);
}

export function shortCommitOfRelease(release: RuntimeRelease | null | undefined): string {
  return shortCommit(release?.commit);
}

export function formatBuiltAt(value: string | null | undefined): string {
  const raw = (value ?? '').trim();
  if (!raw) return '—';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  try {
    return date.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return raw;
  }
}

export function describeRelease(release: RuntimeRelease | null | undefined): string {
  if (!release) return '—';
  const parts = [release.id, shortCommit(release.commit)];
  const builtAt = formatBuiltAt(release.builtAt);
  if (builtAt !== '—') parts.push(builtAt);
  return parts.join(' · ');
}
