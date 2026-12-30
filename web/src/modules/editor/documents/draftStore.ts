export interface FileDraft {
  content: string;
  baseMtimeMs: number;
  updatedAt: number;
}

function draftKey(projectId: string, relativePath: string): string {
  return `dev-brain:file-draft:${projectId}:${relativePath}`;
}

export function readFileDraft(projectId: string, relativePath: string): FileDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(projectId, relativePath));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FileDraft>;
    if (typeof parsed.content !== 'string') return null;
    return {
      content: parsed.content,
      baseMtimeMs: typeof parsed.baseMtimeMs === 'number' ? parsed.baseMtimeMs : 0,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

export function writeFileDraft(
  projectId: string,
  relativePath: string,
  content: string,
  baseMtimeMs: number,
): void {
  try {
    const payload: FileDraft = { content, baseMtimeMs, updatedAt: Date.now() };
    localStorage.setItem(draftKey(projectId, relativePath), JSON.stringify(payload));
  } catch {
    // localStorage может быть переполнен или недоступен — черновик не критичен для работы.
  }
}

export function removeFileDraft(projectId: string, relativePath: string): void {
  try {
    localStorage.removeItem(draftKey(projectId, relativePath));
  } catch {
    // localStorage может быть недоступен
  }
}
