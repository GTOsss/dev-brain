import { monaco } from '../monaco/setup';
import type { WorkspaceEdit, TextDocumentEdit, TextEdit, Position } from 'vscode-languageserver-protocol';
import { api } from '@/shared/api/client';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { editorModelService } from '../monaco/modelService';
import { documentService } from '../documents/documentService';
import { useEditorStore } from '../store';
import { getActiveLspClient, callEditorReveal } from './context';
import type { ProjectFileContent } from '@/shared/types';

export function uriToRelative(projectPath: string, uri: string): string | null {
  try {
    const fsPath = monaco.Uri.parse(uri).fsPath.replace(/\\/g, '/');
    const root = projectPath.replace(/\\/g, '/').replace(/\/$/, '');
    if (fsPath.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
      return fsPath.slice(root.length + 1);
    }
    return null;
  } catch {
    return null;
  }
}

export function uriToFullPath(uri: string): string | null {
  try {
    return monaco.Uri.parse(uri).fsPath;
  } catch {
    return null;
  }
}

export function relativeToUri(projectPath: string, relativePath: string): string {
  const normalizedRoot = projectPath.replace(/\\/g, '/').replace(/\/$/, '');
  return monaco.Uri.file(`${normalizedRoot}/${relativePath}`).toString();
}

