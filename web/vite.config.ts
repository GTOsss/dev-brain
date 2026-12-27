import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// На Windows `localhost` может резолвиться в ::1, из-за чего прокси Vite
// периодически получает EACCES/ECONNRESET при подключении к API. Явный
// 127.0.0.1 исключает неоднозначность IPv4/IPv6.
const apiTarget = (
  process.env.VITE_API_URL || 'http://127.0.0.1:3001'
).replace(/\/\/localhost(?=[:/]|$)/i, '//127.0.0.1');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    // Workspace-пакет отдаёт ESM-обёртку над CJS: без предсборки Vite
    // раздаёт index.cjs как есть, и импорт default в index.mjs падает.
    include: ['@ai-ide/language-core'],
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/, /packages[\\/]language-core/],
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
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
});
