import os from 'node:os';
import { detectInstallCommand } from './artifacts.js';
import { tryExecFile } from './exec.js';
import type { HandoffManifest, ReleaseAssetRecord } from './types.js';

export const HANDOFF_MD_PATH = 'REPOSHELF_HANDOFF.md';
export const HANDOFF_JSON_PATH = '.reposhelf/handoff.json';

const MAX_LIST_ITEMS = 50;
const MAX_DIFF_STAT_LINES = 80;

export async function collectHandoffManifest(params: {
  repoPath: string;
  projectName: string;
  githubRepo: string | null;
  isWorktree: boolean;
  branch: string;
  baseSha: string | null;
  dehydratedRef: string;
  vaultedFiles: string[];
  strippedArtifacts: string[];
  releaseAssets?: ReleaseAssetRecord[];
  excludedLargeFiles?: string[];
  note?: string;
}): Promise<HandoffManifest> {
  const vaultSet = new Set(params.vaultedFiles);
  const staged: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  const untracked: string[] = [];

  const statusRes = await tryExecFile('git', ['status', '--porcelain=v1', '-uall'], {
    cwd: params.repoPath,
  });
  if (statusRes.ok && statusRes.stdout) {
    for (const line of statusRes.stdout.split('\n')) {
      if (!line || line.length < 4) continue;
      const xy = line.slice(0, 2);
      const rawPath = line.slice(3).trim();
      const arrowIdx = rawPath.indexOf(' -> ');
      const filePath = arrowIdx !== -1 ? rawPath.slice(arrowIdx + 4) : rawPath;
      if (vaultSet.has(filePath)) continue;

      if (xy === '??') {
        untracked.push(filePath);
        continue;
      }
      const x = xy[0];
      const y = xy[1];
      if (x !== ' ') staged.push(`${filePath} (${x})`);
      if (y === 'D') {
        deleted.push(filePath);
      } else if (y !== ' ') {
        modified.push(filePath);
      }
    }
  }

  let diffStat = '';
  if (params.baseSha) {
    const statRes = await tryExecFile('git', ['diff', '--stat', 'HEAD'], {
      cwd: params.repoPath,
    });
    if (statRes.ok && statRes.stdout.trim()) {
      const lines = statRes.stdout.trim().split('\n');
      if (lines.length > MAX_DIFF_STAT_LINES) {
        diffStat =
          lines.slice(0, MAX_DIFF_STAT_LINES).join('\n') +
          `\n... (${lines.length - MAX_DIFF_STAT_LINES} more lines; see ${HANDOFF_JSON_PATH})`;
      } else {
        diffStat = statRes.stdout.trim();
      }
    }
  }

  const recentCommits: Array<{ sha: string; date: string; subject: string }> = [];
  if (params.baseSha) {
    const logRes = await tryExecFile('git', ['log', '-n', '5', '--format=%h%x09%cs%x09%s'], {
      cwd: params.repoPath,
    });
    if (logRes.ok && logRes.stdout.trim()) {
      for (const line of logRes.stdout.trim().split('\n')) {
        const [sha, date, ...rest] = line.split('\t');
        if (sha) {
          recentCommits.push({ sha, date: date ?? '', subject: rest.join('\t') });
        }
      }
    }
  }

  const installCmd = await detectInstallCommand(params.repoPath);

  return {
    version: 1,
    generatedBy: 'reposhelf',
    shelvedAt: new Date().toISOString(),
    hostname: os.hostname(),
    projectName: params.projectName,
    githubRepo: params.githubRepo,
    isWorktree: params.isWorktree,
    originalBranch: params.branch,
    baseSha: params.baseSha,
    dehydratedRef: params.dehydratedRef,
    note: params.note?.trim() || null,
    workingTree: {
      staged,
      modified,
      deleted,
      untracked,
      diffStat,
    },
    recentCommits,
    vaultedSecrets: [...params.vaultedFiles],
    strippedArtifacts: [...params.strippedArtifacts],
    releaseAssets: params.releaseAssets?.length ? [...params.releaseAssets] : undefined,
    excludedLargeFiles: params.excludedLargeFiles?.length ? [...params.excludedLargeFiles] : undefined,
    installCommand: installCmd?.label ?? null,
  };
}

