import { useCallback } from 'react';
import { useGitCommitStore } from '@/modules/git/store';
import { useProjectsStore } from '@/modules/projects/store';
import { api } from '@/shared/api/client';
import { GitDiffViewer, type GitDiffViewerContents } from '@/modules/git/components/GitDiffViewer';

export function CommitDiffViewer() {
  const status = useGitCommitStore((s) => s.status);
  const activePath = useGitCommitStore((s) => s.activePath);
  const diff = useGitCommitStore((s) => s.diff);
  const diffLoading = useGitCommitStore((s) => s.diffLoading);
  const diffError = useGitCommitStore((s) => s.diffError);
  const loadDiff = useGitCommitStore((s) => s.loadDiff);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);

  const loadContents = useCallback(
    (path: string) =>
      api<GitDiffViewerContents>(
        `/projects/${activeProjectId}/git-diff-contents?path=${encodeURIComponent(path)}`,
      ),
    [activeProjectId],
  );

  const entry = activePath
    ? status?.entries.find((item) => item.path === activePath) ?? null
    : null;

  return (
    <GitDiffViewer
      activePath={activePath}
      entryStatus={entry?.status ?? null}
      diff={diff}
      diffLoading={diffLoading}
      diffError={diffError}
      onRetry={() => void loadDiff()}
      loadContents={loadContents}
      resetKey={activePath ?? ''}
    />
  );
}
