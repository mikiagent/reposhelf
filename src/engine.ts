import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  classifyIgnoredFiles,
  DEFAULT_RECENT_HOLD_DAYS,
  detectInstallCommand,
  enrichRawArtifacts,
  filterTrackedArtifactCandidates,
  findOversizedFiles,
  findRebuildableArtifacts,
  findUntrackedVaultCandidates,
  getDirectorySize,
  getSystemDiskInfo,
  highestDangerTier,
  REBUILDABLE_DIR_NAMES,
} from './artifacts.js';
import {
  assertSafeArtifactTarget,
  computeDehydratePlanHash,
  deleteDehydratePlan,
  generatePlanId,
  loadDehydratePlan,
  moveToTrash,
  PLAN_TTL_MS,
  saveDehydratePlan,
  validateConfirmedPlan,
} from './safety.js';
import {
  discoverDefaultRoots,
  isProjectStarred,
  isStubDirectory,
  loadConfig,
  loadRegistry,
  makeRepoKey,
  normalizeStarKey,
  readStubManifest,
  type RootSpec,
  STUB_FILE_NAME,
  STUB_README_NAME,
  upsertRegistryEntry,
  writeStubFiles,
} from './config.js';
import { execFileAsync } from './exec.js';
import { formatBytes } from './format.js';
import {
  addRemote,
  buildDehydratedRefName,
  checkoutBranch,
  clonePartialWithFallback,
  createAndPushWipSnapshot,
  deleteRemoteRef,
  inspectGitRepo,
  isGitRepository,
  pruneWorktreeOnMain,
  pushBranchAndVerify,
  restoreWipSnapshot,
  verifyRemoteRefSha,
} from './git.js';
import {
  createGitHubRepo,
  downloadSpilloverAssets,
  getGitHubRepo,
  isGhAvailable,
  listGitHubRepos,
  uploadSpilloverAssets,
  type GitHubRepoItem,
} from './github.js';
import {
  buildDehydratedCommitMessage,
  collectHandoffManifest,
  HANDOFF_JSON_PATH,
  HANDOFF_MD_PATH,
  renderHandoffMarkdown,
} from './handoff.js';
import { isRustAccelerated, rustScanWorkspace, type RustScannedTarget } from './native.js';
import type {
  ArtifactEntry,
  BatchOffloadScope,
  BatchShelvePlan,
  BatchShelvePlanItem,
  BatchShelveResult,
  DehydratePlan,
  DehydrateResult,
  DeletionMode,
  GitInspection,
  IgnoredFileEntry,
  LargeFileStrategy,
  OversizedFileEntry,
  ProjectInfo,
  ReleaseAssetRecord,
  RepoState,
  ScanSummary,
  SecretStrategy,
  ShelveBlockerKind,
  ShelveGitAction,
  ShelveOptions,
  ShelvePlan,
  ShelveResult,
  StubManifest,
  TrashedArtifactRecord,
  VaultSummary,
  WakeOptions,
  WakeResult,
} from './types.js';
import { inspectVault, listVaults, packAndVerifyVault, restoreVault } from './vault.js';

const SKIP_SCAN_DIR_NAMES = new Set([
  'Library',
  'Applications',
  'Pictures',
  'Movies',
  'Music',
  'Downloads',
  'Public',
  'OrbStack',
]);

function formatDirtySummary(staged: number, modified: number, untracked: number): string | null {
  const parts: string[] = [];
  if (staged > 0) parts.push(`${staged} staged`);
  if (modified > 0) parts.push(`${modified} modified`);
  if (untracked > 0) parts.push(`${untracked} untracked`);
  return parts.length > 0 ? parts.join(', ') : null;
}

function formatDisplayName(dirPath: string): string {
  const base = path.basename(dirPath);
  if (base === 'repo' || base === 'src') {
    const parent = path.basename(path.dirname(dirPath));
    if (parent) return `${parent}/${base}`;
  }
  return base;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await fn(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () =>
    worker()
  );
  await Promise.all(workers);
  return results;
}

export async function resolveEffectiveRoots(overrideRoots?: string[]): Promise<string[]> {
  if (overrideRoots && overrideRoots.length > 0) {
    return Array.from(new Set(overrideRoots.map((r) => path.resolve(r))));
  }
  const config = await loadConfig();
  if (config.roots.length > 0) {
    return config.roots;
  }
  const defaults = await discoverDefaultRoots();
  return defaults.map((d) => d.dir);
}

const AGENT_WORKTREE_CONTAINERS = [
  '.claude/worktrees',
  '.ideafactory/worktrees',
  '.worktrees',
];

interface DiscoveredTarget {
  fullPath: string;
  kind: 'stub' | 'git' | 'non-git';
  isAgentWorktree?: boolean;
  displayNameOverride?: string;
}

