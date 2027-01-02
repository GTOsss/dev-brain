import { spawn } from 'child_process';

/**
 * Открывает http/https-ссылку в системном браузере по умолчанию.
 * Процесс запускается без shell, поэтому URL не может стать shell-командой.
 * Ошибки запуска не бросаются: UI в любом случае показывает ссылку для
 * ручного открытия.
 */
export function openUrlInSystemBrowser(rawUrl: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return Promise.resolve(false);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return Promise.resolve(false);
  }
  const url = parsed.toString();

  let command: string;
  let args: string[];
  if (process.platform === 'win32') {
    command = 'rundll32.exe';
    args = ['url.dll,FileProtocolHandler', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      const child = spawn(command, args, {
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.once('error', () => finish(false));
      child.once('spawn', () => {
        try {
          child.unref();
        } catch {
          // ignore
        }
        finish(true);
      });
      const timer = setTimeout(() => finish(true), 500);
      timer.unref?.();
    } catch {
      finish(false);
    }
  });
}
