import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MAX_ATTACHMENT_SIZE_BYTES,
  collectTransferFiles,
  formatAttachmentSize,
  resolveAttachmentKind,
  sanitizeAttachmentName,
  validateAttachmentCandidate,
} from '../../web/src/modules/sessions/attachments.ts';
import {
  ATTACHMENT_TTL_MS,
  MAX_ATTACHMENT_BYTES,
  buildContentDisposition,
  decodeAttachmentBase64,
  isAttachmentUuid,
  resolveResponseContentType,
  validateAttachmentCandidate as validateServerCandidate,
} from '../src/sessions/session-attachment.rules.ts';
import { SessionAttachmentsService } from '../src/sessions/session-attachments.service.ts';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

function badRequestStatus(error) {
  return error?.getStatus?.() ?? error?.status ?? null;
}

test('formatAttachmentSize: байты, КБ и МБ', () => {
  assert.equal(formatAttachmentSize(0), '0 Б');
  assert.equal(formatAttachmentSize(-5), '0 Б');
  assert.equal(formatAttachmentSize(512), '512 Б');
  assert.equal(formatAttachmentSize(1536), '1,5 КБ');
  assert.equal(formatAttachmentSize(1024 * 1024), '1 МБ');
  assert.equal(formatAttachmentSize(MAX_ATTACHMENT_SIZE_BYTES), '20 МБ');
});

test('валидация вложений: поддерживаемые типы, размер и ошибки', () => {
  const png = validateAttachmentCandidate({ name: 'screen.png', mime: 'image/png', size: 1024 });
  assert.equal(png.ok, true);
  assert.equal(png.kind, 'image');
  assert.equal(png.mime, 'image/png');

  const jpgNoMime = validateAttachmentCandidate({ name: 'photo.JPG', mime: '', size: 2048 });
  assert.equal(jpgNoMime.ok, true);
  assert.equal(jpgNoMime.kind, 'image');
  assert.equal(jpgNoMime.mime, 'image/jpeg');

  for (const [name, mime] of [
    ['a.gif', 'image/gif'],
    ['a.webp', 'image/webp'],
    ['doc.pdf', 'application/pdf'],
    ['notes.md', ''],
    ['data.json', 'application/json'],
    ['main.ts', ''],
  ]) {
    const result = validateAttachmentCandidate({ name, mime, size: 10 });
    assert.equal(result.ok, true, `${name} должен приниматься`);
  }
  assert.equal(resolveAttachmentKind('notes.md', ''), 'text');
  assert.equal(resolveAttachmentKind('doc.pdf', ''), 'pdf');

  const svg = validateAttachmentCandidate({ name: 'x.svg', mime: 'image/svg+xml', size: 10 });
  assert.deepEqual([svg.ok, svg.code, svg.error], [false, 'unsupported', 'Формат файла не поддерживается']);

  const svgByExt = validateAttachmentCandidate({ name: 'x.svg', mime: '', size: 10 });
  assert.equal(svgByExt.ok, false);

  const exe = validateAttachmentCandidate({ name: 'x.exe', mime: 'application/x-msdownload', size: 10 });
  assert.deepEqual([exe.ok, exe.code], [false, 'unsupported']);

  const empty = validateAttachmentCandidate({ name: 'empty.txt', mime: 'text/plain', size: 0 });
  assert.deepEqual([empty.ok, empty.code, empty.error], [false, 'empty', 'Файл пустой']);

  const large = validateAttachmentCandidate({
    name: 'big.png',
    mime: 'image/png',
    size: MAX_ATTACHMENT_SIZE_BYTES + 1,
  });
  assert.deepEqual([large.ok, large.code], [false, 'too_large']);
  assert.match(large.error, /20/);

  // Те же правила на сервере.
  for (const input of [
    { name: 'screen.png', mime: 'image/png', size: 1024 },
    { name: 'x.svg', mime: 'image/svg+xml', size: 10 },
    { name: 'x.exe', mime: 'application/x-msdownload', size: 10 },
    { name: 'empty.txt', mime: 'text/plain', size: 0 },
    { name: 'big.png', mime: 'image/png', size: MAX_ATTACHMENT_BYTES + 1 },
  ]) {
    const web = validateAttachmentCandidate(input);
    const server = validateServerCandidate(input);
    assert.equal(web.ok, server.ok, input.name);
    if (!web.ok) {
      assert.equal(web.code, server.code, input.name);
      assert.equal(web.error, server.error, input.name);
    }
  }
});

