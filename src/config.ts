import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { RegistryData, RegistryEntry, ReposhelfConfig, SecretStrategy, StubManifest } from './types.js';

export const STUB_FILE_NAME = '.reposhelf.json';
export const STUB_README_NAME = 'README.REPOSHELF.md';

export function getReposhelfHome(): string {
  const override = process.env.REPOSHELF_HOME?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), '.reposhelf');
}

export function getConfigPath(): string {
  return path.join(getReposhelfHome(), 'config.json');
}

export function getRegistryPath(): string {
  return path.join(getReposhelfHome(), 'registry.json');
}

export function getVaultDir(): string {
  return path.join(getReposhelfHome(), 'vault');
}

export function getGitHubCachePath(): string {
  return path.join(getReposhelfHome(), 'github-cache.json');
}

export async function ensureReposhelfHome(): Promise<string> {
  const home = getReposhelfHome();
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.mkdir(getVaultDir(), { recursive: true, mode: 0o700 });
  return home;
}

export function defaultConfig(): ReposhelfConfig {
  return {
    version: 1,
    roots: [],
    extraVaultPatterns: [],
    maxFileSizeMb: 95,
    defaultStub: true,
    secretStrategy: 'vault',
    starred: [],
  };
}

function parseSecretStrategy(val: unknown): SecretStrategy | undefined {
  return val === 'keep-local' || val === 'vault' ? val : undefined;
}

export async function loadConfig(): Promise<ReposhelfConfig> {
  const configPath = getConfigPath();
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ReposhelfConfig>;
    return {
      version: 1,
      roots: Array.isArray(parsed.roots) ? parsed.roots.map((r) => path.resolve(r)) : [],
      extraVaultPatterns: Array.isArray(parsed.extraVaultPatterns) ? parsed.extraVaultPatterns : [],
      maxFileSizeMb: typeof parsed.maxFileSizeMb === 'number' && parsed.maxFileSizeMb > 0
        ? parsed.maxFileSizeMb
        : 95,
      defaultStub: typeof parsed.defaultStub === 'boolean' ? parsed.defaultStub : true,
      secretStrategy: parseSecretStrategy(parsed.secretStrategy) ?? 'vault',
      starred: Array.isArray(parsed.starred) ? parsed.starred.map(String) : [],
    };
  } catch {
    return defaultConfig();
  }
}

export async function saveConfig(config: ReposhelfConfig): Promise<void> {
  await ensureReposhelfHome();
  const dedupedRoots = Array.from(new Set(config.roots.map((r) => path.resolve(r))));
  const clean: ReposhelfConfig = {
    version: 1,
    roots: dedupedRoots,
    extraVaultPatterns: Array.from(new Set(config.extraVaultPatterns)),
    maxFileSizeMb: config.maxFileSizeMb,
    defaultStub: config.defaultStub,
    secretStrategy: parseSecretStrategy(config.secretStrategy) ?? 'vault',
    starred: Array.from(new Set(config.starred ?? [])),
  };
  await atomicWriteJson(getConfigPath(), clean);
}

export function normalizeStarKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.startsWith('/')) {
    return path.resolve(trimmed);
  }
  return trimmed;
}

export async function toggleStar(
  key: string,
  forceState?: boolean
): Promise<{ starred: boolean; allStarred: string[] }> {
  const norm = normalizeStarKey(key);
  const config = await loadConfig();
  const set = new Set(config.starred.map(normalizeStarKey));
  const nextState = forceState !== undefined ? forceState : !set.has(norm);
  if (nextState) {
    set.add(norm);
  } else {
    set.delete(norm);
  }
  config.starred = Array.from(set);
  await saveConfig(config);
  return { starred: nextState, allStarred: config.starred };
}

export function isProjectStarred(
  starredKeys: Set<string>,
  project: { localPath: string | null; repoKey: string }
): boolean {
  if (project.localPath && starredKeys.has(path.resolve(project.localPath))) {
    return true;
  }
  return starredKeys.has(project.repoKey);
}

