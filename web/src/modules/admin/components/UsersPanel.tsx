import { FormEvent, useEffect, useState } from 'react';
import { api } from '@/shared/api/client';
import { FloatingInput } from '@/shared/ui/FloatingInput';
import type { User } from '@/shared/types';

export function UsersPanel() {
  const [users, setUsers] = useState<User[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      const u = await api<User[]>('/users');
      setUsers(u);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки');
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const createUser = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('/users', {
        method: 'POST',
        body: JSON.stringify({ username, password, displayName: displayName || undefined }),
      });
      setUsername('');
      setPassword('');
      setDisplayName('');
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка создания пользователя');
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="mb-4 text-xl font-bold tracking-tight text-slate-900">Пользователи</h2>
      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}
      <form className="mb-4 flex flex-wrap gap-2" onSubmit={createUser}>
        <FloatingInput
          wrapperClassName="min-w-32 flex-1"
          label="Логин"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <FloatingInput
          wrapperClassName="min-w-32 flex-1"
          label="Имя"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
        />
        <FloatingInput
          wrapperClassName="min-w-36 flex-1"
          label="Пароль (мин. 4)"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button
          type="submit"
          className="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
        >
          Создать
        </button>
      </form>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
            <th className="px-2 py-2">Логин</th>
            <th className="px-2 py-2">Имя</th>
            <th className="px-2 py-2">Роль</th>
            <th className="px-2 py-2" />
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id} className="border-b border-slate-100 last:border-0">
              <td className="px-2 py-2 text-slate-800">{user.username}</td>
              <td className="px-2 py-2 text-slate-600">{user.displayName || '—'}</td>
              <td className="px-2 py-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    user.role === 'admin'
                      ? 'bg-indigo-100 text-indigo-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {user.role}
                </span>
              </td>
              <td className="px-2 py-2 text-right">
                <button
                  onClick={async () => {
                    try {
                      await api(`/users/${user.id}`, { method: 'DELETE' });
                      await reload();
                    } catch (e) {
                      setError(e instanceof Error ? e.message : 'Ошибка удаления');
                    }
                  }}
                  className="rounded px-2 py-1 text-xs font-medium text-red-600 transition hover:bg-red-50"
                >
                  Удалить
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
