import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

export enum UserRole {
  ADMIN = 'admin',
  USER = 'user',
}

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  username: string;

  @Column({ name: 'password_hash', select: false })
  passwordHash: string;

  @Column({ name: 'display_name', type: 'varchar', nullable: true })
  displayName: string | null;

  @Column({ type: 'enum', enum: UserRole, default: UserRole.USER })
  role: UserRole;

  /** Последнее состояние тумблера harness: применяется к новым AI-сессиям пользователя. */
  @Column({ name: 'harness_enabled', default: true })
  harnessEnabled: boolean;

  /** Выбранный пользователем пресет harness для новых AI-сессий. */
  @Column({ name: 'harness_preset_id', type: 'varchar', nullable: true })
  harnessPresetId: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
