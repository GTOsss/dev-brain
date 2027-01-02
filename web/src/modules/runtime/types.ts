export type RuntimePhase = 'idle' | 'starting' | 'applying' | 'rolling_back' | 'failed';

export interface RuntimeRelease {
  id: string;
  commit: string;
  builtAt: string;
  branch: string;
  version?: string;
  changelog?: string;
  channel?: string;
  source?: string;
  schemaVersion?: number;
  minSchemaVersion?: number;
}

export interface RuntimeUpdaterStatus {
  configured: boolean;
  enabled: boolean;
  channel: string;
  checking: boolean;
  lastCheckAt: string | null;
  lastError: string | null;
  lastResult?: {
    ok: boolean;
    status: string | null;
    releaseId: string | null;
    skipped?: boolean;
  } | null;
  nextCheckAt?: string | null;
}

export interface RuntimeLastApply {
  releaseId: string;
  ok: boolean;
  rolledBackTo: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

export interface RuntimeStatus {
  runtime: true;
  phase: RuntimePhase;
  active: RuntimeRelease | null;
  available: RuntimeRelease[];
  error: string | null;
  lastApply: RuntimeLastApply | null;
  reloadRequired: boolean;
  target: RuntimeRelease | null;
  updater?: RuntimeUpdaterStatus;
  updatedAt: string;
}

export interface RuntimeApplyResponse {
  accepted: boolean;
  inProgress?: boolean;
  alreadyActive?: boolean;
  status?: RuntimeStatus;
  error?: string;
}

export interface RuntimeReleaseNote {
  version: string;
  date: string;
  tag?: string;
  markdown: string;
  repositoryUrl?: string;
}

export interface RuntimeReleasesResponse {
  runtime: true;
  releases: RuntimeReleaseNote[];
}

export type RuntimeUpdaterCheckResult =
  | { kind: 'accepted'; status: RuntimeStatus | null }
  | { kind: 'inProgress'; status: RuntimeStatus | null }
  | { kind: 'notConfigured'; status: RuntimeStatus | null }
  | { kind: 'error'; message: string; status: RuntimeStatus | null };
