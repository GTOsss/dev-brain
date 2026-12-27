import test from 'node:test';
import assert from 'node:assert/strict';
import { JwtService } from '@nestjs/jwt';
import { LanguageTicketService } from '../src/languages/gateway/language-ticket.service';

test('LanguageTicketService: одноразовый тикет, привязанный к пользователю и проекту', async () => {
  const jwt = new JwtService({ secret: 'test-secret', signOptions: { expiresIn: '30s' } });
  const tickets = new LanguageTicketService(jwt);
  const user = { id: 'user-1', username: 'tester', role: 'admin' } as const;
  const issued = await tickets.issue(user as any, 'project-1');
  assert.ok(issued.ticket);
  assert.ok(issued.wsPath.includes('/ws/languages?ticket='));

  const claims = await tickets.consume(issued.ticket);
  assert.equal(claims.user.id, 'user-1');
  assert.equal(claims.projectId, 'project-1');

  // Повторное использование того же тикета отклоняется.
  await assert.rejects(() => tickets.consume(issued.ticket));

  // Битый/чужой токен отклоняется.
  await assert.rejects(() => tickets.consume('not-a-jwt'));
  const foreign = await jwt.signAsync(
    { sub: 'user-1', username: 'tester', role: 'admin', projectId: 'project-1' },
    { expiresIn: 30 },
  );
  await assert.rejects(() => tickets.consume(foreign));
});
