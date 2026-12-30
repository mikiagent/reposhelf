import type { ArtifactEntry, DangerTier, ProjectInfo, RepoState } from './types.js';

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

export function c(color: keyof typeof ANSI, text: string): string {
  if (!useColor) return text;
  return `${ANSI[color]}${text}${ANSI.reset}`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  const fixed = val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1);
  return `${fixed} ${units[idx]}`;
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  return `${mo}mo ago`;
}

export function formatDangerBadge(danger: DangerTier | null | undefined): string {
  switch (danger) {
    case 'Safe':
      return c('green', '[Safe]');
    case 'Low':
      return c('cyan', '[Low]');
    case 'Medium':
      return c('yellow', '[Medium]');
    case 'High':
      return c('red', '[High]');
    default:
      return c('dim', '[None]');
  }
}

export function renderArtifactDiagnostics(
  artifacts: ArtifactEntry[],
  options: { indent?: string } = {}
): string {
  const indent = options.indent ?? '  ';
  if (artifacts.length === 0) {
    return `${indent}${c('dim', 'No rebuildable artifacts detected.')}`;
  }
  const lines: string[] = [];
  for (const art of artifacts) {
    const heldTag = art.heldBack
      ? ` ${c('yellow', `[HELD BACK: ${art.heldBackReason ?? 'recently modified'}]`)}`
      : '';
    lines.push(
      `${indent}${formatDangerBadge(art.danger)} ${c('bold', art.relPath)} (${formatBytes(art.sizeBytes)}) ${c('dim', art.label)}${heldTag}`
    );
    lines.push(`${indent}  What it is: ${art.whatItIs}`);
    lines.push(`${indent}  On delete:  ${art.whatHappensOnDelete}`);
    lines.push(`${indent}  Rebuild:    ${c('cyan', art.rebuildCommand)}`);
  }
  return lines.join('\n');
}

export function formatStateBadge(state: RepoState): string {
  switch (state) {
    case 'active':
      return c('green', 'ACTIVE    ');
    case 'dehydrated':
      return c('cyan', 'DEHYDRATED');
    case 'shelved':
      return c('yellow', 'SHELVED   ');
    case 'cloud':
      return c('gray', 'CLOUD     ');
  }
}

export function padRight(text: string, width: number): string {
  if (text.length >= width) return `${text.slice(0, Math.max(0, width - 1))}…`;
  return text + ' '.repeat(width - text.length);
}

export function padLeft(text: string, width: number): string {
  if (text.length >= width) return text;
  return ' '.repeat(width - text.length) + text;
}

export function renderProjectTable(projects: ProjectInfo[]): string {
  if (projects.length === 0) {
    return c('dim', 'No projects found.');
  }

  const header = [
    padRight('PROJECT', 26),
    'STATE     ',
    padLeft('LOCAL', 9),
    padLeft('BLOAT', 9),
    padRight('BRANCH / STATUS', 24),
    'GITHUB',
  ].join('  ');

  const lines = [c('bold', header), c('dim', '─'.repeat(98))];

  for (const p of projects) {
    const localStr = p.sizeBytes > 0 ? formatBytes(p.sizeBytes) : '—';
    const bloatStr = p.reclaimableBytes > 0 ? formatBytes(p.reclaimableBytes) : '—';
    const statusParts: string[] = [];
    if (p.isWorktree) {
      statusParts.push('[wt]');
    }
    if (!p.isGitRepo) {
      statusParts.push('no-git');
    } else if (p.branch) {
      statusParts.push(p.branch);
    }
    if (p.dirtySummary) statusParts.push(`*${p.dirtySummary}`);
    if (p.unpushedCount > 0) statusParts.push(`↑${p.unpushedCount}`);
    if (p.hasVault) statusParts.push(`vault:${p.vaultFileCount}`);
    const statusText = statusParts.join(' · ') || '—';

    const displayName = p.starred ? `★ ${p.name}` : p.name;
    const row = [
      padRight(displayName, 26),
      formatStateBadge(p.state),
      padLeft(localStr, 9),
      p.reclaimableBytes > 0 ? c('magenta', padLeft(bloatStr, 9)) : padLeft(bloatStr, 9),
      padRight(statusText, 24),
      c('dim', p.githubRepo ?? 'local-only'),
    ].join('  ');

    lines.push(row);
  }

  return lines.join('\n');
}