export async function addWorkspaceRoot(dir: string): Promise<ReposhelfConfig> {
  const resolved = path.resolve(dir);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${resolved}`);
  }
  const config = await loadConfig();
  if (!config.roots.includes(resolved)) {
    config.roots.push(resolved);
    await saveConfig(config);
  }
  return config;
}

export async function loadRegistry(): Promise<RegistryData> {
  try {
    const raw = await fs.readFile(getRegistryPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<RegistryData>;
    return {
      version: 1,
      entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
    };
  } catch {
    return { version: 1, entries: {} };
  }
}

export async function saveRegistry(registry: RegistryData): Promise<void> {
  await ensureReposhelfHome();
  await atomicWriteJson(getRegistryPath(), registry);
}

export async function upsertRegistryEntry(entry: RegistryEntry): Promise<void> {
  const registry = await loadRegistry();
  registry.entries[entry.repoKey] = entry;
  await saveRegistry(registry);
}

export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmpPath, filePath);
}

export async function isStubDirectory(dirPath: string): Promise<boolean> {
  try {
    const entries = await fs.readdir(dirPath);
    if (!entries.includes(STUB_FILE_NAME) || entries.includes('.git')) {
      return false;
    }
    const manifest = await readStubManifest(dirPath);
    if (!manifest) {
      return false;
    }
    const allowed = new Set([STUB_FILE_NAME, STUB_README_NAME, '.DS_Store']);
    for (const rel of manifest.keptLocalSecrets ?? []) {
      const top = rel.replace(/\\/g, '/').replace(/^\.\//, '').split('/')[0];
      if (top) allowed.add(top);
    }
    return entries.every((entry) => allowed.has(entry));
  } catch {
    return false;
  }
}

export async function readStubManifest(dirPath: string): Promise<StubManifest | null> {
  try {
    const raw = await fs.readFile(path.join(dirPath, STUB_FILE_NAME), 'utf8');
    const parsed = JSON.parse(raw) as StubManifest;
    if (parsed && parsed.version === 1 && typeof parsed.repoKey === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function writeStubFiles(dirPath: string, manifest: StubManifest): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
  await atomicWriteJson(path.join(dirPath, STUB_FILE_NAME), manifest);

  const readme = [
    `# ${manifest.name} (Shelved by RepoShelf)`,
    '',
    'This project is safely shelved on GitHub to save local disk space.',
    '',
    `- **Repository:** ${manifest.githubRepo ?? manifest.remoteUrl}`,
    `- **Branch:** \`${manifest.branch}\``,
    `- **Base Commit:** \`${manifest.baseSha ?? 'none'}\``,
    manifest.wipRef ? `- **WIP Snapshot:** \`${manifest.wipRef}\`` : '- **WIP Snapshot:** none (clean tree)',
    manifest.keptLocalSecrets && manifest.keptLocalSecrets.length > 0
      ? `- **Local Secrets Kept In This Folder (NEVER uploaded to GitHub):** ${manifest.keptLocalSecrets.map((f) => `\`${f}\``).join(', ')}`
      : `- **Vaulted Secrets (local Mac Keychain only, NEVER uploaded to GitHub):** ${manifest.vaultedFiles.length > 0 ? manifest.vaultedFiles.map((f) => `\`${f}\``).join(', ') : 'none'}`,
    `- **Shelved At:** ${manifest.shelvedAt}`,
    '',
    '## Resume Work',
    '',
    '```bash',
    `reposhelf wake "${manifest.name}"`,
    '```',
    '',
  ].join('\n');

  await fs.writeFile(path.join(dirPath, STUB_README_NAME), readme, 'utf8');
}

export interface RootSpec {
  dir: string;
  maxDepth: number;
}

export async function discoverDefaultRoots(): Promise<RootSpec[]> {
  const home = os.homedir();
  const candidates: RootSpec[] = [
    { dir: path.join(home, 'Documents'), maxDepth: 3 },
    { dir: path.join(home, 'dev'), maxDepth: 3 },
    { dir: path.join(home, 'Code'), maxDepth: 3 },
    { dir: path.join(home, 'Projects'), maxDepth: 3 },
    { dir: path.join(home, 'src'), maxDepth: 3 },
    { dir: path.join(home, 'workspace'), maxDepth: 3 },
    { dir: path.join(home, 'Desktop'), maxDepth: 2 },
    { dir: home, maxDepth: 1 },
  ];

  const found: RootSpec[] = [];
  for (const cand of candidates) {
    try {
      const stat = await fs.stat(cand.dir);
      if (stat.isDirectory()) {
        found.push(cand);
      }
    } catch {
      // skip nonexistent default dir
    }
  }

  const cwd = path.resolve(process.cwd());
  const covered = found.some(
    (r) => cwd === r.dir || (r.maxDepth > 1 && cwd.startsWith(r.dir + path.sep))
  );
  if (!covered) {
    found.push({ dir: cwd, maxDepth: 3 });
  }

  return found;
}

export function makeRepoKey(params: {
  githubRepo?: string | null;
  remoteUrl?: string | null;
  name: string;
  localPath?: string | null;
  isWorktree?: boolean;
}): string {
  const wtSuffix =
    params.isWorktree && params.localPath
      ? `::wt-${crypto.createHash('sha256').update(path.resolve(params.localPath)).digest('hex').slice(0, 8)}`
      : '';

  if (params.githubRepo) {
    return `gh:${params.githubRepo.toLowerCase()}${wtSuffix}`;
  }
  if (params.remoteUrl) {
    return `remote:${params.remoteUrl.trim().toLowerCase()}${wtSuffix}`;
  }
  if (params.localPath) {
    return `local:${path.resolve(params.localPath)}`;
  }
  return `name:${params.name.toLowerCase()}${wtSuffix}`;
}

export function safeVaultFileName(repoKey: string): string {
  return repoKey.replace(/[^a-zA-Z0-9._-]/g, '_') + '.vault.json';
}