test('sanitizeAttachmentName: путь и спецсимволы не попадают в имя', () => {
  assert.equal(sanitizeAttachmentName('../../evil.png'), 'evil.png');
  assert.equal(sanitizeAttachmentName('C:\\temp\\dir\\file.txt'), 'file.txt');
  assert.equal(sanitizeAttachmentName('..'), 'file');
  assert.equal(sanitizeAttachmentName(''), 'file');
  assert.ok(!sanitizeAttachmentName('bad\r\nname.txt').includes('\n'));
});

test('collectTransferFiles: берёт files, иначе items с kind=file', () => {
  const file = { name: 'a.png' };
  assert.deepEqual(collectTransferFiles({ files: [file], items: [] }), [file]);
  const fromItems = collectTransferFiles({
    files: [],
    items: [
      { kind: 'string' },
      { kind: 'file', getAsFile: () => file },
    ],
  });
  assert.deepEqual(fromItems, [file]);
  assert.deepEqual(collectTransferFiles(null), []);
});

test('Content-Disposition: inline только для картинок и PDF; опасные типы — attachment', () => {
  const image = buildContentDisposition('screen shot.png', 'image');
  assert.match(image, /^inline; /);
  assert.match(image, /filename\*=UTF-8''screen%20shot\.png/);

  const pdf = buildContentDisposition('документ.pdf', 'pdf');
  assert.match(pdf, /^inline; /);
  assert.match(pdf, /filename\*=UTF-8''%D0%B4%D0%BE%D0%BA%D1%83%D0%BC%D0%B5%D0%BD%D1%82\.pdf/);

  const html = buildContentDisposition('page.html', 'text');
  assert.match(html, /^attachment; /);
  assert.ok(!html.includes('\r') && !html.includes('\n'));

  const file = buildContentDisposition('archive.bin', 'file');
  assert.match(file, /^attachment; /);

  const quoted = buildContentDisposition('a"b\\c.txt', 'text');
  assert.match(quoted, /filename="a_b_c\.txt"/);
  assert.ok(!quoted.includes('a"b'));
});

test('resolveResponseContentType: только валидный MIME-заголовок', () => {
  assert.equal(
    resolveResponseContentType({ id: '1', name: 'a.png', mime: 'IMAGE/PNG', size: 1, kind: 'image' }),
    'image/png',
  );
  assert.equal(
    resolveResponseContentType({ id: '1', name: 'a', mime: 'text/html\r\nX: y', size: 1, kind: 'text' }),
    'application/octet-stream',
  );
  assert.equal(isAttachmentUuid(SESSION_A), true);
  assert.equal(isAttachmentUuid('../x'), false);
});

test('decodeAttachmentBase64: data-URL, ошибки и лимит 20 МиБ', () => {
  assert.equal(decodeAttachmentBase64(Buffer.from('hello').toString('base64')).toString(), 'hello');
  assert.equal(
    decodeAttachmentBase64(`data:text/plain;base64,${Buffer.from('hi').toString('base64')}`).toString(),
    'hi',
  );
  assert.throws(() => decodeAttachmentBase64(''), (error) => badRequestStatus(error) === 400);
  assert.throws(
    () => decodeAttachmentBase64('not base64!!!'),
    (error) => badRequestStatus(error) === 400,
  );

  const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 1);
  assert.throws(
    () => decodeAttachmentBase64(big.toString('base64')),
    (error) => badRequestStatus(error) === 413,
  );
});

