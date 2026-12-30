export type ProjectState = 'local' | 'dehydrated' | 'shelved' | 'cloud';

export type BatchOffloadScope = 'non-starred' | 'all';

export type DangerTier = 'Safe' | 'Low' | 'Medium' | 'High';

export interface ArtifactDiagnosticRow {
  id: string;
  relPath: string;
  label: string;
  sizeBytes: number;
  danger: DangerTier;
  whatItIs: string;
  whatHappensOnDelete: string;
  rebuildCommand: string;
  heldBack: boolean;
  heldBackReason?: string | null;
}

export interface OrcaProjectRow {
  orcaProjectId: string;
  orcaHostId: string | null;
  orcaName: string;
  orcaPath: string;
  orcaHidden: boolean;
  workspaceIds: string[];
  /** Matched RepoShelf project key/name if found */
  repoName: string | null;
  state: ProjectState;
  starred: boolean;
  localBytes: number;
  reclaimableBytes?: number;
  heldBackBytes?: number;
  heldBackCount?: number;
  highestDanger?: DangerTier | null;
  artifacts?: ArtifactDiagnosticRow[];
  branch: string | null;
  dirty: boolean;
  githubRepo: string | null;
  /** True when Orca folder is missing on disk or marked shelved (causes red warning triangle in Orca sidebar) */
  hasWarningTriangle: boolean;
}

export interface RepoShelfProjectRow {
  name: string;
  path: string;
  state: ProjectState;
  starred: boolean;
  localBytes: number;
  reclaimableBytes?: number;
  heldBackBytes?: number;
  heldBackCount?: number;
  highestDanger?: DangerTier | null;
  artifacts?: ArtifactDiagnosticRow[];
  branch: string | null;
  dirty: boolean;
  githubRepo: string | null;
  /** Linked Orca project ID if present in Orca sidebar */
  orcaProjectId: string | null;
  orcaHidden: boolean;
}

export interface StorageSummary {
  diskTotalBytes: number;
  diskUsedBytes: number;
  diskFreeBytes: number;
  diskUsedPercent: number;
  totalLocalRepoBytes: number;
  recoverableBytes: number;
  heldBackBytes?: number;
  localCount: number;
  dehydratedCount: number;
  shelvedCount: number;
  cloudCount: number;
  warningCount: number;
  acceleratedBy: 'rust' | 'node';
  scanDurationMs: number;
}

export interface SnapshotResponse {
  storage: StorageSummary;
  orcaProjects: OrcaProjectRow[];
  localProjects: RepoShelfProjectRow[];
  cloudProjects: RepoShelfProjectRow[];
  activeJobs: ProgressEvent[];
  autoHideShelved: boolean;
  keepSecretsInFolder: boolean;
  trashFirstDehydrate: boolean;
  respectRecentDays: number;
  uiUrl: string;
}

export interface ProgressEvent {
  operation: 'dehydrate' | 'shelve' | 'wake' | 'batch' | 'scan' | 'hide';
  target: string;
  targetKey?: string;
  jobId?: string;
  message: string;
  percent?: number;
  phase?: string;
  done?: boolean;
  error?: string;
}

export interface JobCompletedEvent {
  jobId: string;
  targetKey: string;
  operation: ProgressEvent['operation'];
  ok: boolean;
  message: string;
  snapshot?: SnapshotResponse;
}

export interface StartJobResult {
  ok: boolean;
  jobId: string;
  targetKey: string;
  alreadyRunning?: boolean;
  message: string;
}

export interface BatchPlanItem {
  name: string;
  path: string;
  localBytes: number;
  action: 'shelve' | 'skip';
  reason?: string;
  requiresCreateRepo?: boolean;
}

export interface BatchPlanResponse {
  scope: BatchOffloadScope;
  totalBytesToFree: number;
  items: BatchPlanItem[];
}

export interface ActionResult {
  ok: boolean;
  message: string;
  snapshot?: SnapshotResponse;
}
