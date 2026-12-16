import fs from 'node:fs/promises';
import { getGitHubCachePath, atomicWriteJson } from './config.js';
import { execFileAsync, tryExecFile } from './exec.js';

export interface GitHubRepoItem {
  name: string;
  nameWithOwner: string;
  url: string;
  sshUrl: string;
  isPrivate: boolean;
  isArchived: boolean;
  pushedAt: string;
  diskUsage: number; // KB from GitHub API
  description: string;
  defaultBranch: string;
}

export interface GitHubBrowseEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number;
}

export type GitHubBrowseResult =
  | { kind: 'dir'; repo: string; path: string; entries: GitHubBrowseEntry[] }
  | { kind: 'file'; repo: string; path: string; size: number; content: string; truncated: boolean };

interface GitHubCacheFile {
  fetchedAt: string;
  user: string | null;
  repos: GitHubRepoItem[];
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export async function isGhAvailable(): Promise<boolean> {
  const res = await tryExecFile('gh', ['auth', 'status']);
  return res.ok;
}

export async function getGhAuthUser(): Promise<string | null> {
  const res = await tryExecFile('gh', ['api', 'user', '--jq', '.login']);
  if (!res.ok) return null;
  return res.stdout.trim() || null;
}

function normalizeRepoJson(raw: Record<string, unknown>): GitHubRepoItem {
  const branchRef = raw.defaultBranchRef as { name?: string } | null | undefined;
  return {
    name: String(raw.name ?? ''),
    nameWithOwner: String(raw.nameWithOwner ?? ''),
    url: String(raw.url ?? ''),
    sshUrl: String(raw.sshUrl ?? ''),
    isPrivate: Boolean(raw.isPrivate),
    isArchived: Boolean(raw.isArchived),
    pushedAt: String(raw.pushedAt ?? ''),
    diskUsage: typeof raw.diskUsage === 'number' ? raw.diskUsage : 0,
    description: String(raw.description ?? ''),
    defaultBranch: branchRef?.name ? String(branchRef.name) : 'main',
  };
}

export async function listGitHubRepos(options: { refresh?: boolean } = {}): Promise<{
  repos: GitHubRepoItem[];
  user: string | null;
}> {
  if (!options.refresh) {
    try {
      const rawCache = await fs.readFile(getGitHubCachePath(), 'utf8');
      const cache = JSON.parse(rawCache) as GitHubCacheFile;
      const age = Date.now() - Date.parse(cache.fetchedAt);
      if (Number.isFinite(age) && age < CACHE_TTL_MS && Array.isArray(cache.repos)) {
        return { repos: cache.repos, user: cache.user };
      }
    } catch {
      // cache miss
    }
  }

  const fields = 'name,nameWithOwner,url,sshUrl,isPrivate,isArchived,pushedAt,diskUsage,description,defaultBranchRef';
  const res = await tryExecFile('gh', ['repo', 'list', '--limit', '200', '--json', fields]);
  if (!res.ok) {
    return { repos: [], user: null };
  }

  const parsed = JSON.parse(res.stdout) as Array<Record<string, unknown>>;
  const repos = parsed.map(normalizeRepoJson);
  const user = await getGhAuthUser();

  await atomicWriteJson(getGitHubCachePath(), {
    fetchedAt: new Date().toISOString(),
    user,
    repos,
  } satisfies GitHubCacheFile);

  return { repos, user };
}

export async function getGitHubRepo(target: string): Promise<GitHubRepoItem | null> {
  const fields = 'name,nameWithOwner,url,sshUrl,isPrivate,isArchived,pushedAt,diskUsage,description,defaultBranchRef';
  const res = await tryExecFile('gh', ['repo', 'view', target, '--json', fields]);
  if (!res.ok) return null;
  const parsed = JSON.parse(res.stdout) as Record<string, unknown>;
  return normalizeRepoJson(parsed);
}

export async function createGitHubRepo(
  name: string,
  options: { isPrivate?: boolean } = {}
): Promise<{ nameWithOwner: string; cloneUrl: string }> {
  const visibility = options.isPrivate === false ? '--public' : '--private';
  await execFileAsync('gh', ['repo', 'create', name, visibility]);
  const view = await getGitHubRepo(name);
  if (!view) {
    throw new Error(`Created GitHub repo ${name} but could not fetch its metadata.`);
  }
  return {
    nameWithOwner: view.nameWithOwner,
    cloneUrl: `${view.url}.git`,
  };
}

export async function browseGitHubPath(
  nameWithOwner: string,
  subpath = ''
): Promise<GitHubBrowseResult> {
  const cleanSubpath = subpath.replace(/^\/+|\/+$/g, '');
  const endpoint = cleanSubpath
    ? `repos/${nameWithOwner}/contents/${cleanSubpath}`
    : `repos/${nameWithOwner}/contents`;

  const res = await execFileAsync('gh', ['api', endpoint]);
  const parsed = JSON.parse(res.stdout) as unknown;

  if (Array.isArray(parsed)) {
    const entries: GitHubBrowseEntry[] = parsed.map((item) => {
      const obj = item as Record<string, unknown>;
      const t = String(obj.type ?? 'file');
      return {
        name: String(obj.name ?? ''),
        path: String(obj.path ?? ''),
        type: t === 'dir' || t === 'symlink' || t === 'submodule' ? t : 'file',
        size: typeof obj.size === 'number' ? obj.size : 0,
      };
    });
    entries.sort((a, b) => {
      if (a.type === 'dir' && b.type !== 'dir') return -1;
      if (a.type !== 'dir' && b.type === 'dir') return 1;
      return a.name.localeCompare(b.name);
    });
    return {
      kind: 'dir',
      repo: nameWithOwner,
      path: cleanSubpath,
      entries,
    };
  }

  const fileObj = parsed as Record<string, unknown>;
  const size = typeof fileObj.size === 'number' ? fileObj.size : 0;
  const encoding = String(fileObj.encoding ?? '');
  const rawContent = String(fileObj.content ?? '');

  let content = '';
  let truncated = false;
  if (encoding === 'base64' && rawContent) {
    const buf = Buffer.from(rawContent.replace(/\n/g, ''), 'base64');
    if (buf.length > 256 * 1024) {
      content = buf.subarray(0, 256 * 1024).toString('utf8');
      truncated = true;
    } else {
      content = buf.toString('utf8');
    }
  } else if (size > 512 * 1024) {
    truncated = true;
    content = `[File too large to preview inline: ${size} bytes]`;
  }

  return {
    kind: 'file',
    repo: nameWithOwner,
    path: String(fileObj.path ?? cleanSubpath),
    size,
    content,
    truncated,
  };
}
