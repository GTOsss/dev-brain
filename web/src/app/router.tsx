import { Navigate, Route, Routes } from 'react-router-dom';
import { LoginPage } from '@/modules/auth';
import { AdminPage } from '@/modules/admin';
import { WorkspacePage } from '@/modules/workspace';
import { AppLayout } from '@/app/layout/AppLayout';
import { RequireAdmin, RequireAuth } from '@/app/routes/guards';

export function AppRouter() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />

      <Route element={<RequireAuth />}>
        <Route element={<RequireAdmin />}>
          <Route path="/admin" element={<AdminPage />} />
        </Route>
        <Route element={<AppLayout />}>
          <Route index element={<WorkspacePage />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
