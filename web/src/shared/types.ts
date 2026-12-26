export type UserRole = 'admin' | 'user';

export interface User {
  id: string;
  username: string;
  displayName: string | null;
  role: UserRole;
  harnessEnabled?: boolean;
  harnessPresetId?: string | null;
  createdAt?: string;
}

export interface HarnessPreset {
  id: string;
  name: string;
  description?: string;
  model: string;
}

export interface HarnessPresetsResponse {
  defaultPresetId: string;
  presets: HarnessPreset[];
}

export interface Project {
  id: string;
  name: string;
  path: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Session {
  id: string;
  title: string;
  projectId: string;
  ownerId: string;
  harnessEnabled: boolean;
  harnessPresetId?: string | null;
  opencodeSessionId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageAction {
  id: string;
  callId?: string;
  tool: string;
  status: string;
  title?: string;
  input?: unknown;
  output?: string;
  error?: string;
  metadata?: Record<string, unknown>;
  startedAt?: number;
  finishedAt?: number;
}

export interface MessageUsage {
  cost?: number;
  input?: number;
  output?: number;
  reasoning?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type MessageTimelineSegment =
  | { type: 'reasoning'; content: string }
  | { type: 'text'; content: string }
  | { type: 'action'; actionId: string };

export interface MessageMeta {
  sessionId?: string | null;
  usage?: MessageUsage | null;
  steps?: number;
  reasoning?: string | null;
  timeline?: MessageTimelineSegment[] | null;
  files?: string[] | null;
}

export interface Message {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  actions?: MessageAction[] | null;
  meta?: MessageMeta | null;
  createdAt: string;
}
