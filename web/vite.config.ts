import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const webDir = fileURLToPath(new URL('.', import.meta.url));
const rootDir = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig(({ mode }) => {
  const webEnv = loadEnv(mode, webDir, '');
  const rootEnv = loadEnv(mode, rootDir, '');
  const configuredApiUrl = (
    process.env.VITE_API_URL ||
    webEnv.VITE_API_URL ||
    rootEnv.VITE_API_URL ||
    ''
  ).trim();

  // На Windows `localhost` может резолвиться в ::1, из-за чего прокси Vite
  // периодически получает EACCES/ECONNRESET при подключении к API. Явный
  // 127.0.0.1 исключает неоднозначность IPv4/IPv6.
  // Этот же адрес API используется desktop-сборкой Tauri для прямых запросов.
  const apiTarget = (configuredApiUrl || 'http://127.0.0.1:3001').replace(
    /\/\/localhost(?=[:/]|$)/i,
    '//127.0.0.1',
  );

  return {
    plugins: [react(), tailwindcss()],
    clearScreen: false,
    envPrefix: ['VITE_', 'TAURI_ENV_*'],
    define: configuredApiUrl
      ? { 'import.meta.env.VITE_API_URL': JSON.stringify(configuredApiUrl) }
      : undefined,
    optimizeDeps: {
      // Workspace-пакет отдаёт ESM-обёртку над CJS: без предсборки Vite
      // раздаёт index.cjs как есть, и импорт default в index.mjs падает.
      include: ['@dev-brain/language-core'],
    },
    build: {
      commonjsOptions: {
        include: [/node_modules/, /packages[\\/]language-core/],
      },
    },
    resolve: {
      // Workspace-пакеты подключены через junction/symlink в node_modules.
      // Без preserveSymlinks Vite резолвит их в packages/... (вне node_modules),
      // считает linked-пакетом и не предсобирает optimizeDeps.include.
      preserveSymlinks: true,
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      watch: {
        ignored: ['**/src-tauri/**'],
      },
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
        },
        '/socket.io': {
          target: apiTarget,
          ws: true,
          changeOrigin: true,
        },
        '/ws': {
          target: apiTarget,
          ws: true,
          changeOrigin: true,
        },
      },
    },
  };
});
