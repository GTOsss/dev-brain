import { useEffect } from 'react';
import { useAuthStore } from '@/modules/auth';
import { useProjectsStore } from '@/modules/projects';
import { useSessionsStore } from '@/modules/sessions';
import { useOpenCodeAuthStore } from '@/modules/opencode-auth';
import { AppRouter } from '@/app/router';

export function App() {
  const token = useAuthStore((s) => s.token);
  const initialized = useAuthStore((s) => s.initialized);
  const init = useAuthStore((s) => s.init);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (token) {
      void useProjectsStore.getState().load();
      void useSessionsStore.getState().loadHarnessPresets();
      void useOpenCodeAuthStore.getState().refreshStatus();
    } else {
      useProjectsStore.getState().reset();
      useSessionsStore.getState().reset();
      useOpenCodeAuthStore.getState().reset();
    }
  }, [token]);

  useEffect(() => {
    if (token) {
      useSessionsStore.getState().connect(token);
    } else {
      useSessionsStore.getState().disconnect();
    }
    return () => {
      useSessionsStore.getState().disconnect();
    };
  }, [token]);

  if (!initialized) {
    return (
      <div className="flex h-full items-center justify-center bg-[#1e1f22] text-sm text-slate-400">
        Загрузка…
      </div>
    );
  }

  return <AppRouter />;
}
