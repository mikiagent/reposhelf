export type RepoState = 'active' | 'dehydrated' | 'shelved' | 'cloud';

export type LargeFileStrategy = 'block' | 'release' | 'exclude';

export type SecretStrategy = 'keep-local' | 'vault';

export type DangerTier = 'Safe' | 'Low' | 'Medium' | 'High';

export type DeletionMode = 'trash' | 'permanent';

export interface ArtifactRuleMeta {
  id: string;
  dirName: string;
  matchRelPath?: string;
  label: string;
  category: string;
  danger: DangerTier;
  whatItIs: string;
  whatHappensOnDelete: string;
  rebuildCommand: string;
  nonGitSafe?: boolean;
  requiresSiblingFile?: string;
}

export interface ReleaseAssetRecord {
  relPath: string;
  assetName: string;
  tag: string;
  sizeBytes: number;
  sha256: string;
}

export interface StubManifest {
  version: 1;
  name: string;
  repoKey: string;
  remoteUrl: string;
  githubRepo?: string;
  branch: string;
  baseSha: string | null;
  dehydratedRef?: string | null;
  wipRef: string | null;
  wipSha: string | null;
  isWorktree?: boolean;
  mainWorktreePath?: string | null;
  vaultedFiles: string[];
  keptLocalSecrets?: string[];
  releaseAssets?: ReleaseAssetRecord[];
  excludedLargeFiles?: string[];
  shelvedAt: string;
  hostname: string;
  previousSizeBytes: number;
}

export interface VaultFileMeta {
  relPath: string;
  sizeBytes: number;
  sha256: string;
  mode: number;
}

export interface VaultSummary {
  repoKey: string;
  fileCount: number;
  totalBytes: number;
  updatedAt: string;
  files: VaultFileMeta[];
}

export interface ArtifactEntry {
  relPath: string;
  absPath: string;
  sizeBytes: number;
  id: string;
  label: string;
  category: string;
  danger: DangerTier;
  whatItIs: string;
  whatHappensOnDelete: string;
  rebuildCommand: string;
  lastModifiedAt: string | null;
  heldBack: boolean;
  heldBackReason?: string | null;
}

export interface IgnoredFileEntry {
  relPath: string;
  absPath: string;
  sizeBytes: number;
  isDir: boolean;
}

export interface OversizedFileEntry {
  relPath: string;
  sizeBytes: number;
}

export interface GitInspection {
  isGitRepo: boolean;
  isWorktree: boolean;
  isAgentWorktree?: boolean;
  mainWorktreePath: string | null;
  branch: string;
  headSha: string | null;
  remoteName: string | null;
  remoteUrl: string | null;
  githubRepo: string | null;
  stagedCount: number;
  modifiedCount: number;
  untrackedCount: number;
  unpushedCount: number;
  isHeadOnRemote: boolean;
  isDirty: boolean;
}

export interface SystemDiskInfo {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  mountPath: string;
}

export interface ProjectInfo {
  id: string;
  name: string;
  repoKey: string;
  state: RepoState;
  isGitRepo: boolean;
  isWorktree: boolean;
  isAgentWorktree?: boolean;
  mainWorktreePath: string | null;
  starred: boolean;
  localPath: string | null;
  githubRepo: string | null;
  remoteUrl: string | null;
  branch: string | null;
  sizeBytes: number;
  reclaimableBytes: number;
  heldBackBytes?: number;
  heldBackCount?: number;
  highestDanger?: DangerTier | null;
  artifacts?: ArtifactEntry[];
  isDirty: boolean;
  dirtySummary: string | null;
  unpushedCount: number;
  hasVault: boolean;
  vaultFileCount: number;
  lastModifiedAt: string | null;
  description: string | null;
  isPrivate: boolean | null;
  stub: StubManifest | null;
}

export interface ScanSummary {
  projects: ProjectInfo[];
  totals: {
    totalLocalBytes: number;
    totalReclaimableBytes: number;
    totalHeldBackBytes?: number;
    activeCount: number;
    dehydratedCount: number;
    shelvedCount: number;
    cloudCount: number;
    worktreeCount: number;
  };
  roots: string[];
  disk: SystemDiskInfo | null;
  acceleratedBy?: 'rust' | 'node';
  ghAvailable: boolean;
  ghUser: string | null;
}

export interface TrashedArtifactRecord {
  relPath: string;
  trashPath: string;
  infoPath?: string;
}

export interface DehydratePlan {
  planId: string;
  planHash: string;
  createdAt: string;
  expiresAt: string;
  ttlMs: number;
  targetPath: string;
  name: string;
  isGitRepo: boolean;
  artifacts: ArtifactEntry[];
  heldBackArtifacts: ArtifactEntry[];
  reclaimBytes: number;
  heldBackBytes: number;
  itemCount: number;
  highestDanger: DangerTier | null;
  deletionMode: DeletionMode;
  respectRecentDays: number;
  selectedRelPaths?: string[];
  includeHeldBack?: boolean;
}

export interface DehydrateResult {
  targetPath: string;
  name: string;
  removedArtifacts: ArtifactEntry[];
  heldBackArtifacts: ArtifactEntry[];
  reclaimedBytes: number;
  heldBackBytes: number;
  dryRun: boolean;
  deletionMode: DeletionMode;
  trashedEntries?: TrashedArtifactRecord[];
  planId?: string;
  planHash?: string;
  highestDanger?: DangerTier | null;
}

