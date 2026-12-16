import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { tryExecFile } from './exec.js';
import { rustFindOversized, rustSizePaths } from './native.js';
import type {
  ArtifactEntry,
  IgnoredFileEntry,
  OversizedFileEntry,
  SystemDiskInfo,
} from './types.js';

export const REBUILDABLE_DIR_NAMES = new Set([
  'node_modules',
  '.venv',
  'venv',
  'target',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.astro',
  'dist',
  'build',
  '.turbo',
  '.cache',
  '.parcel-cache',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.gradle',
  'Pods',
  'DerivedData',
  'coverage',
  '.tox',
  '.nox',
  '.output',
  '.vite',
  '.angular',
  'out',
  '.godot',
  '.vercel',
  '.bundle',
  'dist-test',
]);

const NON_GIT_REBUILDABLE_DIR_NAMES = new Set([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.parcel-cache',
  '.vite',
  'Pods',
]);

const SAFE_JUNK_BASENAMES = new Set(['.DS_Store', 'Thumbs.db', '.eslintcache']);
const EXCLUDED_ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template', '.env.schema']);
const MAX_VAULT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export async function getDirectorySize(targetPath: string): Promise<number> {
  const rustSizes = await rustSizePaths([targetPath]);
  if (rustSizes && typeof rustSizes[targetPath] === 'number') {
    return rustSizes[targetPath];
  }
  if (process.platform !== 'win32') {
    const du = await tryExecFile('du', ['-sk', targetPath], { timeoutMs: 30_000 });
    if (du.ok && du.stdout.trim()) {
      const kb = Number.parseInt(du.stdout.trim().split(/\s+/)[0] ?? '', 10);
      if (Number.isFinite(kb) && kb >= 0) {
        return kb * 1024;
      }
    }
  }
  return getDirectorySizeFallback(targetPath);
}

