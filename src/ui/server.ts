import crypto from 'node:crypto';
import http from 'node:http';
import { URL } from 'node:url';
import { DEFAULT_RECENT_HOLD_DAYS } from '../artifacts.js';
import { addWorkspaceRoot, toggleStar } from '../config.js';
import {
  executeBatchShelve,
  executeDehydrate,
  executeDehydrateAll,
  executeShelve,
  executeWake,
  planBatchShelve,
  planDehydrate,
  planShelve,
  resolveLocalProjectPath,
  scanProjects,
} from '../engine.js';
import type {
  BatchOffloadScope,
  DeletionMode,
  LargeFileStrategy,
  SecretStrategy,
} from '../types.js';

function parseLargeFileStrategy(val: unknown): LargeFileStrategy {
  return val === 'release' || val === 'exclude' ? val : 'block';
}

function parseSecretStrategy(val: unknown): SecretStrategy | undefined {
  return val === 'keep-local' || val === 'vault' ? val : undefined;
}

function parseDeletionMode(body: Record<string, unknown>): DeletionMode {
  if (body.permanent === true || body.deletionMode === 'permanent') {
    return 'permanent';
  }
  return 'trash';
}

function parseOptionalRecentDays(val: unknown, fallback: number): number {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}
import { browseGitHubPath } from '../github.js';
import { listVaults } from '../vault.js';
import { renderDashboardHtml } from './html.js';
import { createJob, subscribeJob } from './jobs.js';

export interface UiServerOptions {
  port?: number;
  roots?: string[];
  includeCloud?: boolean;
}

export interface UiServerHandle {
  url: string;
  port: number;
  sessionToken: string;
  close: () => Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1024 * 1024) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function isLocalhostHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.split(':')[0]?.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost';
}

