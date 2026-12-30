import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileAsync, execFileStream, tryExecFile, tryExecFileStream } from './exec.js';
import type { GitInspection, ProgressDetail } from './types.js';

export function parseGitHubOwnerRepo(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  const httpsMatch = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (httpsMatch) {
    return `${httpsMatch[1]}/${httpsMatch[2]}`;
  }
  const sshMatch = trimmed.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (sshMatch) {
    return `${sshMatch[1]}/${sshMatch[2]}`;
  }
  const sshUrlMatch = trimmed.match(/^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (sshUrlMatch) {
    return `${sshUrlMatch[1]}/${sshUrlMatch[2]}`;
  }
  return null;
}

export async function isGitRepository(dirPath: string): Promise<boolean> {
  const res = await tryExecFile('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dirPath });
  return res.ok && res.stdout.trim() === 'true';
}

export interface GitInspectHints {
  isWorktree?: boolean;
  mainWorktreePath?: string | null;
  remoteUrl?: string | null;
}

export async function inspectGitRepo(
  repoPath: string,
  hints?: GitInspectHints
): Promise<GitInspection> {
  let isWorktree = hints?.isWorktree ?? false;
  let mainWorktreePath = hints?.mainWorktreePath ?? null;
  let remoteName: string | null = hints?.remoteUrl ? 'origin' : null;
  let remoteUrl: string | null = hints?.remoteUrl ?? null;

  // Single git call: porcelain=v2 --branch gives branch, HEAD SHA, ahead/behind, and status
  const statusRes = await tryExecFile(
    'git',
    ['status', '--porcelain=v2', '--branch', '-uall'],
    { cwd: repoPath }
  );
  if (!statusRes.ok) {
    return {
      isGitRepo: false,
      isWorktree: false,
      mainWorktreePath: null,
      branch: '',
      headSha: null,
      remoteName: null,
      remoteUrl: null,
      githubRepo: null,
      stagedCount: 0,
      modifiedCount: 0,
      untrackedCount: 0,
      unpushedCount: 0,
      isHeadOnRemote: false,
      isDirty: false,
    };
  }

  let branch = 'main';
  let headSha: string | null = null;
  let hasUpstream = false;
  let unpushedCount = 0;
  let stagedCount = 0;
  let modifiedCount = 0;
  let untrackedCount = 0;

  for (const line of statusRes.stdout.split('\n')) {
    if (!line) continue;
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length).trim();
      headSha = oid === '(initial)' ? null : oid;
    } else if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      branch = head === '(detached)' ? 'HEAD' : head || 'main';
    } else if (line.startsWith('# branch.ab ')) {
      hasUpstream = true;
      const m = line.match(/\+(\d+)/);
      unpushedCount = m ? Number.parseInt(m[1], 10) || 0 : 0;
    } else if (line.startsWith('? ')) {
      untrackedCount += 1;
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const xy = line.slice(2, 4);
      if (xy[0] && xy[0] !== '.') stagedCount += 1;
      if (xy[1] && xy[1] !== '.') modifiedCount += 1;
    } else if (line.startsWith('u ')) {
      stagedCount += 1;
      modifiedCount += 1;
    }
  }

  // Only inspect worktree/remote via git if hints were not provided by Rust
  if (hints === undefined) {
    const [gitDirRes, commonDirRes, originRes] = await Promise.all([
      tryExecFile('git', ['rev-parse', '--git-dir'], { cwd: repoPath }),
      tryExecFile('git', ['rev-parse', '--git-common-dir'], { cwd: repoPath }),
      tryExecFile('git', ['remote', 'get-url', 'origin'], { cwd: repoPath }),
    ]);
    const resolvedGitDir = gitDirRes.ok ? path.resolve(repoPath, gitDirRes.stdout.trim()) : '';
    const resolvedCommonDir = commonDirRes.ok ? path.resolve(repoPath, commonDirRes.stdout.trim()) : '';
    isWorktree = Boolean(resolvedGitDir && resolvedCommonDir && resolvedGitDir !== resolvedCommonDir);
    mainWorktreePath =
      isWorktree && path.basename(resolvedCommonDir) === '.git'
        ? path.dirname(resolvedCommonDir)
        : null;

    if (originRes.ok && originRes.stdout.trim()) {
      remoteName = 'origin';
      remoteUrl = originRes.stdout.trim();
    } else {
      const remotesRes = await tryExecFile('git', ['remote'], { cwd: repoPath });
      const firstRemote = remotesRes.ok ? remotesRes.stdout.trim().split('\n')[0]?.trim() : '';
      if (firstRemote) {
        const urlRes = await tryExecFile('git', ['remote', 'get-url', firstRemote], { cwd: repoPath });
        if (urlRes.ok && urlRes.stdout.trim()) {
          remoteName = firstRemote;
          remoteUrl = urlRes.stdout.trim();
        }
      }
    }
  }

  let isHeadOnRemote = false;
  if (headSha && remoteUrl) {
    if (hasUpstream) {
      isHeadOnRemote = unpushedCount === 0;
    } else {
      const remoteContains = await tryExecFile('git', ['branch', '-r', '--contains', headSha], {
        cwd: repoPath,
      });
      if (remoteContains.ok && remoteContains.stdout.trim().length > 0) {
        isHeadOnRemote = true;
        unpushedCount = 0;
      } else {
        unpushedCount = 1;
      }
    }
  }

  return {
    isGitRepo: true,
    isWorktree,
    mainWorktreePath,
    branch,
    headSha,
    remoteName,
    remoteUrl,
    githubRepo: parseGitHubOwnerRepo(remoteUrl),
    stagedCount,
    modifiedCount,
    untrackedCount,
    unpushedCount,
    isHeadOnRemote,
    isDirty: stagedCount > 0 || modifiedCount > 0 || untrackedCount > 0,
  };
}