async function getDirectorySizeFallback(targetPath: string): Promise<number> {
  try {
    const stat = await fs.lstat(targetPath);
    if (stat.isSymbolicLink()) {
      return 0;
    }
    if (!stat.isDirectory()) {
      return stat.size;
    }
    let total = 0;
    const entries = await fs.readdir(targetPath, { withFileTypes: true });
    for (const entry of entries) {
      const childPath = path.join(targetPath, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        total += await getDirectorySizeFallback(childPath);
      } else if (entry.isFile()) {
        try {
          const childStat = await fs.lstat(childPath);
          total += childStat.size;
        } catch {
          // ignore transient files
        }
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export async function hasTrackedFiles(repoPath: string, relPath: string): Promise<boolean> {
  const res = await tryExecFile('git', ['ls-files', '--', relPath], { cwd: repoPath });
  if (!res.ok) {
    // Fail-safe: if git cannot verify, assume tracked so we never delete it
    return true;
  }
  return res.stdout.trim().length > 0;
}

export async function findRebuildableArtifacts(
  repoPath: string,
  options: { isGitRepo?: boolean } = {}
): Promise<ArtifactEntry[]> {
  const isGitRepo = options.isGitRepo ?? true;
  const results: ArtifactEntry[] = [];

  async function walk(currentDir: string, relPrefix: string, depth: number): Promise<void> {
    if (depth > 4) return;
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name === '.git') continue;

      const relPath = relPrefix ? path.posix.join(relPrefix, entry.name) : entry.name;
      if (
        relPath === '.claude/worktrees' ||
        relPath === '.ideafactory/worktrees' ||
        relPath === '.worktrees'
      ) {
        continue;
      }
      const absPath = path.join(currentDir, entry.name);

      if (isGitRepo) {
        if (REBUILDABLE_DIR_NAMES.has(entry.name)) {
          const tracked = await hasTrackedFiles(repoPath, relPath);
          if (!tracked) {
            const sizeBytes = await getDirectorySize(absPath);
            results.push({ relPath, absPath, sizeBytes });
            continue; // do not descend into a directory we already mark for deletion
          }
        }
      } else {
        let isUnambiguousNonGitArtifact = NON_GIT_REBUILDABLE_DIR_NAMES.has(entry.name);
        if (!isUnambiguousNonGitArtifact && entry.name === 'target') {
          try {
            await fs.access(path.join(currentDir, 'Cargo.toml'));
            isUnambiguousNonGitArtifact = true;
          } catch {
            isUnambiguousNonGitArtifact = false;
          }
        }
        if (isUnambiguousNonGitArtifact) {
          const sizeBytes = await getDirectorySize(absPath);
          results.push({ relPath, absPath, sizeBytes });
          continue;
        }
      }

      await walk(absPath, relPath, depth + 1);
    }
  }

  await walk(repoPath, '', 0);
  return results.sort((a, b) => b.sizeBytes - a.sizeBytes);
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

export function isVaultCandidatePath(relPath: string, extraPatterns: string[] = []): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  const base = path.posix.basename(normalized);

  if (EXCLUDED_ENV_EXAMPLES.has(base)) {
    return false;
  }
  if (
    base === '.env' ||
    base.startsWith('.env.') ||
    base === '.dev.vars' ||
    base === '.npmrc' ||
    base === '.pypirc' ||
    base === 'docker-compose.override.yml' ||
    base.endsWith('.local.json') ||
    base.endsWith('.p8') ||
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.p12') ||
    base.endsWith('.jks') ||
    base.endsWith('.keystore') ||
    base === 'credentials.json' ||
    /^service[-_]?account.*\.json$/i.test(base)
  ) {
    return true;
  }

  for (const pat of extraPatterns) {
    const trimmed = pat.trim();
    if (!trimmed) continue;
    const regex = globToRegex(trimmed);
    if (regex.test(base) || regex.test(normalized)) {
      return true;
    }
  }
  return false;
}

function isSafeJunkFile(relPath: string): boolean {
  const base = path.posix.basename(relPath.replace(/\\/g, '/'));
  return SAFE_JUNK_BASENAMES.has(base) || base.endsWith('.tsbuildinfo') || base.endsWith('.log');
}

function isInsideRebuildableDir(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, '/').split('/');
  return parts.some((part) => REBUILDABLE_DIR_NAMES.has(part));
}

export async function classifyIgnoredFiles(
  repoPath: string,
  extraVaultPatterns: string[] = []
): Promise<{
  vaultCandidates: IgnoredFileEntry[];
  unaccountedIgnored: IgnoredFileEntry[];
}> {
  const res = await tryExecFile(
    'git',
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
    { cwd: repoPath }
  );

  const vaultCandidates: IgnoredFileEntry[] = [];
  const unaccountedIgnored: IgnoredFileEntry[] = [];

  if (!res.ok || !res.stdout) {
    return { vaultCandidates, unaccountedIgnored };
  }

  const rawEntries = res.stdout.split('\0').filter(Boolean);
  for (const raw of rawEntries) {
    const isDirHint = raw.endsWith('/');
    const relPath = isDirHint ? raw.slice(0, -1) : raw;
    if (!relPath) continue;

    if (isInsideRebuildableDir(relPath) || isSafeJunkFile(relPath)) {
      continue;
    }

    const absPath = path.join(repoPath, relPath);
    let stat;
    try {
      stat = await fs.lstat(absPath);
    } catch {
      continue;
    }

    if (stat.isSymbolicLink()) continue;

    if (stat.isDirectory()) {
      // Check if directory contains vault candidates (e.g. a secrets/ or .env dir) or unaccounted files
      const sizeBytes = await getDirectorySize(absPath);
      unaccountedIgnored.push({ relPath, absPath, sizeBytes, isDir: true });
      continue;
    }

    const sizeBytes = stat.size;
    if (isVaultCandidatePath(relPath, extraVaultPatterns) && sizeBytes <= MAX_VAULT_FILE_BYTES) {
      vaultCandidates.push({ relPath, absPath, sizeBytes, isDir: false });
    } else {
      unaccountedIgnored.push({ relPath, absPath, sizeBytes, isDir: false });
    }
  }

  return { vaultCandidates, unaccountedIgnored };
}

export async function findUntrackedVaultCandidates(
  repoPath: string,
  extraVaultPatterns: string[] = []
): Promise<IgnoredFileEntry[]> {
  const res = await tryExecFile(
    'git',
    ['ls-files', '--others', '--exclude-standard', '-z'],
    { cwd: repoPath }
  );
  if (!res.ok || !res.stdout) return [];

  const results: IgnoredFileEntry[] = [];
  const relPaths = res.stdout.split('\0').filter(Boolean);
  for (const relPath of relPaths) {
    if (!isVaultCandidatePath(relPath, extraVaultPatterns)) continue;
    const absPath = path.join(repoPath, relPath);
    try {
      const stat = await fs.lstat(absPath);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= MAX_VAULT_FILE_BYTES) {
        results.push({ relPath, absPath, sizeBytes: stat.size, isDir: false });
      }
    } catch {
      // ignore transient files
    }
  }
  return results;
}

