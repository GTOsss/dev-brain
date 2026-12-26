import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { UsersPanel } from '@/modules/admin/components/UsersPanel';

export function AdminPage() {
  return (
    <div className="flex h-full flex-col bg-slate-50 text-slate-900">
      <header className="flex h-14 shrink-0 items-center gap-4 border-b border-slate-200 bg-white px-4 shadow-sm">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
        >
          <ArrowLeft size={16} />
          К рабочей среде
        </Link>
        <div className="text-sm font-semibold text-slate-900">Администрирование</div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl p-6">
          <UsersPanel />
        </div>
      </div>
    </div>
  );
}
