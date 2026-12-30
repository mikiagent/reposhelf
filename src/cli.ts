#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_RECENT_HOLD_DAYS } from './artifacts.js';
import { addWorkspaceRoot, getReposhelfHome, loadConfig, toggleStar } from './config.js';
import {
  executeBatchShelve,
  executeDehydrate,
  executeDehydrateAll,
  executeShelve,
  executeWake,
  planBatchShelve,
  planDehydrate,
  planShelve,
  resolveEffectiveRoots,
  resolveLocalProjectPath,
  scanProjects,
} from './engine.js';
import { tryExecFile } from './exec.js';
import {
  c,
  formatBytes,
  formatDangerBadge,
  renderArtifactDiagnostics,
  renderProjectTable,
} from './format.js';
import { browseGitHubPath, getGhAuthUser, isGhAvailable } from './github.js';
import { getRustBinaryPath, isRustAccelerated } from './native.js';
import { startUiServer } from './ui/server.js';
import { deleteVault, inspectVault, isKeychainBacked, listVaults } from './vault.js';

const VERSION = '0.8.5';

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (
          next &&
          !next.startsWith('-') &&
          ['root', 'dir', 'port', 'sort', 'note', 'confirm-plan', 'respect-recent-days'].includes(
            key
          )
        ) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else if (arg === '-v') {
      flags.version = true;
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

function printHelp(): void {
  console.log(`
${c('bold', 'RepoShelf')} v${VERSION}: iCloud Smart Sync for GitHub repositories

${c('bold', 'USAGE')}
  reposhelf <command> [options]

${c('bold', 'COMMANDS')}
  init [dir]                 Add workspace directory to RepoShelf config (default: cwd)
  status | ls                Show local, dehydrated, shelved, and GitHub cloud projects
  scan                       Inspect build bloat with risk tiers, plain-English notes, and rebuild commands
  dehydrate <target|--all>   Strip rebuildable bloat (Trash-first by default; supports --plan / --confirm-plan)
  shelve <target|--all-unstarred|--all-starred|--all>
                             Safely snapshot WIP + .env vault to GitHub, then free disk
  wake <target>              Restore a shelved/cloud repo with partial clone + WIP + .env
  star | unstar <target>     Mark important local branches/folders to keep on disk
  browse <repo> [subpath]    Inspect files on GitHub without cloning
  vault <list|inspect|delete> [repoKey]
                             Manage local AES-256-GCM encrypted .env vaults
  ui                         Launch the local web dashboard (http://127.0.0.1:4747)
  doctor                     Check git, gh CLI auth, keychain/vault, and workspace roots

${c('bold', 'COMMON OPTIONS')}
  --root <dir>               Override workspace root directory
  --dry-run                  Preview changes without deleting or pushing anything
  --plan                     Create a 15-minute TTL confirmed dehydrate plan with SHA-256 hash
  --confirm-plan <id>        Execute a previously generated dehydrate plan after hash/TTL verification
  --trash                    Move dehydrated bloat to OS Trash (default for reversible undo)
  --permanent                Permanently remove dehydrated bloat instead of moving to OS Trash
  --respect-recent           Hold back caches modified in the last 7 days (default on --all)
  --respect-recent-days <n>  Custom recent-modification safety holdback window in days
  --include-recent           Include recently modified held-back caches in dehydration
  --force                    Discard unaccounted ignored files during shelve
  --no-stub                  Remove folder completely instead of leaving a .reposhelf.json stub
  --no-create-repo           Do not auto-create a private GitHub repo for local-only projects
  --public                   Create a public GitHub repo instead of private when auto-creating
  --spillover-releases       Upload >95 MB files to GitHub Release (up to 2 GB/file) on shelve
  --exclude-large            Exclude and discard >95 MB files instead of blocking shelve
  --install                  Auto-run package manager install after wake
  --full                     Perform a full clone instead of --filter=blob:none on wake
  --push-branch              Push clean unpushed commits directly to branch instead of dehydrated/
  --note <text>              Attach a handoff note for AI agents or future you when shelving
  --keep-dehydrated          Keep temporary remote dehydrated/ branch on GitHub after wake
  --include-non-git          Include non-Git directories when scanning default roots
  --worktrees                Show only linked Git worktrees in status
  --local-only               Skip GitHub cloud repo listing in status
  --refresh                  Bypass 5-minute GitHub repo cache
  --json                     Output machine-readable JSON
  --port <num>               Port for web dashboard (default: 4747)
  --no-open                  Do not auto-open browser on ui start
`);
}

function parseRecentDaysFlag(flags: Record<string, string | boolean>, defaultWhenUnset: number): number {
  if (flags['include-recent']) return 0;
  if (typeof flags['respect-recent-days'] === 'string') {
    const parsed = Number.parseInt(flags['respect-recent-days'], 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`Invalid --respect-recent-days value: ${flags['respect-recent-days']}`);
    }
    return parsed;
  }
  if (flags['respect-recent']) {
    return DEFAULT_RECENT_HOLD_DAYS;
  }
  return defaultWhenUnset;
}