export function buildDehydratedRefName(baseBranch: string, repoPath: string): string {
  const sanitizedBranch = (baseBranch || 'HEAD').replace(/[^a-zA-Z0-9._-]/g, '-');
  const sanitizedDir = path.basename(repoPath).replace(/[^a-zA-Z0-9._-]/g, '-');
  const compactTs = new Date().toISOString().replace(/[:.]/g, '-');
  return `refs/heads/dehydrated/${sanitizedBranch}/${sanitizedDir}-${compactTs}`;
}

export async function createAndPushWipSnapshot(
  repoPath: string,
  remote: string,
  baseBranch: string,
  headSha: string | null,
  options: {
    excludePaths?: string[];
    refName?: string;
    injectFiles?: Array<{ path: string; content: string }>;
    commitMessage?: string;
  } = {}
): Promise<{ wipRef: string; wipSha: string }> {
  const wipRef = options.refName ?? buildDehydratedRefName(baseBranch, repoPath);
  const tmpIndex = path.join(os.tmpdir(), `reposhelf-idx-${process.pid}-${Date.now()}`);

  try {
    // Use git rev-parse --git-path index so linked worktrees (where .git is a file) work cleanly
    const gitIndexRes = await tryExecFile('git', ['rev-parse', '--git-path', 'index'], { cwd: repoPath });
    const realIndex = gitIndexRes.ok
      ? path.resolve(repoPath, gitIndexRes.stdout.trim())
      : path.join(repoPath, '.git', 'index');
    try {
      await fs.copyFile(realIndex, tmpIndex);
    } catch {
      // No existing index (fresh unborn repo) — git add -A will create tmpIndex
    }

    const env = { GIT_INDEX_FILE: tmpIndex };
    await execFileAsync('git', ['add', '-A'], { cwd: repoPath, env });

    if (options.excludePaths && options.excludePaths.length > 0) {
      await tryExecFile(
        'git',
        ['rm', '--cached', '--ignore-unmatch', '-f', '--', ...options.excludePaths],
        { cwd: repoPath, env }
      );
    }

    if (options.injectFiles && options.injectFiles.length > 0) {
      for (const file of options.injectFiles) {
        const hashRes = await execFileAsync('git', ['hash-object', '-w', '--stdin'], {
          cwd: repoPath,
          input: file.content,
        });
        const blobSha = hashRes.stdout.trim();
        await execFileAsync(
          'git',
          ['update-index', '--add', '--cacheinfo', `100644,${blobSha},${file.path}`],
          { cwd: repoPath, env }
        );
      }
    }

    const treeRes = await execFileAsync('git', ['write-tree'], { cwd: repoPath, env });
    const treeSha = treeRes.stdout.trim();

    const message =
      options.commitMessage ??
      `reposhelf: dehydrated snapshot from ${baseBranch} on ${os.hostname()} (${new Date().toISOString()})`;
    const commitArgs = ['commit-tree', treeSha];
    if (headSha) {
      commitArgs.push('-p', headSha);
    }
    commitArgs.push('-m', message);

    const commitEnv: NodeJS.ProcessEnv = { ...process.env };
    const [nameCfg, emailCfg] = await Promise.all([
      tryExecFile('git', ['config', '--get', 'user.name'], { cwd: repoPath }),
      tryExecFile('git', ['config', '--get', 'user.email'], { cwd: repoPath }),
    ]);
    if ((!nameCfg.ok || !nameCfg.stdout.trim()) && !commitEnv.GIT_AUTHOR_NAME) {
      commitEnv.GIT_AUTHOR_NAME = 'RepoShelf Snapshot';
    }
    if ((!nameCfg.ok || !nameCfg.stdout.trim()) && !commitEnv.GIT_COMMITTER_NAME) {
      commitEnv.GIT_COMMITTER_NAME = 'RepoShelf Snapshot';
    }
    if ((!emailCfg.ok || !emailCfg.stdout.trim()) && !commitEnv.GIT_AUTHOR_EMAIL) {
      commitEnv.GIT_AUTHOR_EMAIL = 'reposhelf@localhost';
    }
    if ((!emailCfg.ok || !emailCfg.stdout.trim()) && !commitEnv.GIT_COMMITTER_EMAIL) {
      commitEnv.GIT_COMMITTER_EMAIL = 'reposhelf@localhost';
    }

    const commitRes = await execFileAsync('git', commitArgs, { cwd: repoPath, env: commitEnv });
    const wipSha = commitRes.stdout.trim();

    await execFileAsync('git', ['push', remote, `${wipSha}:${wipRef}`], { cwd: repoPath });
    await verifyRemoteRefSha(repoPath, remote, wipRef, wipSha);

    return { wipRef, wipSha };
  } finally {
    await fs.unlink(tmpIndex).catch(() => {});
  }
}

