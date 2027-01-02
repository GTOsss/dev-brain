import { FormEvent, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuthStore } from '@/modules/auth/store';
import { api, ApiError } from '@/shared/api/client';
import { FloatingInput } from '@/shared/ui/FloatingInput';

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

interface SetupStatus {
  needsSetup: boolean;
  desktop: boolean;
  platform: string;
  dockerRequired: boolean;
  database: { driver: string; path: string };
  dataDir: string;
  dependencies: DependencyCheck[];
}

export function LoginPage() {
  const { token, user, login, loading, error } = useAuthStore();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<SetupStatus>('/setup/status')
      .then((status) => {
        if (!cancelled) setSetupStatus(status);
      })
      .catch(() => {
        // В старых версиях backend эндпоинта нет — работаем в обычном режиме входа.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (token && user) return <Navigate to="/" replace />;

  const needsSetup = setupStatus?.needsSetup === true;
  const missingDependencies = (setupStatus?.dependencies ?? []).filter((dep) => !dep.available);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await login(username, password);
  };

  const submitSetup = async (e: FormEvent) => {
    e.preventDefault();
    setSetupError(null);
    if (password !== passwordConfirm) {
      setSetupError('Пароли не совпадают');
      return;
    }
    setSetupLoading(true);
    try {
      await api('/setup/initialize', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      const ok = await login(username, password);
      if (!ok) setSetupError('Администратор создан, но не удалось войти');
    } catch (err) {
      setSetupError(err instanceof ApiError ? err.message : 'Не удалось завершить первичную настройку');
    } finally {
      setSetupLoading(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-4">
      <div className="flex w-full max-w-md flex-col gap-4">
        <form
          data-setup-form={needsSetup ? 'true' : undefined}
          className="flex w-full flex-col gap-4 rounded-2xl border border-slate-700/60 bg-slate-900/90 p-8 shadow-2xl shadow-black/40 backdrop-blur"
          onSubmit={needsSetup ? submitSetup : submit}
        >
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">Dev Brain</h1>
            <p className="mt-1 text-sm text-slate-400">
              {needsSetup
                ? 'Первый запуск: создайте администратора. Данные и конфигурация хранятся в пользовательском каталоге.'
                : 'Среда разработчика с AI-ассистентом на базе OpenCode harness'}
            </p>
          </div>

          <FloatingInput
            label="Логин"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus
          />

          <FloatingInput
            label={needsSetup ? 'Пароль (не короче 6 символов)' : 'Пароль'}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={needsSetup ? 'Придумайте пароль' : 'admin'}
          />

          {needsSetup && (
            <FloatingInput
              label="Повтор пароля"
              type="password"
              value={passwordConfirm}
              onChange={(e) => setPasswordConfirm(e.target.value)}
              placeholder="Повторите пароль"
            />
          )}

          {(needsSetup ? setupError : error) && (
            <div
              data-setup-error="true"
              className="rounded-lg border border-red-500/40 bg-red-950/50 px-3 py-2 text-sm text-red-300"
            >
              {needsSetup ? setupError : error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || setupLoading}
            className="mt-1 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-60"
          >
            {needsSetup
              ? setupLoading
                ? 'Создание…'
                : 'Создать администратора и войти'
              : loading
                ? 'Вход…'
                : 'Войти'}
          </button>
        </form>

        {missingDependencies.length > 0 && (
          <div
            data-setup-dependencies="missing"
            className="flex flex-col gap-2 rounded-2xl border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-100"
          >
            <div className="font-semibold">Проверка окружения</div>
            {missingDependencies.map((dep) => (
              <div key={dep.id} data-dependency-missing={dep.id} className="flex flex-col gap-1">
                <div>{dep.message}</div>
                <div className="text-xs text-amber-200/80">{dep.installHint}</div>
              </div>
            ))}
          </div>
        )}

        {setupStatus && (
          <div className="text-center text-[11px] text-slate-500">
            БД: {setupStatus.database.driver}
            {setupStatus.desktop ? ' · локальный режим без Docker и PostgreSQL' : ''}
          </div>
        )}
      </div>
    </div>
  );
}
