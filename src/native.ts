import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tryExecFile } from './exec.js';
import type { ArtifactEntry, OversizedFileEntry } from './types.js';

export interface RustArtifactCandidate {
  relPath: string;
  absPath: string;
  sizeBytes: number;
  mtimeMs?: number | null;
}

export interface RustScannedTarget {
  fullPath: string;
  kind: 'stub' | 'git' | 'non-git';
  isAgentWorktree: boolean;
  displayNameOverride: string | null;
  sizeBytes: number;
  isWorktree: boolean;
  mainWorktreePath: string | null;
  remoteUrl: string | null;
  mtimeMs: number | null;
  artifacts: RustArtifactCandidate[];
  oversized: OversizedFileEntry[];
}

function resolvePackageRoot(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  // Works from both dist/native.js and dist-test/src/native.js
  if (path.basename(thisDir) === 'src' && path.basename(path.dirname(thisDir)) === 'dist-test') {
    return path.resolve(thisDir, '..', '..');
  }
  return path.resolve(thisDir, '..');
}

export function getRustBinaryPath(): string {
  const exe = process.platform === 'win32' ? 'reposhelf-fast.exe' : 'reposhelf-fast';
  const localPath = path.join(resolvePackageRoot(), 'native', 'reposhelf-fast', 'target', 'release', exe);
  if (fsSync.existsSync(localPath)) {
    return localPath;
  }
  const cargoTargetDir = process.env.CARGO_TARGET_DIR?.trim();
  if (cargoTargetDir) {
    const sharedPath = path.join(path.resolve(cargoTargetDir), 'release', exe);
    if (fsSync.existsSync(sharedPath)) {
      return sharedPath;
    }
  }
  return localPath;
}

export function isRustAccelerated(): boolean {
  try {
    return fsSync.existsSync(getRustBinaryPath());
  } catch {
    return false;
  }
}

export async function rustScanWorkspace(
  rootSpecs: Array<{ dir: string; maxDepth: number }>,
  options: { includeNonGit: boolean; maxOversizedBytes: number }
): Promise<RustScannedTarget[] | null> {
  if (!isRustAccelerated()) return null;
  const args = [
    'scan-workspace',
    options.includeNonGit ? '1' : '0',
    String(Math.floor(options.maxOversizedBytes)),
    ...rootSpecs.map((r) => `${r.dir}::${r.maxDepth}`),
  ];
  const res = await tryExecFile(getRustBinaryPath(), args, {
    timeoutMs: 60_000,
    maxBuffer: 50 * 1024 * 1024,
  });
  if (!res.ok || !res.stdout) return null;
  try {
    const parsed = JSON.parse(res.stdout) as { targets?: RustScannedTarget[] };
    return Array.isArray(parsed.targets) ? parsed.targets : null;
  } catch {
    return null;
  }
}

export async function rustSizePaths(paths: string[]): Promise<Record<string, number> | null> {
  if (paths.length === 0 || !isRustAccelerated()) return null;
  const res = await tryExecFile(getRustBinaryPath(), ['size-paths', ...paths], {
    timeoutMs: 30_000,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (!res.ok || !res.stdout) return null;
  try {
    const parsed = JSON.parse(res.stdout) as { sizes?: Record<string, number> };
    return parsed.sizes ?? null;
  } catch {
    return null;
  }
}

export async function rustFindOversized(
  repoPath: string,
  maxBytes: number
): Promise<OversizedFileEntry[] | null> {
  if (!isRustAccelerated()) return null;
  const res = await tryExecFile(
    getRustBinaryPath(),
    ['oversized', repoPath, String(Math.floor(maxBytes))],
    { timeoutMs: 30_000, maxBuffer: 20 * 1024 * 1024 }
  );
  if (!res.ok || !res.stdout) return null;
  try {
    const parsed = JSON.parse(res.stdout) as { files?: OversizedFileEntry[] };
    return Array.isArray(parsed.files) ? parsed.files : null;
  } catch {
    return null;
  }
}