export async function pruneWorktreeOnMain(mainWorktreePath: string): Promise<void> {
  await tryExecFile('git', ['-C', mainWorktreePath, 'worktree', 'prune']);
}

export async function pushBranchAndVerify(
  repoPath: string,
  remote: string,
  branch: string,
  expectedSha: string
): Promise<void> {
  await execFileAsync('git', ['push', '-u', remote, branch], { cwd: repoPath });
  await verifyRemoteRefSha(repoPath, remote, `refs/heads/${branch}`, expectedSha);
}

export async function verifyRemoteRefSha(
  repoPath: string,
  remote: string,
  ref: string,
  expectedSha: string
): Promise<void> {
  const res = await execFileAsync('git', ['ls-remote', remote, ref], { cwd: repoPath });
  const lines = res.stdout.trim().split('\n').filter(Boolean);
  const matched = lines.some((line) => line.split(/\s+/)[0] === expectedSha);
  if (!matched) {
    throw new Error(
      `Remote verification failed for ${remote} ${ref}: expected SHA ${expectedSha}, got "${res.stdout.trim()}"`
    );
  }
}

export async function addRemote(repoPath: string, name: string, url: string): Promise<void> {
  await execFileAsync('git', ['remote', 'add', name, url], { cwd: repoPath });
}

const GIT_PROGRESS_WEIGHTS: Array<{
  pattern: RegExp;
  start: number;
  end: number;
}> = [
  { pattern: /Counting objects:\s+(\d+)%/i, start: 0.0, end: 0.12 },
  { pattern: /Compressing objects:\s+(\d+)%/i, start: 0.12, end: 0.2 },
  { pattern: /Receiving objects:\s+(\d+)%/i, start: 0.2, end: 0.75 },
  { pattern: /Resolving deltas:\s+(\d+)%/i, start: 0.75, end: 0.9 },
  { pattern: /Updating files:\s+(\d+)%/i, start: 0.9, end: 1.0 },
];

export function parseGitProgressLine(
  line: string,
  rangeStart: number,
  rangeEnd: number
): { message: string; percent?: number } | null {
  const cleaned = line.replace(/^remote:\s*/i, '').trim();
  if (!cleaned) return null;

  for (const w of GIT_PROGRESS_WEIGHTS) {
    const m = cleaned.match(w.pattern);
    if (m) {
      const subPct = Math.max(0, Math.min(100, Number(m[1])));
      const frac = w.start + (w.end - w.start) * (subPct / 100);
      const percent = Math.round(rangeStart + (rangeEnd - rangeStart) * frac);
      return { message: cleaned, percent };
    }
  }

  if (/^(Enumerating objects|Cloning into)/i.test(cleaned)) {
    return { message: cleaned };
  }

  return null;
}