export async function filterTrackedArtifactCandidates(
  repoPath: string,
  candidates: ArtifactEntry[]
): Promise<ArtifactEntry[]> {
  if (candidates.length === 0) return [];
  const res = await tryExecFile(
    'git',
    ['ls-files', '-z', '--', ...candidates.map((c) => c.relPath)],
    { cwd: repoPath }
  );
  if (!res.ok) return [];
  const trackedFiles = res.stdout.split('\0').filter(Boolean);
  if (trackedFiles.length === 0) return candidates;

  return candidates.filter((cand) => {
    const prefix = cand.relPath + '/';
    return !trackedFiles.some((tf) => tf === cand.relPath || tf.startsWith(prefix));
  });
}

export async function findOversizedFiles(
  repoPath: string,
  maxBytes: number
): Promise<OversizedFileEntry[]> {
  const rustCandidates = await rustFindOversized(repoPath, maxBytes);
  if (rustCandidates !== null) {
    if (rustCandidates.length === 0) return [];
    const ignoredRes = await tryExecFile(
      'git',
      ['check-ignore', '-z', '--', ...rustCandidates.map((c) => c.relPath)],
      { cwd: repoPath }
    );
    const ignoredSet = new Set(
      ignoredRes.stdout ? ignoredRes.stdout.split('\0').filter(Boolean) : []
    );
    return rustCandidates.filter((c) => !ignoredSet.has(c.relPath));
  }

  const oversized: OversizedFileEntry[] = [];

  // Check tracked + untracked non-ignored files that would be pushed to GitHub
  const res = await tryExecFile(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: repoPath }
  );

  if (!res.ok) {
    return oversized;
  }

  const relPaths = res.stdout.split('\0').filter(Boolean);
  for (const relPath of relPaths) {
    const absPath = path.join(repoPath, relPath);
    try {
      const stat = await fs.lstat(absPath);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size > maxBytes) {
        oversized.push({ relPath, sizeBytes: stat.size });
      }
    } catch {
      // ignore deleted tracked files
    }
  }

  return oversized.sort((a, b) => b.sizeBytes - a.sizeBytes);
}

export async function detectInstallCommand(
  repoPath: string
): Promise<{ cmd: string; args: string[]; label: string } | null> {
  const checks: Array<{ file: string; cmd: string; args: string[]; label: string }> = [
    { file: 'pnpm-lock.yaml', cmd: 'pnpm', args: ['install'], label: 'pnpm install' },
    { file: 'bun.lock', cmd: 'bun', args: ['install'], label: 'bun install' },
    { file: 'bun.lockb', cmd: 'bun', args: ['install'], label: 'bun install' },
    { file: 'yarn.lock', cmd: 'yarn', args: ['install'], label: 'yarn install' },
    { file: 'package-lock.json', cmd: 'npm', args: ['ci'], label: 'npm ci' },
    { file: 'package.json', cmd: 'npm', args: ['install'], label: 'npm install' },
    { file: 'uv.lock', cmd: 'uv', args: ['sync'], label: 'uv sync' },
    { file: 'Cargo.toml', cmd: 'cargo', args: ['fetch'], label: 'cargo fetch' },
  ];

  for (const item of checks) {
    try {
      await fs.access(path.join(repoPath, item.file));
      return { cmd: item.cmd, args: item.args, label: item.label };
    } catch {
      // continue
    }
  }
  return null;
}

export async function getSystemDiskInfo(samplePath?: string): Promise<SystemDiskInfo | null> {
  const target = samplePath ?? os.homedir();
  try {
    const stat = await fs.statfs(target);
    const totalBytes = Number(stat.blocks) * Number(stat.bsize);
    const availableBytes = Number(stat.bavail) * Number(stat.bsize);
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    if (totalBytes > 0) {
      return { totalBytes, usedBytes, availableBytes, mountPath: target };
    }
  } catch {
    // Fallback below
  }

  if (process.platform !== 'win32') {
    const df = await tryExecFile('df', ['-k', target]);
    if (df.ok) {
      const lines = df.stdout.trim().split('\n');
      const cols = lines[lines.length - 1]?.trim().split(/\s+/);
      if (cols && cols.length >= 4) {
        const totalKb = Number.parseInt(cols[1], 10);
        const availKb = Number.parseInt(cols[3], 10);
        if (Number.isFinite(totalKb) && Number.isFinite(availKb) && totalKb > 0) {
          const totalBytes = totalKb * 1024;
          const availableBytes = availKb * 1024;
          return {
            totalBytes,
            usedBytes: Math.max(0, totalBytes - availableBytes),
            availableBytes,
            mountPath: target,
          };
        }
      }
    }
  }

  return null;
}
