import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hasTrackedFiles, isVaultCandidatePath, lookupArtifactRule } from './artifacts.js';
import { getReposhelfHome } from './config.js';
import type {
  DangerTier,
  DehydratePlan,
  DeletionMode,
  TrashedArtifactRecord,
} from './types.js';

export const PLAN_TTL_MS = 15 * 60 * 1000; // 15 minutes

const PROTECTED_DIR_OR_FILE_NAMES = new Set([
  '.git',
  '.env',
  '.dev.vars',
  '.npmrc',
  '.pypirc',
  'credentials.json',
]);

const PROTECTED_EXTENSIONS = ['.p8', '.pem', '.key', '.p12', '.jks', '.keystore'];

export function isProtectedPathSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  if (PROTECTED_DIR_OR_FILE_NAMES.has(lower)) return true;
  if (lower.startsWith('.env.')) return true;
  if (PROTECTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  if (isVaultCandidatePath(segment)) return true;
  return false;
}

export function isProtectedRelPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized || normalized === '.' || normalized === '..') return true;
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return true;
    if (isProtectedPathSegment(seg)) return true;
  }
  return false;
}

/**
 * Canonicalized realpath + symlink + TOCTOU guard run immediately before deleting
 * or trashing any artifact directory. Refuses symlink escapes, intermediate symlink
 * traversal, `.git`, `.env*`, `*.p8`/`*.pem`/key files, unrecognized directories,
 * and any git-tracked file.
 */
export async function assertSafeArtifactTarget(
  repoRoot: string,
  artifactAbsPath: string,
  artifactRelPath: string,
  isGitRepo: boolean
): Promise<{ canonicalRepoRoot: string; canonicalTarget: string }> {
  if (!artifactRelPath || artifactRelPath.includes('\0') || artifactAbsPath.includes('\0')) {
    throw new Error('Safety guard refused invalid artifact path containing null bytes or empty path.');
  }

  const normalizedRel = artifactRelPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (path.isAbsolute(artifactRelPath) || isProtectedRelPath(normalizedRel)) {
    throw new Error(
      `Safety guard refused protected path "${artifactRelPath}" (.git, .env*, keys, or traversal paths are never deletable).`
    );
  }

  const rule = lookupArtifactRule(normalizedRel);
  if (!rule) {
    throw new Error(
      `Safety guard refused unrecognized artifact path "${normalizedRel}" (not in RepoShelf build-bloat catalog).`
    );
  }

  const canonicalRepoRoot = await fs.realpath(repoRoot);
  const expectedAbs = path.resolve(canonicalRepoRoot, normalizedRel);
  const resolvedCandidate = path.resolve(artifactAbsPath);
  // Check logical containment before touching filesystem
  if (
    resolvedCandidate !== expectedAbs &&
    !resolvedCandidate.startsWith(path.resolve(repoRoot) + path.sep)
  ) {
    throw new Error(
      `Safety guard refused path outside repository root: "${artifactAbsPath}".`
    );
  }

  // Walk every path component from repo root down to target using lstat to block intermediate symlinks
  const segments = normalizedRel.split('/');
  let cursor = canonicalRepoRoot;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let segStat;
    try {
      segStat = await fs.lstat(cursor);
    } catch {
      throw new Error(`Safety guard: artifact path does not exist (${normalizedRel}).`);
    }
    if (segStat.isSymbolicLink()) {
      throw new Error(
        `Symlink escape guard refused symbolic link component "${seg}" in "${normalizedRel}".`
      );
    }
  }

  // Final target must be a real directory (not a file or symlink)
  const targetLstat = await fs.lstat(cursor);
  if (targetLstat.isSymbolicLink()) {
    throw new Error(`Symlink escape guard refused symbolic link target "${normalizedRel}".`);
  }
  if (!targetLstat.isDirectory()) {
    throw new Error(`Safety guard refused non-directory target "${normalizedRel}".`);
  }

  // Canonicalize target right before deletion (TOCTOU canonical containment check)
  const canonicalTarget = await fs.realpath(cursor);
  if (
    canonicalTarget === canonicalRepoRoot ||
    !canonicalTarget.startsWith(canonicalRepoRoot + path.sep)
  ) {
    throw new Error(
      `Canonical path escape guard refused "${normalizedRel}" resolving to "${canonicalTarget}" outside "${canonicalRepoRoot}".`
    );
  }

  // Re-verify immediately before delete that no file under this path is tracked by Git
  if (isGitRepo) {
    const tracked = await hasTrackedFiles(canonicalRepoRoot, normalizedRel);
    if (tracked) {
      throw new Error(
        `Git-tracked file guard refused "${normalizedRel}" because it contains tracked files.`
      );
    }
  }

  return { canonicalRepoRoot, canonicalTarget };
}

export interface TrashLocation {
  mode: 'xdg' | 'macos' | 'dir';
  filesDir: string;
  infoDir?: string;
}

export function resolveOsTrashLocation(): TrashLocation {
  const override = process.env.REPOSHELF_TRASH_DIR?.trim();
  if (override) {
    const base = path.resolve(override);
    return {
      mode: 'xdg',
      filesDir: path.join(base, 'files'),
      infoDir: path.join(base, 'info'),
    };
  }
  if (process.platform === 'darwin') {
    return {
      mode: 'macos',
      filesDir: path.join(os.homedir(), '.Trash'),
    };
  }
  if (process.platform === 'linux') {
    const xdgData = process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), '.local', 'share');
    const trashBase = path.join(xdgData, 'Trash');
    return {
      mode: 'xdg',
      filesDir: path.join(trashBase, 'files'),
      infoDir: path.join(trashBase, 'info'),
    };
  }
  return {
    mode: 'dir',
    filesDir: path.join(getReposhelfHome(), 'trash'),
  };
}