function makeGitProgressEmitter(
  rangeStart: number,
  rangeEnd: number,
  phase: string,
  onProgress?: (step: string, detail?: ProgressDetail) => void
): (line: string) => void {
  if (!onProgress) return () => {};
  let lastPercent = rangeStart;
  let lastEmitAt = 0;
  let lastBucket = '';

  return (line: string) => {
    const parsed = parseGitProgressLine(line, rangeStart, rangeEnd);
    if (!parsed) return;

    const bucket = parsed.message.split(':')[0] ?? '';
    const nextPercent =
      typeof parsed.percent === 'number'
        ? Math.max(lastPercent, Math.min(rangeEnd, parsed.percent))
        : lastPercent;

    const now = Date.now();
    const phaseChanged = bucket !== lastBucket;
    const finished = parsed.message.includes('100%') || parsed.message.includes('done.');
    if (!phaseChanged && !finished && now - lastEmitAt < 125) {
      return;
    }

    lastPercent = nextPercent;
    lastBucket = bucket;
    lastEmitAt = now;
    onProgress(parsed.message, {
      message: parsed.message,
      percent: nextPercent,
      phase,
    });
  };
}

export interface CloneOptions {
  branch?: string;
  noCheckout?: boolean;
}

export async function clonePartialWithFallback(
  remoteUrl: string,
  targetDir: string,
  fullClone = false,
  onProgress?: (step: string, detail?: ProgressDetail) => void,
  opts: CloneOptions = {}
): Promise<void> {
  const noCheckoutArgs = opts.noCheckout ? ['--no-checkout'] : [];
  const cloneRangeEnd = opts.noCheckout && !fullClone ? 35 : 78;
  const cloneEnv = { GIT_PROGRESS_DELAY: '0' };

  if (!fullClone) {
    if (opts.branch && opts.branch !== 'HEAD') {
      const single = await tryExecFileStream(
        'git',
        [
          'clone',
          '--progress',
          '--filter=blob:none',
          ...noCheckoutArgs,
          '--branch',
          opts.branch,
          '--single-branch',
          remoteUrl,
          targetDir,
        ],
        {
          timeoutMs: 0,
          env: cloneEnv,
          onStderrLine: makeGitProgressEmitter(15, cloneRangeEnd, 'clone', onProgress),
        }
      );
      if (single.ok) {
        return;
      }
      await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {});
    }

    const partial = await tryExecFileStream(
      'git',
      ['clone', '--progress', '--filter=blob:none', ...noCheckoutArgs, remoteUrl, targetDir],
      {
        timeoutMs: 0,
        env: cloneEnv,
        onStderrLine: makeGitProgressEmitter(15, cloneRangeEnd, 'clone', onProgress),
      }
    );
    if (partial.ok) {
      return;
    }
    await fs.rm(targetDir, { recursive: true, force: true }).catch(() => {});
  }

  await execFileStream(
    'git',
    ['clone', '--progress', ...noCheckoutArgs, remoteUrl, targetDir],
    {
      timeoutMs: 0,
      env: cloneEnv,
      onStderrLine: makeGitProgressEmitter(15, cloneRangeEnd, 'clone', onProgress),
    }
  );
}

