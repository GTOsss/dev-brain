import { Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomUUID } from 'crypto';
import { Server, Socket } from 'socket.io';
import { SessionsService } from './sessions.service';
import { SessionAttachmentsService } from './session-attachments.service';
import { buildSessionOrigin } from './session-origin';
import type { SessionOrigin } from './session-origin';
import {
  buildFallbackSessionTitle,
  cleanSessionTitle,
  isPlaceholderSessionTitle,
  MANUAL_WORKTREE_TITLE_FALLBACK,
  resolveManualWorktreeTaskTitle,
} from './session-title';
import type { ProjectTask } from '../tasks/task.types';
import { HarnessRunnerService } from '../opencode/harness-runner.service';
import { OpencodeService } from '../opencode/opencode.service';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { ActionCommentsService, resolveCliAction } from '../action-comments/action-comments.service';
import { TasksService } from '../tasks/tasks.service';
import { WorktreesService } from '../worktrees/worktrees.service';
import type { SessionWorktree } from '../worktrees/worktree.types';
import { shouldAutoCreateWorktreeOnSend } from './task-worktree';
import { existsSync } from 'fs';
import { MessageRole } from '../entities/message.entity';
import { UserRole } from '../entities/user.entity';
import { SessionRun, SessionRunStatus } from '../entities/session-run.entity';
import { JwtUser } from '../auth/jwt-user';
import type { HarnessJob } from '../opencode/harness-runner.types';
import type {
  MessageFormAnswerItem,
  MessageFormAnswerValue,
  MessageFormAnswers,
  MessageMeta,
  OpencodeAction,
  OpencodeActionComment,
  OpencodeContextUsage,
  OpencodeEvent,
  OpencodeForm,
  OpencodeFormAnswer,
  OpencodePendingPermission,
  OpencodePermissionRequest,
  OpencodeRecoveredAnswer,
  OpencodeTimelineSegment,
  SessionRunTiming,
} from '../opencode/opencode.types';

interface AuthenticatedSocket extends Socket {
  data: { user?: JwtUser };
}

interface PendingFormAnswer {
  form: OpencodeForm;
  answer: OpencodeFormAnswer;
}

interface LiveSessionState {
  text: string;
  reasoning: string;
  status: string | null;
  actions: OpencodeAction[];
  timeline: OpencodeTimelineSegment[];
  forms: OpencodeForm[];
  /** Запросы действий, ожидающие подтверждения пользователя в безопасном режиме. */
  permissions: OpencodePendingPermission[];
  /** Последний снимок заполненности контекстного окна OpenCode-сессии. */
  contextUsage: OpencodeContextUsage | null;
  /** Метки времени активного прогона: отправка пользователем и фактический старт harness. */
  runTiming: SessionRunTiming | null;
  /** Ответ на вопрос, который нужно зафиксировать в истории перед продолжением ответа. */
  pendingFormAnswer: PendingFormAnswer | null;
  /** Последнее сохранённое промежуточное сообщение (на случай пустого продолжения). */
  lastCommittedMessageId: string | null;
}

interface RunRef {
  runId: string;
  sessionId: string;
  assistantMessageId: string;
  /** true, если строка session_runs уже создана в БД */
  persisted: boolean;
  /** Момент отправки сообщения пользователем (unix ms). */
  sentAt?: number | null;
  /** Фактический старт выполнения harness (unix ms). */
  startedAt?: number | null;
}

type RunFinishOutcome = 'completed' | 'failed' | 'interrupted';

const LOST_RUN_ERROR =
  'Ответ от harness утерян: данные прогона потеряны до сохранения результата, восстановить его из сессии OpenCode не удалось. Попробуйте отправить сообщение ещё раз.';
const WORKER_LOST_ERROR =
  'Ответ от harness утерян: процесс OpenCode завершился, не сохранив результат, восстановить его из сессии OpenCode не удалось. Попробуйте отправить сообщение ещё раз.';
const LOST_ANSWER_ERROR =
  'Ответ от harness утерян: прогон завершился без результата, восстановить его не удалось. Сохранённые фрагменты и действия (если есть) остались в чате. Попробуйте повторить запрос.';
const SAFE_MODE_REJECT_MESSAGE =
  'Пользователь отклонил это действие в безопасном режиме. Не повторяй его без указаний пользователя. Спроси пользователя через форму вопроса (инструмент question), почему он отклонил действие и как следует действовать дальше, и учти его ответ.';

function createLiveState(): LiveSessionState {
  return {
    text: '',
    reasoning: '',
    status: null,
    actions: [],
    timeline: [],
    forms: [],
    permissions: [],
    contextUsage: null,
    runTiming: null,
    pendingFormAnswer: null,
    lastCommittedMessageId: null,
  };
}

function toTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Собирает метки времени прогона для `MessageMeta.runTiming`: без известного
 * якоря (отправки или старта) возвращает null, а недоступные метки — null,
 * чтобы клиент не показывал ложные значения.
 */
function buildRunTiming(input: {
  sentAt?: number | null;
  startedAt?: number | null;
  finishedAt?: number | null;
}): SessionRunTiming | null {
  const sentAt = toTimestamp(input.sentAt);
  const startedAt = toTimestamp(input.startedAt);
  const finishedAt = toTimestamp(input.finishedAt);
  if (sentAt === null && startedAt === null) return null;
  return { sentAt, startedAt, finishedAt };
}

