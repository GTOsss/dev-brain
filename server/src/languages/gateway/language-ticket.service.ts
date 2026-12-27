import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import type { JwtUser } from '../../auth/jwt-user';

const TICKET_TTL_SECONDS = 30;
const TICKET_PURPOSE = 'language-session';

interface IssuedTicket {
  jti: string;
  userId: string;
  projectId: string;
  expiresAt: number;
}

export interface TicketClaims {
  user: JwtUser;
  projectId: string;
  jti: string;
}

/**
 * Короткоживущие одноразовые тикеты на подключение к LSP-шлюзу.
 * Тикет — JWT, привязанный к пользователю и проекту, TTL ~30 секунд.
 */
@Injectable()
export class LanguageTicketService {
  private readonly issued = new Map<string, IssuedTicket>();

  constructor(private readonly jwt: JwtService) {}

  private prune() {
    const now = Date.now();
    for (const [jti, ticket] of this.issued) {
      if (ticket.expiresAt <= now) this.issued.delete(jti);
    }
  }

  async issue(user: JwtUser, projectId: string): Promise<{ ticket: string; expiresIn: number; wsPath: string }> {
    this.prune();
    const jti = randomUUID();
    const expiresAt = Date.now() + TICKET_TTL_SECONDS * 1000;
    const token = await this.jwt.signAsync(
      {
        sub: user.id,
        username: user.username,
        role: user.role,
        projectId,
        purpose: TICKET_PURPOSE,
        jti,
      },
      { expiresIn: TICKET_TTL_SECONDS },
    );
    this.issued.set(jti, {
      jti,
      userId: user.id,
      projectId,
      expiresAt,
    });
    return {
      ticket: token,
      expiresIn: TICKET_TTL_SECONDS,
      wsPath: `/ws/languages?ticket=${encodeURIComponent(token)}`,
    };
  }

  async consume(ticket: string): Promise<TicketClaims> {
    this.prune();
    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(ticket);
    } catch {
      throw new UnauthorizedException('Неверный или просроченный тикет');
    }
    if (payload?.purpose !== TICKET_PURPOSE || !payload.jti || !payload.projectId) {
      throw new UnauthorizedException('Тикет не предназначен для языковой сессии');
    }
    const record = this.issued.get(String(payload.jti));
    if (!record) {
      throw new UnauthorizedException('Тикет уже использован или неизвестен');
    }
    this.issued.delete(String(payload.jti));
    if (record.expiresAt <= Date.now()) {
      throw new UnauthorizedException('Срок действия тикета истёк');
    }
    return {
      user: {
        id: payload.sub,
        username: payload.username,
        role: payload.role,
      },
      projectId: record.projectId,
      jti: record.jti,
    };
  }
}