export async function restoreWipSnapshot(
  repoPath: string,
  wipRef: string,
  baseBranch: string,
  baseSha: string | null,
  onProgress?: (step: string, detail?: ProgressDetail) => void
): Promise<void> {
  const localRestoreRef = 'refs/reposhelf/restore';
  const streamEnv = { GIT_PROGRESS_DELAY: '0' };

  await execFileStream(
    'git',
    ['fetch', '--progress', 'origin', `${wipRef}:${localRestoreRef}`],
    {
      cwd: repoPath,
      timeoutMs: 0,
      env: streamEnv,
      onStderrLine: makeGitProgressEmitter(35, 50, 'wip', onProgress),
    }
  );

  if (baseSha) {
    const hasBase = (
      await tryExecFile('git', ['cat-file', '-e', `${baseSha}^{commit}`], { cwd: repoPath })
    ).ok;
    if (!hasBase) {
      await execFileStream(
        'git',
        ['fetch', '--progress', 'origin', baseSha],
        {
          cwd: repoPath,
          timeoutMs: 0,
          env: streamEnv,
          onStderrLine: makeGitProgressEmitter(45, 50, 'wip', onProgress),
        }
      );
    }

    if (baseBranch && baseBranch !== 'HEAD') {
      await execFileAsync('git', ['update-ref', `refs/heads/${baseBranch}`, baseSha], { cwd: repoPath });
      await execFileAsync('git', ['symbolic-ref', 'HEAD', `refs/heads/${baseBranch}`], { cwd: repoPath });
    } else {
      await execFileAsync('git', ['update-ref', '--no-deref', 'HEAD', baseSha], { cwd: repoPath });
    }

    onProgress?.('Downloading working-tree files from GitHub...', {
      message: 'Downloading working-tree files from GitHub...',
      percent: 50,
      phase: 'wip',
    });
    await execFileStream(
      'git',
      ['read-tree', '--reset', '-u', localRestoreRef],
      {
        cwd: repoPath,
        timeoutMs: 0,
        env: streamEnv,
        onStderrLine: makeGitProgressEmitter(50, 85, 'wip', onProgress),
      }
    );
    await execFileAsync('git', ['reset', '--mixed', baseSha], { cwd: repoPath });
  } else {
    // Unborn base repo: check out WIP tree then orphan-reset so files remain staged/untracked
    onProgress?.('Downloading working-tree files from GitHub...', {
      message: 'Downloading working-tree files from GitHub...',
      percent: 50,
      phase: 'wip',
    });
    await execFileStream(
      'git',
      ['checkout', '--progress', '-B', baseBranch, localRestoreRef],
      {
        cwd: repoPath,
        timeoutMs: 0,
        env: streamEnv,
        onStderrLine: makeGitProgressEmitter(50, 85, 'wip', onProgress),
      }
    );
  }

  // Strip temporary RepoShelf handoff files unless they were actually tracked in baseSha
  const stripCandidates = ['REPOSHELF_HANDOFF.md', '.reposhelf/handoff.json'];
  for (const rel of stripCandidates) {
    const trackedInBase = baseSha
      ? (await tryExecFile('git', ['cat-file', '-e', `${baseSha}:${rel}`], { cwd: repoPath })).ok
      : false;
    if (!trackedInBase) {
      await fs.rm(path.join(repoPath, rel), { force: true }).catch(() => {});
    }
  }
  await fs.rmdir(path.join(repoPath, '.reposhelf')).catch(() => {});

  await tryExecFile('git', ['update-ref', '-d', localRestoreRef], { cwd: repoPath });
}

export async function checkoutBranch(
  repoPath: string,
  branch: string,
  baseSha: string | null,
  onProgress?: (step: string, detail?: ProgressDetail) => void
): Promise<void> {
  const streamEnv = { GIT_PROGRESS_DELAY: '0' };
  onProgress?.(`Downloading working-tree files (${branch || 'HEAD'})...`, {
    message: `Downloading working-tree files (${branch || 'HEAD'})...`,
    percent: 45,
    phase: 'checkout',
  });

  if (!branch || branch === 'HEAD') {
    if (baseSha) {
      await execFileStream('git', ['checkout', '--progress', baseSha], {
        cwd: repoPath,
        timeoutMs: 0,
        env: streamEnv,
        onStderrLine: makeGitProgressEmitter(45, 85, 'checkout', onProgress),
      });
    }
    return;
  }

  const checkoutExisting = await tryExecFileStream('git', ['checkout', '--progress', branch], {
    cwd: repoPath,
    timeoutMs: 0,
    env: streamEnv,
    onStderrLine: makeGitProgressEmitter(45, 85, 'checkout', onProgress),
  });
  if (!checkoutExisting.ok && baseSha) {
    await execFileStream('git', ['checkout', '--progress', '-B', branch, baseSha], {
      cwd: repoPath,
      timeoutMs: 0,
      env: streamEnv,
      onStderrLine: makeGitProgressEmitter(45, 85, 'checkout', onProgress),
    });
  }
}

export async function deleteRemoteRef(
  repoPath: string,
  remote: string,
  ref: string
): Promise<boolean> {
  const res = await tryExecFile('git', ['push', remote, '--delete', ref], { cwd: repoPath });
  return res.ok;
}
