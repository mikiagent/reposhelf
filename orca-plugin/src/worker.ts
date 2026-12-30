import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import type {
  ActionResult,
  BatchOffloadScope,
  BatchPlanResponse,
  JobCompletedEvent,
  OrcaProjectRow,
  ProgressEvent,
  ProjectState,
  RepoShelfProjectRow,
  SnapshotResponse,
  StartJobResult,
} from './protocol.js';

type OrcaProject = {
  id: string;
  name: string;
  kind: 'git' | 'folder';
  hostId: string | null;
  path: string;
  hidden?: boolean;
};

type OrcaWorkspace = {
  id: string;
  kind: 'worktree' | 'folder';
  name: string;
  project?: string | null;
  projectId?: string | null;
  path: string;
  branch: string | null;
  hostId: string | null;
};

let autoHideShelved = true;
let keepSecretsInFolder = true;
let trashFirstDehydrate = true;
let respectRecentDays = 7;
const activeJobs = new Map<string, ProgressEvent>();

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function normalizePath(p: string | null | undefined): string {
  if (!p) return '';
  try {
    return resolve(p).replace(/\/+$/, '').toLowerCase();
  } catch {
    return p.replace(/\/+$/, '').toLowerCase();
  }
}

function mapRepoState(state: string): ProjectState {
  if (state === 'dehydrated' || state === 'shelved' || state === 'cloud') {
    return state;
  }
  return 'local';
}

async function loadEngine() {
  const engineUrl = new URL('../../dist/engine.js', import.meta.url).href;
  return import(/* @vite-ignore */ engineUrl) as Promise<typeof import('../../dist/engine.js')>;
}

async function loadConfig() {
  const configUrl = new URL('../../dist/config.js', import.meta.url).href;
  return import(/* @vite-ignore */ configUrl) as Promise<typeof import('../../dist/config.js')>;
}

async function safeHostCall<T>(
  orca: OrcaWorkerApi,
  method: string,
  params?: Record<string, unknown>
): Promise<T | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (await (orca.host.call as any)(method, params)) as T;
  } catch {
    return null;
  }
}

function postProgress(orca: OrcaWorkerApi, ev: ProgressEvent): void {
  if (ev.targetKey) {
    if (ev.done) {
      activeJobs.delete(ev.targetKey);
    } else {
      activeJobs.set(ev.targetKey, ev);
    }
  }
  try {
    orca.panels.post('reposhelf.progress', ev);
  } catch {
    // Ignore when no panels are open or in check harness
  }
}

function postCompleted(orca: OrcaWorkerApi, ev: JobCompletedEvent): void {
  activeJobs.delete(ev.targetKey);
  try {
    orca.panels.post('reposhelf.completed', ev);
  } catch {
    // Ignore when no panels are open or in check harness
  }
}