function lineStartOffsets(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function offsetAt(text: string, starts: number[], position: Position): number {
  const line = Math.max(0, Math.min(position.line, starts.length - 1));
  const lineStart = starts[line];
  let lineEnd = text.indexOf('\n', lineStart);
  if (lineEnd === -1) lineEnd = text.length;
  if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
  return Math.min(lineStart + Math.max(0, position.character), lineEnd);
}

export function applyTextEditsToString(text: string, edits: TextEdit[]): string {
  if (!edits || edits.length === 0) return text;
  const starts = lineStartOffsets(text);
  const withOffsets = edits.map((edit) => ({
    start: offsetAt(text, starts, edit.range.start),
    end: offsetAt(text, starts, edit.range.end),
    text: edit.newText,
  }));
  withOffsets.sort((a, b) => b.start - a.start || b.end - a.end);
  let result = text;
  for (const edit of withOffsets) {
    result = `${result.slice(0, edit.start)}${edit.text}${result.slice(edit.end)}`;
  }
  return result;
}

function applyEditsToOpenModel(uri: string, edits: TextEdit[]) {
  const model = editorModelService.getModel(uri);
  if (!model || edits.length === 0) return false;
  const monacoEdits = edits.map((edit) => ({
    range: new monaco.Range(
      edit.range.start.line + 1,
      edit.range.start.character + 1,
      edit.range.end.line + 1,
      edit.range.end.character + 1,
    ),
    text: edit.newText,
    forceMoveMarkers: true,
  }));
  // Сортируем по убыванию позиции, чтобы смещения не «съезжали».
  monacoEdits.sort((a, b) => {
    const lineDiff = b.range.startLineNumber - a.range.startLineNumber;
    if (lineDiff !== 0) return lineDiff;
    return b.range.startColumn - a.range.startColumn;
  });
  model.pushEditOperations([], monacoEdits, () => null);
  return true;
}

async function applyEditsToClosedFile(
  projectId: string,
  projectPath: string,
  uri: string,
  edits: TextEdit[],
): Promise<void> {
  const relative = uriToRelative(projectPath, uri);
  if (!relative) throw new Error(`Файл вне проекта: ${uri}`);
  const data = await api<ProjectFileContent>(
    `/projects/${projectId}/file?path=${encodeURIComponent(relative)}`,
  );
  if (data.binary || data.content == null) throw new Error(`Файл бинарный: ${relative}`);
  const nextContent = applyTextEditsToString(data.content, edits);
  try {
    await api(`/projects/${projectId}/file`, {
      method: 'PUT',
      body: JSON.stringify({
        path: relative,
        content: nextContent,
        baseMtimeMs: data.mtimeMs,
      }),
    });
  } catch (error) {
    // При конфликте пробуем force-запись, чтобы правки агента/сервера не терялись,
    // но только если файл не менялся пользователем напрямую в редакторе (он закрыт).
    const anyError = error as any;
    if (anyError?.data?.code === 'FILE_CONFLICT') {
      await api(`/projects/${projectId}/file`, {
        method: 'PUT',
        body: JSON.stringify({ path: relative, content: nextContent, force: true }),
      });
    } else {
      throw error;
    }
  }
}

export async function applyWorkspaceEditClient(
  edit: WorkspaceEdit,
  projectIdOverride?: string,
): Promise<{ applied: boolean; failureReason?: string }> {
  const projectId = projectIdOverride ?? useEditorStoreProjectId();
  const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
  if (!project || !projectId) {
    return { applied: false, failureReason: 'Проект не найден' };
  }
  try {
    const documentChanges = Array.isArray((edit as any).documentChanges)
      ? (edit as any).documentChanges
      : null;
    let changedFiles = false;
    if (documentChanges) {
      for (const change of documentChanges) {
        if (change?.kind === 'create') {
          const relative = uriToRelative(project.path, change.uri);
          if (!relative) throw new Error('Файл вне проекта');
          await api(`/projects/${projectId}/file-operation`, {
            method: 'POST',
            body: JSON.stringify({
              operation: 'create',
              path: relative,
              content: '',
              overwrite: Boolean(change.options?.ignoreIfExists),
            }),
          });
          changedFiles = true;
        } else if (change?.kind === 'rename') {
          const oldRelative = uriToRelative(project.path, change.oldUri);
          const newRelative = uriToRelative(project.path, change.newUri);
          if (!oldRelative || !newRelative) throw new Error('Файл вне проекта');
          await api(`/projects/${projectId}/file-operation`, {
            method: 'POST',
            body: JSON.stringify({
              operation: 'rename',
              path: oldRelative,
              newPath: newRelative,
              overwrite: Boolean(change.options?.overwrite),
            }),
          });
          changedFiles = true;
        } else if (change?.kind === 'delete') {
          const relative = uriToRelative(project.path, change.uri);
          if (!relative) throw new Error('Файл вне проекта');
          await api(`/projects/${projectId}/file-operation`, {
            method: 'POST',
            body: JSON.stringify({ operation: 'delete', path: relative }),
          });
          changedFiles = true;
        } else if (change?.textDocument) {
          const documentEdit = change as TextDocumentEdit;
          const uri = documentEdit.textDocument.uri;
          const edits = (documentEdit.edits ?? []).filter((item): item is TextEdit => 'range' in item && 'newText' in item);
          if (edits.length === 0) continue;
          if (editorModelService.getModel(uri)) {
            applyEditsToOpenModel(uri, edits);
          } else {
            await applyEditsToClosedFile(projectId, project.path, uri, edits);
            changedFiles = true;
          }
        }
      }
    }
    if (edit.changes) {
      for (const [uri, edits] of Object.entries(edit.changes)) {
        if (!edits || edits.length === 0) continue;
        if (editorModelService.getModel(uri)) {
          applyEditsToOpenModel(uri, edits);
        } else {
          await applyEditsToClosedFile(projectId, project.path, uri, edits);
          changedFiles = true;
        }
      }
    }
    if (changedFiles) {
      void useFileTreeStore.getState().refresh({ silent: true });
    }
    return { applied: true };
  } catch (error) {
    return {
      applied: false,
      failureReason: error instanceof Error ? error.message : String(error),
    };
  }
}

function useEditorStoreProjectId(): string | null {
  return useEditorStore.getState().currentProjectId ?? useProjectsStore.getState().activeProjectId;
}

export async function executeLspCodeAction(action: any): Promise<void> {
  if (!action) return;
  const client = getActiveLspClient();
  if (!client) return;
  let resolved = action;
  if (resolved.data !== undefined && !resolved.command) {
    const next = await client.request('codeAction/resolve', resolved);
    if (next) resolved = { ...resolved, ...next };
  }
  if (resolved.edit) {
    const result = await applyWorkspaceEditClient(resolved.edit);
    if (!result.applied) {
      console.warn('[lsp] Не удалось применить правку code action:', result.failureReason);
      return;
    }
  }
  if (resolved.command) {
    await executeLspCommand(resolved.command.command, resolved.command.arguments ?? []);
  }
}

export async function executeLspCommand(command: string, args?: any[]) {
  const client = getActiveLspClient();
  if (!client) return null;
  const result = await client.request('workspace/executeCommand', {
    command,
    arguments: args ?? [],
  });
  if (result && typeof result === 'object' && ('changes' in result || 'documentChanges' in result)) {
    return applyWorkspaceEditClient(result as WorkspaceEdit);
  }
  return result;
}

export async function revealLspLocation(
  location: { uri?: string; targetUri?: string; range?: any; targetRange?: any; targetSelectionRange?: any } | null | undefined,
) {
  if (!location) return;
  const uri = location.uri ?? location.targetUri;
  if (!uri) return;
  const range =
    location.targetSelectionRange ??
    location.range ??
    location.targetRange ??
    undefined;
  callEditorReveal(uri, range);
}

export async function openLspUri(uri: string, range?: any) {
  const projectId = useProjectsStore.getState().activeProjectId;
  const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
  if (!project || !projectId) return;
  const relative = uriToRelative(project.path, uri);
  if (!relative) return;
  const openedUri = await documentService.openFile(projectId, project.path, relative, { activate: true });
  if (openedUri) callEditorReveal(openedUri, range);
}
