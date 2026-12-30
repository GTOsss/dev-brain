import { Injectable } from '@nestjs/common';

export type ProviderStatusValue = 'missing' | 'starting' | 'ready' | 'error' | 'stopped';

export interface ProviderStatusEntry {
  projectId: string;
  packId: string;
  providerId: string;
  status: ProviderStatusValue;
  message?: string;
  languageIds: string[];
  updatedAt: number;
}

type StatusListener = (entry: ProviderStatusEntry) => void;

/**
 * Статусы провайдеров (языковых серверов) по проектам.
 * Используется реестром (матрица возможностей) и шлюзом (нотификации dev-brain/languageStatus).
 */
@Injectable()
export class ProviderStatusService {
  private readonly statuses = new Map<string, ProviderStatusEntry>();
  private readonly listeners = new Map<string, Set<StatusListener>>();

  private key(projectId: string, packId: string, providerId: string) {
    return `${projectId}:${packId}:${providerId}`;
  }

  set(entry: Omit<ProviderStatusEntry, 'updatedAt'>) {
    const full: ProviderStatusEntry = { ...entry, updatedAt: Date.now() };
    this.statuses.set(this.key(entry.projectId, entry.packId, entry.providerId), full);
    const listeners = this.listeners.get(entry.projectId);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(full);
        } catch {
          // слушатель не должен ломать обновление статуса
        }
      }
    }
  }

  get(projectId: string, packId: string, providerId: string): ProviderStatusEntry | undefined {
    return this.statuses.get(this.key(projectId, packId, providerId));
  }

  listForProject(projectId: string): ProviderStatusEntry[] {
    const prefix = `${projectId}:`;
    return Array.from(this.statuses.entries())
      .filter(([key]) => key.startsWith(prefix))
      .map(([, value]) => value);
  }

  clearProject(projectId: string) {
    const prefix = `${projectId}:`;
    for (const key of Array.from(this.statuses.keys())) {
      if (key.startsWith(prefix)) this.statuses.delete(key);
    }
  }

  subscribe(projectId: string, listener: StatusListener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) {
      set = new Set();
      this.listeners.set(projectId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(projectId);
    };
  }
}
