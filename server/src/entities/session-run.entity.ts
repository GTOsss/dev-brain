import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Session } from './session.entity';

export enum SessionRunStatus {
  STARTING = 'starting',
  RUNNING = 'running',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

/**
 * Один запуск harness для AI-сессии.
 *
 * Строка создаётся ДО старта detached-воркера и хранит всё, что нужно бэкенду,
 * чтобы после обновления страницы или перезапуска NestJS знать:
 *  - какой прогон был запущен (id, сообщение ассистента);
 *  - для какой сессии OpenCode он относится (`opencodeSessionId`);
 *  - завершился ли он успешно или упал/потерялся.
 */
@Entity('session_runs')
export class SessionRun {
  @PrimaryColumn('uuid')
  id: string;

  @ManyToOne(() => Session, { onDelete: 'CASCADE' })
  session: Session;

  @Column({ name: 'session_id' })
  sessionId: string;

  @Column({ name: 'assistant_message_id', type: 'uuid' })
  assistantMessageId: string;

  @Column({ name: 'opencode_session_id', type: 'varchar', nullable: true })
  opencodeSessionId: string | null;

  @Column({ type: 'enum', enum: SessionRunStatus, default: SessionRunStatus.STARTING })
  status: SessionRunStatus;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @Column({ name: 'finished_at', type: 'timestamp', nullable: true })
  finishedAt: Date | null;
}