function sanitizeTrashName(raw: string): string {
  return raw
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'artifact';
}

function formatXdgDeletionDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function encodeTrashInfoPath(absPath: string): string {
  return absPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * Moves a validated artifact directory to the OS Trash (~/.Trash on macOS,
 * FreeDesktop XDG Trash on Linux, or REPOSHELF_TRASH_DIR in isolated tests).
 * Uses atomic fs.rename where possible, with a safe copy-verify-remove fallback on EXDEV.
 */
export async function moveToTrash(
  absPath: string,
  relPath: string,
  labelHint?: string
): Promise<TrashedArtifactRecord> {
  const st = await fs.lstat(absPath);
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing to move symbolic link to Trash: ${absPath}`);
  }

  const loc = resolveOsTrashLocation();
  await fs.mkdir(loc.filesDir, { recursive: true });
  if (loc.infoDir) {
    await fs.mkdir(loc.infoDir, { recursive: true });
  }

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:.]/g, '').slice(0, 15);
  const suffix = crypto.randomBytes(3).toString('hex');
  const baseName = `${sanitizeTrashName(labelHint || path.basename(absPath))}-${stamp}-${suffix}`;
  const destPath = path.join(loc.filesDir, baseName);

  let infoPath: string | undefined;
  if (loc.mode === 'xdg' && loc.infoDir) {
    infoPath = path.join(loc.infoDir, `${baseName}.trashinfo`);
    const infoBody =
      `[Trash Info]\nPath=${encodeTrashInfoPath(absPath)}\nDeletionDate=${formatXdgDeletionDate(now)}\n`;
    await fs.writeFile(infoPath, infoBody, { encoding: 'utf8', flag: 'wx' });
  }

  try {
    await fs.rename(absPath, destPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') {
      if (infoPath) await fs.rm(infoPath, { force: true }).catch(() => {});
      throw err;
    }
    // Cross-device fallback: copy with verbatim symlinks, verify destination, then remove source
    try {
      await fs.cp(absPath, destPath, {
        recursive: true,
        verbatimSymlinks: true,
        errorOnExist: true,
      });
      await fs.stat(destPath);
      await fs.rm(absPath, { recursive: true, force: true });
    } catch (cpErr) {
      await fs.rm(destPath, { recursive: true, force: true }).catch(() => {});
      if (infoPath) await fs.rm(infoPath, { force: true }).catch(() => {});
      throw cpErr;
    }
  }

  return { relPath, trashPath: destPath, infoPath };
}

export function computeDehydratePlanHash(params: {
  targetPath: string;
  deletionMode: DeletionMode;
  respectRecentDays: number;
  artifacts: Array<{ relPath: string; sizeBytes: number; danger: DangerTier; id: string }>;
}): string {
  const canonical = {
    targetPath: path.resolve(params.targetPath),
    deletionMode: params.deletionMode,
    respectRecentDays: params.respectRecentDays,
    artifacts: [...params.artifacts]
      .sort((a, b) => a.relPath.localeCompare(b.relPath))
      .map((a) => ({
        relPath: a.relPath,
        sizeBytes: a.sizeBytes,
        danger: a.danger,
        id: a.id,
      })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function getPlansDir(): string {
  return path.join(getReposhelfHome(), 'plans');
}

function getPlanFilePath(planId: string): string {
  if (!/^plan_[a-f0-9]{12,32}$/i.test(planId)) {
    throw new Error(`Invalid plan ID format: "${planId}".`);
  }
  return path.join(getPlansDir(), `${planId}.json`);
}

export function generatePlanId(): string {
  return `plan_${crypto.randomBytes(6).toString('hex')}`;
}

export async function saveDehydratePlan(plan: DehydratePlan): Promise<string> {
  const dir = getPlansDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const filePath = getPlanFilePath(plan.planId);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmpPath, JSON.stringify(plan, null, 2) + '\n', { mode: 0o600 });
  await fs.rename(tmpPath, filePath);
  return filePath;
}

export async function loadDehydratePlan(planId: string): Promise<DehydratePlan | null> {
  let filePath: string;
  try {
    filePath = getPlanFilePath(planId);
  } catch {
    return null;
  }
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as DehydratePlan;
  } catch {
    return null;
  }
}

export async function deleteDehydratePlan(planId: string): Promise<void> {
  try {
    const filePath = getPlanFilePath(planId);
    await fs.rm(filePath, { force: true });
  } catch {
    // ignore invalid or already removed plan
  }
}

export function validateConfirmedPlan(
  storedPlan: DehydratePlan,
  livePlan: DehydratePlan,
  nowMs: number = Date.now()
): void {
  const expiresMs = Date.parse(storedPlan.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
    throw new Error(
      `Dehydrate plan "${storedPlan.planId}" expired at ${storedPlan.expiresAt} (15-minute TTL exceeded). Generate a new plan with --plan.`
    );
  }
  if (path.resolve(storedPlan.targetPath) !== path.resolve(livePlan.targetPath)) {
    throw new Error(
      `Dehydrate plan "${storedPlan.planId}" target mismatch: plan is for "${storedPlan.targetPath}", not "${livePlan.targetPath}".`
    );
  }
  if (
    storedPlan.planHash !== livePlan.planHash ||
    storedPlan.itemCount !== livePlan.itemCount ||
    storedPlan.reclaimBytes !== livePlan.reclaimBytes
  ) {
    throw new Error(
      `Dehydrate plan "${storedPlan.planId}" hash mismatch: workspace artifacts changed since planning (expected ${storedPlan.planHash.slice(0, 12)}, got ${livePlan.planHash.slice(0, 12)}). Re-run --plan to review the updated list.`
    );
  }
}