test('SessionAttachmentsService: хранение вне проекта, проверка владельца сессии и TTL', async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-attachments-'));
  try {
    const service = new SessionAttachmentsService({ getDataDir: () => dataDir });
    const base64 = Buffer.from('hello attachment').toString('base64');
    const saved = await service.saveAttachment(SESSION_A, {
      name: '../../screen.png',
      mime: 'image/png',
      dataBase64: base64,
    });
    assert.equal(saved.name, 'screen.png');
    assert.equal(saved.sessionId, SESSION_A);
    assert.equal(saved.kind, 'image');
    assert.equal(saved.size, Buffer.byteLength('hello attachment'));

    const attachmentDir = path.join(dataDir, 'session-attachments', SESSION_A, saved.id);
    assert.equal(existsSync(path.join(attachmentDir, 'content')), true);
    assert.equal(existsSync(path.join(attachmentDir, 'meta.json')), true);
    assert.equal(existsSync(path.join(dataDir, 'session-attachments', '..', '..', 'screen.png')), false);

    const listed = await service.listAttachments(SESSION_A);
    assert.deepEqual(listed, [
      { id: saved.id, name: 'screen.png', mime: 'image/png', size: saved.size, kind: 'image' },
    ]);
    assert.deepEqual(await service.listAttachments(SESSION_B), []);

    const loaded = await service.getAttachment(SESSION_A, saved.id);
    assert.equal(loaded.buffer.toString(), 'hello attachment');
    assert.equal(loaded.meta.name, 'screen.png');
    await assert.rejects(
      () => service.getAttachment(SESSION_B, saved.id),
      (error) => badRequestStatus(error) === 404,
    );
    await assert.rejects(
      () => service.getAttachment(SESSION_A, '../../etc/passwd'),
      (error) => badRequestStatus(error) === 404,
    );

    const resolved = await service.resolveForSend(SESSION_A, [saved.id]);
    assert.equal(resolved.metas.length, 1);
    assert.equal(resolved.files.length, 1);
    assert.equal(resolved.files[0].name, 'screen.png');
    assert.ok(resolved.files[0].uri.startsWith('file://'));
    assert.ok(decodeURIComponent(resolved.files[0].uri).includes(saved.id));

    // Вложение другой сессии нельзя отправить в эту.
    await assert.rejects(
      () => service.resolveForSend(SESSION_B, [saved.id]),
      (error) => badRequestStatus(error) === 400,
    );
    await assert.rejects(
      () => service.resolveForSend(SESSION_A, ['not-a-uuid']),
      (error) => badRequestStatus(error) === 400,
    );
    await assert.rejects(
      () => service.resolveForSend(SESSION_A, ['33333333-3333-4333-8333-333333333333']),
      (error) => badRequestStatus(error) === 400,
    );

    await assert.rejects(
      () => service.saveAttachment(SESSION_A, { name: 'x.exe', mime: 'application/x-msdownload', dataBase64: base64 }),
      (error) => badRequestStatus(error) === 400,
    );
    await assert.rejects(
      () => service.saveAttachment(SESSION_A, { name: 'x.svg', mime: 'image/svg+xml', dataBase64: base64 }),
      (error) => badRequestStatus(error) === 400,
    );

    // TTL: помечаем одно вложение отправленным, другое осиротевшим и старым.
    const second = await service.saveAttachment(SESSION_A, {
      name: 'notes.md',
      mime: '',
      dataBase64: Buffer.from('# notes').toString('base64'),
    });
    await service.markSent(SESSION_A, [saved.id]);
    const secondMetaPath = path.join(
      dataDir,
      'session-attachments',
      SESSION_A,
      second.id,
      'meta.json',
    );
    const secondMeta = JSON.parse(readFileSync(secondMetaPath, 'utf8'));
    secondMeta.createdAt = Date.now() - ATTACHMENT_TTL_MS - 1000;
    writeFileSync(secondMetaPath, JSON.stringify(secondMeta), 'utf8');

    const removed = await service.purgeStale();
    assert.ok(removed >= 1);
    assert.equal(existsSync(path.join(dataDir, 'session-attachments', SESSION_A, second.id)), false);
    assert.equal(existsSync(attachmentDir), true);

    await service.deleteAttachment(SESSION_A, saved.id);
    assert.equal(existsSync(attachmentDir), false);

    const third = await service.saveAttachment(SESSION_A, {
      name: 'a.txt',
      mime: 'text/plain',
      dataBase64: base64,
    });
    assert.equal(existsSync(path.join(dataDir, 'session-attachments', SESSION_A, third.id)), true);
    await service.removeSessionAttachments(SESSION_A);
    assert.equal(existsSync(path.join(dataDir, 'session-attachments', SESSION_A)), false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
