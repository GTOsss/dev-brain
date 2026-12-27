import { Injectable } from '@nestjs/common';
import type { GatewaySession } from './gateway-session';

/**
 * Реестр активных LSP-сессий по проектам. Нужен AI-сервису, чтобы видеть
 * несохранённые буферы редактора через живую сессию.
 */
@Injectable()
export class LanguageSessionRegistry {
  private readonly sessions = new Map<string, Set<GatewaySession>>();

  register(projectId: string, session: GatewaySession) {
    let set = this.sessions.get(projectId);
    if (!set) {
      set = new Set();
      this.sessions.set(projectId, set);
    }
    set.add(session);
  }

  unregister(projectId: string, session: GatewaySession) {
    const set = this.sessions.get(projectId);
    if (!set) return;
    set.delete(session);
    if (set.size === 0) this.sessions.delete(projectId);
  }

  getSession(projectId: string): GatewaySession | null {
    const set = this.sessions.get(projectId);
    if (!set || set.size === 0) return null;
    return Array.from(set)[0];
  }

  getSessionWithDocument(projectId: string, uri: string): GatewaySession | null {
    const set = this.sessions.get(projectId);
    if (!set) return null;
    for (const session of set) {
      if (session.hasDocument(uri)) return session;
    }
    return null;
  }

  list(projectId: string): GatewaySession[] {
    return Array.from(this.sessions.get(projectId) ?? []);
  }
}
