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

export interface GitStatusVisual {
  textClass: string;
  strike: boolean;
}

/** Цвет/зачёркивание имени файла в деревьях (Project View, спецификация и задачи). */
export function getGitStatusVisual(status: GitFileStatus | null): GitStatusVisual {
  switch (status) {
    case 'ignored':
      return { textClass: 'text-[#8b7d5c] hover:text-[#b3a178]', strike: false };
    case 'modified':
    case 'renamed':
      return { textClass: 'text-[#6ca4e8] hover:text-[#95c1f5]', strike: false };
    case 'added':
      return { textClass: 'text-[#62b55f] hover:text-[#8ad187]', strike: false };
    case 'untracked':
      return { textClass: 'text-[#e06c75] hover:text-[#f08a92]', strike: false };
    case 'deleted':
      return { textClass: 'text-[#8b9099] hover:text-[#a8adb6]', strike: true };
    case 'conflict':
      return { textClass: 'text-[#e06c75] hover:text-[#f08a92]', strike: false };
    default:
      return { textClass: 'text-slate-300 hover:text-white', strike: false };
  }
}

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