export type ShelveGitAction = 'already-synced' | 'dehydrated-tree' | 'push-branch' | 'create-and-push';

export type ShelveBlockerKind = 'no-remote' | 'oversized' | 'unaccounted-ignored' | 'other';

export interface ShelvePlan {
  targetPath: string;
  name: string;
  isGitRepo: boolean;
  isWorktree: boolean;
  isAgentWorktree?: boolean;
  mainWorktreePath: string | null;
  repoKey: string;
  branch: string;
  headSha: string | null;
  remoteUrl: string | null;
  githubRepo: string | null;
  gitAction: ShelveGitAction;
  targetDehydratedRef: string | null;
  largeFileStrategy?: LargeFileStrategy;
  secretStrategy?: SecretStrategy;
  localSizeBytes: number;
  reclaimableArtifacts: ArtifactEntry[];
  vaultCandidates: IgnoredFileEntry[];
  unaccountedIgnored: IgnoredFileEntry[];
  oversizedFiles: OversizedFileEntry[];
  blockers: string[];
  blockerKinds: ShelveBlockerKind[];
  warnings: string[];
  canProceed: boolean;
  willCreateStub: boolean;
}

export interface ProgressDetail {
  message: string;
  percent?: number;
  phase?: string;
}

export interface ShelveOptions {
  dryRun?: boolean;
  force?: boolean;
  noStub?: boolean;
  createRepo?: boolean;
  isPublic?: boolean;
  wipOnly?: boolean;
  pushBranch?: boolean;
  largeFileStrategy?: LargeFileStrategy;
  secretStrategy?: SecretStrategy;
  note?: string;
  maxFileSizeMb?: number;
  roots?: string[];
  onProgress?: (step: string, detail?: ProgressDetail) => void;
}

export interface HandoffManifest {
  version: 1;
  generatedBy: 'reposhelf';
  shelvedAt: string;
  hostname: string;
  projectName: string;
  githubRepo: string | null;
  isWorktree: boolean;
  originalBranch: string;
  baseSha: string | null;
  dehydratedRef: string;
  note: string | null;
  workingTree: {
    staged: string[];
    modified: string[];
    deleted: string[];
    untracked: string[];
    diffStat: string;
  };
  recentCommits: Array<{ sha: string; date: string; subject: string }>;
  vaultedSecrets: string[];
  strippedArtifacts: string[];
  releaseAssets?: ReleaseAssetRecord[];
  excludedLargeFiles?: string[];
  installCommand: string | null;
}

export interface ShelveResult {
  plan: ShelvePlan;
  executed: boolean;
  wipRef: string | null;
  wipSha: string | null;
  vaultSummary: VaultSummary | null;
  keptLocalSecrets?: string[];
  releaseAssets?: ReleaseAssetRecord[];
  excludedLargeFiles?: string[];
  freedBytes: number;
  stubPath: string | null;
}

export interface WakeOptions {
  dir?: string;
  install?: boolean;
  fullClone?: boolean;
  keepWip?: boolean;
  roots?: string[];
  onProgress?: (step: string, detail?: ProgressDetail) => void;
}

export interface WakeResult {
  name: string;
  repoKey: string;
  destPath: string;
  branch: string;
  restoredWip: boolean;
  cleanedRemoteWip: boolean;
  restoredVaultFiles: string[];
  restoredLocalSecrets?: string[];
  restoredReleaseAssets: string[];
  installedDeps: string | null;
  sizeBytes: number;
}

export interface ReposhelfConfig {
  version: 1;
  roots: string[];
  extraVaultPatterns: string[];
  maxFileSizeMb: number;
  defaultStub: boolean;
  secretStrategy?: SecretStrategy;
  starred: string[];
}

export type BatchOffloadScope = 'unstarred' | 'starred' | 'all';

export interface BatchShelvePlanItem {
  name: string;
  branch: string;
  localPath: string;
  repoKey: string;
  isStarred: boolean;
  isWorktree: boolean;
  sizeBytes: number;
  plan: ShelvePlan;
}

export interface BatchShelvePlan {
  scope: BatchOffloadScope;
  totalCount: number;
  readyCount: number;
  blockedCount: number;
  totalFreeableBytes: number;
  items: BatchShelvePlanItem[];
}

export interface BatchShelveResult {
  scope: BatchOffloadScope;
  succeeded: Array<{ name: string; localPath: string; freedBytes: number; wipRef: string | null }>;
  skipped: Array<{ name: string; localPath: string; blockers: string[] }>;
  failed: Array<{ name: string; localPath: string; error: string }>;
  totalFreedBytes: number;
}

export interface RegistryEntry {
  repoKey: string;
  name: string;
  state: RepoState;
  isWorktree?: boolean;
  mainWorktreePath?: string | null;
  localPath: string | null;
  remoteUrl: string | null;
  githubRepo: string | null;
  branch: string | null;
  baseSha: string | null;
  dehydratedRef?: string | null;
  wipRef: string | null;
  wipSha: string | null;
  releaseAssets?: ReleaseAssetRecord[];
  excludedLargeFiles?: string[];
  keptLocalSecrets?: string[];
  updatedAt: string;
  previousSizeBytes?: number;
}

export interface RegistryData {
  version: 1;
  entries: Record<string, RegistryEntry>;
}
