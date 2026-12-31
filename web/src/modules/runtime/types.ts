export type RuntimePhase = 'idle' | 'starting' | 'applying' | 'rolling_back' | 'failed';

export interface RuntimeRelease {
  id: string;
  commit: string;
  builtAt: string;
  branch: string;
  version?: string;
  changelog?: string;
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
  updatedAt: string;
}

export interface RuntimeApplyResponse {
  accepted: boolean;
  inProgress?: boolean;
  alreadyActive?: boolean;
  status?: RuntimeStatus;
  error?: string;
}
