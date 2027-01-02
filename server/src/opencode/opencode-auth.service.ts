import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { OpencodeService } from './opencode.service';
import { openUrlInSystemBrowser } from './system-browser';
import type {
  OpenCodeAuthAccount,
  OpenCodeAuthAttemptInfo,
  OpenCodeAuthAttemptState,
  OpenCodeAuthStatus,
} from './opencode-auth.types';

type OpencodeServerHandle = Awaited<ReturnType<OpencodeService['startOpencodeServer']>>;

class OpencodeAuthApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload?: unknown,
  ) {
    super(message);
    this.name = 'OpencodeAuthApiError';
  }
}

interface AuthAttemptSession {
  attemptID: string;
  url: string;
  instructions: string;
  mode: 'auto' | 'code';
  paste?: boolean;
  notice?: string;
  time: { created: number; expires: number };
  browserOpened: boolean;
  server: OpencodeServerHandle;
  cwd: string;
  initialCredentialIds: Set<string>;
  expiresTimer: NodeJS.Timeout | null;
}

type JsonRecord = Record<string, unknown>;

const INTEGRATION_ID = 'opencode';
const DEVICE_METHOD_ID = 'device';
const DEFAULT_ATTEMPT_TTL_MS = 10 * 60 * 1000;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringField(record: JsonRecord, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Авторизация в аккаунт OpenCode (интеграция `opencode`, OAuth `device`) через
 * HTTP API локального `opencode serve`. Вход выполняется в глобальном профиле
 * OpenCode (как `opencode auth login`), после успеха credential синхронизируется
 * в изолированный профиль Dev Brain (`<DATA_DIR>/opencode/_data`) через
 * `OpencodeService.ensureGlobalAuth`.
 *
 * Секреты (refresh/access-токены, пароль локального сервера) никогда не
 * логируются и не возвращаются клиенту.
 */
@Injectable()
export class OpencodeAuthService implements OnModuleDestroy {
  private attempt: AuthAttemptSession | null = null;
  private statusCache: { status: OpenCodeAuthStatus; expiresAt: number } | null = null;
  private statusInFlight: Promise<OpenCodeAuthStatus> | null = null;

  constructor(
    private readonly opencode: OpencodeService,
    private readonly presets: HarnessPresetsService,
  ) {}

  private get tempRoot(): string {
    return path.join(this.presets.getDataDir(), 'opencode', '_temp', 'auth');
  }

  private get authWorkspace(): string {
    return path.join(this.tempRoot, 'workspace');
  }

  private get authConfigPath(): string {
    return path.join(
      this.presets.getDataDir(),
      'opencode',
      '_system',
      'auth',
      'opencode.json',
    );
  }

  async onModuleDestroy(): Promise<void> {
    const active = this.attempt;
    if (active) {
      await this.stopAttempt(active, { cancelRemote: true }).catch(() => undefined);
    }
  }

  /** Статус авторизации OpenCode в изолированном профиле Dev Brain. */
  async getStatus(): Promise<OpenCodeAuthStatus> {
    const now = Date.now();
    if (this.statusCache && this.statusCache.expiresAt > now) {
      return { ...this.statusCache.status };
    }
    if (this.statusInFlight) {
      const status = await this.statusInFlight;
      return { ...status };
    }
    const request = this.loadStatus()
      .catch((): OpenCodeAuthStatus => ({ authorized: false }))
      .then((status) => {
        this.statusCache = { status, expiresAt: Date.now() + 10000 };
        return status;
      });
    this.statusInFlight = request;
    void request.finally(() => {
      if (this.statusInFlight === request) this.statusInFlight = null;
    });
    const status = await request;
    return { ...status };
  }

  private async loadStatus(): Promise<OpenCodeAuthStatus> {
    const workspace = await this.ensureWorkspace();
    const prepared = await this.opencode.prepareEnvironment(workspace, {
      warmLocalModels: false,
      configPath: this.authConfigPath,
    });
    let active = this.pickActiveCredential(
      await this.exportCredentials(prepared.env, workspace),
    );
    if (!active) {
      // В изолированном профиле ещё нет credential — синхронизируем вход,
      // выполненный через глобальный CLI (`opencode auth login`).
      const synced = await this.opencode.ensureGlobalAuth(prepared.env, workspace);
      if (synced) {
        active = this.pickActiveCredential(
          await this.exportCredentials(prepared.env, workspace),
        );
      }
    }
    if (!active) return { authorized: false };
    const account = this.buildAccount(active);
    return account ? { authorized: true, account } : { authorized: true };
  }

  private pickActiveCredential(credentials: JsonRecord[]): JsonRecord | null {
    const opencodeCredentials = credentials.filter(
      (entry) =>
        entry.integrationID === undefined ||
        entry.integrationID === null ||
        entry.integrationID === INTEGRATION_ID,
    );
    return (
      [...opencodeCredentials].reverse().find((entry) => entry.active === true) ??
      null
    );
  }

  private async syncGlobalAuthToIsolated(): Promise<void> {
    const workspace = await this.ensureWorkspace();
    const prepared = await this.opencode.prepareEnvironment(workspace, {
      warmLocalModels: false,
      configPath: this.authConfigPath,
    });
    await this.opencode.ensureGlobalAuth(prepared.env, workspace);
  }

  /** Запускает OAuth-вход (или возвращает уже активную попытку). */
  async start(): Promise<OpenCodeAuthAttemptInfo> {
    if (this.attempt) {
      const existing = this.attempt;
      const serverAlive =
        existing.server.child.exitCode === null && !existing.server.child.killed;
      if (Date.now() < existing.time.expires && serverAlive) {
        if (!existing.browserOpened) {
          existing.browserOpened = await openUrlInSystemBrowser(existing.url);
        }
        return this.toInfo(existing);
      }
      await this.stopAttempt(existing, { cancelRemote: true }).catch(() => undefined);
    }

    let server: OpencodeServerHandle | null = null;
    let cwd = '';
    try {
      cwd = await this.createSessionDir();
      // Глобальный профиль OpenCode: без изолированных XDG-переменных Dev Brain.
      const globalEnv: NodeJS.ProcessEnv = { ...process.env };
      const bin = this.opencode.resolveBinary();
      server = await this.opencode.startOpencodeServer(bin, cwd, globalEnv, 20000);
      await this.waitForIntegration(server);
      const initialCredentialIds = await this.fetchCredentialIds(server);

      const payload = await this.requestJson(
        server,
        `/api/integration/${INTEGRATION_ID}/connect/oauth`,
        'POST',
        { methodID: DEVICE_METHOD_ID },
      );
      const data = this.unwrapData(payload);
      const attemptID = stringField(data, 'attemptID');
      const url = stringField(data, 'url');
      if (!attemptID || !url) {
        throw new Error('OpenCode не вернул данные для входа');
      }
      const modeValue = stringField(data, 'mode');
      const mode: 'auto' | 'code' = modeValue === 'code' ? 'code' : 'auto';
      const instructions =
        typeof data.instructions === 'string' ? data.instructions.trim() : '';
      const time = this.parseTime(data.time);
      const notice =
        typeof data.notice === 'string' && data.notice.trim()
          ? data.notice.trim()
          : undefined;

      const session: AuthAttemptSession = {
        attemptID,
        url,
        instructions,
        mode,
        ...(data.paste === true ? { paste: true } : {}),
        ...(notice ? { notice } : {}),
        time,
        browserOpened: false,
        server,
        cwd,
        initialCredentialIds,
        expiresTimer: null,
      };
      session.browserOpened = await openUrlInSystemBrowser(url);
      this.scheduleExpiry(session);
      this.attempt = session;
      return this.toInfo(session);
    } catch (error) {
      if (server) {
        await this.stopServer(server, cwd);
      } else if (cwd) {
        await fs.rm(cwd, { recursive: true, force: true }).catch(() => undefined);
      }
      if (error instanceof HttpException) throw error;
      console.warn(
        '[opencode-auth] не удалось запустить вход:',
        error instanceof Error ? error.message : String(error),
      );
      throw new BadGatewayException(
        'Не удалось запустить вход в OpenCode. Проверьте, что OpenCode установлен, и попробуйте ещё раз.',
      );
    }
  }

  /** Опрос статуса попытки входа; при `complete` завершает вход и синхронизирует credential. */
  async getAttemptStatus(attemptID: string): Promise<OpenCodeAuthAttemptState> {
    const session = this.attempt;
    if (!session || session.attemptID !== attemptID) {
      throw new NotFoundException(
        'Попытка входа не найдена или истекла. Начните вход заново.',
      );
    }
    if (Date.now() >= session.time.expires) {
      await this.stopAttempt(session, { cancelRemote: true });
      return {
        attemptID,
        status: 'expired',
        message: 'Время ожидания входа истекло. Начните вход заново.',
        time: session.time,
      };
    }

    let payload: unknown;
    try {
      payload = await this.requestJson(
        session.server,
        `/api/integration/${INTEGRATION_ID}/connect/oauth/${encodeURIComponent(attemptID)}`,
        'GET',
      );
    } catch (error) {
      if (error instanceof OpencodeAuthApiError && error.status === 404) {
        await this.stopAttempt(session, { cancelRemote: false });
        return {
          attemptID,
          status: 'expired',
          message: 'Попытка входа истекла. Начните вход заново.',
          time: session.time,
        };
      }
      await this.stopAttempt(session, { cancelRemote: false });
      return {
        attemptID,
        status: 'failed',
        message: 'OpenCode недоступен во время входа. Попробуйте ещё раз.',
        time: session.time,
      };
    }

    const data = this.unwrapData(payload);
    const status = stringField(data, 'status');
    const time = this.parseTime(data.time, session.time);

    if (status === 'pending') {
      return { attemptID, status: 'pending', time };
    }
    if (status === 'complete') {
      return this.finishSuccessfulLogin(session, time);
    }
    await this.stopAttempt(session, { cancelRemote: false });
    if (status === 'expired') {
      return {
        attemptID,
        status: 'expired',
        message: 'Время ожидания входа истекло. Начните вход заново.',
        time,
      };
    }
    return {
      attemptID,
      status: 'failed',
      message: 'Вход в OpenCode не выполнен. Попробуйте ещё раз.',
      time,
    };
  }

  /** Завершение OAuth-попытки кодом (`mode: code` или `paste: true`). */
  async complete(attemptID: string, code: string): Promise<OpenCodeAuthAttemptState> {
    const trimmed = typeof code === 'string' ? code.trim() : '';
    if (!trimmed) {
      throw new BadRequestException('Введите код подтверждения');
    }
    const session = this.attempt;
    if (!session || session.attemptID !== attemptID) {
      throw new NotFoundException(
        'Попытка входа не найдена или истекла. Начните вход заново.',
      );
    }
    if (Date.now() >= session.time.expires) {
      await this.stopAttempt(session, { cancelRemote: true });
      throw new BadRequestException(
        'Время ожидания входа истекло. Начните вход заново.',
      );
    }

    try {
      await this.requestJson(
        session.server,
        `/api/integration/${INTEGRATION_ID}/connect/oauth/${encodeURIComponent(attemptID)}/complete`,
        'POST',
        { code: trimmed },
      );
    } catch (error) {
      if (error instanceof OpencodeAuthApiError) {
        if (error.status === 404) {
          await this.stopAttempt(session, { cancelRemote: false });
          throw new NotFoundException(
            'Попытка входа истекла. Начните вход заново.',
          );
        }
        if (error.status === 400 || error.status === 422) {
          throw new BadRequestException(
            'Неверный или просроченный код подтверждения.',
          );
        }
        throw new BadGatewayException(
          'Не удалось завершить вход в OpenCode. Попробуйте ещё раз.',
        );
      }
      throw new BadGatewayException(
        'OpenCode недоступен во время входа. Попробуйте ещё раз.',
      );
    }
    return this.getAttemptStatus(attemptID);
  }

  /** Best-effort отмена попытки входа и остановка локального сервера. */
  async cancel(attemptID: string): Promise<void> {
    const session = this.attempt;
    if (!session || session.attemptID !== attemptID) return;
    await this.stopAttempt(session, { cancelRemote: true }).catch(() => undefined);
  }

  /** Повторное открытие ссылки входа в системном браузере. */
  async openBrowser(
    attemptID: string,
  ): Promise<{ opened: boolean; url: string }> {
    const session = this.attempt;
    if (!session || session.attemptID !== attemptID) {
      throw new NotFoundException(
        'Попытка входа не найдена или истекла. Начните вход заново.',
      );
    }
    if (Date.now() >= session.time.expires) {
      await this.stopAttempt(session, { cancelRemote: true });
      throw new BadRequestException(
        'Время ожидания входа истекло. Начните вход заново.',
      );
    }
    const opened = await openUrlInSystemBrowser(session.url);
    if (opened) session.browserOpened = true;
    return { opened, url: session.url };
  }

  private async finishSuccessfulLogin(
    session: AuthAttemptSession,
    time: { created: number; expires: number },
  ): Promise<OpenCodeAuthAttemptState> {
    try {
      await this.activateNewCredential(session);
    } catch {
      // Активация best-effort: если OpenCode уже активировал credential, это не нужно.
    }
    const { attemptID } = session;
    await this.stopAttempt(session, { cancelRemote: true }).catch(() => undefined);

    if (this.statusInFlight) {
      await this.statusInFlight.catch(() => undefined);
    }
    this.opencode.resetAuthSyncCache();
    this.statusCache = null;
    await this.syncGlobalAuthToIsolated().catch(() => undefined);
    let status = await this.getStatus();
    if (!status.authorized) {
      this.opencode.resetAuthSyncCache();
      this.statusCache = null;
      await this.syncGlobalAuthToIsolated().catch(() => undefined);
      status = await this.getStatus();
    }
    if (!status.authorized) {
      return {
        attemptID,
        status: 'failed',
        message:
          'Вход выполнен, но авторизация не применилась к профилю OpenCode. Попробуйте войти ещё раз.',
        time,
      };
    }
    return {
      attemptID,
      status: 'complete',
      time,
      authorized: true,
      ...(status.account ? { account: status.account } : {}),
    };
  }

  private async activateNewCredential(session: AuthAttemptSession): Promise<void> {
    const entries = (await this.fetchCredentialEntries(session.server)).filter(
      (entry) =>
        typeof entry.integrationID !== 'string' ||
        entry.integrationID === INTEGRATION_ID,
    );
    const fresh = entries.filter(
      (entry) => !session.initialCredentialIds.has(String(entry.id ?? '')),
    );
    let target =
      fresh.find((entry) => entry.active === true) ??
      fresh[fresh.length - 1] ??
      null;
    if (!target && !entries.some((entry) => entry.active === true)) {
      target = entries[entries.length - 1] ?? null;
    }
    if (
      target &&
      target.active !== true &&
      typeof target.id === 'string' &&
      target.id
    ) {
      await this.requestJson(
        session.server,
        `/api/credential/${encodeURIComponent(target.id)}/activate`,
        'POST',
        undefined,
        10000,
      );
    }
  }

  private async waitForIntegration(server: OpencodeServerHandle): Promise<void> {
    const deadline = Date.now() + 15000;
    for (;;) {
      try {
        const payload = await this.requestJson(
          server,
          `/api/integration/${INTEGRATION_ID}`,
          'GET',
          undefined,
          5000,
        );
        const data = this.unwrapData(payload);
        if (stringField(data, 'id') === INTEGRATION_ID) return;
      } catch {
        // Интеграции регистрируются асинхронно после старта сервера.
      }
      if (server.child.exitCode !== null || server.child.killed) {
        throw new Error('OpenCode сервер завершился до готовности интеграций');
      }
      if (Date.now() >= deadline) {
        throw new Error('Интеграция opencode не стала доступна');
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  private async fetchCredentialEntries(
    server: OpencodeServerHandle,
  ): Promise<JsonRecord[]> {
    const payload = await this.requestJson(server, '/api/credential', 'GET');
    const data = isRecord(payload) ? payload.data : undefined;
    return Array.isArray(data) ? data.filter(isRecord) : [];
  }

  private async fetchCredentialIds(
    server: OpencodeServerHandle,
  ): Promise<Set<string>> {
    const entries = await this.fetchCredentialEntries(server);
    const ids = new Set<string>();
    for (const entry of entries) {
      if (typeof entry.id === 'string' && entry.id) ids.add(entry.id);
    }
    return ids;
  }

  private async exportCredentials(
    env: NodeJS.ProcessEnv,
    cwd: string,
  ): Promise<JsonRecord[]> {
    const bin = this.opencode.resolveBinary();
    const exported = await this.opencode.execCapture(
      bin,
      ['--standalone', 'auth', 'export', INTEGRATION_ID],
      cwd,
      env,
      undefined,
      15000,
    );
    if (exported.code !== 0) return [];
    const raw = exported.stdout.trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
    } catch {
      return [];
    }
  }

  private buildAccount(entry: JsonRecord): OpenCodeAuthAccount | undefined {
    const label =
      typeof entry.label === 'string' && entry.label.trim()
        ? entry.label.trim()
        : undefined;
    const value = isRecord(entry.value) ? entry.value : null;
    const metadata =
      value && isRecord(value.metadata) ? value.metadata : null;
    const email =
      metadata && typeof metadata.email === 'string' && metadata.email.trim()
        ? metadata.email.trim()
        : undefined;
    if (!label && !email) return undefined;
    return {
      ...(label ? { label } : {}),
      ...(email ? { email } : {}),
    };
  }

  private async requestJson<T = unknown>(
    server: OpencodeServerHandle,
    endpoint: string,
    method = 'GET',
    body?: unknown,
    timeoutMs = 10000,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${server.baseUrl}${endpoint}`, {
        method,
        headers: {
          Authorization: server.authHeader,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(
        `OpenCode API недоступен: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const raw = await response.text();
    let parsed: unknown = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = raw;
      }
    }
    if (!response.ok) {
      throw new OpencodeAuthApiError(
        this.extractApiError(parsed, response.status),
        response.status,
        parsed,
      );
    }
    return parsed as T;
  }

  private extractApiError(payload: unknown, status: number): string {
    if (typeof payload === 'string' && payload.trim()) return payload.trim();
    if (isRecord(payload)) {
      for (const key of ['message', 'error']) {
        const value = payload[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (isRecord(value) && typeof value.message === 'string' && value.message.trim()) {
          return value.message.trim();
        }
      }
    }
    return `OpenCode API вернул ошибку ${status}`;
  }

  private unwrapData(payload: unknown): JsonRecord {
    if (!isRecord(payload)) return {};
    return isRecord(payload.data) ? payload.data : payload;
  }

  private parseTime(
    raw: unknown,
    fallback?: { created: number; expires: number },
  ): { created: number; expires: number } {
    const record = isRecord(raw) ? raw : {};
    const createdRaw = Number(record.created);
    const expiresRaw = Number(record.expires);
    const created = Number.isFinite(createdRaw)
      ? createdRaw
      : (fallback?.created ?? Date.now());
    const expires = Number.isFinite(expiresRaw)
      ? expiresRaw
      : (fallback?.expires ?? created + DEFAULT_ATTEMPT_TTL_MS);
    return { created, expires };
  }

  private toInfo(session: AuthAttemptSession): OpenCodeAuthAttemptInfo {
    return {
      attemptID: session.attemptID,
      url: session.url,
      instructions: session.instructions,
      mode: session.mode,
      ...(session.paste ? { paste: true } : {}),
      ...(session.notice ? { notice: session.notice } : {}),
      time: { ...session.time },
      browserOpened: session.browserOpened,
    };
  }

  private async ensureWorkspace(): Promise<string> {
    await fs.mkdir(this.authWorkspace, { recursive: true });
    return this.authWorkspace;
  }

  private async createSessionDir(): Promise<string> {
    const dir = path.join(this.tempRoot, `session-${randomUUID()}`);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  private scheduleExpiry(session: AuthAttemptSession): void {
    const delay = Math.min(
      Math.max(0, session.time.expires - Date.now() + 2000),
      2_147_483_000,
    );
    const timer = setTimeout(() => {
      if (this.attempt?.attemptID !== session.attemptID) return;
      void this.stopAttempt(session, { cancelRemote: true }).catch(() => undefined);
    }, delay);
    timer.unref?.();
    session.expiresTimer = timer;
  }

  private async stopAttempt(
    session: AuthAttemptSession,
    options: { cancelRemote?: boolean } = {},
  ): Promise<void> {
    if (session.expiresTimer) {
      clearTimeout(session.expiresTimer);
      session.expiresTimer = null;
    }
    if (this.attempt?.attemptID === session.attemptID) {
      this.attempt = null;
    }
    if (options.cancelRemote) {
      try {
        await this.requestJson(
          session.server,
          `/api/integration/${INTEGRATION_ID}/connect/oauth/${encodeURIComponent(session.attemptID)}`,
          'DELETE',
          undefined,
          2500,
        );
      } catch {
        // попытка уже завершена/истекла или сервер остановлен
      }
    }
    await this.stopServer(session.server, session.cwd);
  }

  private async stopServer(
    server: OpencodeServerHandle,
    cwd?: string,
  ): Promise<void> {
    const child = server.child;
    if (child && child.exitCode === null && !child.killed) {
      await new Promise<void>((resolve) => {
        let done = false;
        let timer: NodeJS.Timeout | null = null;
        const finish = () => {
          if (done) return;
          done = true;
          if (timer) clearTimeout(timer);
          child.removeListener('exit', finish);
          resolve();
        };
        timer = setTimeout(finish, 1500);
        timer.unref?.();
        child.once('exit', finish);
        try {
          child.kill();
        } catch {
          finish();
          return;
        }
        if (child.exitCode !== null) finish();
      });
    }
    if (cwd) {
      await fs.rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
