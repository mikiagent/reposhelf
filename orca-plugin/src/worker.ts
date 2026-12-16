import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import type {
  ActionResult,
  BatchOffloadScope,
  BatchPlanResponse,
  OrcaProjectRow,
  ProgressEvent,
  ProjectState,
  RepoShelfProjectRow,
  SnapshotResponse,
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
  try {
    orca.panels.post('reposhelf.progress', ev);
  } catch {
    // Ignore when no panels are open or in check harness
  }
}

async function buildSnapshot(orca: OrcaWorkerApi): Promise<SnapshotResponse> {
  const start = Date.now();
  const engine = await loadEngine();
  const scan = await engine.scanProjects({ includeCloud: true, sort: 'size' });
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
    autoHideShelved,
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

  orca.panels.handle('reposhelf.dehydrate', async (input): Promise<ActionResult> => {
    const payload = (input ?? {}) as { target?: string };
    if (!payload.target) return { ok: false, message: 'Missing target' };
    postProgress(orca, {
      operation: 'dehydrate',
      target: payload.target,
      message: `Stripping build artifacts in ${payload.target}...`,
      percent: 15,
    });
    try {
      const engine = await loadEngine();
      const res = await engine.executeDehydrate(payload.target);
      postProgress(orca, {
        operation: 'dehydrate',
        target: res.name,
        message: 'Refreshing Orca & RepoShelf state...',
        percent: 96,
        done: false,
      });
      const snapshot = await buildSnapshot(orca);
      postProgress(orca, {
        operation: 'dehydrate',
        target: res.name,
        message: `Reclaimed ${formatBytes(res.reclaimedBytes)} from ${res.name}`,
        percent: 100,
        done: true,
      });
      return {
        ok: true,
        message: `Dehydrated ${res.name} (freed ${formatBytes(res.reclaimedBytes)})`,
        snapshot,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      postProgress(orca, { operation: 'dehydrate', target: payload.target, message: msg, error: msg, done: true });
      return { ok: false, message: msg };
    }
  });

  orca.panels.handle('reposhelf.shelve', async (input): Promise<ActionResult> => {
    const payload = (input ?? {}) as { target?: string; note?: string; force?: boolean };
    if (!payload.target) return { ok: false, message: 'Missing target' };

    postProgress(orca, {
      operation: 'shelve',
      target: payload.target,
      message: `Offloading ${payload.target} to GitHub...`,
      percent: 8,
    });

    try {
      const engine = await loadEngine();
      const res = await engine.executeShelve(payload.target, {
        createRepo: true,
        force: payload.force,
        note: payload.note,
        onProgress: (step, detail) => {
          postProgress(orca, {
            operation: 'shelve',
            target: payload.target!,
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

      postProgress(orca, {
        operation: 'shelve',
        target: res.plan.name,
        message: 'Refreshing Orca & RepoShelf state...',
        percent: 96,
        done: false,
      });

      const snapshot = await buildSnapshot(orca);
      postProgress(orca, {
        operation: 'shelve',
        target: res.plan.name,
        message: `Shelved ${res.plan.name} (freed ${formatBytes(res.freedBytes)})`,
        percent: 100,
        done: true,
      });
      return {
        ok: true,
        message: `Shelved ${res.plan.name} (${formatBytes(res.freedBytes)} freed)`,
        snapshot,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      postProgress(orca, { operation: 'shelve', target: payload.target, message: msg, error: msg, done: true });
      return { ok: false, message: msg };
    }
  });

  orca.panels.handle('reposhelf.wake', async (input): Promise<ActionResult> => {
    const payload = (input ?? {}) as { target?: string; dir?: string; workspaceId?: string };
    if (!payload.target) return { ok: false, message: 'Missing target' };

    postProgress(orca, {
      operation: 'wake',
      target: payload.target,
      message: `Restoring ${payload.target} from GitHub...`,
      percent: 5,
    });

    try {
      const engine = await loadEngine();
      const res = await engine.executeWake(payload.target, {
        dir: payload.dir,
        onProgress: (step, detail) => {
          postProgress(orca, {
            operation: 'wake',
            target: payload.target!,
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

      postProgress(orca, {
        operation: 'wake',
        target: res.name,
        message: 'Refreshing Orca & RepoShelf state...',
        percent: 96,
        done: false,
      });

      const snapshot = await buildSnapshot(orca);
      postProgress(orca, {
        operation: 'wake',
        target: res.name,
        message: `Restored ${res.name} to ${res.destPath}`,
        percent: 100,
        done: true,
      });
      return {
        ok: true,
        message: `Woke ${res.name} (${res.branch})`,
        snapshot,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      postProgress(orca, { operation: 'wake', target: payload.target, message: msg, error: msg, done: true });
      return { ok: false, message: msg };
    }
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
    const plan = await engine.planBatchShelve({ scope, createRepo: true });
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

  orca.panels.handle('reposhelf.batchExecute', async (input): Promise<ActionResult> => {
    const payload = (input ?? {}) as { scope?: BatchOffloadScope; targets?: string[] };
    const scope = payload.scope === 'all' ? 'all' : 'unstarred';
    postProgress(orca, {
      operation: 'batch',
      target: scope,
      message: `Starting batch offload (${scope})...`,
    });

    try {
      const engine = await loadEngine();
      const res = await engine.executeBatchShelve({
        scope,
        targets: payload.targets,
        createRepo: true,
        onEvent: (ev) => {
          if (ev.type === 'start') {
            postProgress(orca, {
              operation: 'batch',
              target: scope,
              message: `Offloading ${ev.readyCount}/${ev.total} projects (${formatBytes(ev.totalFreeableBytes)})`,
              percent: 0,
            });
          } else if (ev.type === 'item-start') {
            postProgress(orca, {
              operation: 'batch',
              target: ev.name,
              message: `[${ev.index + 1}/${ev.total}] Shelving ${ev.name} (${formatBytes(ev.sizeBytes)})`,
              percent: Math.round((ev.index / Math.max(1, ev.total)) * 100),
            });
          } else if (ev.type === 'step') {
            postProgress(orca, {
              operation: 'batch',
              target: ev.name,
              message: `${ev.name}: ${ev.message}`,
            });
          } else if (ev.type === 'item-done') {
            postProgress(orca, {
              operation: 'batch',
              target: ev.name,
              message: `${ev.name}: ${ev.status}${ev.freedBytes > 0 ? ` (${formatBytes(ev.freedBytes)} freed)` : ''}`,
              percent: Math.round(((ev.index + 1) / Math.max(1, ev.total)) * 100),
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

      postProgress(orca, {
        operation: 'batch',
        target: scope,
        message: 'Refreshing Orca & RepoShelf state...',
        percent: 96,
        done: false,
      });

      const snapshot = await buildSnapshot(orca);
      postProgress(orca, {
        operation: 'batch',
        target: scope,
        message: `Batch complete: ${res.succeeded.length} shelved, ${formatBytes(res.totalFreedBytes)} freed`,
        percent: 100,
        done: true,
      });
      return {
        ok: true,
        message: `Shelved ${res.succeeded.length} project(s), freed ${formatBytes(res.totalFreedBytes)}`,
        snapshot,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      postProgress(orca, { operation: 'batch', target: scope, message: msg, error: msg, done: true });
      return { ok: false, message: msg };
    }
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