async function buildSnapshot(orca: OrcaWorkerApi): Promise<SnapshotResponse> {
  const start = Date.now();
  const engine = await loadEngine();
  const scan = await engine.scanProjects({
    includeCloud: true,
    sort: 'size',
    respectRecentDays,
  });
  const scanDurationMs = Date.now() - start;

  const projectRes = await safeHostCall<{ projects: OrcaProject[] }>(orca, 'project.list', undefined);
  const workspaceRes = await safeHostCall<{ workspaces: OrcaWorkspace[] }>(orca, 'workspace.list', {
    includeStatus: true,
  });

  const orcaRawProjects = projectRes?.projects ?? [];
  const orcaWorkspaces = workspaceRes?.workspaces ?? [];

  const workspacesByProjectId = new Map<string, OrcaWorkspace[]>();
  for (const ws of orcaWorkspaces) {
    if (!ws.projectId) continue;
    const list = workspacesByProjectId.get(ws.projectId) ?? [];
    list.push(ws);
    workspacesByProjectId.set(ws.projectId, list);
  }

  const repoByPath = new Map<string, (typeof scan.projects)[number]>();
  const repoByName = new Map<string, (typeof scan.projects)[number]>();
  for (const p of scan.projects) {
    if (p.localPath) {
      repoByPath.set(normalizePath(p.localPath), p);
    }
    if (!repoByName.has(p.name.toLowerCase())) {
      repoByName.set(p.name.toLowerCase(), p);
    }
  }

  const orcaByPath = new Map<string, OrcaProject>();
  const orcaByName = new Map<string, OrcaProject>();
  for (const op of orcaRawProjects) {
    if (op.path) orcaByPath.set(normalizePath(op.path), op);
    if (!orcaByName.has(op.name.toLowerCase())) orcaByName.set(op.name.toLowerCase(), op);
  }

  const orcaProjects: OrcaProjectRow[] = orcaRawProjects.map((op) => {
    const norm = normalizePath(op.path);
    const matched = repoByPath.get(norm) ?? repoByName.get(op.name.toLowerCase()) ?? null;
    const state: ProjectState = matched ? mapRepoState(matched.state) : existsSync(op.path) ? 'local' : 'shelved';
    const wsList = workspacesByProjectId.get(op.id) ?? [];
    const hidden = Boolean(op.hidden);
    const folderMissing = op.path ? !existsSync(op.path) : false;
    const hasWarningTriangle = !hidden && (state === 'shelved' || state === 'cloud' || folderMissing);

    return {
      orcaProjectId: op.id,
      orcaHostId: op.hostId,
      orcaName: op.name,
      orcaPath: op.path,
      orcaHidden: hidden,
      workspaceIds: wsList.map((w) => w.id),
      repoName: matched?.name ?? null,
      state,
      starred: matched?.starred ?? false,
      localBytes: matched?.sizeBytes ?? 0,
      reclaimableBytes: matched?.reclaimableBytes ?? 0,
      heldBackBytes: matched?.heldBackBytes ?? 0,
      heldBackCount: matched?.heldBackCount ?? 0,
      highestDanger: matched?.highestDanger ?? null,
      artifacts: (matched?.artifacts ?? []).slice(0, 8).map((a) => ({
        id: a.id,
        relPath: a.relPath,
        label: a.label,
        sizeBytes: a.sizeBytes,
        danger: a.danger,
        whatItIs: a.whatItIs,
        whatHappensOnDelete: a.whatHappensOnDelete,
        rebuildCommand: a.rebuildCommand,
        heldBack: a.heldBack,
        heldBackReason: a.heldBackReason ?? null,
      })),
      branch: matched?.branch ?? wsList[0]?.branch ?? null,
      dirty: matched?.isDirty ?? false,
      githubRepo: matched?.githubRepo ?? null,
      hasWarningTriangle,
    };
  });

  const localProjects: RepoShelfProjectRow[] = [];
  const cloudProjects: RepoShelfProjectRow[] = [];

  for (const p of scan.projects) {
    const state = mapRepoState(p.state);
    const matchedOrca =
      (p.localPath ? orcaByPath.get(normalizePath(p.localPath)) : undefined) ??
      orcaByName.get(p.name.toLowerCase()) ??
      null;

    const row: RepoShelfProjectRow = {
      name: p.name,
      path: p.localPath ?? '',
      state,
      starred: p.starred,
      localBytes: p.sizeBytes,
      reclaimableBytes: p.reclaimableBytes,
      heldBackBytes: p.heldBackBytes ?? 0,
      heldBackCount: p.heldBackCount ?? 0,
      highestDanger: p.highestDanger ?? null,
      artifacts: (p.artifacts ?? []).slice(0, 8).map((a) => ({
        id: a.id,
        relPath: a.relPath,
        label: a.label,
        sizeBytes: a.sizeBytes,
        danger: a.danger,
        whatItIs: a.whatItIs,
        whatHappensOnDelete: a.whatHappensOnDelete,
        rebuildCommand: a.rebuildCommand,
        heldBack: a.heldBack,
        heldBackReason: a.heldBackReason ?? null,
      })),
      branch: p.branch,
      dirty: p.isDirty,
      githubRepo: p.githubRepo,
      orcaProjectId: matchedOrca?.id ?? null,
      orcaHidden: Boolean(matchedOrca?.hidden),
    };

    if (state === 'cloud' || state === 'shelved') {
      cloudProjects.push(row);
    } else {
      localProjects.push(row);
    }
  }

  const diskTotal = scan.disk?.totalBytes ?? 0;
  const diskUsed = scan.disk?.usedBytes ?? 0;
  const diskFree = scan.disk?.availableBytes ?? 0;
  const diskUsedPercent = diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : 0;
  const warningCount = orcaProjects.filter((o) => o.hasWarningTriangle).length;

  const statusText =
    warningCount > 0
      ? `SSD ${diskUsedPercent}% (${formatBytes(diskFree)} free) · ⚠ ${warningCount}`
      : `SSD ${diskUsedPercent}% (${formatBytes(diskFree)} free)`;

  await safeHostCall(orca, 'statusBar.update', {
    id: 'reposhelf-ssd',
    text: statusText,
    tooltip: `RepoShelf: ${scan.totals.activeCount + scan.totals.dehydratedCount} local (${formatBytes(
      scan.totals.totalLocalBytes
    )}), ${scan.totals.shelvedCount} shelved, ${scan.totals.cloudCount} cloud`,
    visible: true,
  });

  return {
    storage: {
      diskTotalBytes: diskTotal,
      diskUsedBytes: diskUsed,
      diskFreeBytes: diskFree,
      diskUsedPercent,
      totalLocalRepoBytes: scan.totals.totalLocalBytes,
      recoverableBytes: scan.totals.totalReclaimableBytes,
      heldBackBytes: scan.totals.totalHeldBackBytes ?? 0,
      localCount: scan.totals.activeCount,
      dehydratedCount: scan.totals.dehydratedCount,
      shelvedCount: scan.totals.shelvedCount,
      cloudCount: scan.totals.cloudCount,
      warningCount,
      acceleratedBy: scan.acceleratedBy ?? 'node',
      scanDurationMs,
    },
    orcaProjects,
    localProjects,
    cloudProjects,
    activeJobs: Array.from(activeJobs.values()),
    autoHideShelved,
    keepSecretsInFolder,
    trashFirstDehydrate,
    respectRecentDays,
    uiUrl: 'http://127.0.0.1:4747',
  };
}

