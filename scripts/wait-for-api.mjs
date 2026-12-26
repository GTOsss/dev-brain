const url = process.env.API_HEALTH_URL || 'http://localhost:3001/api/health';
const timeoutMs = Number(process.env.API_WAIT_TIMEOUT_MS || 120000);
const startedAt = Date.now();

async function wait() {
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        console.log(`[wait-for-api] API готов: ${url}`);
        return;
      }
    } catch {
      // сервер ещё компилируется/подключается к БД
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.error(`[wait-for-api] Не дождались API по адресу ${url} за ${timeoutMs} мс`);
  process.exit(1);
}

wait();