function appendLiveSegment(
  timeline: OpencodeTimelineSegment[],
  type: 'text' | 'reasoning',
  chunk: string,
) {
  const last = timeline[timeline.length - 1];
  if (last?.type === type) {
    last.content += chunk;
  } else {
    timeline.push({ type, content: chunk });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function deterministicUuid(seed: string): string {
  const hash = createHash('sha256').update(seed).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function buildFormAnswers(form: OpencodeForm, answer: OpencodeFormAnswer): MessageFormAnswers {
  const items: MessageFormAnswerItem[] = [];
  for (const field of form.fields) {
    if (!Object.prototype.hasOwnProperty.call(answer, field.key)) continue;
    const value = answer[field.key];
    const options = field.options ?? [];
    const toValue = (raw: string | number | boolean): MessageFormAnswerValue => {
      const rawText = String(raw);
      const option = options.find((item) => item.value === rawText);
      return {
        value: raw,
        label: option?.label ?? rawText,
        ...(option?.description ? { description: option.description } : {}),
      };
    };

    let values: MessageFormAnswerValue[] = [];
    if (field.type === 'external') {
      if (value === true) values = [{ value: true, label: 'Подтверждено' }];
    } else if (field.type === 'boolean') {
      values = [{ value: value === true, label: value === true ? 'Да' : 'Нет' }];
    } else if (field.type === 'multiselect' || Array.isArray(value)) {
      const list = Array.isArray(value) ? value : [String(value)];
      values = list.map((item) => toValue(item));
    } else if (value !== '' && value !== null && value !== undefined) {
      values = [toValue(value as string | number | boolean)];
    }

    items.push({
      key: field.key,
      ...(field.title ? { title: field.title } : {}),
      ...(field.description ? { description: field.description } : {}),
      values,
    });
  }
  return {
    formId: form.id,
    title: form.title || 'Вопросы',
    items,
  };
}

const TASK_STATUS_LABELS: Record<ProjectTask['status'], string> = {
  draft: 'Черновик',
  ready: 'Готово к работе',
  'in-progress': 'В работе',
  done: 'Выполнено',
};

/** Отдельная ветка (worktree) включается только для задачи с флагом в статусе «Готово к работе». */
function isTaskReadyForWorktree(task: ProjectTask): boolean {
  return Boolean(task.worktree && task.status === 'ready');
}

/** Ответ harness без запуска: задача уже выполняется другой AI-сессией (статус «В работе»). */
function buildTaskInProgressMessage(task: ProjectTask): string {
  const executor = task.executingSession;
  const who = executor
    ? `AI-сессия «${executor.title || executor.id}» (${executor.id})`
    : 'другая AI-сессия';
  return (
    `Задача «${task.title || task.id}» (${task.id}) уже находится в работе: её выполняет ${who}. ` +
    `Дождитесь завершения выполнения (или остановите генерацию в этой сессии) и отправьте сообщение ещё раз.`
  );
}

/** Короткое предупреждение: первая строка сообщения в чате и фраза для промпта. */
const TASK_PREPARATION_WARNING =
  'Задача не готова к выполнению, будет осуществляться подготовительная работа.';

interface PreparationLocationContext {
  /** Пользователь явно отключил отдельную ветку тумблером до отправки. */
  worktreeDisabled: boolean;
  /** Сессия работает (или будет работать) в отдельной ветке/worktree. */
  worktreeActive: boolean;
}

/** Где идёт подготовительная работа по задаче: в отдельной ветке/worktree или в основной папке. */
function describePreparationLocation(
  task: ProjectTask,
  context: PreparationLocationContext,
): string {
  if (task.worktree) {
    if (context.worktreeDisabled && !context.worktreeActive) {
      return 'в основной папке проекта (отдельная ветка отключена пользователем)';
    }
    return 'в отдельной ветке/worktree (у задачи флаг `worktree: true`)';
  }
  return context.worktreeActive
    ? 'в отдельной ветке/worktree сессии (создана по другой задаче)'
    : 'в основной папке проекта';
}

/**
 * Развёрнутое предупреждение в чат о подготовительной работе: первая строка —
 * общая фраза TASK_PREPARATION_WARNING, ниже — подробности по каждой
 * не-готовой задаче (статус, причина, что делает агент, где идёт работа).
 */
function buildTaskPreparationMessage(
  tasks: ProjectTask[],
  location: PreparationLocationContext,
): string {
  const lines: string[] = [TASK_PREPARATION_WARNING, ''];
  const hasDraft = tasks.some((task) => task.status !== 'done');
  const hasDone = tasks.some((task) => task.status === 'done');

  for (const task of tasks) {
    const label = TASK_STATUS_LABELS[task.status];
    lines.push(`**«${task.title || task.id}»** (${task.id})`);
    lines.push(`- Файл: \`${task.path}\``);
    if (task.status === 'done') {
      lines.push(`- Статус: «${label}» (\`${task.status}\`) — задача уже выполнена.`);
      lines.push(
        '- Почему подготовка: выполненная задача заново не выполняется — агент поможет изучить/перепроверить результат по спецификации и файлу задачи или ответить на вопрос по задаче.',
      );
    } else {
      lines.push(
        `- Статус: «${label}» (\`${task.status}\`) — ещё не «Готово к работе» (\`ready\`).`,
      );
      lines.push(
        '- Почему подготовка: черновик нужно причесать — сверить со спецификацией, привести в порядок метаданные и тело задачи и перевести её в `ready`.',
      );
    }
    lines.push(`- Где работа: ${describePreparationLocation(task, location)}.`);
    lines.push('');
  }

  if (hasDraft && hasDone) {
    lines.push(
      'Агент актуализирует файлы задач и при необходимости спецификацию, но не меняет код проекта и не выполняет задачи: черновик готовится к работе и переводится в `ready` (реализация — отдельной сессией), выполненная задача заново не выполняется.',
    );
  } else if (hasDraft) {
    lines.push(
      'Агент актуализирует файл задачи и при необходимости спецификацию, но не меняет код проекта и не выполняет задачу. Реализация — отдельной сессией после перевода задачи в `ready`.',
    );
  } else {
    lines.push(
      'Агент не меняет код проекта и не выполняет задачу заново; при необходимости актуализирует файл задачи и спецификацию.',
    );
  }
  return lines.join('\n');
}

/**
 * Дополнительная инструкция для сессии в статусе «Подготовка к работе»
 * (черновик или уже выполненная задача): это подготовительная работа со
 * спецификацией и таск-менеджером, а не выполнение задачи. Работает и в
 * worktree, если у задачи стоит флаг `worktree: true`. Код проекта не меняется;
 * спецификацию при необходимости можно актуализировать по skill `spec`.
 */
function buildPreparationPrompt(tasks: ProjectTask[], userPrompt: string): string {
  const list = tasks
    .map(
      (task) =>
        `- «${task.title || task.id}» (${task.id}), файл ${task.path} — статус «${TASK_STATUS_LABELS[task.status]}» (${task.status})` +
        (task.worktree ? ', флаг «Отдельная ветка» (worktree: true)' : ''),
    )
    .join('\n');
  const hasDone = tasks.some((task) => task.status === 'done');
  // В подготовительной сессии задача могла быть уже причёсана в ready — режим
  // остаётся подготовительным, поэтому инструкции по подготовке сохраняются.
  const hasNonDone = tasks.length === 0 || tasks.some((task) => task.status !== 'done');
  const lines = [
    `Предупреждение: ${TASK_PREPARATION_WARNING}`,
    'Вся сессия помечена как подготовительная работа со спецификацией и таск-менеджером',
    '(не выполнение задачи).',
    'Задача(и) сессии:',
    list,
    '',
  ];
  if (hasDone) {
    lines.push(
      'Задача(и) в статусе «Выполнено» (done) уже выполнены: НЕ переделывай и не выполняй их',
      'заново и НЕ вноси изменения в код проекта.',
      'Помоги пользователю по этой задаче: изучи/перепроверь результат по спецификации (.spec/)',
      'и файлу задачи, ответь на его вопрос по задаче; при необходимости можешь актуализировать',
      'файл задачи в .task-manager/ по skill .opencode/skills/task/SKILL.md и спецификацию по',
      'skill .opencode/skills/spec/SKILL.md.',
      'Задача остаётся в статусе «Выполнено» (done) — не переводи её в ready/draft без явной',
      'просьбы пользователя.',
    );
  }
  if (hasNonDone) {
    if (hasDone) lines.push('');
    lines.push(
      'НЕ выполняй саму задачу и не вноси изменения в код проекта.',
      'Это подготовительная работа: сверься со спецификацией (.spec/), при необходимости',
      'актуализируй спецификацию по skill .opencode/skills/spec/SKILL.md (например, если задача',
      'затрагивает описанные в ней контракты/поведение) и причеши файл(ы) задачи в .task-manager/',
      'по skill .opencode/skills/task/SKILL.md (title, type, scope, priority, spec, тело: цель,',
      'контекст, критерии готовности).',
      'Черновик переведи в статус «Готово к работе»: добавь или замени в frontmatter файла задачи',
      'поле `status` на `status: ready` (если поля `status` нет — добавь его; файл не перемещай —',
      'статус хранится в поле frontmatter).',
      'После подготовки коротко отчитайся, что задача готова к работе; реализацию выполнять не нужно —',
      'сессия остаётся подготовительной и не выполняет задачу.',
    );
  }
  lines.push(
    '',
    'Если у задачи флаг worktree: true и сессия уже работает в отдельной ветке — работай с',
    'файлами в этом worktree; новые ветки не создавай и каталог не переключай.',
    '',
    'Запрос пользователя:',
    userPrompt,
  );
  return lines.join('\n');
}

function formatFormAnswersText(formAnswers: MessageFormAnswers): string {
  const lines = ['Ответы на вопросы harness:'];
  for (const item of formAnswers.items) {
    const label = item.title || item.key;
    const values = item.values.length
      ? item.values.map((value) => value.label).join(', ')
      : 'Без ответа';
    lines.push(`${label}: ${values}`);
  }
  return lines.join('\n');
}

/**
 * Потоковая синхронизация AI-сессий с UI.
 *
 * События и структура live-состояния повторяют подход corp-brain:
 * `session:state` при подключении/переподключении отдаёт накопленные
 * рассуждения, текст, статус, действия и хронологию, чтобы UI мог
 * восстановиться без потери уже полученных данных.
 *
 * Запуск OpenCode вынесен в detached-процесс (HarnessRunnerService), поэтому
 * перезапуск NestJS-сервера не прерывает генерацию. Дополнительно каждый
 * запуск фиксируется в БД (session_runs) до старта воркера, а id сессии
 * OpenCode сохраняется в БД и в state.json синхронно — чтобы после F5 или
 * рестарта сервера бэкенд всегда знал, что именно он запускал, а потерянный
 * прогон превращался в понятное сообщение об ошибке в чате.
 */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class SessionsGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(SessionsGateway.name);
  private readonly activeSessions = new Set<string>();
  private readonly liveSessions = new Map<string, LiveSessionState>();
  /** Владелец активной сессии — чтобы адресно рассылать `session:busy` в его комнату. */
  private readonly sessionOwners = new Map<string, string>();
  /**
   * Какую сессию пользователь реально видит на экране прямо сейчас (панель `ai`
   * активна, сайдбар видим, окно/вкладка активны) — ключ: id сокета.
   * Нужно, чтобы завершение прогона не помечало видимый чат непрочитанным.
   */
  private readonly visibleSessions = new Map<string, { ownerId: string; sessionId: string }>();
  /** Уже разосланные уведомления о завершении прогонов (`runId`) — одно на прогон. */
  private readonly finishedRunNotices = new Set<string>();

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly sessions: SessionsService,
    private readonly harnessRuns: HarnessRunnerService,
    private readonly opencode: OpencodeService,
    private readonly harnessPresets: HarnessPresetsService,
    private readonly actionComments: ActionCommentsService,
    private readonly tasks: TasksService,
    private readonly worktrees: WorktreesService,
    private readonly attachments: SessionAttachmentsService,
  ) {
    this.sessions.setWorktreeMergeNotifier((ownerId, projectId, changed) => {
      for (const item of changed) {
        this.notifySessionWorktree(ownerId, item.sessionId, item.worktree);
      }
      if (changed.length > 0) {
        this.notifyTasksChanged(ownerId, projectId);
      }
    });
  }

  /** Рассылает владельцу обновление worktree-статуса сессии. */
  notifySessionWorktree(
    ownerId: string,
    sessionId: string,
    worktree: SessionWorktree | null,
    worktreeDisabled?: boolean,
  ): void {
    this.server?.to(this.userRoom(ownerId)).emit('session:updated', {
      sessionId,
      worktree,
      ...(typeof worktreeDisabled === 'boolean' ? { worktreeDisabled } : {}),
    });
  }

  /** Рассылает владельцу признак непрочитанности сессии. */
  notifySessionUnread(ownerId: string, sessionId: string, unread: boolean): void {
    this.server?.to(this.userRoom(ownerId)).emit('session:updated', {
      sessionId,
      unread,
    });
  }

  /** Сообщает владельцу, что эффективные статусы задач проекта могли измениться. */
  notifyTasksChanged(ownerId: string, projectId: string): void {
    this.server?.to(this.userRoom(ownerId)).emit('tasks:changed', { projectId });
  }

  /**
   * Уведомляет владельца о живом завершении прогона сессии (успех/ошибка/остановка).
   * Одно уведомление на прогон (`runId`); `emitRunFinished` шлёт событие в комнату
   * пользователя, чтобы toast появился и для фоновой сессии другого раздела.
   */
  private notifyRunFinished(
    runId: string,
    sessionId: string,
    outcome: RunFinishOutcome,
    error?: string | null,
  ): void {
    if (!runId || this.finishedRunNotices.has(runId)) return;
    this.finishedRunNotices.add(runId);
    if (this.finishedRunNotices.size > 500) {
      const oldest = this.finishedRunNotices.values().next().value;
      if (oldest) this.finishedRunNotices.delete(oldest);
    }
    void this.emitRunFinished(sessionId, outcome, error);
  }

  private async emitRunFinished(
    sessionId: string,
    outcome: RunFinishOutcome,
    error?: string | null,
  ): Promise<void> {
    try {
      const session = await this.sessions.findById(sessionId);
      if (!session) return;
      const title =
        cleanSessionTitle(session.title) || session.title?.trim() || 'AI-сессия';
      const trimmedError = (error ?? '').trim();
      this.server?.to(this.userRoom(session.ownerId)).emit('session:run-finished', {
        sessionId,
        projectId: session.projectId,
        title,
        outcome,
        ...(outcome === 'failed' && trimmedError ? { error: trimmedError } : {}),
      });
    } catch (err) {
      this.logger.warn(
        `Не удалось отправить уведомление о завершении прогона сессии ${sessionId}: ${errorMessage(err)}`,
      );
    }
  }

  /** Видит ли кто-то из сокетов владельца открытый чат этой сессии прямо сейчас. */
  private isSessionVisible(ownerId: string, sessionId: string): boolean {
    for (const entry of this.visibleSessions.values()) {
      if (entry.ownerId === ownerId && entry.sessionId === sessionId) return true;
    }
    return false;
  }

  /**
   * Завершение прогона: сессия становится непрочитанной, если открытый чат
   * сейчас никто из клиентов владельца не видит; видимый чат остаётся прочитанным.
   */
  private async applyRunCompletionUnread(sessionId: string): Promise<void> {
    try {
      const session = await this.sessions.findById(sessionId);
      if (!session) return;
      const unread = !this.isSessionVisible(session.ownerId, sessionId);
      if (session.unread === unread) return;
      await this.sessions.setSessionUnread(sessionId, unread);
      this.notifySessionUnread(session.ownerId, sessionId, unread);
    } catch (error) {
      this.logger.warn(
        `Не удалось обновить признак непрочитанности сессии ${sessionId}: ${errorMessage(error)}`,
      );
    }
  }

  /** Открытый видимый чат сессии сразу помечает её прочитанной. */
  private async markSessionReadByViewing(ownerId: string, sessionId: string): Promise<void> {
    try {
      const session = await this.sessions.findById(sessionId);
      if (!session || session.ownerId !== ownerId || !session.unread) return;
      await this.sessions.setSessionUnread(sessionId, false);
      this.notifySessionUnread(ownerId, sessionId, false);
    } catch (error) {
      this.logger.warn(
        `Не удалось пометить сессию ${sessionId} прочитанной: ${errorMessage(error)}`,
      );
    }
  }

  /** Задачи проекта, на которые ссылаются токены сообщения (в порядке токенов). */
  private async findReferencedTasks(
    ownerId: string,
    projectId: string,
    taskTokens: string[],
  ): Promise<ProjectTask[]> {
    const ids = taskTokens
      .map((token) => /\/([^/]+)\.md$/i.exec(token)?.[1] ?? null)
      .filter((id): id is string => Boolean(id));
    if (ids.length === 0) return [];
    try {
      const { tasks } = await this.tasks.list(ownerId, projectId);
      const result: ProjectTask[] = [];
      const seen = new Set<string>();
      for (const token of taskTokens) {
        const id = /\/([^/]+)\.md$/i.exec(token)?.[1] ?? null;
        if (!id || seen.has(id)) continue;
        const task = tasks.find((item) => item.id === id);
        if (!task) continue;
        seen.add(id);
        result.push(task);
      }
      return result;
    } catch (error) {
      this.logger.warn(
        `Не удалось проверить статусы задач проекта ${projectId}: ${errorMessage(error)}`,
      );
      return [];
    }
  }

  /** Ответное сообщение ассистента без запуска harness (сессия сразу освобождается). */
  private async replyWithoutRun(
    room: string,
    sessionId: string,
    content: string,
  ): Promise<void> {
    try {
      const message = await this.sessions.addMessage(
        sessionId,
        MessageRole.ASSISTANT,
        content,
      );
      this.emitToRoom(room, 'message:done', message);
      await this.applyRunCompletionUnread(sessionId);
    } catch (error) {
      this.logger.error(
        `Не удалось сохранить ответное сообщение в сессии ${sessionId}: ${errorMessage(error)}`,
      );
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content,
      });
    }
  }

  /**
   * Метаданные ручного worktree: если на момент создания не было осмысленного
   * заголовка/первого сообщения, дозаполняет снимок, когда они появляются.
   */
  private nextManualWorktreeMeta(
    worktree: SessionWorktree,
    session: { title: string; origin?: SessionOrigin | null },
  ): SessionWorktree | null {
    if (worktree.mergedAt || worktree.missingAt) return null;
    const sessionTitle = cleanSessionTitle(session.title) || null;
    if (worktree.taskId) {
      // Задачный worktree мог быть пред-создан до первого сообщения:
      // дозаполняем только заголовок сессии, метаданные задачи не трогаем.
      if ((worktree.sessionTitle ?? null) === sessionTitle) return null;
      return { ...worktree, sessionTitle };
    }
    const storedTaskTitle = (worktree.taskTitle ?? '').trim();
    const storedSessionTitle = cleanSessionTitle(worktree.sessionTitle);
    const unresolved =
      !storedTaskTitle ||
      storedTaskTitle === MANUAL_WORKTREE_TITLE_FALLBACK ||
      isPlaceholderSessionTitle(storedSessionTitle);
    if (!unresolved) return null;
    const taskTitle = resolveManualWorktreeTaskTitle({
      title: session.title,
      originText: session.origin?.text ?? '',
    });
    if (
      (worktree.taskTitle ?? null) === taskTitle &&
      (worktree.sessionTitle ?? null) === sessionTitle
    ) {
      return null;
    }
    return { ...worktree, taskTitle, sessionTitle };
  }

  private async syncManualWorktreeMeta(
    sessionId: string,
    ownerId: string,
    session: { title: string; origin?: SessionOrigin | null; worktree: SessionWorktree | null },
  ): Promise<void> {
    if (!session.worktree) return;
    const next = this.nextManualWorktreeMeta(session.worktree, session);
    if (!next) return;
    await this.sessions.setSessionWorktree(sessionId, next);
    session.worktree = next;
    this.notifySessionWorktree(ownerId, sessionId, next);
  }

  async onModuleInit() {
    let activeRuns: SessionRun[] = [];
    try {
      activeRuns = await this.sessions.listActiveRuns();
    } catch (error) {
      this.logger.error(`Не удалось загрузить активные прогоны: ${errorMessage(error)}`);
    }

    const handledSessions = new Set<string>();
    for (const run of activeRuns) {
      handledSessions.add(run.sessionId);
      try {
        const job = await this.harnessRuns.getJob(run.sessionId);
        if (job) {
          if (!this.activeSessions.has(run.sessionId)) {
            this.resumeRun(run.sessionId);
          }
        } else {
          // Каталог прогона исчез, но OpenCode мог сохранить ответ в своей
          // сессии — пробуем восстановить его, прежде чем сообщать об утере.
          await this.recoverOrFailRun(
            {
              runId: run.id,
              sessionId: run.sessionId,
              assistantMessageId: run.assistantMessageId,
              persisted: true,
              sentAt: run.sentAt ?? null,
              startedAt: run.startedAt ?? null,
            },
            run.opencodeSessionId,
            { errorMessage: LOST_RUN_ERROR },
          );
          await this.harnessRuns.cleanupRun(run.sessionId).catch(() => undefined);
        }
      } catch (error) {
        this.logger.error(
          `Не удалось восстановить прогон ${run.id}: ${errorMessage(error)}`,
        );
      }
    }

    let pending: string[] = [];
    try {
      pending = await this.harnessRuns.listPendingSessions();
    } catch {
      pending = [];
    }
    for (const sessionId of pending) {
      if (this.activeSessions.has(sessionId) || handledSessions.has(sessionId)) continue;
      this.resumeRun(sessionId);
    }
  }

  /**
   * Проверяем JWT синхронно: клиент может отправить `session:join` сразу после
   * connect, и асинхронная проверка успевала пропустить первое событие.
   */
  handleConnection(client: AuthenticatedSocket) {
    const token: string | undefined = client.handshake.auth?.token;
    if (!token) {
      client.disconnect();
      return;
    }
    try {
      const payload = this.jwt.verify(token) as {
        sub: string;
        username: string;
        role: UserRole;
      };
      client.data.user = { id: payload.sub, username: payload.username, role: payload.role };
    } catch {
      client.disconnect();
    }
  }

  handleDisconnect(client: AuthenticatedSocket) {
    this.visibleSessions.delete(client.id);
  }

  /**
   * Клиент сообщает, какой чат он реально видит на экране (или что не видит
   * ничего). Открытый видимый чат сразу считается прочитанным; завершение
   * прогона в невидимой сессии делает её непрочитанной.
   */
  @SubscribeMessage('session:visibility')
  async onSessionVisibility(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId?: string | null; visible?: boolean },
  ) {
    const user = client.data.user;
    if (!user) return;
    if (!body?.visible || !body.sessionId) {
      this.visibleSessions.delete(client.id);
      return;
    }
    const sessionId = body.sessionId;
    try {
      await this.sessions.findOwned(user.id, sessionId);
    } catch {
      this.visibleSessions.delete(client.id);
      return;
    }
    this.visibleSessions.set(client.id, { ownerId: user.id, sessionId });
    await this.markSessionReadByViewing(user.id, sessionId);
  }

  private userRoom(userId: string) {
    return `user:${userId}`;
  }

  /** Активирует сессию и адресно сообщает владельцу, что она стала занятой. */
  private markSessionActive(sessionId: string, ownerId: string, live: LiveSessionState) {
    this.activeSessions.add(sessionId);
    this.liveSessions.set(sessionId, live);
    this.bindSessionOwner(sessionId, ownerId);
  }

  /** Привязывает владельца к активной сессии и шлёт `session:busy`, если статус изменился. */
  private bindSessionOwner(sessionId: string, ownerId: string) {
    if (!this.activeSessions.has(sessionId)) return;
    if (this.sessionOwners.get(sessionId) === ownerId) return;
    this.sessionOwners.set(sessionId, ownerId);
    this.server?.to(this.userRoom(ownerId)).emit('session:busy', { sessionId, busy: true });
  }

  /** Снимает сессию с активных и сообщает владельцу о завершении. */
  private markSessionIdle(sessionId: string) {
    const wasActive = this.activeSessions.delete(sessionId);
    this.liveSessions.delete(sessionId);
    const ownerId = this.sessionOwners.get(sessionId);
    this.sessionOwners.delete(sessionId);
    if (wasActive && ownerId) {
      this.server?.to(this.userRoom(ownerId)).emit('session:busy', { sessionId, busy: false });
    }
  }

  @SubscribeMessage('session:join')
  async onJoin(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string },
  ) {
    const user = client.data.user;
    if (!user || !body?.sessionId) return;
    try {
      await this.sessions.findOwned(user.id, body.sessionId);
      await client.join(`session:${body.sessionId}`);
      // Сначала вступаем в комнату, потом читаем сообщения, потом отдаём снимок:
      // всё, что сохранится после чтения, придёт по сокету уже после session:state.
      const messages = await this.sessions.getMessages(user.id, body.sessionId);
      const live = this.liveSessions.get(body.sessionId);
      client.emit('session:state', {
        sessionId: body.sessionId,
        pending: this.activeSessions.has(body.sessionId),
        messages,
        ...(live
          ? {
              streaming: live.text,
              reasoningStreaming: live.reasoning,
              liveStatus: live.status,
              liveActions: live.actions,
              liveTimeline: live.timeline,
              liveForms: live.forms,
              livePermissions: live.permissions,
              liveContextUsage: live.contextUsage,
              liveRunTiming: live.runTiming,
            }
          : {}),
      });
    } catch {
      client.emit('session:error', {
        sessionId: body.sessionId,
        message: 'Сессия не найдена или нет доступа',
      });
    }
  }

  @SubscribeMessage('session:leave')
  async onLeave(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string },
  ) {
    if (!body?.sessionId) return;
    await client.leave(`session:${body.sessionId}`);
  }

  /**
   * Подписка на статусы занятости всех сессий пользователя (для списка чатов).
   * Клиент получает снимок `sessions:busy`, затем живые `session:busy`.
   */
  @SubscribeMessage('sessions:subscribe')
  async onSessionsSubscribe(@ConnectedSocket() client: AuthenticatedSocket) {
    const user = client.data.user;
    if (!user) return;
    try {
      await client.join(this.userRoom(user.id));
      const sessions = await this.sessions.findAll(user.id);
      const sessionIds = sessions
        .map((session) => session.id)
        .filter((id) => this.activeSessions.has(id));
      client.emit('sessions:busy', { sessionIds });
    } catch (error) {
      this.logger.warn(`Не удалось отправить статусы сессий: ${errorMessage(error)}`);
    }
  }

  @SubscribeMessage('session:form-reply')
  async onFormReply(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody()
    body: { sessionId: string; formId: string; answer?: OpencodeFormAnswer },
  ): Promise<{ ok: boolean; error?: string }> {
    const user = client.data.user;
    if (!user || !body?.sessionId || !body?.formId) {
      return { ok: false, error: 'Некорректный запрос' };
    }
    try {
      await this.sessions.findOwned(user.id, body.sessionId);
    } catch {
      return { ok: false, error: 'Сессия не найдена или нет доступа' };
    }
    const live = this.liveSessions.get(body.sessionId);
    if (!this.activeSessions.has(body.sessionId) || !live) {
      return { ok: false, error: 'В сессии нет активного выполнения' };
    }
    if (!live.forms.some((form) => form.id === body.formId)) {
      return { ok: false, error: 'Вопрос уже закрыт или не найден' };
    }
    const answer = body.answer;
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
      return { ok: false, error: 'Некорректный ответ на вопрос' };
    }
    try {
      await this.harnessRuns.replyForm(body.sessionId, body.formId, answer);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  @SubscribeMessage('session:form-cancel')
  async onFormCancel(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string; formId: string; message?: string },
  ): Promise<{ ok: boolean; error?: string }> {
    const user = client.data.user;
    if (!user || !body?.sessionId || !body?.formId) {
      return { ok: false, error: 'Некорректный запрос' };
    }
    try {
      await this.sessions.findOwned(user.id, body.sessionId);
    } catch {
      return { ok: false, error: 'Сессия не найдена или нет доступа' };
    }
    const live = this.liveSessions.get(body.sessionId);
    if (!this.activeSessions.has(body.sessionId) || !live) {
      return { ok: false, error: 'В сессии нет активного выполнения' };
    }
    if (!live.forms.some((form) => form.id === body.formId)) {
      return { ok: false, error: 'Вопрос уже закрыт или не найден' };
    }
    try {
      const message =
        typeof body.message === 'string' && body.message.trim()
          ? body.message.trim()
          : undefined;
      await this.harnessRuns.cancelForm(body.sessionId, body.formId, message);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  @SubscribeMessage('session:permission-reply')
  async onPermissionReply(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody()
    body: {
      sessionId: string;
      requestId: string;
      decision?: 'once' | 'reject';
      message?: string;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    const user = client.data.user;
    if (!user || !body?.sessionId || !body?.requestId) {
      return { ok: false, error: 'Некорректный запрос' };
    }
    if (body.decision !== 'once' && body.decision !== 'reject') {
      return { ok: false, error: 'Некорректное решение' };
    }
    try {
      await this.sessions.findOwned(user.id, body.sessionId);
    } catch {
      return { ok: false, error: 'Сессия не найдена или нет доступа' };
    }
    const live = this.liveSessions.get(body.sessionId);
    if (!this.activeSessions.has(body.sessionId) || !live) {
      return { ok: false, error: 'В сессии нет активного выполнения' };
    }
    if (!live.permissions.some((item) => item.request.id === body.requestId)) {
      return { ok: false, error: 'Запрос подтверждения уже закрыт или не найден' };
    }
    const decision = body.decision;
    const message =
      decision === 'reject'
        ? (typeof body.message === 'string' && body.message.trim()) ||
          SAFE_MODE_REJECT_MESSAGE
        : undefined;
    try {
      await this.harnessRuns.replyPermission(
        body.sessionId,
        body.requestId,
        decision,
        message,
      );
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  @SubscribeMessage('session:stop')
  async onStop(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string },
  ): Promise<{ ok: boolean; error?: string }> {
    const user = client.data.user;
    if (!user || !body?.sessionId) {
      return { ok: false, error: 'Некорректный запрос' };
    }
    try {
      await this.sessions.findOwned(user.id, body.sessionId);
    } catch {
      return { ok: false, error: 'Сессия не найдена или нет доступа' };
    }
    if (!this.activeSessions.has(body.sessionId)) {
      return { ok: false, error: 'В сессии нет активного выполнения' };
    }
    try {
      await this.harnessRuns.stopRun(body.sessionId);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  @SubscribeMessage('session:send')
  async onSend(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string; content?: string; attachments?: string[] },
  ) {
    const user = client.data.user;
    if (!user || !body?.sessionId) return;
    const sessionId = body.sessionId;
    const content = (body.content ?? '').trim();
    const attachmentIds = Array.from(
      new Set(
        (Array.isArray(body.attachments) ? body.attachments : [])
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim()),
      ),
    );
    if (!content && attachmentIds.length === 0) return;

    // Пока вручную создаётся worktree, ждём его сохранения: иначе сессия
    // прочитается без ветки и harness запустится в основном каталоге.
    await this.sessions.waitForWorktreeCreation(sessionId);

    let session: Awaited<ReturnType<SessionsService['findOwnedWithProject']>>['session'];
    let project: Awaited<ReturnType<SessionsService['findOwnedWithProject']>>['project'];
    try {
      ({ session, project } = await this.sessions.findOwnedWithProject(user.id, sessionId));
    } catch {
      client.emit('session:error', {
        sessionId,
        message: 'Сессия не найдена или нет доступа',
      });
      return;
    }

    if (this.activeSessions.has(sessionId)) {
      client.emit('session:error', {
        sessionId,
        message: 'В этой сессии уже идёт генерация ответа, дождитесь завершения',
      });
      return;
    }

    // Вложения принимаем только принадлежащие этой сессии: проверяем метаданные
    // и наличие файла до сохранения сообщения и запуска harness.
    let resolvedAttachments: Awaited<
      ReturnType<SessionAttachmentsService['resolveForSend']>
    > = { metas: [], files: [] };
    if (attachmentIds.length > 0) {
      try {
        resolvedAttachments = await this.attachments.resolveForSend(sessionId, attachmentIds);
      } catch (error) {
        client.emit('session:error', {
          sessionId,
          message: errorMessage(error),
        });
        return;
      }
    }

    const roMode = session.roMode === true;
    const room = `session:${sessionId}`;
    const live = createLiveState();
    this.markSessionActive(sessionId, user.id, live);

    const runRef: RunRef = {
      runId: randomUUID(),
      sessionId,
      assistantMessageId: randomUUID(),
      persisted: false,
      sentAt: null,
      startedAt: null,
    };
    let sentAt: number | null = null;

    try {
      // Гарантируем, что отправитель в комнате сессии, даже если session:join ещё не выполнился.
      await client.join(room);

      sentAt = Date.now();
      const userMessage = await this.sessions.addMessage(
        sessionId,
        MessageRole.USER,
        content,
        resolvedAttachments.metas.length > 0
          ? { meta: { attachments: resolvedAttachments.metas } }
          : undefined,
      );
      this.server.to(room).emit('message:created', userMessage);
      runRef.sentAt = sentAt;
      live.runTiming = { sentAt, startedAt: null, finishedAt: null };
      this.emitToRoom(room, 'session:run-timing', {
        sessionId,
        runTiming: live.runTiming,
      });
      if (attachmentIds.length > 0) {
        await this.attachments.markSent(sessionId, attachmentIds).catch(() => undefined);
      }

      const existing = await this.sessions.getMessages(user.id, sessionId);
      const isFirstUserMessage =
        existing.filter((m) => m.role === MessageRole.USER).length === 1;
      const origin = isFirstUserMessage ? buildSessionOrigin(content) : null;
      if (origin) {
        await this.sessions.setSessionOrigin(sessionId, origin).catch(() => undefined);
        session.origin = origin;
        // При сообщении только с вложениями заголовок-заглушка строится по имени файла.
        const title = buildFallbackSessionTitle(
          content || resolvedAttachments.metas[0]?.name || '',
        );
        const savedTitle = title
          ? await this.sessions.touchTitle(sessionId, title)
          : session.title;
        session.title = savedTitle;
        this.server
          .to(room)
          .emit('session:updated', {
            sessionId,
            title: savedTitle,
            origin,
          });
      }
      if (origin && session.worktree) {
        await this.syncManualWorktreeMeta(sessionId, user.id, session).catch(() => undefined);
      }

      try {
        // Отдельная ветка: если сообщение ссылается на задачу с
        // `worktree: true` в статусе «Готово к работе» (ready), сессия
        // выполняется в своём git-worktree; дальше все прогоны сессии идут
        // в том же каталоге до вмерживания ветки.
        // Черновик (draft) и уже выполненная задача (done) — это подготовка к
        // работе: вся сессия помечается как подготовительная и не выполняет
        // задачу и не меняет код проекта. Для draft актуализируются задача (и
        // при необходимости спецификация) с переводом в ready; для done агент
        // помогает изучить/перепроверить результат или ответить на вопрос по
        // задаче, оставляя её в done. Если у задачи `worktree: true`, отдельная
        // ветка создаётся сразу и подготовка идёт в ней; без флага — в основной
        // папке. Исполнение задачи выполняется отдельной сессией после перевода
        // задачи в ready.
        const originTasks = origin?.tasks ?? session.origin?.tasks ?? [];
        let runProjectPath = project.path;
        const activeWorktree =
          session.worktree && !session.worktree.mergedAt && !session.worktree.missingAt
            ? session.worktree
            : null;
        const referencedTasks =
          originTasks.length > 0
            ? await this.findReferencedTasks(user.id, project.id, originTasks)
            : [];
        // Проверка статуса задачи действует до первого запуска harness: повторные
        // сообщения в уже идущей сессии продолжают диалог. Пред-созданный из
        // черновика worktree (activeWorktree без opencodeSessionId) гейт не отключает.
        // В RO-сессии задачи/спеки — только контекст обычного чата: гейт статусов
        // и подготовительная логика (draft/done) не применяются.
        const gateTaskStatus = !session.opencodeSessionId;
        if (!roMode && gateTaskStatus && referencedTasks.length > 0) {
          // Задача в статусе «В работе» выполняется другой AI-сессией — не даём
          // запустить её повторно. Активная сессия-исполнитель продолжает работу.
          const busyOther = referencedTasks.find(
            (task) =>
              task.status === 'in-progress' &&
              task.executingSession?.id !== sessionId,
          );
          if (busyOther) {
            await this.replyWithoutRun(
              room,
              sessionId,
              buildTaskInProgressMessage(busyOther),
            );
            return;
          }
          const notReady = referencedTasks.filter(
            (task) =>
              task.status !== 'ready' &&
              !(task.status === 'in-progress' && task.executingSession?.id === sessionId),
          );
          if (notReady.length > 0) {
            // Все не-готовые задачи — черновики (draft) или уже выполненные (done):
            // сессия становится подготовкой к работе (на всю её жизнь), ветка для
            // worktree-задачи создаётся ниже. Для done harness не выполняет задачу
            // заново, а помогает изучить/перепроверить результат или ответить на вопрос.
            if (!session.preparation) {
              session.preparation = true;
              await this.sessions
                .setSessionPreparation(sessionId, true)
                .catch((error) =>
                  this.logger.warn(
                    `Не удалось пометить сессию ${sessionId} как подготовку к работе: ${errorMessage(error)}`,
                  ),
                );
              this.server.to(room).emit('session:updated', {
                sessionId,
                preparation: true,
              });
              try {
                const usesWorktree =
                  Boolean(activeWorktree) ||
                  (!session.worktreeDisabled &&
                    referencedTasks.some(
                      (task) =>
                        task.worktree &&
                        (task.status === 'draft' ||
                          task.status === 'ready' ||
                          task.status === 'done'),
                    ));
                const warning = await this.sessions.addMessage(
                  sessionId,
                  MessageRole.ASSISTANT,
                  buildTaskPreparationMessage(notReady, {
                    worktreeDisabled: session.worktreeDisabled === true,
                    worktreeActive: usesWorktree,
                  }),
                );
                this.server.to(room).emit('message:created', warning);
              } catch (error) {
                this.logger.warn(
                  `Не удалось сохранить предупреждение подготовки в сессии ${sessionId}: ${errorMessage(error)}`,
                );
              }
            }
          }
        }
        if (activeWorktree) {
          if (!activeWorktree.path || !existsSync(activeWorktree.path)) {
            throw new Error(
              `Каталог worktree сессии не найден: ${activeWorktree.path ?? '—'}`,
            );
          }
          if (!session.opencodeSessionId && !activeWorktree.baseSnapshot) {
            await this.worktrees
              .syncTaskFilesIntoWorktree(project.path, activeWorktree.path)
              .catch(() => undefined);
          }
          runProjectPath = activeWorktree.path;
        } else if (
          !roMode &&
          shouldAutoCreateWorktreeOnSend({
            worktree: session.worktree,
            worktreeDisabled: session.worktreeDisabled,
          }) &&
          originTasks.length > 0
        ) {
          const worktreeTask = session.preparation
            ? referencedTasks.find(
                (task) =>
                  task.worktree &&
                  (task.status === 'draft' || task.status === 'ready' || task.status === 'done'),
              ) ?? null
            : referencedTasks.find(isTaskReadyForWorktree) ?? null;
          if (worktreeTask) {
            const worktree = await this.worktrees.createForSession({
              sessionId,
              projectId: project.id,
              projectPath: project.path,
              taskId: worktreeTask.id,
              taskTitle: worktreeTask.title,
              taskType: worktreeTask.type,
              taskScope: worktreeTask.scope,
              sessionTitle: session.title,
              projectName: project.name,
            });
            await this.sessions.setSessionWorktree(sessionId, worktree);
            session.worktree = worktree;
            this.notifySessionWorktree(user.id, sessionId, worktree, false);
            runProjectPath = worktree.path ?? project.path;
          }
        }

        // Если у сессии ещё нет сессии OpenCode, передаём последние сообщения как контекст.
        let opencodePrompt = content;
        if (!session.opencodeSessionId) {
          const priorHistory = existing
            .filter((m) => m.id !== userMessage.id)
            .filter((m) => m.role === MessageRole.USER || m.role === MessageRole.ASSISTANT)
            .slice(-10);
          if (priorHistory.length > 0) {
            const transcript = priorHistory
              .map((m) => {
                const attachmentsNote = m.meta?.attachments?.length
                  ? ` [Вложения: ${m.meta.attachments.map((item) => item.name).join(', ')}]`
                  : '';
                return `${m.role === MessageRole.USER ? 'Пользователь' : 'Ассистент'}: ${m.content.slice(0, 2000)}${attachmentsNote}`;
              })
              .join('\n\n');
            opencodePrompt = `Контекст предыдущей переписки:\n${transcript}\n\nТекущий запрос:\n${content}`;
          }
        }
        if (session.preparation && !roMode) {
          opencodePrompt = buildPreparationPrompt(referencedTasks, opencodePrompt);
        }

        // Фиксируем прогон в БД ДО запуска воркера: после F5/рестарта бэкенд
        // сможет либо подхватить его, либо явно сообщить в чат, что он потерян.
        await this.sessions.createRun({
          id: runRef.runId,
          sessionId,
          assistantMessageId: runRef.assistantMessageId,
          opencodeSessionId: session.opencodeSessionId,
          sentAt: sentAt ?? runRef.sentAt ?? null,
        });
        runRef.persisted = true;
        // Задача(и) сессии теперь «В работе» — сообщаем клиентам об обновлении статусов.
        this.notifyTasksChanged(user.id, project.id);

        const preset = this.harnessPresets.findPreset(session.harnessPresetId) ?? null;
        const model = await this.harnessPresets.resolveModel(preset);
        const apiPort = this.config.get<string>('API_PORT') || '3001';
        const cliApiUrl =
          this.config.get<string>('DEV_BRAIN_API_URL') || `http://127.0.0.1:${apiPort}`;
        const cliToken = this.jwt.sign(
          { sub: user.id, username: user.username, role: user.role },
          { expiresIn: '12h' },
        );
        const job = await this.harnessRuns.startRun({
          runId: runRef.runId,
          sessionId,
          assistantMessageId: runRef.assistantMessageId,
          projectPath: runProjectPath,
          projectRoot: project.path,
          prompt: opencodePrompt,
          opencodeSessionId: session.opencodeSessionId,
          model: model ?? null,
          safeMode: session.safeMode === true,
          roMode,
          ...(resolvedAttachments.files.length > 0
            ? { files: resolvedAttachments.files }
            : {}),
          cliToken,
          cliApiUrl,
          sentAt: sentAt ?? runRef.sentAt ?? null,
        });
        await this.consumeRun(job, live);
      } catch (error) {
        const message = `Не удалось запустить harness: ${errorMessage(error)}`;
        this.logger.error(`Не удалось запустить harness для сессии ${sessionId}: ${errorMessage(error)}`);
        runRef.startedAt = live.runTiming?.startedAt ?? null;
        await this.failRun(runRef, message);
      }
    } catch (error) {
      this.logger.error(`Ошибка отправки сообщения в сессии ${sessionId}: ${errorMessage(error)}`);
      // Если не удалось даже записать user-сообщение (например, БД недоступна),
      // отправляем ошибку в UI обычным событием.
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content: `Не удалось сохранить сообщение: ${errorMessage(error)}`,
      });
    } finally {
      this.markSessionIdle(sessionId);
      this.notifyTasksChanged(user.id, project.id);
    }
  }

  /** Подхватывает прогон, оставшийся на диске после перезапуска сервера. */
  private resumeRun(sessionId: string) {
    const live = createLiveState();
    this.activeSessions.add(sessionId);
    this.liveSessions.set(sessionId, live);
    let tasksOwner: { ownerId: string; projectId: string } | null = null;

    void (async () => {
      try {
        const job = await this.harnessRuns.getJob(sessionId);
        const session = await this.sessions.findById(sessionId);
        if (session) {
          this.bindSessionOwner(sessionId, session.ownerId);
          tasksOwner = { ownerId: session.ownerId, projectId: session.projectId };
          this.notifyTasksChanged(session.ownerId, session.projectId);
        }
        const activeRun = await this.sessions.findActiveRunBySession(sessionId).catch(() => null);
        if (!job || !session) {
          if (activeRun) {
            if (session) {
              await this.recoverOrFailRun(
                {
                  runId: activeRun.id,
                  sessionId: activeRun.sessionId,
                  assistantMessageId: activeRun.assistantMessageId,
                  persisted: true,
                  sentAt: activeRun.sentAt ?? job?.sentAt ?? null,
                  startedAt: activeRun.startedAt ?? null,
                },
                job?.opencodeSessionId ?? activeRun.opencodeSessionId,
                {
                  projectPath: job?.projectPath ?? null,
                  prompt: job?.prompt ?? null,
                  errorMessage: LOST_RUN_ERROR,
                },
              );
            } else {
              await this.sessions
                .finishRun(activeRun.id, SessionRunStatus.FAILED, LOST_RUN_ERROR)
                .catch(() => undefined);
            }
          }
          await this.harnessRuns.cleanupRun(sessionId).catch(() => undefined);
          return;
        }

        if (!activeRun) {
          // Прогон остался на диске без строки в БД (например, после сбоя до создания run).
          await this.sessions
            .createRun({
              id: job.runId,
              sessionId,
              assistantMessageId: job.assistantMessageId,
              opencodeSessionId: job.opencodeSessionId ?? null,
              sentAt: job.sentAt ?? null,
            })
            .catch(() => undefined);
        }

        // Восстанавливаем метки активного прогона для таймера: отправка — из job.json
        // или session_runs, старт — из session_runs (а если его там нет, его вернёт
        // событие runStarted при дочитывании events.jsonl в followRun).
        const restoredSentAt = toTimestamp(job.sentAt) ?? toTimestamp(activeRun?.sentAt);
        const restoredStartedAt = toTimestamp(activeRun?.startedAt);
        live.runTiming =
          restoredSentAt !== null || restoredStartedAt !== null
            ? { sentAt: restoredSentAt, startedAt: restoredStartedAt, finishedAt: null }
            : null;
        if (live.runTiming) {
          this.emitToRoom(`session:${sessionId}`, 'session:run-timing', {
            sessionId,
            runTiming: live.runTiming,
          });
        }

        const state = await this.harnessRuns.getRunState(sessionId).catch(() => null);
        const knownOpencodeSessionId =
          state?.opencodeSessionId ?? job.opencodeSessionId ?? null;
        if (knownOpencodeSessionId) {
          await this.persistOpencodeSession(job, knownOpencodeSessionId, false);
        }

        await this.consumeRun(job, live);
      } catch (error) {
        this.logger.error(`Не удалось восстановить прогон сессии ${sessionId}: ${errorMessage(error)}`);
      } finally {
        this.markSessionIdle(sessionId);
        if (tasksOwner) {
          this.notifyTasksChanged(tasksOwner.ownerId, tasksOwner.projectId);
        }
      }
    })();
  }

  /** Следит за detached-прогоном, транслирует события в UI и сохраняет ответ. */
  private async consumeRun(job: HarnessJob, live: LiveSessionState): Promise<void> {
    const sessionId = job.sessionId;
    const room = `session:${sessionId}`;

    await this.sessions
      .updateRun(job.runId, { status: SessionRunStatus.RUNNING })
      .catch(() => undefined);

    const jobSentAt = toTimestamp(job.sentAt);
    if (jobSentAt !== null && (!live.runTiming || live.runTiming.sentAt === null)) {
      live.runTiming = {
        sentAt: jobSentAt,
        startedAt: live.runTiming?.startedAt ?? null,
        finishedAt: null,
      };
    }

    let result: Awaited<ReturnType<HarnessRunnerService['followRun']>> = null;
    try {
      result = await this.harnessRuns.followRun(sessionId, {
        onSessionId: async (opencodeSessionId) => {
          await this.persistOpencodeSession(job, opencodeSessionId, false);
        },
        onEvent: async (event) => {
          if (
            event.type === 'runStarted' &&
            typeof event.startedAt === 'number' &&
            Number.isFinite(event.startedAt)
          ) {
            await this.sessions
              .updateRun(job.runId, {
                status: SessionRunStatus.RUNNING,
                startedAt: event.startedAt,
              })
              .catch(() => undefined);
          }
          await this.applyLiveEvent(sessionId, live, event);
        },
      });
    } catch (error) {
      const message = `Не удалось прочитать состояние harness: ${errorMessage(error)}`;
      this.logger.error(`Сессия ${sessionId}: ${message}`);
      await this.failRun(
        {
          runId: job.runId,
          sessionId,
          assistantMessageId: job.assistantMessageId,
          persisted: true,
          sentAt: jobSentAt ?? live.runTiming?.sentAt ?? null,
          startedAt: live.runTiming?.startedAt ?? null,
        },
        message,
      );
      return;
    }

    if (result?.title) {
      await this.applyOpencodeTitle(sessionId, result.title);
    }

    if (live.pendingFormAnswer) {
      await this.flushPendingFormAnswer(sessionId, live);
    }

    // Если наш результат/события потеряны, пробуем восстановить ответ из
    // собственного хранилища OpenCode (как его хранит TUI).
    const interrupted = result?.interrupted === true;
    let recovered: OpencodeRecoveredAnswer | null = null;
    const needRecovery =
      !result ||
      (!result.error &&
        !result.interrupted &&
        !result.text.trim() &&
        result.actions.length === 0 &&
        result.timeline.length === 0 &&
        !this.hasLiveContent(live));
    if (needRecovery) {
      const context = await this.sessions.findSessionContext(sessionId).catch(() => null);
      const state = await this.harnessRuns.getRunState(sessionId).catch(() => null);
      const opencodeSessionId =
        result?.sessionId ??
        state?.opencodeSessionId ??
        job.opencodeSessionId ??
        context?.session?.opencodeSessionId ??
        null;
      if (opencodeSessionId) {
        const candidate = await this.tryRecoverFromOpencode(
          opencodeSessionId,
          job.projectPath,
          job.prompt,
        );
        if (candidate && this.hasRecoveredContent(candidate)) {
          recovered = candidate;
        }
      }
    }

    let errorText: string | null = result?.error ?? null;
    let lost = false;
    if (!result && !recovered) {
      errorText = WORKER_LOST_ERROR;
      lost = true;
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content: WORKER_LOST_ERROR,
      });
    }

    // result.json авторитетнее live-событий, но только если ответ не разрезался
    // вопросом формы (иначе result содержит текст и сохранённого префикса).
    const preferResultContent = Boolean(result) && !live.lastCommittedMessageId;
    const full = recovered
      ? recovered.text
      : preferResultContent && result?.text
        ? result.text
        : live.text;
    const reasoning = recovered
      ? recovered.reasoning
      : preferResultContent && result?.reasoning
        ? result.reasoning
        : live.reasoning;
    const actions = recovered
      ? recovered.actions
      : preferResultContent && result && result.actions.length >= live.actions.length
        ? result.actions
        : live.actions;
    const timeline = recovered
      ? recovered.timeline
      : preferResultContent && result && result.timeline.length >= live.timeline.length
        ? result.timeline
        : live.timeline;
    const files = recovered ? [] : (result?.files ?? []);

    const hasFinalContent = Boolean(
      full.trim() ||
        reasoning.trim() ||
        actions.length > 0 ||
        timeline.length > 0 ||
        files.length > 0,
    );

    if (!recovered && !errorText && !interrupted && !hasFinalContent) {
      errorText = LOST_ANSWER_ERROR;
      lost = true;
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content: LOST_ANSWER_ERROR,
      });
    }

    const contextUsage = result?.contextUsage ?? live.contextUsage ?? null;
    const runTiming = buildRunTiming({
      sentAt: live.runTiming?.sentAt ?? jobSentAt ?? null,
      startedAt:
        live.runTiming?.startedAt ?? result?.startedAt ?? recovered?.startedAt ?? null,
      finishedAt: result?.finishedAt ?? recovered?.finishedAt ?? Date.now(),
    });
    const meta: MessageMeta = {
      ...(recovered
        ? {
            sessionId: recovered.sessionId,
            reasoning: recovered.reasoning || null,
            timeline: recovered.timeline.length > 0 ? recovered.timeline : null,
            recoveredFrom: 'opencode' as const,
          }
        : result
          ? {
              sessionId: result.sessionId,
              usage: result.usage,
              steps: result.steps,
              reasoning: reasoning || null,
              timeline: timeline.length > 0 ? timeline : null,
              files: files.length > 0 ? files : null,
              ...(contextUsage ? { contextUsage } : {}),
              ...(interrupted ? { interrupted: true } : {}),
            }
          : {
              reasoning: reasoning || null,
              timeline: timeline.length > 0 ? timeline : null,
              ...(contextUsage ? { contextUsage } : {}),
            }),
      ...(errorText ? { error: errorText } : {}),
      ...(lost ? { lost: true } : {}),
      ...(runTiming ? { runTiming } : {}),
    };

    try {
      const content =
        full ||
        (errorText ? '' : hasFinalContent || interrupted ? '' : 'Пустой ответ');
      // Идемпотентность: если сообщение уже успели записать до падения
      // сервера, обновляем его с полным содержимым (id выделен заранее в job.json).
      let assistantMessage = null as Awaited<
        ReturnType<SessionsService['findMessageById']>
      > | null;
      if (!hasFinalContent && !errorText && live.lastCommittedMessageId) {
        assistantMessage = await this.sessions.findMessageById(live.lastCommittedMessageId);
      }
      if (!assistantMessage) {
        assistantMessage = await this.sessions.upsertAssistantMessage(
          sessionId,
          job.assistantMessageId,
          content,
          { actions, meta },
        );
      } else if (runTiming && !assistantMessage.meta?.runTiming) {
        const updated = await this.sessions.updateMessage(assistantMessage.id, {
          meta: { ...(assistantMessage.meta ?? {}), runTiming },
        });
        if (updated) assistantMessage = updated;
      }
      this.emitToRoom(room, 'message:done', assistantMessage);
      await this.applyRunCompletionUnread(sessionId);

      // Перед удалением каталога прогона гарантированно фиксируем id OpenCode-сессии
      // и итоговый статус (каталог архивируется в _history). Если это не удалось,
      // каталог остаётся для повтора при старте.
      const state = await this.harnessRuns.getRunState(sessionId).catch(() => null);
      const opencodeSessionId =
        recovered?.sessionId ?? result?.sessionId ?? state?.opencodeSessionId ?? null;
      if (opencodeSessionId) {
        await this.persistOpencodeSession(job, opencodeSessionId, true);
      }
      await this.sessions.finishRun(
        job.runId,
        errorText ? SessionRunStatus.FAILED : SessionRunStatus.COMPLETED,
        errorText,
      );
      await this.harnessRuns.cleanupRun(sessionId).catch((error) => {
        this.logger.warn(
          `Не удалось архивировать/удалить каталог прогона ${sessionId}: ${errorMessage(error)}`,
        );
      });
      this.notifyRunFinished(
        job.runId,
        sessionId,
        interrupted ? 'interrupted' : errorText ? 'failed' : 'completed',
        errorText,
      );
    } catch (error) {
      // Каталог прогона не удаляем: после перезапуска сервера прогон
      // восстановится и повторит сохранение результата (идемпотентно).
      const message = `Не удалось сохранить результат harness: ${errorMessage(error)}`;
      this.logger.error(
        `Не удалось сохранить результат прогона ${job.runId}: ${errorMessage(error)}`,
      );
      await this.sessions
        .finishRun(job.runId, SessionRunStatus.FAILED, message)
        .catch((finishError) => {
          this.logger.warn(
            `Не удалось отметить прогон ${job.runId} как ошибочный: ${errorMessage(finishError)}`,
          );
        });
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content: message,
      });
      await this.applyRunCompletionUnread(sessionId);
      this.notifyRunFinished(job.runId, sessionId, 'failed', message);
    }
  }

  private async persistOpencodeSession(
    job: { runId: string; sessionId: string },
    opencodeSessionId: string,
    strict: boolean,
  ): Promise<boolean> {
    try {
      await this.sessions.setOpencodeSessionForRun(
        job.runId,
        job.sessionId,
        opencodeSessionId,
      );
      return true;
    } catch (error) {
      this.logger.warn(
        `Не удалось сохранить opencodeSessionId ${opencodeSessionId} для сессии ${job.sessionId}: ${errorMessage(error)}`,
      );
      if (strict) throw error;
      return false;
    }
  }

  private async applyOpencodeTitle(sessionId: string, rawTitle: unknown): Promise<void> {
    if (typeof rawTitle !== 'string') return;
    try {
      const saved = await this.sessions.updateTitleIfChanged(sessionId, rawTitle);
      if (!saved) return;
      const payload = { sessionId, title: saved };
      const ownerId = this.sessionOwners.get(sessionId);
      if (ownerId) {
        this.server?.to(this.userRoom(ownerId)).emit('session:updated', payload);
      } else {
        this.emitToRoom(`session:${sessionId}`, 'session:updated', payload);
      }
      const session = await this.sessions.findById(sessionId).catch(() => null);
      if (session?.worktree) {
        await this.syncManualWorktreeMeta(sessionId, session.ownerId, {
          title: saved,
          origin: session.origin,
          worktree: session.worktree,
        }).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(
        `Не удалось обновить название сессии ${sessionId} из OpenCode: ${errorMessage(error)}`,
      );
    }
  }

  private hasRecoveredContent(answer: OpencodeRecoveredAnswer): boolean {
    return Boolean(
      answer.text.trim() ||
        answer.reasoning.trim() ||
        answer.actions.length > 0 ||
        answer.timeline.length > 0,
    );
  }

  private async tryRecoverFromOpencode(
    opencodeSessionId: string,
    projectPath: string | null | undefined,
    prompt?: string | null,
  ): Promise<OpencodeRecoveredAnswer | null> {
    try {
      return await this.opencode.recoverSessionAnswer(opencodeSessionId, {
        ...(projectPath ? { projectPath } : {}),
        ...(prompt ? { prompt } : {}),
      });
    } catch (error) {
      this.logger.warn(
        `Не удалось восстановить ответ из сессии OpenCode ${opencodeSessionId}: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  /**
   * Восстанавливает потерянный прогон из сессии OpenCode, а если ответа там
   * нет — фиксирует в чате явное сообщение об утере ответа harness.
   */
  private async recoverOrFailRun(
    run: RunRef,
    opencodeSessionId: string | null,
    options: {
      projectPath?: string | null;
      prompt?: string | null;
      errorMessage?: string;
    } = {},
  ): Promise<boolean> {
    const context = await this.sessions.findSessionContext(run.sessionId).catch(() => null);
    const targetOpencodeSessionId =
      opencodeSessionId ?? context?.session?.opencodeSessionId ?? null;
    const projectPath =
      options.projectPath ??
      context?.session?.worktree?.path ??
      context?.project?.path ??
      null;
    const recovered = targetOpencodeSessionId
      ? await this.tryRecoverFromOpencode(
          targetOpencodeSessionId,
          projectPath,
          options.prompt ?? undefined,
        )
      : null;
    if (recovered && this.hasRecoveredContent(recovered)) {
      try {
        const runTiming = buildRunTiming({
          sentAt: run.sentAt ?? null,
          startedAt: run.startedAt ?? recovered.startedAt ?? null,
          finishedAt: recovered.finishedAt ?? Date.now(),
        });
        const meta: MessageMeta = {
          sessionId: recovered.sessionId,
          reasoning: recovered.reasoning || null,
          timeline: recovered.timeline.length > 0 ? recovered.timeline : null,
          recoveredFrom: 'opencode',
          ...(runTiming ? { runTiming } : {}),
        };
        const assistantMessage = await this.sessions.upsertAssistantMessage(
          run.sessionId,
          run.assistantMessageId,
          recovered.text,
          { actions: recovered.actions, meta },
        );
        if (recovered.sessionId) {
          await this.persistOpencodeSession(
            { runId: run.runId, sessionId: run.sessionId },
            recovered.sessionId,
            false,
          );
        }
        if (run.persisted) {
          await this.sessions
            .finishRun(run.runId, SessionRunStatus.COMPLETED, null)
            .catch(() => undefined);
        }
        if (assistantMessage) {
          this.emitToRoom(`session:${run.sessionId}`, 'message:done', assistantMessage);
        }
        await this.applyRunCompletionUnread(run.sessionId);
        this.notifyRunFinished(run.runId, run.sessionId, 'completed');
        return true;
      } catch (error) {
        this.logger.warn(
          `Не удалось сохранить восстановленный ответ сессии ${run.sessionId}: ${errorMessage(error)}`,
        );
      }
    }
    await this.failRun(run, options.errorMessage ?? LOST_RUN_ERROR, { lost: true });
    return false;
  }

  /** Фиксирует провал/потерю прогона и гарантирует сообщение об ошибке в чате. */
  private async failRun(
    run: RunRef,
    message: string,
    options: { lost?: boolean } = {},
  ): Promise<void> {
    const room = `session:${run.sessionId}`;
    const runTiming = buildRunTiming({
      sentAt: run.sentAt ?? null,
      startedAt: run.startedAt ?? null,
      finishedAt: Date.now(),
    });
    let assistantMessage = null as Awaited<
      ReturnType<SessionsService['findMessageById']>
    > | null;
    try {
      assistantMessage = await this.sessions.findMessageById(run.assistantMessageId);
      if (!assistantMessage) {
        assistantMessage = await this.sessions.addMessage(
          run.sessionId,
          MessageRole.ASSISTANT,
          message,
          {
            id: run.assistantMessageId,
            meta: {
              error: message,
              ...(options.lost ? { lost: true } : {}),
              ...(runTiming ? { runTiming } : {}),
            },
          },
        );
      } else if (runTiming && !assistantMessage.meta?.runTiming) {
        const updated = await this.sessions.updateMessage(assistantMessage.id, {
          meta: { ...(assistantMessage.meta ?? {}), runTiming },
        });
        if (updated) assistantMessage = updated;
      }
    } catch (error) {
      this.logger.error(
        `Не удалось сохранить сообщение об ошибке для сессии ${run.sessionId}: ${errorMessage(error)}`,
      );
    }

    if (run.persisted) {
      await this.sessions
        .finishRun(run.runId, SessionRunStatus.FAILED, message)
        .catch((error) => {
          this.logger.warn(`Не удалось обновить статус прогона ${run.runId}: ${errorMessage(error)}`);
        });
    }

    if (assistantMessage) {
      this.emitToRoom(room, 'message:done', assistantMessage);
    } else {
      this.emitToRoom(room, 'tool:event', {
        sessionId: run.sessionId,
        type: 'error',
        content: message,
      });
    }
    await this.applyRunCompletionUnread(run.sessionId);
    this.notifyRunFinished(run.runId, run.sessionId, 'failed', message);
  }

  private addPendingPermission(
    sessionId: string,
    live: LiveSessionState,
    request: OpencodePermissionRequest,
  ): void {
    if (!request?.id || live.permissions.some((item) => item.request.id === request.id)) {
      return;
    }
    const sourceId = request.source?.id;
    const matchedAction =
      (sourceId
        ? live.actions.find(
            (item) => item.id === sourceId || item.callId === sourceId,
          )
        : undefined) ?? null;
    const action =
      matchedAction ??
      (request.action === 'shell' && request.resources.length > 0
        ? {
            id: sourceId ?? request.id,
            tool: 'shell',
            status: 'running',
            input: { command: request.resources.join('\n') },
          }
        : null);
    const existingHint = action?.comment?.text ?? '';
    const existingHintAssessment = action?.comment?.assessment ?? null;
    let needsHint = false;
    if (!existingHint && action && resolveCliAction(action)) {
      const commentService = this.actionComments as ActionCommentsService & {
        isCommentingEnabled?: (candidate: OpencodeAction) => boolean;
      };
      needsHint =
        typeof commentService.isCommentingEnabled === 'function'
          ? commentService.isCommentingEnabled(action)
          : true;
    }
    const pending: OpencodePendingPermission = {
      request,
      action,
      hint: existingHint,
      hintAssessment: existingHintAssessment,
      hintLoading: needsHint,
      hintError: null,
    };
    live.permissions.push(pending);
    this.emitToRoom(`session:${sessionId}`, 'permission:request', {
      sessionId,
      permission: pending,
    });
    if (needsHint) {
      void this.generatePermissionHint(sessionId, live, request.id);
    }
  }

  private async generatePermissionHint(
    sessionId: string,
    live: LiveSessionState,
    requestId: string,
  ): Promise<void> {
    const findPending = () =>
      live.permissions.find((item) => item.request.id === requestId) ?? null;
    const pending = findPending();
    if (!pending?.action) return;
    const action = pending.action;
    const room = `session:${sessionId}`;

    try {
      const session = await this.sessions.findById(sessionId).catch(() => null);
      const preset = this.harnessPresets.findPreset(session?.harnessPresetId) ?? null;
      const defaultModel = await this.harnessPresets.resolveModel(preset);
      const comment = await this.actionComments.commentAction(action, {
        defaultModel,
        onDelta: (delta) => {
          const current = findPending();
          if (!current) return;
          current.hint += delta;
          this.emitToRoom(room, 'permission:hint:delta', {
            sessionId,
            requestId,
            delta,
          });
        },
      });

      // Обновляем действие в live.actions иммутабельно, чтобы комментарий
      // попал в сохраняемое сообщение ассистента.
      const actionIndex = live.actions.findIndex((item) => item.id === action.id);
      let updatedAction: OpencodeAction = { ...action, comment };
      if (actionIndex !== -1) {
        const existing = live.actions[actionIndex];
        updatedAction = { ...existing, comment };
        live.actions = live.actions.map((item, index) =>
          index === actionIndex ? updatedAction : item,
        );
        this.emitToRoom(room, 'tool:event', {
          sessionId,
          type: 'tool',
          content: updatedAction.title || updatedAction.tool || 'action',
          action: updatedAction,
        });
      }

      const current = findPending();
      if (current) {
        current.hint = comment.text;
        current.hintAssessment = comment.assessment ?? null;
        current.hintLoading = false;
        current.hintError = null;
        current.action = updatedAction;
        this.emitToRoom(room, 'permission:hint', {
          sessionId,
          requestId,
          hint: comment.text,
          assessment: comment.assessment ?? null,
        });
      }

      // Если действие уже принадлежит сохранённому сообщению (например,
      // префиксу, сохранённому на вопросе), сохраняем комментарий сразу.
      await this.persistActionCommentInSavedMessage(
        session,
        sessionId,
        action.id,
        comment,
      );
    } catch (error) {
      const current = findPending();
      if (!current) {
        this.logger.warn(
          `Не удалось получить подсказку для закрытого запроса ${requestId} сессии ${sessionId}: ${errorMessage(error)}`,
        );
        return;
      }
      current.hintLoading = false;
      current.hintError = errorMessage(error);
      this.emitToRoom(room, 'permission:hint:error', {
        sessionId,
        requestId,
        message: current.hintError,
      });
    }
  }

  private async persistActionCommentInSavedMessage(
    session: { ownerId: string } | null,
    sessionId: string,
    actionId: string,
    comment: OpencodeActionComment,
  ): Promise<void> {
    if (!session?.ownerId) return;
    try {
      const messages = await this.sessions.getMessages(session.ownerId, sessionId);
      const savedMessage = [...messages]
        .reverse()
        .find((message) =>
          (message.actions ?? []).some((action) => action.id === actionId),
        );
      if (!savedMessage) return;
      const saved = await this.sessions.setActionComment(
        session.ownerId,
        sessionId,
        savedMessage.id,
        actionId,
        comment,
      );
      this.broadcastActionComment(sessionId, {
        messageId: savedMessage.id,
        actionId,
        comment: saved,
      });
    } catch (error) {
      this.logger.warn(
        `Не удалось сохранить комментарий к действию ${actionId} в истории сессии ${sessionId}: ${errorMessage(error)}`,
      );
    }
  }

  private async applyLiveEvent(
    sessionId: string,
    live: LiveSessionState,
    event: OpencodeEvent,
  ): Promise<void> {
    const room = `session:${sessionId}`;

    if (live.pendingFormAnswer) {
      const isKnownAction =
        event.type === 'tool' &&
        live.actions.some((action) => action.id === event.action.id);
      const startsContinuation =
        event.type === 'delta' ||
        event.type === 'reasoning' ||
        event.type === 'form' ||
        event.type === 'error' ||
        (event.type === 'tool' && !isKnownAction);
      if (event.type === 'formSettled' || startsContinuation) {
        await this.flushPendingFormAnswer(sessionId, live);
      }
    }

    if (event.type === 'delta') {
      live.text += event.content;
      appendLiveSegment(live.timeline, 'text', event.content);
      this.emitToRoom(room, 'message:delta', {
        sessionId,
        delta: event.content,
      });
    } else if (event.type === 'reasoning') {
      live.reasoning += event.content;
      appendLiveSegment(live.timeline, 'reasoning', event.content);
      this.emitToRoom(room, 'message:reasoning', {
        sessionId,
        delta: event.content,
      });
    } else if (event.type === 'status') {
      live.status = event.content || null;
      this.emitToRoom(room, 'message:status', {
        sessionId,
        status: event.content,
      });
    } else if (event.type === 'runStarted') {
      const startedAt = toTimestamp(event.startedAt);
      if (startedAt !== null) {
        live.runTiming = {
          sentAt: live.runTiming?.sentAt ?? null,
          startedAt,
          finishedAt: null,
        };
        this.emitToRoom(room, 'session:run-timing', {
          sessionId,
          runTiming: live.runTiming,
        });
      }
    } else if (event.type === 'tool') {
      const index = live.actions.findIndex((action) => action.id === event.action.id);
      let nextAction = event.action;
      if (index === -1) {
        live.actions.push(nextAction);
        live.timeline.push({ type: 'action', actionId: event.action.id });
      } else {
        const existing = live.actions[index];
        if (existing?.comment?.text && !event.action.comment?.text) {
          nextAction = { ...event.action, comment: existing.comment };
        }
        live.actions[index] = nextAction;
      }
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'tool',
        content: event.content,
        action: nextAction,
      });
      if (
        live.pendingFormAnswer &&
        (event.action.status === 'completed' || event.action.status === 'error')
      ) {
        await this.flushPendingFormAnswer(sessionId, live);
      }
    } else if (event.type === 'form') {
      const index = live.forms.findIndex((form) => form.id === event.form.id);
      if (index === -1) {
        live.forms.push(event.form);
      } else {
        live.forms[index] = event.form;
      }
      this.emitToRoom(room, 'form:created', {
        sessionId,
        form: event.form,
      });
    } else if (event.type === 'formSettled') {
      const form = live.forms.find((item) => item.id === event.formId) ?? null;
      live.forms = live.forms.filter((item) => item.id !== event.formId);
      if (event.status === 'answered' && event.answer && form) {
        // Сохраняем ответ после завершения действия OpenCode с вопросом,
        // чтобы порядок в истории был: ответ ассистента → действия → ответ пользователя.
        live.pendingFormAnswer = { form, answer: event.answer };
      }
      this.emitToRoom(room, 'form:settled', {
        sessionId,
        formId: event.formId,
        status: event.status,
        ...(event.answer ? { answer: event.answer } : {}),
        ...(event.message ? { message: event.message } : {}),
      });
    } else if (event.type === 'formError') {
      this.emitToRoom(room, 'form:error', {
        sessionId,
        formId: event.formId,
        message: event.content,
      });
    } else if (event.type === 'permission') {
      this.addPendingPermission(sessionId, live, event.permission);
    } else if (event.type === 'permissionSettled') {
      const index = live.permissions.findIndex(
        (item) => item.request.id === event.requestId,
      );
      if (index === -1) return;
      live.permissions.splice(index, 1);
      this.emitToRoom(room, 'permission:settled', {
        sessionId,
        requestId: event.requestId,
        ...(event.decision ? { decision: event.decision } : {}),
      });
    } else if (event.type === 'context') {
      live.contextUsage = event.context;
      this.emitToRoom(room, 'context:usage', {
        sessionId,
        contextUsage: event.context,
      });
    } else if (event.type === 'title') {
      await this.applyOpencodeTitle(sessionId, event.title);
    } else if (event.type === 'error') {
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content: event.content,
      });
    }
  }

  private hasLiveContent(live: LiveSessionState): boolean {
    return Boolean(
      live.text ||
        live.reasoning ||
        live.actions.length > 0 ||
        live.timeline.length > 0,
    );
  }

  /**
   * Разрезает ответ ассистента на вопросе: сохраняет уже накопленную часть
   * ответа, затем исходящее сообщение пользователя с ответами, и очищает
   * live-состояние для продолжения ответа.
   */
  private async flushPendingFormAnswer(
    sessionId: string,
    live: LiveSessionState,
  ): Promise<void> {
    const pending = live.pendingFormAnswer;
    if (!pending) return;
    live.pendingFormAnswer = null;
    const room = `session:${sessionId}`;
    const { form, answer } = pending;
    let prefixCommitted = false;
    let prefixMessage: Awaited<ReturnType<SessionsService['addMessage']>> | null = null;

    if (this.hasLiveContent(live)) {
      const id = deterministicUuid(`assistant-before-form:${sessionId}:${form.id}`);
      const meta: MessageMeta = {
        reasoning: live.reasoning || null,
        timeline: live.timeline.length > 0 ? live.timeline : null,
        ...(live.contextUsage ? { contextUsage: live.contextUsage } : {}),
      };
      try {
        let message = await this.sessions.findMessageById(id);
        if (!message) {
          // createdAt не передаём: колонка messages.created_at — timestamp без
          // таймзоны, и JS Date (локальное время) разъезжался с DB now() (UTC),
          // из-за чего ответы после вопроса сортировались не по порядку.
          message = await this.sessions.addMessage(
            sessionId,
            MessageRole.ASSISTANT,
            live.text,
            { id, actions: live.actions, meta },
          );
        }
        prefixMessage = message;
        live.lastCommittedMessageId = message.id;
        live.text = '';
        live.reasoning = '';
        live.actions = [];
        live.timeline = [];
        live.status = null;
        prefixCommitted = true;
      } catch (error) {
        this.logger.warn(
          `Не удалось сохранить часть ответа перед вопросом сессии ${sessionId}: ${errorMessage(error)}`,
        );
      }
    }

    if (prefixCommitted) {
      // Сначала сбрасываем live-блок у клиентов, затем добавляем сохранённые сообщения,
      // чтобы префикс ответа не дублировался на экране.
      this.emitToRoom(room, 'live:reset', { sessionId });
      if (prefixMessage) this.emitToRoom(room, 'message:created', prefixMessage);
    }

    const answerMessage = await this.recordFormAnswer(room, sessionId, form, answer);
    if (!live.lastCommittedMessageId && answerMessage) {
      live.lastCommittedMessageId = answerMessage.id;
    }
  }

  /**
   * Сохраняет ответы пользователя на вопрос harness как исходящее сообщение
   * сессии со структурированным `meta.formAnswers`.
   */
  private async recordFormAnswer(
    room: string,
    sessionId: string,
    form: OpencodeForm,
    answer: OpencodeFormAnswer,
  ): Promise<Awaited<ReturnType<SessionsService['addMessage']>> | null> {
    const formAnswers = buildFormAnswers(form, answer);
    const id = deterministicUuid(`form-answer:${sessionId}:${form.id}`);
    try {
      const existing = await this.sessions.findMessageById(id);
      if (existing) {
        this.emitToRoom(room, 'message:created', existing);
        return existing;
      }
      const message = await this.sessions.addMessage(
        sessionId,
        MessageRole.USER,
        formatFormAnswersText(formAnswers),
        {
          id,
          meta: { formAnswers },
        },
      );
      this.emitToRoom(room, 'message:created', message);
      return message;
    } catch (error) {
      this.logger.warn(
        `Не удалось сохранить ответы на вопрос сессии ${sessionId}: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  broadcastActionComment(
    sessionId: string,
    payload: { messageId: string; actionId: string; comment: OpencodeActionComment },
  ) {
    this.emitToRoom(`session:${sessionId}`, 'action:comment', {
      sessionId,
      ...payload,
    });
  }

  broadcastActionCommentDelta(
    sessionId: string,
    payload: { messageId: string; actionId: string; delta: string },
  ) {
    this.emitToRoom(`session:${sessionId}`, 'action:comment:delta', {
      sessionId,
      ...payload,
    });
  }

  broadcastActionCommentError(
    sessionId: string,
    payload: { messageId: string; actionId: string; message?: string },
  ) {
    this.emitToRoom(`session:${sessionId}`, 'action:comment:error', {
      sessionId,
      ...payload,
    });
  }

  private emitToRoom(room: string, event: string, payload: unknown) {
    if (!this.server) return;
    this.server.to(room).emit(event, payload);
  }
}