async function hideMatchingOrcaProjects(orca: OrcaWorkerApi, targetPathOrName: string, hidden: boolean): Promise<number> {
  const projectRes = await safeHostCall<{ projects: OrcaProject[] }>(orca, 'project.list', undefined);
  if (!projectRes?.projects) return 0;
  const normTarget = normalizePath(targetPathOrName);
  const lowerTarget = targetPathOrName.toLowerCase();
  let updated = 0;

  for (const op of projectRes.projects) {
    const matches =
      (op.path && normalizePath(op.path) === normTarget) ||
      op.name.toLowerCase() === lowerTarget ||
      op.id === targetPathOrName;
    if (matches && Boolean(op.hidden) !== hidden) {
      await safeHostCall(orca, 'project.setHidden', {
        projectId: op.id,
        hostId: op.hostId ?? undefined,
        hidden,
      });
      updated++;
    }
  }
  return updated;
}

function launchBackgroundJob(
  orca: OrcaWorkerApi,
  opts: {
    targetKey: string;
    operation: ProgressEvent['operation'];
    targetLabel: string;
    initialMessage: string;
    initialPercent: number;
  },
  run: (emit: (ev: Omit<ProgressEvent, 'operation' | 'targetKey' | 'jobId'>) => void) => Promise<string>
): StartJobResult {
  const existing = activeJobs.get(opts.targetKey);
  if (existing && !existing.done) {
    return {
      ok: true,
      jobId: existing.jobId ?? 'active',
      targetKey: opts.targetKey,
      alreadyRunning: true,
      message: `${opts.targetLabel} is already in progress`,
    };
  }

  const jobId = randomUUID().slice(0, 8);
  const startEv: ProgressEvent = {
    operation: opts.operation,
    target: opts.targetLabel,
    targetKey: opts.targetKey,
    jobId,
    message: opts.initialMessage,
    percent: opts.initialPercent,
    done: false,
  };
  postProgress(orca, startEv);

  void (async () => {
    try {
      const doneMessage = await run((partial) => {
        postProgress(orca, {
          operation: opts.operation,
          target: partial.target || opts.targetLabel,
          targetKey: opts.targetKey,
          jobId,
          message: partial.message,
          percent: partial.percent,
          phase: partial.phase,
          done: false,
        });
      });

      postProgress(orca, {
        operation: opts.operation,
        target: opts.targetLabel,
        targetKey: opts.targetKey,
        jobId,
        message: 'Refreshing Orca & RepoShelf state...',
        percent: 96,
        done: false,
      });

      const snapshot = await buildSnapshot(orca).catch(() => undefined);
      postProgress(orca, {
        operation: opts.operation,
        target: opts.targetLabel,
        targetKey: opts.targetKey,
        jobId,
        message: doneMessage,
        percent: 100,
        done: true,
      });
      postCompleted(orca, {
        jobId,
        targetKey: opts.targetKey,
        operation: opts.operation,
        ok: true,
        message: doneMessage,
        snapshot,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const snapshot = await buildSnapshot(orca).catch(() => undefined);
      postProgress(orca, {
        operation: opts.operation,
        target: opts.targetLabel,
        targetKey: opts.targetKey,
        jobId,
        message: msg,
        error: msg,
        done: true,
      });
      postCompleted(orca, {
        jobId,
        targetKey: opts.targetKey,
        operation: opts.operation,
        ok: false,
        message: msg,
        snapshot,
      });
    }
  })();

  return {
    ok: true,
    jobId,
    targetKey: opts.targetKey,
    message: `Started ${opts.operation} for ${opts.targetLabel}`,
  };
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  // Initial status bar refresh (best-effort)
  buildSnapshot(orca).catch(() => {});

  orca.panels.handle('reposhelf.snapshot', async () => {
    return buildSnapshot(orca);
  });

  orca.panels.handle('reposhelf.setAutoHide', async (input) => {
    const payload = (input ?? {}) as { enabled?: boolean };
    autoHideShelved = payload.enabled !== false;
    return { autoHideShelved };
  });

  orca.panels.handle('reposhelf.setKeepSecrets', async (input) => {
    const payload = (input ?? {}) as { enabled?: boolean };
    keepSecretsInFolder = payload.enabled !== false;
    return { keepSecretsInFolder };
  });

  orca.panels.handle('reposhelf.setTrashFirst', async (input) => {
    const payload = (input ?? {}) as { enabled?: boolean };
    trashFirstDehydrate = payload.enabled !== false;
    return { trashFirstDehydrate };
  });

  orca.panels.handle('reposhelf.setRespectRecent', async (input) => {
    const payload = (input ?? {}) as { enabled?: boolean; days?: number };
    if (typeof payload.days === 'number' && Number.isFinite(payload.days) && payload.days >= 0) {
      respectRecentDays = Math.floor(payload.days);
    } else {
      respectRecentDays = payload.enabled === false ? 0 : 7;
    }
    return { respectRecentDays };
  });

  orca.panels.handle('reposhelf.star', async (input): Promise<ActionResult> => {
    const payload = (input ?? {}) as { target?: string; starred?: boolean };
    if (!payload.target) {
      return { ok: false, message: 'Missing project target' };
    }
    const config = await loadConfig();
    const res = await config.toggleStar(payload.target, payload.starred);
    const snapshot = await buildSnapshot(orca);
    return {
      ok: true,
      message: `${payload.target} ${res.starred ? 'starred' : 'unstarred'}`,
      snapshot,
    };
  });

  orca.panels.handle('reposhelf.dehydrate', async (input): Promise<StartJobResult> => {
    const payload = (input ?? {}) as {
      target?: string;
      targetKey?: string;
      permanent?: boolean;
      includeHeldBack?: boolean;
      confirmPlanId?: string;
    };
    if (!payload.target) {
      return { ok: false, jobId: '', targetKey: '', message: 'Missing target' };
    }
    const target = payload.target;
    const targetKey = payload.targetKey || target;
    const usePermanent = payload.permanent ?? !trashFirstDehydrate;
    const activeRecentDays = payload.includeHeldBack ? 0 : respectRecentDays;
    return launchBackgroundJob(
      orca,
      {
        targetKey,
        operation: 'dehydrate',
        targetLabel: target.split('/').pop() || target,
        initialMessage: usePermanent
          ? `Permanently removing verified build caches in ${target}...`
          : `Moving verified build caches to OS Trash in ${target}...`,
        initialPercent: 15,
      },
      async () => {
        const engine = await loadEngine();
        const res = await engine.executeDehydrate(target, {
          deletionMode: usePermanent ? 'permanent' : 'trash',
          respectRecentDays: activeRecentDays,
          includeHeldBack: Boolean(payload.includeHeldBack),
          confirmPlanId: payload.confirmPlanId,
        });
        const modeText = res.deletionMode === 'trash' ? 'moved to OS Trash' : 'permanently deleted';
        const heldText =
          res.heldBackArtifacts.length > 0
            ? `, held back ${res.heldBackArtifacts.length} active cache(s)`
            : '';
        return `Dehydrated ${res.name} (${formatBytes(res.reclaimedBytes)} ${modeText}${heldText})`;
      }
    );
  });

  orca.panels.handle('reposhelf.shelve', async (input): Promise<StartJobResult> => {
    const payload = (input ?? {}) as {
      target?: string;
      targetKey?: string;
      note?: string;
      force?: boolean;
    };
    if (!payload.target) {
      return { ok: false, jobId: '', targetKey: '', message: 'Missing target' };
    }
    const target = payload.target;
    const targetKey = payload.targetKey || target;
    return launchBackgroundJob(
      orca,
      {
        targetKey,
        operation: 'shelve',
        targetLabel: target.split('/').pop() || target,
        initialMessage: `Offloading ${target} to GitHub...`,
        initialPercent: 8,
      },
      async (emit) => {
        const engine = await loadEngine();
        const res = await engine.executeShelve(target, {
          createRepo: true,
          force: payload.force,
          note: payload.note,
          secretStrategy: keepSecretsInFolder ? 'keep-local' : 'vault',
          onProgress: (step, detail) => {
            emit({
              target: target.split('/').pop() || target,
              message: step,
              percent: detail?.percent,
              phase: detail?.phase,
            });
          },
        });

        if (autoHideShelved) {
          await hideMatchingOrcaProjects(orca, res.plan.targetPath, true);
          await hideMatchingOrcaProjects(orca, res.plan.name, true);
        }

        return `Shelved ${res.plan.name} (${formatBytes(res.freedBytes)} freed)`;
      }
    );
  });

  orca.panels.handle('reposhelf.wake', async (input): Promise<StartJobResult> => {
    const payload = (input ?? {}) as {
      target?: string;
      targetKey?: string;
      dir?: string;
      workspaceId?: string;
    };
    if (!payload.target) {
      return { ok: false, jobId: '', targetKey: '', message: 'Missing target' };
    }
    const target = payload.target;
    const targetKey = payload.targetKey || target;
    return launchBackgroundJob(
      orca,
      {
        targetKey,
        operation: 'wake',
        targetLabel: target.split('/').pop() || target,
        initialMessage: `Resolving ${target} & starting GitHub clone...`,
        initialPercent: 5,
      },
      async (emit) => {
        const engine = await loadEngine();
        const res = await engine.executeWake(target, {
          dir: payload.dir,
          onProgress: (step, detail) => {
            emit({
              target: target.split('/').pop() || target,
              message: step,
              percent: detail?.percent,
              phase: detail?.phase,
            });
          },
        });

        await hideMatchingOrcaProjects(orca, res.destPath, false);
        await hideMatchingOrcaProjects(orca, res.name, false);

        if (payload.workspaceId) {
          await safeHostCall(orca, 'workspace.open', { workspaceId: payload.workspaceId });
        }

        return `Woke ${res.name} (${res.branch}) at ${res.destPath}`;
      }
    );
  });

  orca.panels.handle('reposhelf.hideAllShelved', async (): Promise<ActionResult> => {
    const snap = await buildSnapshot(orca);
    let hiddenCount = 0;
    for (const op of snap.orcaProjects) {
      if (op.hasWarningTriangle && !op.orcaHidden) {
        await safeHostCall(orca, 'project.setHidden', {
          projectId: op.orcaProjectId,
          hostId: op.orcaHostId ?? undefined,
          hidden: true,
        });
        hiddenCount++;
      }
    }
    const updated = await buildSnapshot(orca);
    return {
      ok: true,
      message: `Hid ${hiddenCount} shelved Orca project(s) with missing folders`,
      snapshot: updated,
    };
  });

  orca.panels.handle('reposhelf.openWorkspace', async (input): Promise<ActionResult> => {
    const payload = (input ?? {}) as { workspaceId?: string; orcaProjectId?: string; orcaHostId?: string | null };
    if (payload.orcaProjectId) {
      await safeHostCall(orca, 'project.setHidden', {
        projectId: payload.orcaProjectId,
        hostId: payload.orcaHostId ?? undefined,
        hidden: false,
      });
    }
    if (payload.workspaceId) {
      await safeHostCall(orca, 'workspace.open', { workspaceId: payload.workspaceId });
    }
    const snapshot = await buildSnapshot(orca);
    return { ok: true, message: 'Opened workspace in Orca', snapshot };
  });

  orca.panels.handle('reposhelf.batchPlan', async (input): Promise<BatchPlanResponse> => {
    const payload = (input ?? {}) as { scope?: BatchOffloadScope };
    const scope = payload.scope === 'all' ? 'all' : 'unstarred';
    const engine = await loadEngine();
    const plan = await engine.planBatchShelve({
      scope,
      createRepo: true,
      secretStrategy: keepSecretsInFolder ? 'keep-local' : 'vault',
    });
    return {
      scope: payload.scope === 'all' ? 'all' : 'non-starred',
      totalBytesToFree: plan.totalFreeableBytes,
      items: plan.items.map((item) => ({
        name: item.name,
        path: item.localPath,
        localBytes: item.sizeBytes,
        action: item.plan.canProceed ? 'shelve' : 'skip',
        reason: item.plan.blockers[0],
        requiresCreateRepo: item.plan.gitAction === 'create-and-push',
      })),
    };
  });

  orca.panels.handle('reposhelf.batchExecute', async (input): Promise<StartJobResult> => {
    const payload = (input ?? {}) as { scope?: BatchOffloadScope; targets?: string[]; targetKey?: string };
    const scope = payload.scope === 'all' ? 'all' : 'unstarred';
    const targetKey = payload.targetKey || 'batch-exec';
    return launchBackgroundJob(
      orca,
      {
        targetKey,
        operation: 'batch',
        targetLabel: scope,
        initialMessage: `Starting batch offload (${scope})...`,
        initialPercent: 5,
      },
      async (emit) => {
        const engine = await loadEngine();
        const res = await engine.executeBatchShelve({
          scope,
          targets: payload.targets,
          createRepo: true,
          secretStrategy: keepSecretsInFolder ? 'keep-local' : 'vault',
          onEvent: (ev) => {
            if (ev.type === 'start') {
              emit({
                target: scope,
                message: `Offloading ${ev.readyCount}/${ev.total} projects (${formatBytes(ev.totalFreeableBytes)})`,
                percent: 5,
              });
            } else if (ev.type === 'item-start') {
              emit({
                target: ev.name,
                message: `[${ev.index + 1}/${ev.total}] Shelving ${ev.name} (${formatBytes(ev.sizeBytes)})`,
                percent: Math.round((ev.index / Math.max(1, ev.total)) * 90),
              });
            } else if (ev.type === 'step') {
              emit({
                target: ev.name,
                message: `${ev.name}: ${ev.message}`,
              });
            } else if (ev.type === 'item-done') {
              emit({
                target: ev.name,
                message: `${ev.name}: ${ev.status}${ev.freedBytes > 0 ? ` (${formatBytes(ev.freedBytes)} freed)` : ''}`,
                percent: Math.round(((ev.index + 1) / Math.max(1, ev.total)) * 90),
              });
            }
          },
        });

        if (autoHideShelved) {
          for (const item of res.succeeded) {
            await hideMatchingOrcaProjects(orca, item.localPath, true);
            await hideMatchingOrcaProjects(orca, item.name, true);
          }
        }

        return `Shelved ${res.succeeded.length} project(s), freed ${formatBytes(res.totalFreedBytes)}`;
      }
    );
  });

  orca.commands.register('reposhelf.refresh', async () => {
    const snap = await buildSnapshot(orca);
    return `RepoShelf refreshed: ${snap.storage.localCount + snap.storage.dehydratedCount} local, ${snap.storage.cloudCount + snap.storage.shelvedCount} cloud/shelved`;
  });

  orca.commands.register('reposhelf.hideShelved', async () => {
    const snap = await buildSnapshot(orca);
    let count = 0;
    for (const op of snap.orcaProjects) {
      if (op.hasWarningTriangle && !op.orcaHidden) {
        await safeHostCall(orca, 'project.setHidden', {
          projectId: op.orcaProjectId,
          hostId: op.orcaHostId ?? undefined,
          hidden: true,
        });
        count++;
      }
    }
    await buildSnapshot(orca);
    return `Hid ${count} shelved project(s) from Orca sidebar`;
  });
}