function renderFileList(label: string, items: string[]): string[] {
  if (items.length === 0) return [];
  const lines = [`- **${label} (${items.length}):**`];
  const shown = items.slice(0, MAX_LIST_ITEMS);
  for (const item of shown) {
    lines.push(`  - \`${item}\``);
  }
  if (items.length > MAX_LIST_ITEMS) {
    lines.push(`  - *...+${items.length - MAX_LIST_ITEMS} more (see \`${HANDOFF_JSON_PATH}\`)*`);
  }
  return lines;
}

export function renderHandoffMarkdown(m: HandoffManifest): string {
  const lines: string[] = [
    `# RepoShelf Handoff: \`${m.projectName}\``,
    '',
    '> **IMPORTANT FOR AI AGENTS & DEVELOPERS:**',
    '> This branch is a **dehydrated worktree snapshot** offloaded by [RepoShelf](https://github.com/mikiagent/reposhelf).',
    '> **Do NOT merge this branch directly into `main` or `dev`**—it contains uncommitted/untracked work-in-progress and this temporary handoff file.',
    '> Machine-readable metadata is available at [`' + HANDOFF_JSON_PATH + '`](' + HANDOFF_JSON_PATH + ').',
    '',
  ];

  if (m.note) {
    lines.push('## Handoff Note', '', `> ${m.note}`, '');
  }

  lines.push(
    '## Snapshot Metadata',
    '',
    '| Field | Value |',
    '| :--- | :--- |',
    `| Project | \`${m.projectName}\` |`,
    `| Original Branch | \`${m.originalBranch}\` |`,
    `| Base Commit | \`${m.baseSha ?? 'unborn (no commits yet)'}\` |`,
    `| Worktree | ${m.isWorktree ? 'Yes (linked git worktree)' : 'No (standard clone)'} |`,
    `| Dehydrated Ref | \`${m.dehydratedRef}\` |`,
    `| Shelved At | ${m.shelvedAt} |`,
    `| Source Host | \`${m.hostname}\` |`,
    ''
  );

  lines.push('## What Was In Progress', '');

  if (m.recentCommits.length > 0) {
    lines.push('### Recent Commits on Base Branch', '');
    for (const c of m.recentCommits) {
      lines.push(`- \`${c.sha}\` (${c.date}) ${c.subject}`);
    }
    lines.push('');
  }

  const wt = m.workingTree;
  const totalChanges =
    wt.staged.length + wt.modified.length + wt.deleted.length + wt.untracked.length;

  lines.push('### Uncommitted Working Tree Changes', '');
  if (totalChanges === 0) {
    lines.push('No uncommitted file changes (clean working tree with unpushed commits or snapshot).', '');
  } else {
    lines.push(
      ...renderFileList('Staged', wt.staged),
      ...renderFileList('Modified', wt.modified),
      ...renderFileList('Deleted', wt.deleted),
      ...renderFileList('Untracked', wt.untracked),
      ''
    );
  }

  if (wt.diffStat) {
    lines.push('```text', wt.diffStat, '```', '');
  }

  lines.push('## Missing Local Files & Environment Setup', '');

  if (m.vaultedSecrets.length > 0) {
    lines.push(
      `### Vaulted Secrets (NOT Uploaded to GitHub)`,
      '',
      `The following secret/config files were **excluded from this snapshot** and encrypted locally in RepoShelf's AES-256-GCM vault on \`${m.hostname}\`:`,
      ''
    );
    for (const f of m.vaultedSecrets) {
      lines.push(`- \`${f}\``);
    }
    lines.push(
      '',
      `If you are an AI agent resuming on a **fresh machine**, you must recreate these files (for example from \`.env.example\`) before running the app or tests.`,
      ''
    );
  } else {
    lines.push('### Vaulted Secrets', '', 'None.', '');
  }

  if (m.strippedArtifacts.length > 0 || m.installCommand) {
    lines.push('### Stripped Build & Dependency Folders', '');
    if (m.strippedArtifacts.length > 0) {
      lines.push(
        `Rebuildable directories present before shelving: ${m.strippedArtifacts.map((a) => `\`${a}\``).join(', ')}.`,
        ''
      );
    }
    if (m.installCommand) {
      lines.push(`Restore dependencies with:`, '', '```bash', m.installCommand, '```', '');
    }
  }

  if (m.releaseAssets && m.releaseAssets.length > 0) {
    lines.push(
      '### Large Files in GitHub Releases (>95 MB)',
      '',
      'Files exceeding GitHub Git limits were uploaded to GitHub Releases and excluded from this Git tree:',
      ''
    );
    for (const a of m.releaseAssets) {
      const mb = (a.sizeBytes / (1024 * 1024)).toFixed(1);
      lines.push(`- \`${a.relPath}\` (${mb} MB) → tag \`${a.tag}\`, asset \`${a.assetName}\``);
    }
    if (m.githubRepo) {
      lines.push('', 'Restore them manually with:', '', '```bash');
      for (const a of m.releaseAssets) {
        lines.push(
          `gh release download ${a.tag} --repo ${m.githubRepo} --pattern "${a.assetName}" --output "${a.relPath}"`
        );
      }
      lines.push('```', '');
    } else {
      lines.push('');
    }
  }

  if (m.excludedLargeFiles && m.excludedLargeFiles.length > 0) {
    lines.push(
      '### Excluded Large Files (>95 MB, Not Uploaded)',
      '',
      'The following files exceeded 95 MB and were intentionally excluded from this snapshot:',
      ''
    );
    for (const f of m.excludedLargeFiles) {
      lines.push(`- \`${f}\``);
    }
    lines.push('');
  }

  lines.push(
    '## How to Resume This Work',
    '',
    '### Option A — On the Original Machine (Recommended)',
    '',
    '```bash',
    `reposhelf wake "${m.projectName}"`,
    '```',
    '',
    'This restores the exact uncommitted working tree, decrypts any vaulted `.env` files, removes these temporary handoff files, and cleans up the remote `dehydrated/` branch.',
    '',
    '### Option B — Any AI Agent or Fresh Machine (Raw Git)',
    '',
    '```bash'
  );

  if (m.baseSha) {
    lines.push(
      `git fetch origin ${m.dehydratedRef}:refs/reposhelf/restore`,
      `git checkout -B ${m.originalBranch} ${m.baseSha}`,
      `git read-tree --reset -u refs/reposhelf/restore`,
      `git reset --mixed ${m.baseSha}`,
      `rm -f ${HANDOFF_MD_PATH} ${HANDOFF_JSON_PATH} && rmdir .reposhelf 2>/dev/null || true`,
      `git update-ref -d refs/reposhelf/restore`
    );
  } else {
    lines.push(
      `git fetch origin ${m.dehydratedRef}:refs/reposhelf/restore`,
      `git checkout -B ${m.originalBranch} refs/reposhelf/restore`,
      `rm -f ${HANDOFF_MD_PATH} ${HANDOFF_JSON_PATH} && rmdir .reposhelf 2>/dev/null || true`,
      `git update-ref -d refs/reposhelf/restore`
    );
  }

  if (m.installCommand) {
    lines.push(m.installCommand);
  }

  lines.push('```', '');

  return lines.join('\n');
}

export function buildDehydratedCommitMessage(m: HandoffManifest): string {
  const wt = m.workingTree;
  const counts = [
    wt.staged.length ? `${wt.staged.length} staged` : null,
    wt.modified.length ? `${wt.modified.length} modified` : null,
    wt.deleted.length ? `${wt.deleted.length} deleted` : null,
    wt.untracked.length ? `${wt.untracked.length} untracked` : null,
  ]
    .filter(Boolean)
    .join(', ');

  const lines = [
    `reposhelf: dehydrated snapshot (${m.originalBranch}) — see ${HANDOFF_MD_PATH}`,
    '',
    `Project: ${m.projectName}`,
    `Base SHA: ${m.baseSha ?? 'unborn'}`,
    `Changes: ${counts || 'clean/unpushed'}`,
  ];
  if (m.note) {
    lines.push(`Note: ${m.note}`);
  }
  if (m.vaultedSecrets.length > 0) {
    lines.push(`Vaulted (excluded): ${m.vaultedSecrets.join(', ')}`);
  }
  lines.push(`Handoff docs: ${HANDOFF_MD_PATH}, ${HANDOFF_JSON_PATH}`);
  return lines.join('\n');
}
