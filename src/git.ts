import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileAsync, tryExecFile } from './exec.js';
import type { GitInspection } from './types.js';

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

export async function inspectGitRepo(repoPath: string): Promise<GitInspection> {
  const inside = await isGitRepository(repoPath);
  if (!inside) {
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

  // Linked worktree detection
  const [gitDirRes, commonDirRes] = await Promise.all([
    tryExecFile('git', ['rev-parse', '--git-dir'], { cwd: repoPath }),
    tryExecFile('git', ['rev-parse', '--git-common-dir'], { cwd: repoPath }),
  ]);
  const resolvedGitDir = gitDirRes.ok ? path.resolve(repoPath, gitDirRes.stdout.trim()) : '';
  const resolvedCommonDir = commonDirRes.ok ? path.resolve(repoPath, commonDirRes.stdout.trim()) : '';
  const isWorktree = Boolean(resolvedGitDir && resolvedCommonDir && resolvedGitDir !== resolvedCommonDir);
  const mainWorktreePath =
    isWorktree && path.basename(resolvedCommonDir) === '.git'
      ? path.dirname(resolvedCommonDir)
      : null;

  // Branch name (works even on unborn HEAD)
  const symRef = await tryExecFile('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: repoPath });
  let branch = symRef.ok ? symRef.stdout.trim() : '';
  if (!branch) {
    const revBranch = await tryExecFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath });
    branch = revBranch.ok ? revBranch.stdout.trim() : 'HEAD';
  }

  // HEAD SHA
  const headRes = await tryExecFile('git', ['rev-parse', 'HEAD'], { cwd: repoPath });
  const headSha = headRes.ok ? headRes.stdout.trim() : null;

  // Remote
  let remoteName: string | null = null;
  let remoteUrl: string | null = null;
  const originRes = await tryExecFile('git', ['remote', 'get-url', 'origin'], { cwd: repoPath });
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

  // Status
  const statusRes = await tryExecFile('git', ['status', '--porcelain=v1', '-uall'], { cwd: repoPath });
  let stagedCount = 0;
  let modifiedCount = 0;
  let untrackedCount = 0;
  if (statusRes.ok && statusRes.stdout) {
    for (const line of statusRes.stdout.split('\n')) {
      if (!line) continue;
      if (line.startsWith('??')) {
        untrackedCount += 1;
      } else {
        const x = line[0];
        const y = line[1];
        if (x && x !== ' ') stagedCount += 1;
        if (y && y !== ' ') modifiedCount += 1;
      }
    }
  }

  // Unpushed commits
  let unpushedCount = 0;
  let isHeadOnRemote = false;
  if (headSha && remoteName) {
    const upstreamCount = await tryExecFile('git', ['rev-list', '--count', '@{u}..HEAD'], { cwd: repoPath });
    if (upstreamCount.ok) {
      unpushedCount = Number.parseInt(upstreamCount.stdout.trim(), 10) || 0;
      isHeadOnRemote = unpushedCount === 0;
    } else {
      const remoteContains = await tryExecFile('git', ['branch', '-r', '--contains', headSha], { cwd: repoPath });
      if (remoteContains.ok && remoteContains.stdout.trim().length > 0) {
        isHeadOnRemote = true;
        unpushedCount = 0;
      } else {
        const totalCommits = await tryExecFile('git', ['rev-list', '--count', 'HEAD'], { cwd: repoPath });
        unpushedCount = totalCommits.ok ? Number.parseInt(totalCommits.stdout.trim(), 10) || 1 : 1;
      }
    }
  }

  return {
    isGitRepo: true,
    isWorktree,
    mainWorktreePath,
    branch: branch || 'main',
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

    const commitRes = await execFileAsync('git', commitArgs, { cwd: repoPath });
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

export async function clonePartialWithFallback(
  remoteUrl: string,
  targetDir: string,
  fullClone = false
): Promise<void> {
  if (!fullClone) {
    const partial = await tryExecFile('git', ['clone', '--filter=blob:none', remoteUrl, targetDir]);
    if (partial.ok) {
      return;
    }
  }
  await execFileAsync('git', ['clone', remoteUrl, targetDir]);
}

export async function restoreWipSnapshot(
  repoPath: string,
  wipRef: string,
  baseBranch: string,
  baseSha: string | null
): Promise<void> {
  const localRestoreRef = 'refs/reposhelf/restore';
  await execFileAsync('git', ['fetch', 'origin', `${wipRef}:${localRestoreRef}`], { cwd: repoPath });

  if (baseSha) {
    await execFileAsync('git', ['checkout', '-B', baseBranch, baseSha], { cwd: repoPath });
    await execFileAsync('git', ['read-tree', '--reset', '-u', localRestoreRef], { cwd: repoPath });
    await execFileAsync('git', ['reset', '--mixed', baseSha], { cwd: repoPath });
  } else {
    // Unborn base repo: check out WIP tree then orphan-reset so files remain staged/untracked
    await execFileAsync('git', ['checkout', '-B', baseBranch, localRestoreRef], { cwd: repoPath });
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

export async function checkoutBranch(repoPath: string, branch: string, baseSha: string | null): Promise<void> {
  if (!branch || branch === 'HEAD') {
    if (baseSha) {
      await execFileAsync('git', ['checkout', baseSha], { cwd: repoPath });
    }
    return;
  }

  const checkoutExisting = await tryExecFile('git', ['checkout', branch], { cwd: repoPath });
  if (!checkoutExisting.ok && baseSha) {
    await execFileAsync('git', ['checkout', '-B', branch, baseSha], { cwd: repoPath });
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
