import { FormEvent, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuthStore } from '@/modules/auth/store';
import { FloatingInput } from '@/shared/ui/FloatingInput';

export function LoginPage() {
  const { token, user, login, loading, error } = useAuthStore();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');

  if (token && user) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await login(username, password);
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-4">
      <form
        className="flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-slate-700/60 bg-slate-900/90 p-8 shadow-2xl shadow-black/40 backdrop-blur"
        onSubmit={submit}
      >
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Dev Brain</h1>
          <p className="mt-1 text-sm text-slate-400">
            Среда разработчика с AI-ассистентом на базе OpenCode harness
          </p>
        </div>

        <FloatingInput
          label="Логин"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoFocus
        />

        <FloatingInput
          label="Пароль"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="admin"
        />

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-950/50 px-3 py-2 text-sm text-red-300">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="mt-1 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-60"
        >
          {loading ? 'Вход…' : 'Войти'}
        </button>
      </form>
    </div>
  );
}
