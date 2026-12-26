import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Session } from './session.entity';
import type { MessageMeta, OpencodeAction } from '../opencode/opencode.types';

export enum MessageRole {
  USER = 'user',
  ASSISTANT = 'assistant',
  SYSTEM = 'system',
  TOOL = 'tool',
}

@Entity('messages')
export class Message {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Session, (session) => session.messages, { onDelete: 'CASCADE' })
  session: Session;

  @Column({ name: 'session_id' })
  sessionId: string;

  @Column({ type: 'enum', enum: MessageRole, default: MessageRole.USER })
  role: MessageRole;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'jsonb', nullable: true })
  actions: OpencodeAction[] | null;

  @Column({ type: 'jsonb', nullable: true })
  meta: MessageMeta | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
