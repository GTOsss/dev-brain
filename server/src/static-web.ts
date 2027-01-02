import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import * as path from 'path';
import * as fs from 'fs';

/**
 * В production NestJS API слушает API_PORT (3001),
 * а собранный React WebUI раздаётся на WEB_PORT (5173) с проксированием API и WebSocket.
 */
export function startWebServer(webPort: number, apiPort: number, host?: string) {
  const app = express();
  const distDir = path.resolve(__dirname, '..', '..', 'web', 'dist');
  const indexPath = path.join(distDir, 'index.html');

  app.use(
    ['/api', '/socket.io', '/ws'],
    createProxyMiddleware({
      target: `http://127.0.0.1:${apiPort}`,
      changeOrigin: true,
      ws: true,
    }),
  );

  app.use(express.static(distDir));

  app.use((_req, res) => {
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath);
    } else {
      res.status(503).send('WebUI не собран. Выполните: npm run build');
    }
  });

  return new Promise<void>((resolve, reject) => {
    const callback = () => {
      console.log(`[web] WebUI доступен: http://${host || 'localhost'}:${webPort}`);
      resolve();
    };
    const server = host ? app.listen(webPort, host, callback) : app.listen(webPort, callback);
    server.on('error', reject);
  });
}
