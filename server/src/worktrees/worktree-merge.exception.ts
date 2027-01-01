import { HttpException } from '@nestjs/common';
import type {
  WorktreeMergeErrorBody,
  WorktreeMergeErrorCode,
} from './worktree.types';

export function statusForMergeErrorCode(code: WorktreeMergeErrorCode): number {
  if (code === 'MERGE_IN_PROGRESS' || code === 'CONFLICT_STALE') return 409;
  if (code === 'NOT_FOUND') return 404;
  return 400;
}

/** Убирает undefined-поля, чтобы тело ошибки API было чистым JSON. */
export function buildMergeErrorBody(
  input: Omit<WorktreeMergeErrorBody, 'recoverable'> & { recoverable?: boolean },
  jobId?: string | null,
): WorktreeMergeErrorBody {
  const body: WorktreeMergeErrorBody = {
    code: input.code,
    message: input.message,
    recoverable: input.recoverable !== false,
  };
  if (input.details !== undefined) body.details = input.details;
  if (input.stage !== undefined) body.stage = input.stage;
  const resolvedJobId = input.jobId ?? jobId;
  if (resolvedJobId) body.jobId = resolvedJobId;
  return body;
}

/**
 * Структурированная ошибка мержа worktree. Тело ответа:
 * `{ code, message, details?, stage?, recoverable, jobId? }`.
 */
export class WorktreeMergeException extends HttpException {
  readonly body: WorktreeMergeErrorBody;

  constructor(body: WorktreeMergeErrorBody, status?: number) {
    const normalized = buildMergeErrorBody(body);
    super(normalized, status ?? statusForMergeErrorCode(normalized.code));
    this.body = normalized;
    this.message = normalized.message;
  }
}

export function mergeErrorException(
  input: Omit<WorktreeMergeErrorBody, 'recoverable'> & { recoverable?: boolean },
  jobId?: string | null,
): WorktreeMergeException {
  const body = buildMergeErrorBody(input, jobId);
  return new WorktreeMergeException(body, statusForMergeErrorCode(body.code));
}
