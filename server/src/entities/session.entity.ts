import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';
import { Project } from './project.entity';
import { Message } from './message.entity';
import type { SessionOrigin } from '../sessions/session-origin';
import type { SessionWorktree } from '../worktrees/worktree.types';

/**
 * AI-сессия (чат) внутри проекта. Соответствует рабочей сессии OpenCode harness.
 */
@Entity('sessions')
export class Session {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ default: 'Новая сессия' })
  title: string;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @Column({ name: 'project_id' })
  projectId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'owner_id' })
  owner: User;

  @Column({ name: 'owner_id' })
  ownerId: string;

  @OneToMany(() => Message, (message) => message.session, { cascade: true })
  messages: Message[];

  @Column({ name: 'harness_enabled', default: true })
  harnessEnabled: boolean;

  @Column({ name: 'harness_preset_id', type: 'varchar', nullable: true })
  harnessPresetId: string | null;

  /** Безопасный режим: действия harness выполняются только после апрува пользователя. */
  @Column({ name: 'safe_mode', default: false })
  safeMode: boolean;

  /** Режим только чтения (RO): harness может читать/искать, но не менять файлы и не запускать команды. */
  @Column({ name: 'ro_mode', default: false })
  roMode: boolean;

  @Column({ name: 'opencode_session_id', type: 'varchar', nullable: true })
  opencodeSessionId: string | null;

  /**
   * Происхождение сессии (первое сообщение, ссылки на задачи/спеки) —
   * для классификации, точек в списке и preview-тултипа.
   */
  @Column({ type: 'json', nullable: true })
  origin: SessionOrigin | null;

  /**
   * Сессионный git-worktree (отдельная ветка): создаётся, если первое
   * сообщение ссылается на задачу с флагом `worktree: true`.
   */
  @Column({ type: 'json', nullable: true })
  worktree: SessionWorktree | null;

  /**
   * Пользователь явно отказался от автоматической отдельной ветки для задачи
   * в черновике (выключил тумблер «Ветка» до отправки первого сообщения).
   * `onSend` не создаёт worktree, пока флаг установлен; включение тумблера или
   * изменение набора задач черновика сбрасывает отказ.
   */
  @Column({ name: 'worktree_disabled', default: false })
  worktreeDisabled: boolean;

  /**
   * Сессия помечена как подготовка к работе (черновик задачи): задача не
   * готова к выполнению, сессия актуализирует задачу и при необходимости
   * спецификацию, не выполняя саму задачу (код проекта не меняется).
   */
  @Column({ name: 'preparation', default: false })
  preparation: boolean;

  /**
   * Есть непрочитанный ответ harness: сессия становится непрочитанной, когда
   * прогон завершился, а пользователь не видит открытый чат этой сессии.
   * Существующие сессии при добавлении колонки считаются прочитанными.
   */
  @Column({ name: 'unread', default: false })
  unread: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