async function discoverNestedAgentWorktrees(
  parentRepoPath: string,
  visitedDirs: Set<string>
): Promise<DiscoveredTarget[]> {
  const found: DiscoveredTarget[] = [];
  const parentName = path.basename(parentRepoPath);

  for (const relContainer of AGENT_WORKTREE_CONTAINERS) {
    const containerPath = path.join(parentRepoPath, relContainer);
    let entries;
    try {
      entries = await fs.readdir(containerPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(containerPath, entry.name);
      if (visitedDirs.has(fullPath)) continue;

      const stub = await readStubManifest(fullPath);
      if (stub && (await isStubDirectory(fullPath))) {
        visitedDirs.add(fullPath);
        found.push({
          fullPath,
          kind: 'stub',
          isAgentWorktree: true,
          displayNameOverride: `${parentName}/${entry.name}`,
        });
        continue;
      }

      try {
        await fs.lstat(path.join(fullPath, '.git'));
        visitedDirs.add(fullPath);
        found.push({
          fullPath,
          kind: 'git',
          isAgentWorktree: true,
          displayNameOverride: `${parentName}/${entry.name}`,
        });
      } catch {
        // not a worktree
      }
    }
  }

  return found;
}

async function discoverLocalTargets(
  rootSpecs: RootSpec[],
  includeNonGit: boolean
): Promise<DiscoveredTarget[]> {
  const discovered: DiscoveredTarget[] = [];
  const visitedDirs = new Set<string>();

  async function walk(dirPath: string, depth: number, maxDepth: number): Promise<void> {
    const resolved = path.resolve(dirPath);
    if (visitedDirs.has(resolved)) return;
    visitedDirs.add(resolved);

    let entries;
    try {
      entries = await fs.readdir(resolved, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      if (entry.name.endsWith('.app')) continue;
      if (SKIP_SCAN_DIR_NAMES.has(entry.name) || REBUILDABLE_DIR_NAMES.has(entry.name)) continue;

      const fullPath = path.join(resolved, entry.name);
      if (visitedDirs.has(fullPath)) continue;

      // Check stub first
      const stub = await readStubManifest(fullPath);
      if (stub && (await isStubDirectory(fullPath))) {
        visitedDirs.add(fullPath);
        discovered.push({ fullPath, kind: 'stub' });
        continue;
      }

      // Check .git (directory OR file for linked worktree)
      let hasDotGit = false;
      try {
        await fs.lstat(path.join(fullPath, '.git'));
        hasDotGit = true;
      } catch {
        hasDotGit = false;
      }

      if (hasDotGit) {
        visitedDirs.add(fullPath);
        discovered.push({ fullPath, kind: 'git' });
        const nested = await discoverNestedAgentWorktrees(fullPath, visitedDirs);
        discovered.push(...nested);
        continue;
      }

      if (depth === 0 && includeNonGit) {
        discovered.push({ fullPath, kind: 'non-git' });
      }

      if (depth + 1 < maxDepth) {
        await walk(fullPath, depth + 1, maxDepth);
      }
    }
  }

  for (const spec of rootSpecs) {
    await walk(spec.dir, 0, spec.maxDepth);
  }

  return discovered;
}

export async function scanProjects(options: {
  roots?: string[];
  includeCloud?: boolean;
  includeNonGit?: boolean;
  refreshCloud?: boolean;
  maxDepth?: number;
  sort?: 'size' | 'name' | 'recent';
  respectRecentDays?: number;
} = {}): Promise<ScanSummary> {
  const respectRecentDays = Math.max(0, Number(options.respectRecentDays ?? 0));
  const scanNowMs = Date.now();
  const config = await loadConfig();
  let rootSpecs: RootSpec[];
  let usingExplicitRoots = false;

  if (options.roots && options.roots.length > 0) {
    usingExplicitRoots = true;
    rootSpecs = Array.from(new Set(options.roots.map((r) => path.resolve(r)))).map((dir) => ({
      dir,
      maxDepth: options.maxDepth ?? 3,
    }));
  } else if (config.roots.length > 0) {
    usingExplicitRoots = true;
    rootSpecs = config.roots.map((dir) => ({
      dir,
      maxDepth: options.maxDepth ?? 3,
    }));
  } else {
    rootSpecs = await discoverDefaultRoots();
  }

  const includeNonGit = options.includeNonGit ?? usingExplicitRoots;
  const registry = await loadRegistry();
  const vaults = await listVaults();
  const vaultMap = new Map<string, VaultSummary>();
  for (const v of vaults) {
    vaultMap.set(v.repoKey, v);
  }

  const rustTargets = await rustScanWorkspace(rootSpecs, {
    includeNonGit,
    maxOversizedBytes: config.maxFileSizeMb * 1024 * 1024,
  });
  const usedRust = rustTargets !== null;
  const targets: Array<DiscoveredTarget & { rust?: RustScannedTarget }> = rustTargets
    ? rustTargets.map((r) => ({
        fullPath: r.fullPath,
        kind: r.kind,
        isAgentWorktree: r.isAgentWorktree,
        displayNameOverride: r.displayNameOverride ?? undefined,
        rust: r,
      }))
    : await discoverLocalTargets(rootSpecs, includeNonGit);

  const localProjects = await mapWithConcurrency(targets, 16, async (target): Promise<ProjectInfo | null> => {
    const fullPath = target.fullPath;
    const displayName = target.displayNameOverride ?? formatDisplayName(fullPath);

    if (target.kind === 'stub') {
      const stub = await readStubManifest(fullPath);
      if (!stub) return null;
      const vault = vaultMap.get(stub.repoKey);
      const snapRef = stub.dehydratedRef ?? stub.wipRef;
      return {
        id: stub.repoKey,
        name: stub.name || displayName,
        repoKey: stub.repoKey,
        state: 'shelved',
        isGitRepo: true,
        isWorktree: Boolean(stub.isWorktree),
        isAgentWorktree: Boolean(target.isAgentWorktree),
        mainWorktreePath: stub.mainWorktreePath ?? null,
        starred: false,
        localPath: fullPath,
        githubRepo: stub.githubRepo ?? null,
        remoteUrl: stub.remoteUrl,
        branch: stub.branch,
        sizeBytes: 0,
        reclaimableBytes: 0,
        isDirty: Boolean(snapRef),
        dirtySummary: snapRef ? 'Dehydrated snapshot saved' : null,
        unpushedCount: 0,
        hasVault: Boolean(vault),
        vaultFileCount: vault?.fileCount ?? stub.vaultedFiles.length,
        lastModifiedAt: stub.shelvedAt,
        description: null,
        isPrivate: null,
        stub,
      };
    }

    if (target.kind === 'non-git') {
      const repoKey = makeRepoKey({ name: displayName, localPath: fullPath });
      const [sizeBytes, artifacts, lastModifiedAt] = target.rust
        ? [
            target.rust.sizeBytes,
            await enrichRawArtifacts(target.rust.artifacts, {
              respectRecentDays,
              nowMs: scanNowMs,
            }),
            target.rust.mtimeMs ? new Date(target.rust.mtimeMs).toISOString() : null,
          ]
        : await Promise.all([
            getDirectorySize(fullPath),
            findRebuildableArtifacts(fullPath, {
              isGitRepo: false,
              respectRecentDays,
              nowMs: scanNowMs,
            }),
            fs.stat(fullPath).then((s) => s.mtime.toISOString()).catch(() => null),
          ]);
      const eligibleArtifacts = artifacts.filter((a) => !a.heldBack);
      const heldBackArtifacts = artifacts.filter((a) => a.heldBack);
      const reclaimableBytes = eligibleArtifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
      const heldBackBytes = heldBackArtifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
      const regEntry = registry.entries[repoKey];
      const state: RepoState =
        regEntry?.state === 'dehydrated' && reclaimableBytes === 0 && heldBackBytes === 0
          ? 'dehydrated'
          : 'active';

      return {
        id: repoKey,
        name: displayName,
        repoKey,
        state,
        isGitRepo: false,
        isWorktree: false,
        mainWorktreePath: null,
        starred: false,
        localPath: fullPath,
        githubRepo: null,
        remoteUrl: null,
        branch: null,
        sizeBytes,
        reclaimableBytes,
        heldBackBytes,
        heldBackCount: heldBackArtifacts.length,
        highestDanger: highestDangerTier(
          eligibleArtifacts.length > 0 ? eligibleArtifacts : artifacts
        ),
        artifacts,
        isDirty: false,
        dirtySummary: null,
        unpushedCount: 0,
        hasVault: false,
        vaultFileCount: 0,
        lastModifiedAt,
        description: null,
        isPrivate: null,
        stub: null,
      };
    }

    const git = target.rust
      ? await inspectGitRepo(fullPath, {
          isWorktree: target.rust.isWorktree,
          mainWorktreePath: target.rust.mainWorktreePath,
          remoteUrl: target.rust.remoteUrl,
        })
      : await inspectGitRepo(fullPath);
    if (!git.isGitRepo) return null;

    const repoKey = makeRepoKey({
      githubRepo: git.githubRepo,
      remoteUrl: git.remoteUrl,
      name: displayName,
      localPath: fullPath,
      isWorktree: git.isWorktree,
    });

    const [sizeBytes, artifacts, lastModifiedAt] = target.rust
      ? [
          target.rust.sizeBytes,
          await enrichRawArtifacts(
            await filterTrackedArtifactCandidates(fullPath, target.rust.artifacts),
            { respectRecentDays, nowMs: scanNowMs }
          ),
          target.rust.mtimeMs ? new Date(target.rust.mtimeMs).toISOString() : null,
        ]
      : await Promise.all([
          getDirectorySize(fullPath),
          findRebuildableArtifacts(fullPath, {
            isGitRepo: true,
            respectRecentDays,
            nowMs: scanNowMs,
          }),
          fs.stat(fullPath).then((s) => s.mtime.toISOString()).catch(() => null),
        ]);
    const eligibleArtifacts = artifacts.filter((a) => !a.heldBack);
    const heldBackArtifacts = artifacts.filter((a) => a.heldBack);
    const reclaimableBytes = eligibleArtifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
    const heldBackBytes = heldBackArtifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
    const regEntry = registry.entries[repoKey];
    const state: RepoState =
      regEntry?.state === 'dehydrated' && reclaimableBytes === 0 && heldBackBytes === 0
        ? 'dehydrated'
        : 'active';
    const vault = vaultMap.get(repoKey);

    return {
      id: `${repoKey}::${fullPath}`,
      name: displayName,
      repoKey,
      state,
      isGitRepo: true,
      isWorktree: git.isWorktree,
      isAgentWorktree: Boolean(target.isAgentWorktree),
      mainWorktreePath: git.mainWorktreePath,
      starred: false,
      localPath: fullPath,
      githubRepo: git.githubRepo,
      remoteUrl: git.remoteUrl,
      branch: git.branch,
      sizeBytes,
      reclaimableBytes,
      heldBackBytes,
      heldBackCount: heldBackArtifacts.length,
      highestDanger: highestDangerTier(
        eligibleArtifacts.length > 0 ? eligibleArtifacts : artifacts
      ),
      artifacts,
      isDirty: git.isDirty,
      dirtySummary: formatDirtySummary(git.stagedCount, git.modifiedCount, git.untrackedCount),
      unpushedCount: git.unpushedCount,
      hasVault: Boolean(vault),
      vaultFileCount: vault?.fileCount ?? 0,
      lastModifiedAt,
      description: null,
      isPrivate: null,
      stub: null,
    };
  });

  // Subtract nested child worktree sizes from parent repos so disk totals and pie slices never double-count
  const validLocal = localProjects.filter((p): p is ProjectInfo => p !== null);
  for (const parent of validLocal) {
    if (!parent.localPath || parent.sizeBytes <= 0) continue;
    const prefix = parent.localPath + path.sep;
    let nestedBytes = 0;
    for (const child of validLocal) {
      if (child !== parent && child.localPath && child.localPath.startsWith(prefix)) {
        nestedBytes += child.sizeBytes;
      }
    }
    if (nestedBytes > 0) {
      parent.sizeBytes = Math.max(0, parent.sizeBytes - nestedBytes);
    }
  }

  const projects: ProjectInfo[] = [];
  const seenRepoKeys = new Set<string>();
  const localGithubRepos = new Set<string>();

  for (const p of validLocal) {
    projects.push(p);
    seenRepoKeys.add(p.repoKey);
    if (p.githubRepo) {
      localGithubRepos.add(p.githubRepo.toLowerCase());
    }
  }

  // Merge shelved entries from registry that have no local stub (--no-stub)
  for (const reg of Object.values(registry.entries)) {
    if (reg.state !== 'shelved' || seenRepoKeys.has(reg.repoKey)) continue;
    seenRepoKeys.add(reg.repoKey);
    if (reg.githubRepo) localGithubRepos.add(reg.githubRepo.toLowerCase());
    const vault = vaultMap.get(reg.repoKey);
    const snapRef = reg.dehydratedRef ?? reg.wipRef;
    projects.push({
      id: reg.repoKey,
      name: reg.name,
      repoKey: reg.repoKey,
      state: 'shelved',
      isGitRepo: true,
      isWorktree: Boolean(reg.isWorktree),
      mainWorktreePath: reg.mainWorktreePath ?? null,
      starred: false,
      localPath: reg.localPath,
      githubRepo: reg.githubRepo,
      remoteUrl: reg.remoteUrl,
      branch: reg.branch,
      sizeBytes: 0,
      reclaimableBytes: 0,
      isDirty: snapRef !== null,
      dirtySummary: snapRef ? 'Dehydrated snapshot saved' : null,
      unpushedCount: 0,
      hasVault: Boolean(vault),
      vaultFileCount: vault?.fileCount ?? 0,
      lastModifiedAt: reg.updatedAt,
      description: null,
      isPrivate: null,
      stub: null,
    });
  }

  let ghAvailable = false;
  let ghUser: string | null = null;
  if (options.includeCloud !== false) {
    ghAvailable = await isGhAvailable();
    if (ghAvailable) {
      const ghData = await listGitHubRepos({ refresh: options.refreshCloud });
      ghUser = ghData.user;
      const ghMap = new Map<string, GitHubRepoItem>();
      for (const r of ghData.repos) {
        ghMap.set(r.nameWithOwner.toLowerCase(), r);
      }

      // Enrich existing local/shelved projects with GitHub metadata
      for (const p of projects) {
        if (!p.githubRepo) continue;
        const match = ghMap.get(p.githubRepo.toLowerCase());
        if (match) {
          p.description = match.description || null;
          p.isPrivate = match.isPrivate;
          if (!p.lastModifiedAt) {
            p.lastModifiedAt = match.pushedAt;
          }
        }
      }

      // Add remaining cloud-only repos (no local clone or worktree)
      for (const [ghLower, r] of ghMap.entries()) {
        if (localGithubRepos.has(ghLower)) continue;
        const repoKey = `gh:${ghLower}`;
        const vault = vaultMap.get(repoKey);
        projects.push({
          id: repoKey,
          name: r.name,
          repoKey,
          state: 'cloud',
          isGitRepo: true,
          isWorktree: false,
          mainWorktreePath: null,
          starred: false,
          localPath: null,
          githubRepo: r.nameWithOwner,
          remoteUrl: `${r.url}.git`,
          branch: r.defaultBranch,
          sizeBytes: 0,
          reclaimableBytes: 0,
          isDirty: false,
          dirtySummary: null,
          unpushedCount: 0,
          hasVault: Boolean(vault),
          vaultFileCount: vault?.fileCount ?? 0,
          lastModifiedAt: r.pushedAt,
          description: r.description || null,
          isPrivate: r.isPrivate,
          stub: null,
        });
      }
    }
  }

  const starredSet = new Set(config.starred.map(normalizeStarKey));
  for (const p of projects) {
    p.starred = isProjectStarred(starredSet, p);
  }

  const sortMode = options.sort ?? 'size';
  projects.sort((a, b) => {
    if (sortMode === 'name') return a.name.localeCompare(b.name);
    if (sortMode === 'recent') {
      return (b.lastModifiedAt ?? '').localeCompare(a.lastModifiedAt ?? '');
    }
    if (b.sizeBytes !== a.sizeBytes) return b.sizeBytes - a.sizeBytes;
    return a.name.localeCompare(b.name);
  });

  const disk = await getSystemDiskInfo(rootSpecs[0]?.dir);

  const totals = {
    totalLocalBytes: projects.reduce((acc, p) => acc + p.sizeBytes, 0),
    totalReclaimableBytes: projects.reduce((acc, p) => acc + p.reclaimableBytes, 0),
    totalHeldBackBytes: projects.reduce((acc, p) => acc + (p.heldBackBytes ?? 0), 0),
    activeCount: projects.filter((p) => p.state === 'active').length,
    dehydratedCount: projects.filter((p) => p.state === 'dehydrated').length,
    shelvedCount: projects.filter((p) => p.state === 'shelved').length,
    cloudCount: projects.filter((p) => p.state === 'cloud').length,
    worktreeCount: projects.filter((p) => p.isWorktree).length,
  };

  return {
    projects,
    totals,
    roots: rootSpecs.map((s) => s.dir),
    disk,
    acceleratedBy: usedRust || isRustAccelerated() ? 'rust' : 'node',
    ghAvailable,
    ghUser,
  };
}

export async function resolveLocalProjectPath(
  target: string,
  roots?: string[]
): Promise<string> {
  const direct = path.resolve(target);
  try {
    const stat = await fs.stat(direct);
    if (stat.isDirectory()) return direct;
  } catch {
    // try searching configured roots
  }

  const effectiveRoots = await resolveEffectiveRoots(roots);
  for (const root of effectiveRoots) {
    const candidate = path.join(root, target);
    try {
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) return candidate;
    } catch {
      // continue
    }
  }

  // Fallback: match against discovered projects by name
  const scan = await scanProjects({ roots, includeCloud: false, includeNonGit: true });
  const match = scan.projects.find(
    (p) => p.localPath && p.name.toLowerCase() === target.toLowerCase()
  );
  if (match?.localPath) return match.localPath;

  throw new Error(`Could not find project directory "${target}".`);
}

export interface PlanDehydrateOptions {
  deletionMode?: DeletionMode;
  permanent?: boolean;
  respectRecentDays?: number;
  includeHeldBack?: boolean;
  selectedRelPaths?: string[];
  persistPlan?: boolean;
  ttlMs?: number;
  nowMs?: number;
}

export async function planDehydrate(
  targetPath: string,
  options: PlanDehydrateOptions = {}
): Promise<DehydratePlan> {
  const resolved = path.resolve(targetPath);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Not a directory: ${resolved}`);
  }
  const isGit = await isGitRepository(resolved);
  const respectRecentDays = Math.max(0, Number(options.respectRecentDays ?? 0));
  const nowMs = options.nowMs ?? Date.now();
  const deletionMode: DeletionMode = options.permanent
    ? 'permanent'
    : (options.deletionMode ?? 'trash');

  const allArtifacts = await findRebuildableArtifacts(resolved, {
    isGitRepo: isGit,
    respectRecentDays,
    nowMs,
  });

  const selectedSet =
    options.selectedRelPaths && options.selectedRelPaths.length > 0
      ? new Set(options.selectedRelPaths.map((p) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')))
      : null;

  const artifacts: ArtifactEntry[] = [];
  const heldBackArtifacts: ArtifactEntry[] = [];

  for (const art of allArtifacts) {
    const norm = art.relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (selectedSet) {
      if (selectedSet.has(norm)) {
        artifacts.push(art);
      } else if (art.heldBack) {
        heldBackArtifacts.push(art);
      }
    } else if (art.heldBack && !options.includeHeldBack) {
      heldBackArtifacts.push(art);
    } else {
      artifacts.push(art);
    }
  }

  const reclaimBytes = artifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
  const heldBackBytes = heldBackArtifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
  const ttlMs = Math.max(1000, Number(options.ttlMs ?? PLAN_TTL_MS));
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const planId = generatePlanId();
  const planHash = computeDehydratePlanHash({
    targetPath: resolved,
    deletionMode,
    respectRecentDays,
    artifacts,
  });

  const plan: DehydratePlan = {
    planId,
    planHash,
    createdAt,
    expiresAt,
    ttlMs,
    targetPath: resolved,
    name: formatDisplayName(resolved),
    isGitRepo: isGit,
    artifacts,
    heldBackArtifacts,
    reclaimBytes,
    heldBackBytes,
    itemCount: artifacts.length,
    highestDanger: highestDangerTier(artifacts),
    deletionMode,
    respectRecentDays,
    selectedRelPaths: selectedSet ? Array.from(selectedSet).sort() : undefined,
    includeHeldBack: Boolean(options.includeHeldBack),
  };

  if (options.persistPlan) {
    await saveDehydratePlan(plan);
  }

  return plan;
}

export interface ExecuteDehydrateOptions {
  dryRun?: boolean;
  roots?: string[];
  deletionMode?: DeletionMode;
  permanent?: boolean;
  respectRecentDays?: number;
  includeHeldBack?: boolean;
  selectedRelPaths?: string[];
  confirmPlanId?: string;
  nowMs?: number;
}

export async function executeDehydrate(
  target: string,
  options: ExecuteDehydrateOptions = {}
): Promise<DehydrateResult> {
  const resolved = await resolveLocalProjectPath(target, options.roots);
  const nowMs = options.nowMs ?? Date.now();
  let plan: DehydratePlan;
  let confirmedPlanId: string | undefined;

  if (options.confirmPlanId) {
    const stored = await loadDehydratePlan(options.confirmPlanId);
    if (!stored) {
      throw new Error(
        `Dehydrate plan "${options.confirmPlanId}" not found or already consumed. Generate a fresh plan with --plan.`
      );
    }
    const expiresMs = Date.parse(stored.expiresAt);
    if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
      await deleteDehydratePlan(stored.planId);
      throw new Error(
        `Dehydrate plan "${stored.planId}" expired at ${stored.expiresAt} (15-minute TTL exceeded). Generate a new plan with --plan.`
      );
    }
    const livePlan = await planDehydrate(resolved, {
      deletionMode: stored.deletionMode,
      respectRecentDays: stored.respectRecentDays,
      selectedRelPaths: stored.selectedRelPaths,
      includeHeldBack: Boolean(stored.includeHeldBack),
      nowMs,
    });
    validateConfirmedPlan(stored, livePlan, nowMs);
    plan = {
      ...livePlan,
      planId: stored.planId,
      createdAt: stored.createdAt,
      expiresAt: stored.expiresAt,
      ttlMs: stored.ttlMs,
    };
    confirmedPlanId = stored.planId;
  } else {
    plan = await planDehydrate(resolved, {
      deletionMode: options.deletionMode,
      permanent: options.permanent,
      respectRecentDays: options.respectRecentDays,
      includeHeldBack: options.includeHeldBack,
      selectedRelPaths: options.selectedRelPaths,
      nowMs,
    });
  }

  const trashedEntries: TrashedArtifactRecord[] = [];

  if (!options.dryRun) {
    for (const artifact of plan.artifacts) {
      const { canonicalTarget } = await assertSafeArtifactTarget(
        resolved,
        artifact.absPath,
        artifact.relPath,
        plan.isGitRepo
      );
      if (plan.deletionMode === 'trash') {
        const record = await moveToTrash(
          canonicalTarget,
          artifact.relPath,
          `${plan.name}-${artifact.relPath}`
        );
        trashedEntries.push(record);
      } else {
        await fs.rm(canonicalTarget, { recursive: true, force: true });
      }
    }

    if (confirmedPlanId) {
      await deleteDehydratePlan(confirmedPlanId);
    }

    const git = plan.isGitRepo ? await inspectGitRepo(resolved) : null;
    const repoKey = makeRepoKey({
      githubRepo: git?.githubRepo,
      remoteUrl: git?.remoteUrl,
      name: plan.name,
      localPath: resolved,
      isWorktree: git?.isWorktree,
    });
    await upsertRegistryEntry({
      repoKey,
      name: plan.name,
      state: 'dehydrated',
      isWorktree: git?.isWorktree,
      mainWorktreePath: git?.mainWorktreePath ?? null,
      localPath: resolved,
      remoteUrl: git?.remoteUrl ?? null,
      githubRepo: git?.githubRepo ?? null,
      branch: git?.branch ?? null,
      baseSha: git?.headSha ?? null,
      dehydratedRef: null,
      wipRef: null,
      wipSha: null,
      updatedAt: new Date().toISOString(),
    });
  }

  return {
    targetPath: plan.targetPath,
    name: plan.name,
    removedArtifacts: plan.artifacts,
    heldBackArtifacts: plan.heldBackArtifacts,
    reclaimedBytes: plan.reclaimBytes,
    heldBackBytes: plan.heldBackBytes,
    dryRun: Boolean(options.dryRun),
    deletionMode: plan.deletionMode,
    trashedEntries: trashedEntries.length > 0 ? trashedEntries : undefined,
    planId: plan.planId,
    planHash: plan.planHash,
    highestDanger: plan.highestDanger,
  };
}

export async function planShelve(
  target: string,
  options: ShelveOptions & {
    preScanned?: {
      sizeBytes?: number;
      artifacts?: ArtifactEntry[];
      git?: GitInspection;
      oversizedFiles?: OversizedFileEntry[];
    };
  } = {}
): Promise<ShelvePlan> {
  const resolved = await resolveLocalProjectPath(target, options.roots);
  const name = formatDisplayName(resolved);
  if (await isStubDirectory(resolved)) {
    throw new Error(`"${name}" is already shelved.`);
  }
  const git = options.preScanned?.git ?? (await inspectGitRepo(resolved));
  const config = await loadConfig();
  const maxFileBytes = (options.maxFileSizeMb ?? config.maxFileSizeMb) * 1024 * 1024;
  const repoKey = makeRepoKey({
    githubRepo: git.githubRepo,
    remoteUrl: git.remoteUrl,
    name,
    localPath: resolved,
    isWorktree: git.isWorktree,
  });

  if (!git.isGitRepo) {
    const [localSizeBytes, reclaimableArtifacts] = await Promise.all([
      getDirectorySize(resolved),
      findRebuildableArtifacts(resolved, { isGitRepo: false }),
    ]);
    const blockers: string[] = [];
    const blockerKinds: ShelveBlockerKind[] = [];
    if (!options.createRepo) {
      blockers.push(
        'Not a Git repository. Pass --create-repo to initialize Git and push to a new private GitHub repo.'
      );
      blockerKinds.push('no-remote');
    }
    return {
      targetPath: resolved,
      name,
      isGitRepo: false,
      isWorktree: false,
      mainWorktreePath: null,
      repoKey,
      branch: 'main',
      headSha: null,
      remoteUrl: null,
      githubRepo: null,
      gitAction: 'create-and-push',
      targetDehydratedRef: buildDehydratedRefName('main', resolved),
      localSizeBytes,
      reclaimableArtifacts,
      vaultCandidates: [],
      unaccountedIgnored: [],
      oversizedFiles: [],
      blockers,
      blockerKinds,
      warnings: options.createRepo
        ? ['Will run `git init -b main` and create a GitHub repository before shelving.']
        : [],
      canProceed: blockers.length === 0,
      willCreateStub: options.noStub ? false : config.defaultStub,
    };
  }

  const [localSizeBytes, reclaimableArtifacts, ignored, untrackedVaults, oversizedFiles] =
    await Promise.all([
      options.preScanned?.sizeBytes !== undefined
        ? Promise.resolve(options.preScanned.sizeBytes)
        : getDirectorySize(resolved),
      options.preScanned?.artifacts !== undefined
        ? Promise.resolve(options.preScanned.artifacts)
        : findRebuildableArtifacts(resolved, { isGitRepo: true }),
      classifyIgnoredFiles(resolved, config.extraVaultPatterns),
      findUntrackedVaultCandidates(resolved, config.extraVaultPatterns),
      options.preScanned?.oversizedFiles !== undefined
        ? Promise.resolve(options.preScanned.oversizedFiles)
        : findOversizedFiles(resolved, maxFileBytes),
    ]);

  // Combine ignored + untracked vault candidates (deduped by relPath)
  const vaultMap = new Map<string, IgnoredFileEntry>();
  for (const item of [...ignored.vaultCandidates, ...untrackedVaults]) {
    vaultMap.set(item.relPath, item);
  }
  const vaultCandidates = Array.from(vaultMap.values());

  const blockers: string[] = [];
  const blockerKinds: ShelveBlockerKind[] = [];
  const warnings: string[] = [];
  const largeFileStrategy: LargeFileStrategy = options.largeFileStrategy ?? 'block';

  if (!git.remoteUrl && !options.createRepo) {
    blockers.push('No Git remote configured. Push to GitHub or pass --create-repo to create one.');
    blockerKinds.push('no-remote');
  }

  if (oversizedFiles.length > 0) {
    if (largeFileStrategy === 'block') {
      blockers.push(
        `${oversizedFiles.length} file(s) exceed ${options.maxFileSizeMb ?? config.maxFileSizeMb} MB GitHub limit: ${oversizedFiles
          .map((f) => f.relPath)
          .join(', ')}`
      );
      blockerKinds.push('oversized');
    } else if (largeFileStrategy === 'exclude') {
      warnings.push(
        `Will exclude ${oversizedFiles.length} file(s) over ${options.maxFileSizeMb ?? config.maxFileSizeMb} MB from snapshot.`
      );
    } else if (largeFileStrategy === 'release') {
      const over2Gb = oversizedFiles.filter((f) => f.sizeBytes > 2 * 1024 * 1024 * 1024);
      if (over2Gb.length > 0) {
        blockers.push(
          `${over2Gb.length} file(s) exceed GitHub Releases 2 GB limit: ${over2Gb.map((f) => f.relPath).join(', ')}`
        );
        blockerKinds.push('oversized');
      } else if (!git.githubRepo && !options.createRepo) {
        blockers.push('GitHub Releases spillover requires a GitHub repository.');
        blockerKinds.push('no-remote');
      } else {
        warnings.push(
          `Will upload ${oversizedFiles.length} file(s) over ${options.maxFileSizeMb ?? config.maxFileSizeMb} MB to GitHub Release reposhelf-assets.`
        );
      }
    }
  }

  if (ignored.unaccountedIgnored.length > 0 && !options.force) {
    blockers.push(
      `${ignored.unaccountedIgnored.length} ignored file/dir(s) are not rebuildable artifacts or vault secrets (${ignored.unaccountedIgnored
        .slice(0, 5)
        .map((f) => f.relPath)
        .join(', ')}). Pass --force to discard them or add patterns to config.`
    );
    blockerKinds.push('unaccounted-ignored');
  } else if (ignored.unaccountedIgnored.length > 0 && options.force) {
    warnings.push(
      `--force enabled: ${ignored.unaccountedIgnored.length} unaccounted ignored item(s) will be discarded.`
    );
  }

  let gitAction: ShelveGitAction = 'already-synced';
  if (!git.remoteUrl && options.createRepo) {
    gitAction = 'create-and-push';
  } else if (git.isDirty || !git.headSha) {
    gitAction = 'dehydrated-tree';
  } else if (git.unpushedCount > 0 || !git.isHeadOnRemote) {
    gitAction = options.pushBranch && !options.wipOnly ? 'push-branch' : 'dehydrated-tree';
  }

  const targetDehydratedRef =
    gitAction === 'dehydrated-tree' || gitAction === 'create-and-push'
      ? buildDehydratedRefName(git.branch, resolved)
      : null;

  return {
    targetPath: resolved,
    name,
    isGitRepo: true,
    isWorktree: git.isWorktree,
    mainWorktreePath: git.mainWorktreePath,
    repoKey,
    branch: git.branch,
    headSha: git.headSha,
    remoteUrl: git.remoteUrl,
    githubRepo: git.githubRepo,
    gitAction,
    targetDehydratedRef,
    largeFileStrategy,
    secretStrategy:
      (options.noStub ? false : config.defaultStub)
        ? (options.secretStrategy ?? config.secretStrategy ?? 'vault')
        : 'vault',
    localSizeBytes,
    reclaimableArtifacts,
    vaultCandidates,
    unaccountedIgnored: ignored.unaccountedIgnored,
    oversizedFiles,
    blockers,
    blockerKinds,
    warnings,
    canProceed: blockers.length === 0,
    willCreateStub: options.noStub ? false : config.defaultStub,
  };
}

async function cleanDirectoryExcept(rootDir: string, preserveRelPaths: Set<string>): Promise<void> {
  const normalizedPreserve = new Set<string>();
  const ancestorDirs = new Set<string>();
  for (const rel of preserveRelPaths) {
    const clean = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!clean) continue;
    normalizedPreserve.add(clean);
    const parts = clean.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      ancestorDirs.add(parts.slice(0, i).join('/'));
    }
  }

  async function walk(relDir: string): Promise<void> {
    const absDir = relDir ? path.join(rootDir, relDir) : rootDir;
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const relPosix = relDir ? `${relDir}/${entry.name}` : entry.name;
      const absPath = path.join(absDir, entry.name);
      if (normalizedPreserve.has(relPosix)) {
        continue;
      }
      if (entry.isDirectory() && ancestorDirs.has(relPosix)) {
        await walk(relPosix);
        continue;
      }
      await fs.rm(absPath, { recursive: true, force: true });
    }
  }

  await walk('');
}

export async function executeShelve(
  target: string,
  options: ShelveOptions = {}
): Promise<ShelveResult> {
  const plan = await planShelve(target, options);
  if (!plan.canProceed) {
    throw new Error(`Shelve blocked:\n- ${plan.blockers.join('\n- ')}`);
  }

  if (options.dryRun) {
    return {
      plan,
      executed: false,
      wipRef: null,
      wipSha: null,
      vaultSummary: null,
      freedBytes: plan.localSizeBytes,
      stubPath: null,
    };
  }

  let remoteUrl = plan.remoteUrl;
  let githubRepo = plan.githubRepo;
  let repoKey = plan.repoKey;
  const remoteName = 'origin';

  if (plan.gitAction === 'create-and-push') {
    const msg = 'Creating private GitHub repository…';
    options.onProgress?.(msg, { message: msg, percent: 40, phase: 'create-repo' });
    if (!plan.isGitRepo) {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: plan.targetPath });
    }
    const repoBaseName = path.basename(plan.targetPath);
    const created = await createGitHubRepo(repoBaseName, { isPrivate: !options.isPublic });
    await addRemote(plan.targetPath, remoteName, created.cloneUrl);
    remoteUrl = created.cloneUrl;
    githubRepo = created.nameWithOwner;
    repoKey = makeRepoKey({
      githubRepo,
      remoteUrl,
      name: plan.name,
      localPath: plan.targetPath,
      isWorktree: plan.isWorktree,
    });
  }

  if (!remoteUrl) {
    throw new Error('Remote URL is missing after planning.');
  }

  // 1. Pack encrypted vault OR keep secrets in-place BEFORE touching remote or local files
  // Under both modes, secrets are NEVER pushed to GitHub (always in excludePaths).
  let vaultSummary: VaultSummary | null = null;
  let keptLocalSecrets: string[] = [];
  const vaultRelPaths = plan.vaultCandidates.map((f) => f.relPath);
  const effectiveSecretStrategy: SecretStrategy = plan.willCreateStub
    ? (options.secretStrategy ?? plan.secretStrategy ?? 'vault')
    : 'vault';

  if (vaultRelPaths.length > 0) {
    if (effectiveSecretStrategy === 'keep-local') {
      const msg = `Keeping ${vaultRelPaths.length} secret(s) untouched in local folder (never uploaded to GitHub)…`;
      options.onProgress?.(msg, { message: msg, percent: 15, phase: 'vault' });
      keptLocalSecrets = [...vaultRelPaths];
    } else {
      const msg = `Encrypting ${vaultRelPaths.length} secret(s) into local vault…`;
      options.onProgress?.(msg, { message: msg, percent: 15, phase: 'vault' });
      vaultSummary = await packAndVerifyVault(repoKey, plan.targetPath, vaultRelPaths);
    }
  }

  const strategy: LargeFileStrategy = plan.largeFileStrategy ?? options.largeFileStrategy ?? 'block';
  const oversizedRelPaths = plan.oversizedFiles.map((f) => f.relPath);
  const excludePaths =
    strategy === 'exclude' || strategy === 'release'
      ? Array.from(new Set([...vaultRelPaths, ...oversizedRelPaths]))
      : vaultRelPaths;
  const excludedLargeFiles =
    strategy === 'exclude' && oversizedRelPaths.length > 0 ? oversizedRelPaths : undefined;

  let releaseAssets: ReleaseAssetRecord[] = [];
  let uploadedReleaseBeforePush = false;
  if (
    strategy === 'release' &&
    plan.oversizedFiles.length > 0 &&
    githubRepo &&
    plan.gitAction !== 'create-and-push'
  ) {
    const msg = `Uploading ${plan.oversizedFiles.length} large file(s) to GitHub Release…`;
    options.onProgress?.(msg, { message: msg, percent: 25, phase: 'assets' });
    releaseAssets = await uploadSpilloverAssets(githubRepo, plan.targetPath, plan.oversizedFiles, {
      targetRef: plan.branch,
    });
    uploadedReleaseBeforePush = true;
  }

  // 2. Push & verify remote SHA BEFORE deleting local files
  let wipRef: string | null = null;
  let wipSha: string | null = null;

  const pushDehydratedWithHandoff = async (
    remote: string,
    headSha: string | null
  ): Promise<{ wipRef: string; wipSha: string }> => {
    const refName = plan.targetDehydratedRef ?? buildDehydratedRefName(plan.branch, plan.targetPath);
    const msg = `Writing REPOSHELF_HANDOFF.md & pushing ${refName}…`;
    options.onProgress?.(msg, { message: msg, percent: 60, phase: 'push' });
    const handoff = await collectHandoffManifest({
      repoPath: plan.targetPath,
      projectName: plan.name,
      githubRepo,
      isWorktree: plan.isWorktree,
      branch: plan.branch,
      baseSha: headSha,
      dehydratedRef: refName,
      vaultedFiles: vaultRelPaths,
      strippedArtifacts: plan.reclaimableArtifacts.map((a) => a.relPath),
      releaseAssets,
      excludedLargeFiles,
      note: options.note,
    });
    return createAndPushWipSnapshot(plan.targetPath, remote, plan.branch, headSha, {
      excludePaths,
      refName,
      injectFiles: [
        { path: HANDOFF_MD_PATH, content: renderHandoffMarkdown(handoff) },
        { path: HANDOFF_JSON_PATH, content: `${JSON.stringify(handoff, null, 2)}\n` },
      ],
      commitMessage: buildDehydratedCommitMessage(handoff),
    });
  };

  if (plan.gitAction === 'dehydrated-tree' || plan.gitAction === 'create-and-push') {
    const git = await inspectGitRepo(plan.targetPath);
    if (git.isDirty || !git.headSha || !options.pushBranch || options.wipOnly) {
      const snap = await pushDehydratedWithHandoff(git.remoteName ?? remoteName, git.headSha);
      wipRef = snap.wipRef;
      wipSha = snap.wipSha;
    } else if (git.headSha) {
      await pushBranchAndVerify(
        plan.targetPath,
        git.remoteName ?? remoteName,
        plan.branch,
        git.headSha
      );
    }
  } else if (plan.gitAction === 'push-branch' && plan.headSha) {
    const git = await inspectGitRepo(plan.targetPath);
    try {
      await pushBranchAndVerify(
        plan.targetPath,
        git.remoteName ?? remoteName,
        plan.branch,
        plan.headSha
      );
    } catch {
      const snap = await pushDehydratedWithHandoff(git.remoteName ?? remoteName, plan.headSha);
      wipRef = snap.wipRef;
      wipSha = snap.wipSha;
    }
  } else if (plan.gitAction === 'already-synced' && plan.headSha) {
    const git = await inspectGitRepo(plan.targetPath);
    const refCheck = await verifyRemoteRefSha(
      plan.targetPath,
      git.remoteName ?? remoteName,
      `refs/heads/${plan.branch}`,
      plan.headSha
    )
      .then(() => true)
      .catch(() => false);

    if (!refCheck) {
      const snap = await pushDehydratedWithHandoff(git.remoteName ?? remoteName, plan.headSha);
      wipRef = snap.wipRef;
      wipSha = snap.wipSha;
    }
  }

  if (
    strategy === 'release' &&
    plan.oversizedFiles.length > 0 &&
    githubRepo &&
    !uploadedReleaseBeforePush
  ) {
    const msg = `Uploading ${plan.oversizedFiles.length} large file(s) to GitHub Release…`;
    options.onProgress?.(msg, { message: msg, percent: 80, phase: 'assets' });
    releaseAssets = await uploadSpilloverAssets(githubRepo, plan.targetPath, plan.oversizedFiles, {
      targetRef: wipSha ?? plan.branch,
    });
  }

  // 3. Safely remove local contents and leave lightweight stub (or delete directory)
  const freeMsg = 'Freeing local disk & writing stub…';
  options.onProgress?.(freeMsg, { message: freeMsg, percent: 90, phase: 'cleanup' });
  let stubPath: string | null = null;
  if (plan.willCreateStub) {
    if (keptLocalSecrets.length > 0) {
      await cleanDirectoryExcept(plan.targetPath, new Set(keptLocalSecrets));
    } else {
      const entries = await fs.readdir(plan.targetPath);
      for (const entry of entries) {
        await fs.rm(path.join(plan.targetPath, entry), { recursive: true, force: true });
      }
    }
    const manifest: StubManifest = {
      version: 1,
      name: plan.name,
      repoKey,
      remoteUrl,
      githubRepo: githubRepo ?? undefined,
      branch: plan.branch,
      baseSha: plan.headSha,
      dehydratedRef: wipRef,
      wipRef,
      wipSha,
      isWorktree: plan.isWorktree,
      mainWorktreePath: plan.mainWorktreePath,
      vaultedFiles: vaultSummary ? vaultSummary.files.map((f) => f.relPath) : [],
      keptLocalSecrets: keptLocalSecrets.length > 0 ? keptLocalSecrets : undefined,
      releaseAssets: releaseAssets.length > 0 ? releaseAssets : undefined,
      excludedLargeFiles,
      shelvedAt: new Date().toISOString(),
      hostname: os.hostname(),
      previousSizeBytes: plan.localSizeBytes,
    };
    await writeStubFiles(plan.targetPath, manifest);
    stubPath = plan.targetPath;
  } else {
    await fs.rm(plan.targetPath, { recursive: true, force: true });
  }

  // Prune linked worktree metadata on the main repository so branch locks are released
  if (plan.isWorktree && plan.mainWorktreePath) {
    await pruneWorktreeOnMain(plan.mainWorktreePath);
  }

  await upsertRegistryEntry({
    repoKey,
    name: plan.name,
    state: 'shelved',
    isWorktree: plan.isWorktree,
    mainWorktreePath: plan.mainWorktreePath,
    localPath: plan.targetPath,
    remoteUrl,
    githubRepo,
    branch: plan.branch,
    baseSha: plan.headSha,
    dehydratedRef: wipRef,
    wipRef,
    wipSha,
    releaseAssets: releaseAssets.length > 0 ? releaseAssets : undefined,
    excludedLargeFiles,
    keptLocalSecrets: keptLocalSecrets.length > 0 ? keptLocalSecrets : undefined,
    updatedAt: new Date().toISOString(),
    previousSizeBytes: plan.localSizeBytes,
  });

  return {
    plan,
    executed: true,
    wipRef,
    wipSha,
    vaultSummary,
    keptLocalSecrets: keptLocalSecrets.length > 0 ? keptLocalSecrets : undefined,
    releaseAssets: releaseAssets.length > 0 ? releaseAssets : undefined,
    excludedLargeFiles,
    freedBytes: plan.localSizeBytes,
    stubPath,
  };
}

const activeWakes = new Map<string, Promise<WakeResult>>();

function formatElapsedMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

async function cleanupAbandonedStagingDirs(parentDir: string, baseName: string): Promise<void> {
  const prefix = `.${baseName}.reposhelf-waking-`;
  const cutoff = Date.now() - 10 * 60 * 1000;
  try {
    const entries = await fs.readdir(parentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
      const fullPath = path.join(parentDir, entry.name);
      try {
        const st = await fs.stat(fullPath);
        if (st.mtimeMs < cutoff) {
          await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
        }
      } catch {
        // Ignore stat/rm race
      }
    }
  } catch {
    // Ignore readdir error
  }
}

function startStagingDownloadWatcher(
  stagingDir: string,
  startedAt: number,
  getLastStderrAt: () => number,
  getHighestPercent: () => number,
  emitTick: (message: string, percent: number) => void
): () => void {
  const packDir = path.join(stagingDir, '.git', 'objects', 'pack');
  let prevBytes = 0;
  let prevAt = Date.now();
  let stopped = false;

  const timer = setInterval(() => {
    if (stopped) return;
    void (async () => {
      try {
        const entries = await fs.readdir(packDir);
        let packBytes = 0;
        for (const name of entries) {
          if (name.endsWith('.pack') || name.startsWith('tmp_pack_')) {
            try {
              const st = await fs.stat(path.join(packDir, name));
              packBytes += st.size;
            } catch {
              // File may be renamed mid-stat
            }
          }
        }
        if (stopped) return;

        const now = Date.now();
        const deltaSec = Math.max(0.25, (now - prevAt) / 1000);
        const deltaBytes = Math.max(0, packBytes - prevBytes);
        const bytesPerSec = deltaBytes / deltaSec;
        prevBytes = packBytes;
        prevAt = now;

        if (now - getLastStderrAt() < 1500) {
          return;
        }

        const elapsed = formatElapsedMs(now - startedAt);
        const asymptotic = 36 + Math.round(48 * (1 - Math.exp(-packBytes / (512 * 1024 * 1024))));
        const nextPercent = Math.min(84, Math.max(getHighestPercent(), asymptotic));

        let msg: string;
        if (deltaBytes > 0) {
          msg = `Downloading blobs from GitHub: ${formatBytes(packBytes)} (${formatBytes(bytesPerSec)}/s) · ${elapsed}`;
        } else if (packBytes > 1024 * 1024) {
          msg = `Indexing & extracting files (${formatBytes(packBytes)} downloaded) · ${elapsed}`;
        } else {
          msg = `Waiting for GitHub pack transfer… · ${elapsed}`;
        }
        emitTick(msg, nextPercent);
      } catch {
        // Pack dir may not exist yet during early clone setup
      }
    })();
  }, 1000);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export async function executeWake(target: string, options: WakeOptions = {}): Promise<WakeResult> {
  let highestPercent = 0;
  let lastProgressAt = Date.now();
  const forwardProgress = (
    message: string,
    detail?: { message: string; percent?: number; phase?: string },
    fromWatcher = false
  ): void => {
    const pct =
      typeof detail?.percent === 'number'
        ? Math.max(highestPercent, Math.min(100, Math.round(detail.percent)))
        : highestPercent;
    highestPercent = pct;
    if (!fromWatcher) {
      lastProgressAt = Date.now();
    }
    options.onProgress?.(message, {
      message,
      percent: pct,
      phase: detail?.phase,
    });
  };
  const report = (message: string, percent: number, phase: string): void => {
    forwardProgress(message, { message, percent, phase });
  };

  report(`Resolving "${target}" metadata and destination...`, 5, 'resolve');
  const roots = await resolveEffectiveRoots(options.roots);
  const registry = await loadRegistry();

  let destPath: string | null = options.dir ? path.resolve(options.dir) : null;
  let stub: StubManifest | null = null;
  let remoteUrl: string | null = null;
  let githubRepo: string | null = null;
  let repoKey: string | null = null;
  let name = path.basename(target);
  let branch = 'main';
  let baseSha: string | null = null;
  let wipRef: string | null = null;
  let releaseAssets: ReleaseAssetRecord[] = [];
  let keptLocalSecrets: string[] = [];

  // 1. Check if target is a local stub directory
  const maybeLocal = path.resolve(target);
  if (await isStubDirectory(maybeLocal)) {
    stub = await readStubManifest(maybeLocal);
    if (!destPath) destPath = maybeLocal;
  } else {
    for (const root of roots) {
      const candidate = path.join(root, target);
      if (await isStubDirectory(candidate)) {
        stub = await readStubManifest(candidate);
        if (!destPath) destPath = candidate;
        break;
      }
    }
  }

  if (stub) {
    name = stub.name;
    repoKey = stub.repoKey;
    remoteUrl = stub.remoteUrl;
    githubRepo = stub.githubRepo ?? null;
    branch = stub.branch;
    baseSha = stub.baseSha;
    wipRef = stub.dehydratedRef ?? stub.wipRef;
    releaseAssets = stub.releaseAssets ?? [];
    keptLocalSecrets = stub.keptLocalSecrets ?? [];
  } else {
    // 2. Search registry by name, repoKey, or githubRepo
    const lowerTarget = target.toLowerCase();
    const regMatch = Object.values(registry.entries).find(
      (e) =>
        e.repoKey === target ||
        e.name.toLowerCase() === lowerTarget ||
        (e.githubRepo && e.githubRepo.toLowerCase() === lowerTarget)
    );
    if (regMatch) {
      name = regMatch.name;
      repoKey = regMatch.repoKey;
      remoteUrl = regMatch.remoteUrl;
      githubRepo = regMatch.githubRepo;
      branch = regMatch.branch ?? 'main';
      baseSha = regMatch.baseSha;
      wipRef = regMatch.dehydratedRef ?? regMatch.wipRef;
      releaseAssets = regMatch.releaseAssets ?? [];
      if (!destPath) {
        destPath = regMatch.localPath ?? path.join(roots[0], name);
      }
    }
  }

  // 3. Fallback to GitHub lookup via gh CLI
  if (!remoteUrl) {
    report(`Looking up "${target}" on GitHub...`, 10, 'resolve');
    const ghRepo = await getGitHubRepo(target);
    if (!ghRepo) {
      throw new Error(`Could not resolve "${target}" as a local stub, registry entry, or GitHub repo.`);
    }
    name = ghRepo.name;
    githubRepo = ghRepo.nameWithOwner;
    remoteUrl = `${ghRepo.url}.git`;
    branch = ghRepo.defaultBranch;
    repoKey = makeRepoKey({ githubRepo, remoteUrl, name });
    if (!destPath) {
      destPath = path.join(roots[0], name);
    }
  }

  if (!destPath || !repoKey) {
    throw new Error(`Could not determine destination path for "${target}".`);
  }

  let replacingStub = false;
  try {
    await fs.stat(destPath);
    if (await isStubDirectory(destPath)) {
      replacingStub = true;
    } else {
      throw new Error(`Destination already exists and is not a RepoShelf stub: ${destPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  const dedupeKey = path.resolve(destPath).toLowerCase();
  const inFlight = activeWakes.get(dedupeKey);
  if (inFlight) {
    return inFlight;
  }

  const runWake = async (): Promise<WakeResult> => {
    const parentDir = path.dirname(destPath);
    await fs.mkdir(parentDir, { recursive: true });
    await cleanupAbandonedStagingDirs(parentDir, path.basename(destPath));
    const stagingDir = path.join(
      parentDir,
      `.${path.basename(destPath)}.reposhelf-waking-${crypto.randomBytes(4).toString('hex')}`
    );

    const wakeStartedAt = Date.now();
    const stopWatcher = startStagingDownloadWatcher(
      stagingDir,
      wakeStartedAt,
      () => lastProgressAt,
      () => highestPercent,
      (msg, pct) => {
        forwardProgress(msg, { message: msg, percent: pct, phase: 'transfer' }, true);
      }
    );

    try {
      try {
        report(
          `Cloning ${githubRepo ?? name} (${options.fullClone ? 'full' : 'partial'} clone)...`,
          15,
          'clone'
        );
        await clonePartialWithFallback(
          remoteUrl,
          stagingDir,
          Boolean(options.fullClone),
          (step, detail) => forwardProgress(step, detail),
          {
            branch,
            noCheckout: !options.fullClone,
          }
        );

        var restoredWip = false;
        if (wipRef) {
          report(`Restoring dirty WIP snapshot (${wipRef})...`, 35, 'wip');
          await restoreWipSnapshot(stagingDir, wipRef, branch, baseSha, (step, detail) =>
            forwardProgress(step, detail)
          );
          restoredWip = true;
        } else {
          report(`Checking out branch ${branch}...`, 40, 'checkout');
          await checkoutBranch(stagingDir, branch, baseSha, (step, detail) =>
            forwardProgress(step, detail)
          );
        }
      } finally {
        stopWatcher();
      }

      report('Restoring encrypted .env / secret vault...', 86, 'vault');
      const restoredVaultFiles = await restoreVault(repoKey, stagingDir);
      let restoredReleaseAssets: string[] = [];
      if (releaseAssets.length > 0 && githubRepo) {
        report(`Downloading ${releaseAssets.length} large release asset(s)...`, 90, 'assets');
        restoredReleaseAssets = await downloadSpilloverAssets(githubRepo, stagingDir, releaseAssets);
      }

      const restoredLocalSecrets: string[] = [];
      if (replacingStub && keptLocalSecrets.length > 0) {
        report(`Preserving ${keptLocalSecrets.length} local secret file(s) from folder...`, 92, 'vault');
        for (const rel of keptLocalSecrets) {
          const srcPath = path.join(destPath, rel);
          const dstPath = path.join(stagingDir, rel);
          try {
            const st = await fs.stat(srcPath);
            await fs.mkdir(path.dirname(dstPath), { recursive: true });
            try {
              await fs.rename(srcPath, dstPath);
            } catch {
              await fs.copyFile(srcPath, dstPath);
              await fs.chmod(dstPath, st.mode);
            }
            restoredLocalSecrets.push(rel);
          } catch {
            // Secret file was manually removed while shelved
          }
        }
      }

      report(`Moving repository into ${destPath}...`, 94, 'finalize');
      if (replacingStub) {
        await fs.rm(path.join(destPath, STUB_FILE_NAME), { force: true });
        await fs.rm(path.join(destPath, STUB_README_NAME), { force: true });
        await fs.rm(destPath, { recursive: true, force: true });
      }
      await fs.rename(stagingDir, destPath);

      let cleanedRemoteWip = false;
      if (restoredWip && wipRef && !options.keepWip) {
        report('Cleaning remote dehydrated WIP ref...', 96, 'cleanup');
        cleanedRemoteWip = await deleteRemoteRef(destPath, 'origin', wipRef);
      }

      let installedDeps: string | null = null;
      if (options.install) {
        const installCmd = await detectInstallCommand(destPath);
        if (installCmd) {
          report(`Installing dependencies (${installCmd.label})...`, 98, 'install');
          await execFileAsync(installCmd.cmd, installCmd.args, { cwd: destPath });
          installedDeps = installCmd.label;
        }
      }

      const sizeBytes = await getDirectorySize(destPath);
      await upsertRegistryEntry({
        repoKey,
        name,
        state: 'active',
        localPath: destPath,
        remoteUrl,
        githubRepo,
        branch,
        baseSha,
        dehydratedRef: null,
        wipRef: null,
        wipSha: null,
        updatedAt: new Date().toISOString(),
      });

      report(`Ready at ${destPath}`, 100, 'done');

      return {
        name,
        repoKey,
        destPath,
        branch,
        restoredWip,
        cleanedRemoteWip,
        restoredVaultFiles,
        restoredLocalSecrets: restoredLocalSecrets.length > 0 ? restoredLocalSecrets : undefined,
        restoredReleaseAssets,
        installedDeps,
        sizeBytes,
      };
    } catch (err) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  };

  const promise = runWake().finally(() => {
    activeWakes.delete(dedupeKey);
  });
  activeWakes.set(dedupeKey, promise);
  return promise;
}

export async function getVaultForProject(repoKey: string): Promise<VaultSummary | null> {
  return inspectVault(repoKey);
}

export async function planBatchShelve(options: {
  scope: BatchOffloadScope;
  roots?: string[];
  createRepo?: boolean;
  force?: boolean;
  largeFileStrategy?: LargeFileStrategy;
  secretStrategy?: SecretStrategy;
  includeNonGit?: boolean;
}): Promise<BatchShelvePlan> {
  const scan = await scanProjects({
    roots: options.roots,
    includeCloud: false,
    includeNonGit: options.includeNonGit,
  });

  const matching = scan.projects.filter((p) => {
    if (!p.localPath) return false;
    if (p.state !== 'active' && p.state !== 'dehydrated') return false;
    if (options.scope === 'unstarred') return !p.starred;
    if (options.scope === 'starred') return p.starred;
    return true;
  });

  const items = await mapWithConcurrency(matching, 12, async (p): Promise<BatchShelvePlanItem> => {
    const plan = await planShelve(p.localPath!, {
      createRepo: options.createRepo,
      force: options.force,
      largeFileStrategy: options.largeFileStrategy,
      secretStrategy: options.secretStrategy,
      roots: options.roots,
      preScanned: {
        sizeBytes: p.sizeBytes,
        ...(p.reclaimableBytes === 0 ? { artifacts: [] } : {}),
      },
    });
    return {
      name: p.name,
      branch: plan.branch,
      localPath: p.localPath!,
      repoKey: p.repoKey,
      isStarred: p.starred,
      isWorktree: p.isWorktree,
      sizeBytes: p.sizeBytes,
      plan,
    };
  });

  const readyItems = items.filter((i) => i.plan.canProceed);
  return {
    scope: options.scope,
    totalCount: items.length,
    readyCount: readyItems.length,
    blockedCount: items.length - readyItems.length,
    totalFreeableBytes: readyItems.reduce((acc, i) => acc + i.sizeBytes, 0),
    items,
  };
}

export type BatchProgressEvent =
  | { type: 'start'; total: number; readyCount: number; totalFreeableBytes: number }
  | { type: 'item-start'; index: number; total: number; name: string; branch: string; sizeBytes: number }
  | { type: 'step'; name: string; message: string }
  | {
      type: 'item-done';
      index: number;
      total: number;
      name: string;
      status: 'ok' | 'skipped' | 'error';
      freedBytes: number;
      wipRef?: string | null;
      message?: string;
    };

export async function executeBatchShelve(options: {
  scope: BatchOffloadScope;
  targets?: string[];
  roots?: string[];
  createRepo?: boolean;
  force?: boolean;
  largeFileStrategy?: LargeFileStrategy;
  secretStrategy?: SecretStrategy;
  note?: string;
  includeNonGit?: boolean;
  onEvent?: (ev: BatchProgressEvent) => void;
}): Promise<BatchShelveResult> {
  const batchPlan = await planBatchShelve(options);
  const targetSet = options.targets
    ? new Set(options.targets.map((t) => path.resolve(t)))
    : null;

  const selected = batchPlan.items.filter(
    (item) => !targetSet || targetSet.has(path.resolve(item.localPath))
  );
  const readyCount = selected.filter((i) => i.plan.canProceed).length;
  const totalFreeableBytes = selected
    .filter((i) => i.plan.canProceed)
    .reduce((acc, i) => acc + i.sizeBytes, 0);

  options.onEvent?.({
    type: 'start',
    total: selected.length,
    readyCount,
    totalFreeableBytes,
  });

  const succeeded: BatchShelveResult['succeeded'] = [];
  const skipped: BatchShelveResult['skipped'] = [];
  const failed: BatchShelveResult['failed'] = [];
  let totalFreedBytes = 0;

  for (let i = 0; i < selected.length; i += 1) {
    const item = selected[i];
    if (!item.plan.canProceed) {
      skipped.push({
        name: item.name,
        localPath: item.localPath,
        blockers: item.plan.blockers,
      });
      options.onEvent?.({
        type: 'item-done',
        index: i + 1,
        total: selected.length,
        name: item.name,
        status: 'skipped',
        freedBytes: 0,
        message: item.plan.blockers[0] ?? 'Blocked',
      });
      continue;
    }

    options.onEvent?.({
      type: 'item-start',
      index: i + 1,
      total: selected.length,
      name: item.name,
      branch: item.branch,
      sizeBytes: item.sizeBytes,
    });

    try {
      const res = await executeShelve(item.localPath, {
        createRepo: options.createRepo,
        force: options.force,
        largeFileStrategy: options.largeFileStrategy,
        secretStrategy: options.secretStrategy,
        note: options.note,
        roots: options.roots,
        onProgress: (msg) => {
          options.onEvent?.({ type: 'step', name: item.name, message: msg });
        },
      });
      succeeded.push({
        name: item.name,
        localPath: item.localPath,
        freedBytes: res.freedBytes,
        wipRef: res.wipRef,
      });
      totalFreedBytes += res.freedBytes;
      options.onEvent?.({
        type: 'item-done',
        index: i + 1,
        total: selected.length,
        name: item.name,
        status: 'ok',
        freedBytes: res.freedBytes,
        wipRef: res.wipRef,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      failed.push({
        name: item.name,
        localPath: item.localPath,
        error: errMsg,
      });
      options.onEvent?.({
        type: 'item-done',
        index: i + 1,
        total: selected.length,
        name: item.name,
        status: 'error',
        freedBytes: 0,
        message: errMsg,
      });
    }
  }

  return {
    scope: options.scope,
    succeeded,
    skipped,
    failed,
    totalFreedBytes,
  };
}

export async function executeDehydrateAll(options: {
  dryRun?: boolean;
  roots?: string[];
  deletionMode?: DeletionMode;
  permanent?: boolean;
  respectRecentDays?: number;
  includeHeldBack?: boolean;
  onEvent?: (ev: BatchProgressEvent) => void;
} = {}): Promise<{
  count: number;
  totalReclaimedBytes: number;
  totalHeldBackBytes: number;
  heldBackCount: number;
  deletionMode: DeletionMode;
  results: DehydrateResult[];
}> {
  const deletionMode: DeletionMode = options.permanent
    ? 'permanent'
    : (options.deletionMode ?? 'trash');
  const respectRecentDays = options.includeHeldBack
    ? 0
    : Math.max(0, Number(options.respectRecentDays ?? DEFAULT_RECENT_HOLD_DAYS));

  const scan = await scanProjects({
    roots: options.roots,
    includeCloud: false,
    respectRecentDays,
  });
  const candidates = scan.projects.filter(
    (p) => p.localPath && p.state !== 'shelved' && p.reclaimableBytes > 0
  );
  const totalHeldBackBytes = scan.totals.totalHeldBackBytes ?? 0;
  const heldBackCount = scan.projects.reduce((acc, p) => acc + (p.heldBackCount ?? 0), 0);

  options.onEvent?.({
    type: 'start',
    total: candidates.length,
    readyCount: candidates.length,
    totalFreeableBytes: candidates.reduce((acc, p) => acc + p.reclaimableBytes, 0),
  });

  const results: DehydrateResult[] = [];
  let totalReclaimedBytes = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    const p = candidates[i];
    options.onEvent?.({
      type: 'item-start',
      index: i + 1,
      total: candidates.length,
      name: p.name,
      branch: p.branch ?? 'no-git',
      sizeBytes: p.reclaimableBytes,
    });
    const res = await executeDehydrate(p.localPath!, {
      dryRun: options.dryRun,
      roots: options.roots,
      deletionMode,
      respectRecentDays,
      includeHeldBack: options.includeHeldBack,
    });
    results.push(res);
    totalReclaimedBytes += res.reclaimedBytes;
    options.onEvent?.({
      type: 'item-done',
      index: i + 1,
      total: candidates.length,
      name: p.name,
      status: 'ok',
      freedBytes: res.reclaimedBytes,
    });
  }
  return {
    count: results.length,
    totalReclaimedBytes,
    totalHeldBackBytes,
    heldBackCount,
    deletionMode,
    results,
  };
}
