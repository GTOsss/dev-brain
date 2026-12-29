import type {
  GitFileStatus,
  ProjectGitChangeEntry,
  ProjectGitCommitStatus,
} from '@/shared/types';

export const GIT_STATUS_LABELS: Record<GitFileStatus, string> = {
  modified: 'Изменён',
  added: 'Добавлен',
  untracked: 'Не отслеживается Git',
  deleted: 'Удалён',
  ignored: 'Игнорируется Git',
  conflict: 'Конфликт',
  renamed: 'Переименован',
};

export const GIT_STATUS_LETTERS: Record<GitFileStatus, string> = {
  modified: 'M',
  added: 'A',
  untracked: 'U',
  deleted: 'D',
  ignored: 'I',
  conflict: '!',
  renamed: 'R',
};

export const GIT_STATUS_TEXT_CLASS: Record<GitFileStatus, string> = {
  modified: 'text-[#6ca4e8]',
  added: 'text-[#62b55f]',
  untracked: 'text-[#e06c75]',
  deleted: 'text-[#9aa0aa]',
  ignored: 'text-[#8b7d5c]',
  conflict: 'text-[#e06c75]',
  renamed: 'text-[#c084fc]',
};

export function formatGitBranchLabel(status: ProjectGitCommitStatus): string {
  if (status.detached) {
    return status.branch ? `detached @ ${status.branch}` : 'detached HEAD';
  }
  return status.branch ?? 'HEAD';
}

export function describeGitEntry(entry: ProjectGitChangeEntry): string {
  const parts: string[] = [GIT_STATUS_LABELS[entry.status]];
  if (entry.untracked) {
    if (entry.status !== 'untracked') parts.push('не отслеживается Git');
  } else if (entry.conflicted) {
    parts.push('неразрешённый конфликт');
  } else if (entry.staged && entry.unstaged) {
    parts.push('проиндексирован и изменён');
  } else if (entry.staged) {
    parts.push('проиндексирован');
  } else if (entry.unstaged) {
    parts.push('не проиндексирован');
  }
  return parts.join(', ');
}