export async function startUiServer(options: UiServerOptions = {}): Promise<UiServerHandle> {
  const sessionToken = crypto.randomBytes(32).toString('hex');
  const requestedPort = options.port ?? 4747;
  let activeRoots = options.roots ? [...options.roots] : undefined;

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLocalhostHost(req.headers.host)) {
        sendJson(res, 403, { error: 'Invalid Host header' });
        return;
      }

      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const method = req.method ?? 'GET';

      if (method === 'GET' && url.pathname === '/') {
        const html = renderDashboardHtml(sessionToken);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && url.pathname === '/api/projects') {
        const refreshCloud = url.searchParams.get('refresh') === '1';
        const sortParam = url.searchParams.get('sort');
        const sort = sortParam === 'name' || sortParam === 'recent' ? sortParam : 'size';
        const respectRecentDays = parseOptionalRecentDays(
          url.searchParams.get('respectRecentDays'),
          0
        );
        const summary = await scanProjects({
          roots: activeRoots,
          includeCloud: options.includeCloud,
          refreshCloud,
          sort,
          respectRecentDays,
        });
        sendJson(res, 200, summary);
        return;
      }

      if (method === 'GET' && url.pathname === '/api/vault') {
        const vaults = await listVaults();
        sendJson(res, 200, { vaults });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/browse') {
        const repo = url.searchParams.get('repo') ?? '';
        const subpath = url.searchParams.get('path') ?? '';
        if (!repo) {
          sendJson(res, 400, { error: 'Missing repo query parameter' });
          return;
        }
        const data = await browseGitHubPath(repo, subpath);
        sendJson(res, 200, data);
        return;
      }

      if (method === 'GET' && url.pathname.startsWith('/api/jobs/') && url.pathname.endsWith('/events')) {
        const parts = url.pathname.split('/');
        const jobId = parts[3] ?? '';
        if (!jobId || !subscribeJob(jobId, res)) {
          sendJson(res, 404, { error: 'Job not found' });
        }
        return;
      }

      // All mutating POST routes require sessionToken
      if (method === 'POST') {
        const tokenHeader = req.headers['x-reposhelf-token'];
        if (tokenHeader !== sessionToken) {
          sendJson(res, 403, { error: 'Forbidden: invalid or missing X-Reposhelf-Token' });
          return;
        }

        const body = await readJsonBody(req);

        if (url.pathname === '/api/star') {
          const key = String(body.key ?? '').trim();
          if (!key) {
            sendJson(res, 400, { error: 'Missing key' });
            return;
          }
          const forceState = typeof body.starred === 'boolean' ? body.starred : undefined;
          const result = await toggleStar(key, forceState);
          sendJson(res, 200, result);
          return;
        }

        if (url.pathname === '/api/dehydrate/all/start') {
          const deletionMode = parseDeletionMode(body);
          const includeHeldBack = Boolean(body.includeHeldBack);
          const respectRecentDays = parseOptionalRecentDays(
            body.respectRecentDays,
            includeHeldBack ? 0 : DEFAULT_RECENT_HOLD_DAYS
          );
          const job = createJob();
          void (async () => {
            try {
              const result = await executeDehydrateAll({
                roots: activeRoots,
                deletionMode,
                respectRecentDays,
                includeHeldBack,
                onEvent: (ev) => job.emit(ev),
              });
              job.finish({ type: 'done', result });
            } catch (err) {
              job.finish({ type: 'error', error: err instanceof Error ? err.message : String(err) });
            }
          })();
          sendJson(res, 200, { jobId: job.id });
          return;
        }

        if (url.pathname === '/api/dehydrate/all') {
          const deletionMode = parseDeletionMode(body);
          const includeHeldBack = Boolean(body.includeHeldBack);
          const respectRecentDays = parseOptionalRecentDays(
            body.respectRecentDays,
            includeHeldBack ? 0 : DEFAULT_RECENT_HOLD_DAYS
          );
          const result = await executeDehydrateAll({
            dryRun: Boolean(body.dryRun),
            roots: activeRoots,
            deletionMode,
            respectRecentDays,
            includeHeldBack,
          });
          sendJson(res, 200, result);
          return;
        }

        if (url.pathname === '/api/dehydrate/plan') {
          const target = String(body.target ?? '');
          if (!target) {
            sendJson(res, 400, { error: 'Missing target' });
            return;
          }
          const resolved = await resolveLocalProjectPath(target, activeRoots);
          const deletionMode = parseDeletionMode(body);
          const includeHeldBack = Boolean(body.includeHeldBack);
          const respectRecentDays = parseOptionalRecentDays(
            body.respectRecentDays,
            includeHeldBack ? 0 : DEFAULT_RECENT_HOLD_DAYS
          );
          const selectedRelPaths = Array.isArray(body.selectedRelPaths)
            ? body.selectedRelPaths.map(String)
            : undefined;
          const plan = await planDehydrate(resolved, {
            deletionMode,
            respectRecentDays,
            includeHeldBack,
            selectedRelPaths,
            persistPlan: true,
          });
          sendJson(res, 200, plan);
          return;
        }

        if (url.pathname === '/api/shelve/batch/plan') {
          const rawScope = String(body.scope ?? 'unstarred');
          const scope: BatchOffloadScope =
            rawScope === 'starred' || rawScope === 'all' ? rawScope : 'unstarred';
          const result = await planBatchShelve({
            scope,
            createRepo: Boolean(body.createRepo),
            force: Boolean(body.force),
            largeFileStrategy: parseLargeFileStrategy(body.largeFileStrategy),
            secretStrategy: parseSecretStrategy(body.secretStrategy),
            roots: activeRoots,
          });
          sendJson(res, 200, result);
          return;
        }

        if (url.pathname === '/api/shelve/batch/start') {
          const rawScope = String(body.scope ?? 'unstarred');
          const scope: BatchOffloadScope =
            rawScope === 'starred' || rawScope === 'all' ? rawScope : 'unstarred';
          const targets = Array.isArray(body.targets) ? body.targets.map(String) : undefined;
          const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined;
          const job = createJob();
          void (async () => {
            try {
              const result = await executeBatchShelve({
                scope,
                targets,
                createRepo: Boolean(body.createRepo),
                force: Boolean(body.force),
                largeFileStrategy: parseLargeFileStrategy(body.largeFileStrategy),
                secretStrategy: parseSecretStrategy(body.secretStrategy),
                note,
                roots: activeRoots,
                onEvent: (ev) => job.emit(ev),
              });
              job.finish({ type: 'done', result });
            } catch (err) {
              job.finish({ type: 'error', error: err instanceof Error ? err.message : String(err) });
            }
          })();
          sendJson(res, 200, { jobId: job.id });
          return;
        }

        if (url.pathname === '/api/shelve/batch') {
          const rawScope = String(body.scope ?? 'unstarred');
          const scope: BatchOffloadScope =
            rawScope === 'starred' || rawScope === 'all' ? rawScope : 'unstarred';
          const targets = Array.isArray(body.targets) ? body.targets.map(String) : undefined;
          const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined;
          const result = await executeBatchShelve({
            scope,
            targets,
            createRepo: Boolean(body.createRepo),
            force: Boolean(body.force),
            largeFileStrategy: parseLargeFileStrategy(body.largeFileStrategy),
            secretStrategy: parseSecretStrategy(body.secretStrategy),
            note,
            roots: activeRoots,
          });
          sendJson(res, 200, result);
          return;
        }

        if (url.pathname === '/api/roots') {
          const dir = String(body.dir ?? '').trim();
          if (!dir) {
            sendJson(res, 400, { error: 'Missing dir' });
            return;
          }
          const updated = await addWorkspaceRoot(dir);
          activeRoots = updated.roots;
          sendJson(res, 200, { roots: updated.roots });
          return;
        }

        if (url.pathname === '/api/dehydrate') {
          const target = String(body.target ?? '');
          if (!target) {
            sendJson(res, 400, { error: 'Missing target' });
            return;
          }
          const deletionMode = parseDeletionMode(body);
          const confirmPlanId =
            typeof body.confirmPlanId === 'string' && body.confirmPlanId.trim()
              ? body.confirmPlanId.trim()
              : typeof body.planId === 'string' && body.planId.trim()
                ? body.planId.trim()
                : undefined;
          const includeHeldBack = Boolean(body.includeHeldBack);
          const respectRecentDays = parseOptionalRecentDays(body.respectRecentDays, 0);
          const selectedRelPaths = Array.isArray(body.selectedRelPaths)
            ? body.selectedRelPaths.map(String)
            : undefined;
          const result = await executeDehydrate(target, {
            dryRun: Boolean(body.dryRun),
            roots: activeRoots,
            deletionMode,
            respectRecentDays,
            includeHeldBack,
            selectedRelPaths,
            confirmPlanId,
          });
          sendJson(res, 200, result);
          return;
        }

        if (url.pathname === '/api/shelve/plan') {
          const target = String(body.target ?? '');
          if (!target) {
            sendJson(res, 400, { error: 'Missing target' });
            return;
          }
          const plan = await planShelve(target, {
            createRepo: Boolean(body.createRepo),
            noStub: Boolean(body.noStub),
            force: Boolean(body.force),
            largeFileStrategy: parseLargeFileStrategy(body.largeFileStrategy),
            secretStrategy: parseSecretStrategy(body.secretStrategy),
            roots: activeRoots,
          });
          sendJson(res, 200, plan);
          return;
        }

        if (url.pathname === '/api/shelve/start') {
          const target = String(body.target ?? '');
          if (!target) {
            sendJson(res, 400, { error: 'Missing target' });
            return;
          }
          const job = createJob();
          const name = target.split('/').pop() || target;
          job.emit({ type: 'start', total: 1, readyCount: 1, totalFreeableBytes: 0 });
          job.emit({ type: 'item-start', index: 1, total: 1, name, branch: '', sizeBytes: 0 });
          void (async () => {
            try {
              const result = await executeShelve(target, {
                force: Boolean(body.force),
                createRepo: Boolean(body.createRepo),
                noStub: Boolean(body.noStub),
                largeFileStrategy: parseLargeFileStrategy(body.largeFileStrategy),
                secretStrategy: parseSecretStrategy(body.secretStrategy),
                note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined,
                roots: activeRoots,
                onProgress: (msg, detail) =>
                  job.emit({
                    type: 'step',
                    name,
                    message: msg,
                    percent: detail?.percent,
                    phase: detail?.phase,
                  }),
              });
              job.emit({
                type: 'item-done',
                index: 1,
                total: 1,
                name: result.plan.name,
                status: 'ok',
                freedBytes: result.freedBytes,
                wipRef: result.wipRef,
              });
              job.finish({ type: 'done', result });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              job.emit({ type: 'item-done', index: 1, total: 1, name, status: 'error', freedBytes: 0, message: msg });
              job.finish({ type: 'error', error: msg });
            }
          })();
          sendJson(res, 200, { jobId: job.id });
          return;
        }

        if (url.pathname === '/api/shelve') {
          const target = String(body.target ?? '');
          if (!target) {
            sendJson(res, 400, { error: 'Missing target' });
            return;
          }
          const result = await executeShelve(target, {
            force: Boolean(body.force),
            createRepo: Boolean(body.createRepo),
            noStub: Boolean(body.noStub),
            largeFileStrategy: parseLargeFileStrategy(body.largeFileStrategy),
            secretStrategy: parseSecretStrategy(body.secretStrategy),
            note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined,
            roots: activeRoots,
          });
          sendJson(res, 200, result);
          return;
        }

        if (url.pathname === '/api/wake/start') {
          const target = String(body.target ?? '');
          if (!target) {
            sendJson(res, 400, { error: 'Missing target' });
            return;
          }
          const job = createJob();
          const name = target.split('/').pop() || target;
          job.emit({ type: 'start', mode: 'wake', total: 1, readyCount: 1, name });
          job.emit({ type: 'item-start', index: 1, total: 1, name, branch: '', sizeBytes: 0 });
          void (async () => {
            try {
              const result = await executeWake(target, {
                dir: typeof body.dir === 'string' && body.dir.trim() ? body.dir.trim() : undefined,
                install: Boolean(body.install),
                fullClone: Boolean(body.full),
                roots: activeRoots,
                onProgress: (msg, detail) =>
                  job.emit({
                    type: 'step',
                    name,
                    message: msg,
                    percent: detail?.percent,
                    phase: detail?.phase,
                  }),
              });
              job.emit({
                type: 'item-done',
                index: 1,
                total: 1,
                name: result.name,
                status: 'ok',
                sizeBytes: result.sizeBytes,
                freedBytes: 0,
                destPath: result.destPath,
                branch: result.branch,
                restoredWip: result.restoredWip,
                restoredVaultCount: result.restoredVaultFiles.length,
              });
              job.finish({ type: 'done', mode: 'wake', result });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              job.emit({
                type: 'item-done',
                index: 1,
                total: 1,
                name,
                status: 'error',
                freedBytes: 0,
                message: msg,
              });
              job.finish({ type: 'error', error: msg });
            }
          })();
          sendJson(res, 200, { jobId: job.id });
          return;
        }

        if (url.pathname === '/api/wake') {
          const target = String(body.target ?? '');
          if (!target) {
            sendJson(res, 400, { error: 'Missing target' });
            return;
          }
          const result = await executeWake(target, {
            install: Boolean(body.install),
            fullClone: Boolean(body.full),
            roots: activeRoots,
          });
          sendJson(res, 200, result);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;

  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    sessionToken,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
