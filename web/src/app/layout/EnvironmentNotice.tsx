import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '@/shared/api/client';

interface DependencyCheck {
  id: string;
  name: string;
  available: boolean;
  required: boolean;
  binary: string;
  version: string | null;
  message: string;
  installHint: string;
}

interface SystemDependencies {
  desktop: boolean;
  dockerRequired: boolean;
  dependencies: DependencyCheck[];
}

/** Понятное предупреждение в UI, если Git или OpenCode CLI не найдены. */
export function EnvironmentNotice() {
  const [missing, setMissing] = useState<DependencyCheck[]>([]);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<SystemDependencies>('/system/dependencies')
      .then((data) => {
        if (cancelled) return;
        setMissing((data.dependencies ?? []).filter((dep) => !dep.available));
      })
      .catch(() => {
        // Проверка окружения не должна мешать работе приложения.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (dismissed || missing.length === 0) return null;

  return (
    <div
      data-environment-notice="true"
      className="pointer-events-auto fixed right-3 top-3 z-[120] flex max-w-md flex-col gap-2 rounded-lg border border-amber-500/50 bg-[#2b2d30]/95 p-3 text-xs text-amber-100 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="font-semibold text-amber-200">Не найдены внешние зависимости</div>
        <button
          type="button"
          data-environment-notice-dismiss="true"
          aria-label="Скрыть уведомление"
          onClick={() => setDismissed(true)}
          className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white"
        >
          <X size={14} />
        </button>
      </div>
      {missing.map((dep) => (
        <div key={dep.id} data-dependency-missing={dep.id} className="flex flex-col gap-1">
          <div>{dep.message}</div>
          <div className="text-amber-200/70">{dep.installHint}</div>
        </div>
      ))}
    </div>
  );
}