async function cmdInit(args: ParsedArgs): Promise<void> {
  const targetDir = args.positional[0] ?? process.cwd();
  const config = await addWorkspaceRoot(targetDir);
  console.log(c('green', `✓ Added workspace root: ${path.resolve(targetDir)}`));
  console.log(c('dim', `Configured roots (${config.roots.length}): ${config.roots.join(', ')}`));
  console.log(c('dim', `Run "reposhelf status" or "reposhelf ui" to inspect your projects.`));
}

async function cmdStatus(args: ParsedArgs): Promise<void> {
  const rootFlag = typeof args.flags.root === 'string' ? [args.flags.root] : undefined;
  const includeCloud = args.flags['local-only'] ? false : true;
  const includeNonGit = args.flags['include-non-git'] ? true : undefined;
  const refreshCloud = Boolean(args.flags.refresh);
  const respectRecentDays = parseRecentDaysFlag(args.flags, 0);
  const sort =
    args.flags.sort === 'name' || args.flags.sort === 'recent' ? args.flags.sort : 'size';

  const summary = await scanProjects({
    roots: rootFlag,
    includeCloud,
    includeNonGit,
    refreshCloud,
    sort,
    respectRecentDays,
  });

  if (args.flags.worktrees) {
    summary.projects = summary.projects.filter((p) => p.isWorktree);
  }

  if (args.flags.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(
    `\n${c('bold', 'RepoShelf Workspace')}  ${c('dim', summary.roots.join(', '))}`
  );
  if (summary.ghAvailable && summary.ghUser) {
    console.log(c('dim', `GitHub: connected as @${summary.ghUser}`));
  } else if (includeCloud) {
    console.log(c('dim', 'GitHub: gh CLI not authenticated (showing local/shelved only)'));
  }
  console.log('');
  console.log(renderProjectTable(summary.projects));
  console.log('');
  console.log(
    `${c('bold', 'Summary:')} ${c('green', `${summary.totals.activeCount} active`)} ` +
      `(${summary.totals.worktreeCount} worktrees) · ` +
      `${c('cyan', `${summary.totals.dehydratedCount} dehydrated`)} · ` +
      `${c('yellow', `${summary.totals.shelvedCount} shelved`)} · ` +
      `${c('gray', `${summary.totals.cloudCount} cloud`)}`
  );
  if (summary.disk) {
    console.log(
      `${c('bold', 'System:')}  ${formatBytes(summary.disk.usedBytes)} / ${formatBytes(summary.disk.totalBytes)} used · ` +
        `${c('green', `${formatBytes(summary.disk.availableBytes)} free`)}`
    );
  }
  const heldPart =
    (summary.totals.totalHeldBackBytes ?? 0) > 0
      ? ` · ${c('yellow', formatBytes(summary.totals.totalHeldBackBytes ?? 0))} held back (recent)`
      : '';
  console.log(
    `${c('bold', 'Projects:')} ${formatBytes(summary.totals.totalLocalBytes)} across local repos · ` +
      `${c('magenta', formatBytes(summary.totals.totalReclaimableBytes))} reclaimable via dehydrate${heldPart}\n`
  );
}

async function cmdScan(args: ParsedArgs): Promise<void> {
  const rootFlag = typeof args.flags.root === 'string' ? [args.flags.root] : undefined;
  const includeNonGit = args.flags['include-non-git'] ? true : undefined;
  const respectRecentDays = parseRecentDaysFlag(args.flags, DEFAULT_RECENT_HOLD_DAYS);
  const sort =
    args.flags.sort === 'name' || args.flags.sort === 'recent' ? args.flags.sort : 'size';

  const summary = await scanProjects({
    roots: rootFlag,
    includeCloud: false,
    includeNonGit,
    sort,
    respectRecentDays,
  });

  if (args.flags.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const withArtifacts = summary.projects.filter(
    (p) => (p.artifacts?.length ?? 0) > 0
  );
  console.log(
    `\n${c('bold', 'RepoShelf Bloat Diagnostics')} ${c('dim', `(recent safety window: ${respectRecentDays}d)`)}\n`
  );
  if (withArtifacts.length === 0) {
    console.log(c('dim', 'No rebuildable artifacts detected across scanned projects.\n'));
    return;
  }
  for (const p of withArtifacts) {
    console.log(
      `${c('bold', p.name)} ${formatDangerBadge(p.highestDanger)} ${c('dim', p.localPath ?? '')}`
    );
    console.log(renderArtifactDiagnostics(p.artifacts ?? [], { indent: '  ' }));
    console.log('');
  }
  console.log(
    `${c('bold', 'Totals:')} ${c('magenta', formatBytes(summary.totals.totalReclaimableBytes))} eligible to dehydrate` +
      ((summary.totals.totalHeldBackBytes ?? 0) > 0
        ? ` · ${c('yellow', formatBytes(summary.totals.totalHeldBackBytes ?? 0))} held back (<${respectRecentDays}d active)`
        : '') +
      '\n'
  );
}

async function cmdDehydrate(args: ParsedArgs): Promise<void> {
  const target = args.positional[0];
  const rootFlag = typeof args.flags.root === 'string' ? [args.flags.root] : undefined;
  const dryRun = Boolean(args.flags['dry-run']);
  const permanent = Boolean(args.flags.permanent);
  const deletionMode = permanent ? 'permanent' : 'trash';
  const createPlanOnly = Boolean(args.flags.plan);
  const confirmPlanId =
    typeof args.flags['confirm-plan'] === 'string' ? args.flags['confirm-plan'] : undefined;

  if (!target && !args.flags.all) {
    throw new Error('Specify a project name/path or pass --all.');
  }

  if (args.flags.all) {
    const respectRecentDays = parseRecentDaysFlag(args.flags, DEFAULT_RECENT_HOLD_DAYS);
    const includeHeldBack = Boolean(args.flags['include-recent']);
    const bulk = await executeDehydrateAll({
      dryRun,
      roots: rootFlag,
      deletionMode,
      permanent,
      respectRecentDays,
      includeHeldBack,
    });
    if (args.flags.json) {
      console.log(JSON.stringify(bulk, null, 2));
      return;
    }
    if (bulk.count === 0) {
      console.log(
        c(
          'dim',
          bulk.heldBackCount > 0
            ? `No eligible bloat to dehydrate (${bulk.heldBackCount} recently modified item(s) totaling ${formatBytes(bulk.totalHeldBackBytes)} held back; pass --include-recent to include).`
            : 'No rebuildable bloat found across workspace.'
        )
      );
      return;
    }
    for (const res of bulk.results) {
      console.log(
        `${dryRun ? '[dry-run] ' : ''}${c('cyan', '✓')} ${res.name} ${formatDangerBadge(res.highestDanger)}: ${formatBytes(res.reclaimedBytes)} (${res.removedArtifacts.map((a) => `${a.relPath} [${a.danger}]`).join(', ')})`
      );
    }
    const modeNote = deletionMode === 'trash' ? 'moved to OS Trash (reversible)' : 'permanently deleted';
    console.log(
      `\n${dryRun ? 'Would reclaim' : 'Reclaimed'} ${c('bold', formatBytes(bulk.totalReclaimedBytes))} across ${bulk.count} project(s) (${modeNote}).`
    );
    if (bulk.heldBackCount > 0) {
      console.log(
        c(
          'yellow',
          `Held back ${bulk.heldBackCount} recently modified cache(s) (${formatBytes(bulk.totalHeldBackBytes)}). Pass --include-recent to include them.`
        )
      );
    }
    return;
  }

  const respectRecentDays = parseRecentDaysFlag(args.flags, 0);
  const includeHeldBack = Boolean(args.flags['include-recent']);

  if (createPlanOnly) {
    const resolved = await resolveLocalProjectPath(target, rootFlag);
    const plan = await planDehydrate(resolved, {
      deletionMode,
      permanent,
      respectRecentDays,
      includeHeldBack,
      persistPlan: true,
    });
    if (args.flags.json) {
      console.log(JSON.stringify(plan, null, 2));
      return;
    }
    console.log(`\n${c('bold', `Confirmed Dehydrate Plan: ${plan.name}`)}`);
    console.log(`  Plan ID:       ${c('cyan', plan.planId)}`);
    console.log(`  Plan Hash:     ${plan.planHash.slice(0, 16)}...`);
    console.log(`  Expires At:    ${plan.expiresAt} (15m TTL)`);
    console.log(`  Deletion Mode: ${plan.deletionMode === 'trash' ? 'OS Trash (reversible)' : 'Permanent delete'}`);
    console.log(`  Eligible:      ${plan.itemCount} item(s), ${formatBytes(plan.reclaimBytes)}, highest risk ${formatDangerBadge(plan.highestDanger)}`);
    if (plan.artifacts.length > 0) {
      console.log('\nArtifacts to dehydrate:');
      console.log(renderArtifactDiagnostics(plan.artifacts, { indent: '  ' }));
    }
    if (plan.heldBackArtifacts.length > 0) {
      console.log(`\nHeld back (${plan.heldBackArtifacts.length} item(s), ${formatBytes(plan.heldBackBytes)}):`);
      console.log(renderArtifactDiagnostics(plan.heldBackArtifacts, { indent: '  ' }));
    }
    console.log(
      c('green', `\nExecute this exact plan: reposhelf dehydrate "${target}" --confirm-plan ${plan.planId}\n`)
    );
    return;
  }

  const res = await executeDehydrate(target, {
    dryRun,
    roots: rootFlag,
    deletionMode,
    permanent,
    respectRecentDays,
    includeHeldBack,
    confirmPlanId,
  });
  if (args.flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (res.removedArtifacts.length === 0) {
    const heldNote =
      res.heldBackArtifacts.length > 0
        ? ` (${res.heldBackArtifacts.length} recent item(s) totaling ${formatBytes(res.heldBackBytes)} held back; pass --include-recent to include)`
        : '';
    console.log(c('dim', `${res.name}: already clean (0 B eligible)${heldNote}.`));
    return;
  }
  const modeLabel = res.deletionMode === 'trash' ? 'OS Trash (reversible)' : 'permanent delete';
  console.log(
    `${dryRun ? '[dry-run] ' : ''}${c('cyan', '✓')} Dehydrated ${c('bold', res.name)} (${modeLabel}): ${dryRun ? 'would reclaim' : 'reclaimed'} ${formatBytes(res.reclaimedBytes)} ${formatDangerBadge(res.highestDanger)}`
  );
  console.log(renderArtifactDiagnostics(res.removedArtifacts, { indent: '  ' }));
  if (res.heldBackArtifacts.length > 0) {
    console.log(
      c(
        'yellow',
        `  Held back ${res.heldBackArtifacts.length} recent item(s) (${formatBytes(res.heldBackBytes)}): ${res.heldBackArtifacts.map((a) => a.relPath).join(', ')}`
      )
    );
  }
}

async function cmdStar(args: ParsedArgs, forceState: boolean): Promise<void> {
  const target = args.positional[0];
  if (!target) {
    throw new Error(`Usage: reposhelf ${forceState ? 'star' : 'unstar'} <project-or-path>`);
  }
  const rootFlag = typeof args.flags.root === 'string' ? [args.flags.root] : undefined;
  let key = target;
  try {
    key = await resolveLocalProjectPath(target, rootFlag);
  } catch {
    // Allow starring by repoKey directly
  }
  const res = await toggleStar(key, forceState);
  console.log(
    res.starred
      ? c('yellow', `★ Starred ${key} (protected from --all-unstarred batch offload)`)
      : c('dim', `☆ Unstarred ${key}`)
  );
}

async function cmdShelve(args: ParsedArgs): Promise<void> {
  const target = args.positional[0];
  const rootFlag = typeof args.flags.root === 'string' ? [args.flags.root] : undefined;
  const batchScope = args.flags['all-unstarred']
    ? 'unstarred'
    : args.flags['all-starred']
      ? 'starred'
      : args.flags.all
        ? 'all'
        : null;

  if (batchScope) {
    const dryRun = Boolean(args.flags['dry-run']);
    const createRepo = !args.flags['no-create-repo'];
    const force = Boolean(args.flags.force);
    const largeFileStrategy = args.flags['spillover-releases']
      ? 'release'
      : args.flags['exclude-large']
        ? 'exclude'
        : 'block';
    const secretStrategy = args.flags['keep-secrets']
      ? 'keep-local'
      : args.flags['vault-secrets']
        ? 'vault'
        : undefined;
    const note = typeof args.flags.note === 'string' ? args.flags.note : undefined;

    if (dryRun) {
      const plan = await planBatchShelve({
        scope: batchScope,
        roots: rootFlag,
        createRepo,
        force,
        largeFileStrategy,
        secretStrategy,
      });
      if (args.flags.json) {
        console.log(JSON.stringify(plan, null, 2));
        return;
      }
      console.log(
        `\n${c('bold', `Batch Shelve Plan (${batchScope}):`)} ${plan.readyCount} ready · ${plan.blockedCount} blocked · ${formatBytes(plan.totalFreeableBytes)} freeable\n`
      );
      for (const item of plan.items) {
        const badge = item.plan.canProceed ? c('green', 'READY  ') : c('red', 'BLOCKED');
        console.log(`  ${badge}  ${item.name} (${item.branch}) — ${formatBytes(item.sizeBytes)}`);
        if (!item.plan.canProceed) {
          console.log(c('dim', `            ${item.plan.blockers[0] ?? ''}`));
        }
      }
      return;
    }

    const res = await executeBatchShelve({
      scope: batchScope,
      roots: rootFlag,
      createRepo,
      force,
      largeFileStrategy,
      note,
    });
    if (args.flags.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(
      c(
        'green',
        `✓ Batch shelved ${res.succeeded.length} repo(s) — freed ${formatBytes(res.totalFreedBytes)}`
      )
    );
    if (res.skipped.length > 0) {
      console.log(c('yellow', `  Safely skipped ${res.skipped.length} blocked repo(s)`));
    }
    if (res.failed.length > 0) {
      console.log(c('red', `  Failed ${res.failed.length} repo(s)`));
    }
    return;
  }

  if (!target) {
    throw new Error('Specify a project name/path or pass --all-unstarred / --all-starred / --all.');
  }
  const opts = {
    dryRun: Boolean(args.flags['dry-run']),
    force: Boolean(args.flags.force),
    noStub: Boolean(args.flags['no-stub']),
    createRepo: !args.flags['no-create-repo'],
    isPublic: Boolean(args.flags.public),
    wipOnly: Boolean(args.flags['wip-only']),
    pushBranch: Boolean(args.flags['push-branch']),
    largeFileStrategy: (args.flags['spillover-releases']
      ? 'release'
      : args.flags['exclude-large']
        ? 'exclude'
        : 'block') as 'block' | 'release' | 'exclude',
    note: typeof args.flags.note === 'string' ? args.flags.note : undefined,
    roots: rootFlag,
  };

  if (opts.dryRun) {
    const plan = await planShelve(target, opts);
    if (args.flags.json) {
      console.log(JSON.stringify(plan, null, 2));
      return;
    }
    console.log(`\n${c('bold', `Shelve Plan: ${plan.name}`)}`);
    console.log(`  Local size:   ${formatBytes(plan.localSizeBytes)}`);
    console.log(`  Git action:   ${plan.gitAction} (branch: ${plan.branch})`);
    if (plan.targetDehydratedRef) {
      console.log(`  Target ref:   ${plan.targetDehydratedRef}`);
    }
    console.log(`  Remote:       ${plan.githubRepo ?? plan.remoteUrl ?? 'none'}`);
    console.log(`  Vault files:  ${plan.vaultCandidates.map((f) => f.relPath).join(', ') || 'none'}`);
    console.log(`  Create stub:  ${plan.willCreateStub ? 'yes (.reposhelf.json)' : 'no (--no-stub)'}`);
    if (plan.blockers.length > 0) {
      console.log(c('red', `\nBlockers:\n  - ${plan.blockers.join('\n  - ')}`));
      process.exitCode = 1;
    } else {
    console.log(c('green', '\n✓ Ready to shelve (secrets stay local on this Mac, never uploaded to GitHub). Re-run without --dry-run to execute.'));
    }
    return;
  }

  const secretStrategy = args.flags['keep-secrets']
    ? 'keep-local'
    : args.flags['vault-secrets']
      ? 'vault'
      : undefined;
  const res = await executeShelve(target, { ...opts, secretStrategy });
  if (args.flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log(c('green', `✓ Shelved ${res.plan.name} — freed ${formatBytes(res.freedBytes)}`));
  if (res.wipRef) {
    console.log(`  WIP snapshot: ${res.wipRef} (${res.wipSha?.slice(0, 8)})`);
  }
  if (res.vaultSummary) {
    console.log(
      `  Vaulted:      ${res.vaultSummary.fileCount} secret file(s) encrypted (${res.vaultSummary.files.map((f) => f.relPath).join(', ')})`
    );
  }
  if (res.stubPath) {
    console.log(`  Stub:         ${res.stubPath}`);
  }
  console.log(c('dim', `  Resume later: reposhelf wake "${res.plan.name}"`));
}

async function cmdWake(args: ParsedArgs): Promise<void> {
  const target = args.positional[0];
  if (!target) {
    throw new Error('Specify a project name, stub path, or owner/repo to wake.');
  }
  const rootFlag = typeof args.flags.root === 'string' ? [args.flags.root] : undefined;
  const res = await executeWake(target, {
    dir: typeof args.flags.dir === 'string' ? args.flags.dir : undefined,
    install: Boolean(args.flags.install),
    fullClone: Boolean(args.flags.full),
    keepWip: Boolean(args.flags['keep-wip'] || args.flags['keep-dehydrated']),
    roots: rootFlag,
  });

  if (args.flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log(c('green', `✓ Woke ${res.name} at ${res.destPath} (${formatBytes(res.sizeBytes)})`));
  console.log(`  Branch:   ${res.branch}`);
  if (res.restoredWip) {
    console.log(
      `  WIP:      Restored uncommitted working tree${res.cleanedRemoteWip ? ' (cleaned temporary remote WIP ref)' : ''}`
    );
  }
  if (res.restoredVaultFiles.length > 0) {
    console.log(`  Vault:    Restored ${res.restoredVaultFiles.join(', ')}`);
  }
  if (res.restoredReleaseAssets.length > 0) {
    console.log(`  Assets:   Restored ${res.restoredReleaseAssets.join(', ')} from GitHub Releases`);
  }
  if (res.installedDeps) {
    console.log(`  Deps:     Installed via ${res.installedDeps}`);
  }
}

async function cmdBrowse(args: ParsedArgs): Promise<void> {
  const target = args.positional[0];
  const subpath = args.positional[1] ?? '';
  if (!target) {
    throw new Error('Usage: reposhelf browse <owner/repo|name> [subpath]');
  }

  let repo = target;
  if (!target.includes('/')) {
    const summary = await scanProjects({ includeCloud: true });
    const match = summary.projects.find(
      (p) => p.name.toLowerCase() === target.toLowerCase() && p.githubRepo
    );
    if (!match?.githubRepo) {
      throw new Error(`Could not resolve "${target}" to a GitHub owner/repo.`);
    }
    repo = match.githubRepo;
  }

  const result = await browseGitHubPath(repo, subpath);
  if (args.flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (result.kind === 'dir') {
    console.log(`\n${c('bold', `${result.repo}/${result.path}`)}\n`);
    for (const entry of result.entries) {
      const icon = entry.type === 'dir' ? c('blue', 'dir ') : c('dim', 'file');
      const size = entry.type === 'dir' ? '' : c('dim', ` (${formatBytes(entry.size)})`);
      console.log(`  ${icon}  ${entry.name}${size}`);
    }
    console.log('');
  } else {
    console.log(c('dim', `--- ${result.repo}/${result.path} (${formatBytes(result.size)}) ---`));
    console.log(result.content);
    if (result.truncated) {
      console.log(c('yellow', '\n[Preview truncated]'));
    }
  }
}

async function cmdVault(args: ParsedArgs): Promise<void> {
  const sub = args.positional[0] ?? 'list';
  const repoKey = args.positional[1];

  if (sub === 'list') {
    const vaults = await listVaults();
    if (args.flags.json) {
      console.log(JSON.stringify(vaults, null, 2));
      return;
    }
    if (vaults.length === 0) {
      console.log(c('dim', 'No encrypted vaults stored.'));
      return;
    }
    for (const v of vaults) {
      console.log(
        `${c('bold', v.repoKey)} — ${v.fileCount} file(s), ${formatBytes(v.totalBytes)} (${v.files.map((f) => f.relPath).join(', ')})`
      );
    }
    return;
  }

  if (!repoKey) {
    throw new Error(`Usage: reposhelf vault ${sub} <repoKey>`);
  }

  if (sub === 'inspect') {
    const v = await inspectVault(repoKey);
    if (!v) throw new Error(`No vault found for ${repoKey}`);
    console.log(JSON.stringify(v, null, 2));
    return;
  }

  if (sub === 'delete') {
    const ok = await deleteVault(repoKey);
    console.log(ok ? c('green', `✓ Deleted vault for ${repoKey}`) : c('dim', 'Vault not found.'));
    return;
  }

  throw new Error(`Unknown vault subcommand: ${sub}`);
}

async function cmdDoctor(): Promise<void> {
  const gitVer = await tryExecFile('git', ['--version']);
  const ghVer = await tryExecFile('gh', ['--version']);
  const ghAuthed = await isGhAvailable();
  const ghUser = ghAuthed ? await getGhAuthUser() : null;
  const config = await loadConfig();
  const roots = await resolveEffectiveRoots();
  const vaults = await listVaults();
  const keychain = await isKeychainBacked();

  console.log(`\n${c('bold', 'RepoShelf Doctor')}\n`);
  console.log(`  git:            ${gitVer.ok ? c('green', gitVer.stdout.trim()) : c('red', 'missing')}`);
  console.log(
    `  gh CLI:         ${ghVer.ok ? c('green', ghVer.stdout.trim().split('\n')[0]) : c('yellow', 'not installed')}`
  );
  console.log(
    `  GitHub auth:    ${ghAuthed ? c('green', `authenticated as @${ghUser ?? 'unknown'}`) : c('yellow', 'not authenticated')}`
  );
  console.log(`  REPOSHELF_HOME: ${getReposhelfHome()}`);
  console.log(
    `  Accelerator:    ${isRustAccelerated() ? c('green', `Rust native (${getRustBinaryPath()})`) : c('yellow', 'Node.js fallback (run "npm run build:rust" to enable Rust)')}`
  );
  console.log(
    `  Vault master:   ${keychain ? c('green', 'macOS Keychain') : c('cyan', 'local master.key (0600)')}`
  );
  console.log(`  Vault count:    ${vaults.length}`);
  console.log(`  Roots:          ${config.roots.length > 0 ? config.roots.join(', ') : `(none configured; fallback ${roots[0]})`}`);
  console.log('');
}

async function cmdUi(args: ParsedArgs): Promise<void> {
  const port = typeof args.flags.port === 'string' ? Number.parseInt(args.flags.port, 10) : 4747;
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${args.flags.port}`);
  }
  const rootFlag = typeof args.flags.root === 'string' ? [args.flags.root] : undefined;
  const server = await startUiServer({ port, roots: rootFlag });
  console.log(c('green', `✓ RepoShelf dashboard running at ${server.url}`));
  console.log(c('dim', '  Bound strictly to 127.0.0.1 with per-session CSRF token. Press Ctrl+C to stop.'));

  if (!args.flags['no-open'] && process.platform === 'darwin') {
    await tryExecFile('open', [server.url]);
  } else if (!args.flags['no-open'] && process.platform === 'linux') {
    await tryExecFile('xdg-open', [server.url]);
  }
}

async function main(): Promise<void> {
  const parsed = parseArgv(process.argv.slice(2));
  const cmd = parsed.positional[0];

  if (parsed.flags.version) {
    console.log(VERSION);
    return;
  }

  if (!cmd || parsed.flags.help || cmd === 'help') {
    printHelp();
    return;
  }

  const subArgs: ParsedArgs = {
    positional: parsed.positional.slice(1),
    flags: parsed.flags,
  };

  switch (cmd) {
    case 'init':
      await cmdInit(subArgs);
      break;
    case 'status':
    case 'ls':
      await cmdStatus(subArgs);
      break;
    case 'scan':
      await cmdScan(subArgs);
      break;
    case 'dehydrate':
      await cmdDehydrate(subArgs);
      break;
    case 'shelve':
      await cmdShelve(subArgs);
      break;
    case 'wake':
      await cmdWake(subArgs);
      break;
    case 'star':
      await cmdStar(subArgs, true);
      break;
    case 'unstar':
      await cmdStar(subArgs, false);
      break;
    case 'browse':
      await cmdBrowse(subArgs);
      break;
    case 'vault':
      await cmdVault(subArgs);
      break;
    case 'doctor':
      await cmdDoctor();
      break;
    case 'ui':
      await cmdUi(subArgs);
      break;
    default:
      throw new Error(`Unknown command "${cmd}". Run "reposhelf --help" for usage.`);
  }
}

main().catch((err) => {
  console.error(c('red', `Error: ${err instanceof Error ? err.message : String(err)}`));
  process.exit(1);
});
