import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  ARTIFACT_CATALOG,
  lookupArtifactRule,
} from '../src/artifacts.js';
import { isStubDirectory, toggleStar } from '../src/config.js';
import {
  executeBatchShelve,
  executeDehydrate,
  executeDehydrateAll,
  executeShelve,
  executeWake,
  planBatchShelve,
  planDehydrate,
  planShelve,
  scanProjects,
} from '../src/engine.js';
import { execFileAsync } from '../src/exec.js';
import { isRustAccelerated } from '../src/native.js';
import { assertSafeArtifactTarget } from '../src/safety.js';
import { startUiServer } from '../src/ui/server.js';
import { inspectVault, packAndVerifyVault, restoreVault } from '../src/vault.js';

let tempRoot = '';
let reposhelfHome = '';
let trashDir = '';
const origHomeEnv = process.env.REPOSHELF_HOME;
const origTrashEnv = process.env.REPOSHELF_TRASH_DIR;

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await execFileAsync('git', args, { cwd });
  return res.stdout.trim();
}

async function createTempRepoWithRemote(name: string): Promise<{ repoDir: string; bareDir: string }> {
  const bareDir = path.join(tempRoot, `${name}.bare.git`);
  const repoDir = path.join(tempRoot, name);
  await fs.mkdir(bareDir, { recursive: true });
  await execFileAsync('git', ['init', '--bare', bareDir]);
  await execFileAsync('git', ['clone', bareDir, repoDir]);
  await git(repoDir, ['config', 'user.name', 'Test User']);
  await git(repoDir, ['config', 'user.email', 'test@example.com']);
  await git(repoDir, ['checkout', '-b', 'main']);

  await fs.writeFile(path.join(repoDir, '.gitignore'), 'node_modules/\n.env\n.env.*\nlocal.sqlite\n');
  await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const hello = "world";\n');
  await fs.writeFile(path.join(repoDir, 'delete-me.txt'), 'will be deleted in WIP\n');
  await fs.mkdir(path.join(repoDir, 'dist'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'dist', 'keep.txt'), 'tracked build output\n');

  await git(repoDir, ['add', '.']);
  await git(repoDir, ['commit', '-m', 'Initial commit']);
  await git(repoDir, ['push', '-u', 'origin', 'main']);

  return { repoDir, bareDir };
}

before(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'reposhelf-test-'));
  reposhelfHome = path.join(tempRoot, '.reposhelf-home');
  trashDir = path.join(tempRoot, '.reposhelf-trash');
  process.env.REPOSHELF_HOME = reposhelfHome;
  process.env.REPOSHELF_TRASH_DIR = trashDir;
});

after(async () => {
  if (origHomeEnv === undefined) {
    delete process.env.REPOSHELF_HOME;
  } else {
    process.env.REPOSHELF_HOME = origHomeEnv;
  }
  if (origTrashEnv === undefined) {
    delete process.env.REPOSHELF_TRASH_DIR;
  } else {
    process.env.REPOSHELF_TRASH_DIR = origTrashEnv;
  }
  await fs.rm(tempRoot, { recursive: true, force: true });
});

test('1. dehydrate deletes ignored node_modules but preserves tracked dist/keep.txt', async () => {
  const { repoDir } = await createTempRepoWithRemote('dehydrate-safe');
  const nmDir = path.join(repoDir, 'node_modules', 'fake-pkg');
  await fs.mkdir(nmDir, { recursive: true });
  await fs.writeFile(path.join(nmDir, 'index.js'), 'x'.repeat(4096));

  const res = await executeDehydrate(repoDir);
  assert.equal(res.removedArtifacts.length, 1);
  assert.equal(res.removedArtifacts[0].relPath, 'node_modules');
  assert.ok(res.reclaimedBytes >= 4096);

  await assert.rejects(() => fs.stat(path.join(repoDir, 'node_modules')));
  const kept = await fs.readFile(path.join(repoDir, 'dist', 'keep.txt'), 'utf8');
  assert.equal(kept, 'tracked build output\n');
});

test('2. encrypted vault round-trip hides plaintext and restores exact content & 0600 mode', async () => {
  const srcDir = path.join(tempRoot, 'vault-src');
  const dstDir = path.join(tempRoot, 'vault-dst');
  await fs.mkdir(srcDir, { recursive: true });
  await fs.mkdir(dstDir, { recursive: true });

  const secretContent = 'API_KEY=super_secret_token_12345\nDB_PASS=hunter2\n';
  await fs.writeFile(path.join(srcDir, '.env'), secretContent);

  const summary = await packAndVerifyVault('test:vault-repo', srcDir, ['.env']);
  assert.equal(summary.fileCount, 1);

  const rawVaultFiles = await fs.readdir(path.join(reposhelfHome, 'vault'));
  assert.equal(rawVaultFiles.length, 1);
  const rawEnvelope = await fs.readFile(path.join(reposhelfHome, 'vault', rawVaultFiles[0]), 'utf8');
  assert.equal(rawEnvelope.includes('super_secret_token_12345'), false);

  const restored = await restoreVault('test:vault-repo', dstDir);
  assert.deepEqual(restored, ['.env']);
  const restoredContent = await fs.readFile(path.join(dstDir, '.env'), 'utf8');
  assert.equal(restoredContent, secretContent);

  const stat = await fs.stat(path.join(dstDir, '.env'));
  assert.equal(stat.mode & 0o777, 0o600);
});

test('3. lossless shelve + wake restores dirty tree, deleted file, untracked file, and .env', async () => {
  const { repoDir, bareDir } = await createTempRepoWithRemote('lossless-wip');
  const baseSha = await git(repoDir, ['rev-parse', 'HEAD']);

  // Create messy WIP state + ignored .env + node_modules
  await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const hello = "modified-wip";\n');
  await fs.unlink(path.join(repoDir, 'delete-me.txt'));
  await fs.writeFile(path.join(repoDir, 'scratch.ts'), 'console.log("untracked");\n');
  await fs.writeFile(path.join(repoDir, '.env'), 'SECRET_TOKEN=xyz987\n');
  await fs.mkdir(path.join(repoDir, 'node_modules', 'pkg'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'node_modules', 'pkg', 'a.js'), 'bloat');

  const expectedStatus = await git(repoDir, ['status', '--porcelain=v1', '-uall']);

  const shelveRes = await executeShelve(repoDir);
  assert.equal(shelveRes.executed, true);
  assert.ok(shelveRes.wipRef);
  assert.ok(shelveRes.wipRef!.startsWith('refs/heads/dehydrated/'));
  assert.ok(shelveRes.wipSha);
  assert.equal(shelveRes.vaultSummary?.fileCount, 1);

  // Verify stub exists and node_modules / source are gone
  const stubJson = await fs.readFile(path.join(repoDir, '.reposhelf.json'), 'utf8');
  assert.ok(stubJson.includes('lossless-wip'));
  await assert.rejects(() => fs.stat(path.join(repoDir, 'index.ts')));
  await assert.rejects(() => fs.stat(path.join(repoDir, 'node_modules')));

  // Verify remote WIP ref exists in bare repo
  const lsRemote = await execFileAsync('git', ['ls-remote', bareDir, shelveRes.wipRef!]);
  assert.ok(lsRemote.stdout.includes(shelveRes.wipSha!));

  // Wake project (auto-cleans temporary remote WIP ref by default)
  const wakeRes = await executeWake(repoDir);
  assert.equal(wakeRes.restoredWip, true);
  assert.equal(wakeRes.cleanedRemoteWip, true);
  assert.deepEqual(wakeRes.restoredVaultFiles, ['.env']);

  const afterWakeRemote = await execFileAsync('git', ['ls-remote', bareDir, shelveRes.wipRef!]);
  assert.equal(afterWakeRemote.stdout.trim(), '');

  const restoredBaseSha = await git(repoDir, ['rev-parse', 'HEAD']);
  assert.equal(restoredBaseSha, baseSha);

  const restoredStatus = await git(repoDir, ['status', '--porcelain=v1', '-uall']);
  assert.equal(restoredStatus, expectedStatus);
  assert.equal(
    await fs.readFile(path.join(repoDir, 'index.ts'), 'utf8'),
    'export const hello = "modified-wip";\n'
  );
  assert.equal(
    await fs.readFile(path.join(repoDir, 'scratch.ts'), 'utf8'),
    'console.log("untracked");\n'
  );
  assert.equal(await fs.readFile(path.join(repoDir, '.env'), 'utf8'), 'SECRET_TOKEN=xyz987\n');
  await assert.rejects(() => fs.stat(path.join(repoDir, 'delete-me.txt')));
});

test('4. safety gates block unaccounted ignored files, oversized files, and failed push without data loss', async () => {
  // 4a: Unaccounted ignored file
  const { repoDir: ignoredRepo } = await createTempRepoWithRemote('gate-ignored');
  await fs.writeFile(path.join(ignoredRepo, 'local.sqlite'), 'important local db');
  await assert.rejects(() => executeShelve(ignoredRepo), /ignored file\/dir\(s\)/);
  assert.equal(await fs.readFile(path.join(ignoredRepo, 'local.sqlite'), 'utf8'), 'important local db');

  // 4b: Oversized file
  const { repoDir: bigRepo } = await createTempRepoWithRemote('gate-oversized');
  await fs.writeFile(path.join(bigRepo, 'big.bin'), Buffer.alloc(2 * 1024 * 1024, 1));
  await assert.rejects(
    () => executeShelve(bigRepo, { maxFileSizeMb: 1 }),
    /exceed 1 MB GitHub limit/
  );
  assert.ok(await fs.stat(path.join(bigRepo, 'big.bin')));

  // 4c: Failed push leaves local files intact
  const { repoDir: brokenRemoteRepo } = await createTempRepoWithRemote('gate-broken-remote');
  await fs.writeFile(path.join(brokenRemoteRepo, 'index.ts'), 'unsaved work\n');
  await git(brokenRemoteRepo, ['remote', 'set-url', 'origin', path.join(tempRoot, 'does-not-exist.git')]);
  await assert.rejects(() => executeShelve(brokenRemoteRepo));
  assert.equal(await fs.readFile(path.join(brokenRemoteRepo, 'index.ts'), 'utf8'), 'unsaved work\n');
});

test('5. local UI server enforces CSRF token and serves project API', async () => {
  const { repoDir } = await createTempRepoWithRemote('ui-test-repo');
  const nmDir = path.join(repoDir, 'node_modules');
  await fs.mkdir(nmDir, { recursive: true });
  await fs.writeFile(path.join(nmDir, 'a.js'), 'console.log(1);');

  const server = await startUiServer({
    port: 0,
    roots: [tempRoot],
    includeCloud: false,
  });

  try {
    const htmlRes = await fetch(server.url);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('RepoShelf'));
    assert.ok(html.includes(server.sessionToken));

    const projectsRes = await fetch(`${server.url}/api/projects`);
    assert.equal(projectsRes.status, 200);
    const projectsJson = (await projectsRes.json()) as { projects: Array<{ name: string }> };
    assert.ok(projectsJson.projects.some((p) => p.name === 'ui-test-repo'));

    // POST without token -> 403
    const forbiddenRes = await fetch(`${server.url}/api/dehydrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: repoDir }),
    });
    assert.equal(forbiddenRes.status, 403);

    // POST with token -> 200
    const okRes = await fetch(`${server.url}/api/dehydrate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ target: repoDir }),
    });
    assert.equal(okRes.status, 200);
    await assert.rejects(() => fs.stat(nmDir));

    // Verify vault inspection helper works
    const missingVault = await inspectVault('nonexistent');
    assert.equal(missingVault, null);
  } finally {
    await server.close();
  }
});

test('6. non-git folder scanning and safe dehydrate removes node_modules & Cargo target but preserves dist', async () => {
  const nonGitDir = path.join(tempRoot, 'non-git-project');
  const nmDir = path.join(nonGitDir, 'node_modules', 'pkg');
  const cargoTargetDir = path.join(nonGitDir, 'target', 'debug');
  const distDir = path.join(nonGitDir, 'dist');

  await fs.mkdir(nmDir, { recursive: true });
  await fs.mkdir(cargoTargetDir, { recursive: true });
  await fs.mkdir(distDir, { recursive: true });
  await fs.writeFile(path.join(nonGitDir, 'Cargo.toml'), '[package]\nname = "demo"\n');
  await fs.writeFile(path.join(nmDir, 'a.js'), 'x'.repeat(2048));
  await fs.writeFile(path.join(cargoTargetDir, 'bin'), 'y'.repeat(2048));
  await fs.writeFile(path.join(distDir, 'important.txt'), 'keep me');

  const scan = await scanProjects({ roots: [tempRoot], includeCloud: false });
  const found = scan.projects.find((p) => p.name === 'non-git-project');
  assert.ok(found);
  assert.equal(found.isGitRepo, false);
  assert.ok(found.reclaimableBytes >= 4096);

  const res = await executeDehydrate(nonGitDir);
  assert.equal(res.removedArtifacts.length, 2);
  await assert.rejects(() => fs.stat(path.join(nonGitDir, 'node_modules')));
  await assert.rejects(() => fs.stat(path.join(nonGitDir, 'target')));
  assert.equal(await fs.readFile(path.join(distDir, 'important.txt'), 'utf8'), 'keep me');
});

test('7. linked git worktree shelve pushes to dehydrated/ without leaking untracked .env and prunes main', async () => {
  const { repoDir: mainRepo, bareDir } = await createTempRepoWithRemote('wt-main');
  const mainHeadBefore = await git(mainRepo, ['rev-parse', 'HEAD']);
  const wtDir = path.join(tempRoot, 'wt-feature');
  await git(mainRepo, ['worktree', 'add', '-b', 'feat/worktree-test', wtDir]);

  // Dirty the worktree and add an untracked .env that is NOT in .gitignore
  await fs.writeFile(path.join(wtDir, '.gitignore'), 'node_modules/\n');
  await fs.writeFile(path.join(wtDir, 'index.ts'), 'export const wt = true;\n');
  await fs.writeFile(path.join(wtDir, '.env'), 'UNTRACKED_SECRET=must_not_leak\n');

  const scan = await scanProjects({ roots: [tempRoot], includeCloud: false });
  const mainEntry = scan.projects.find((p) => p.localPath === mainRepo);
  const wtEntry = scan.projects.find((p) => p.localPath === wtDir);
  assert.ok(mainEntry);
  assert.ok(wtEntry);
  assert.equal(mainEntry.isWorktree, false);
  assert.equal(wtEntry.isWorktree, true);

  const shelveRes = await executeShelve(wtDir);
  assert.ok(shelveRes.wipRef?.startsWith('refs/heads/dehydrated/feat-worktree-test/'));
  assert.equal(shelveRes.vaultSummary?.fileCount, 1);

  // Verify main branch on remote is untouched
  const mainRemoteAfter = await execFileAsync('git', ['ls-remote', bareDir, 'refs/heads/main']);
  assert.ok(mainRemoteAfter.stdout.includes(mainHeadBefore));

  // Verify .env was NOT pushed inside the dehydrated tree
  const treeFiles = await execFileAsync('git', [
    '--git-dir',
    bareDir,
    'ls-tree',
    '-r',
    '--name-only',
    shelveRes.wipSha!,
  ]);
  assert.equal(treeFiles.stdout.split('\n').includes('.env'), false);

  // Verify worktree was pruned on main repo
  const wtList = await git(mainRepo, ['worktree', 'list']);
  assert.equal(wtList.includes('wt-feature'), false);

  // Wake worktree and verify .env + modified index.ts restored and remote dehydrated ref cleaned
  const wakeRes = await executeWake(wtDir);
  assert.equal(wakeRes.restoredWip, true);
  assert.equal(wakeRes.cleanedRemoteWip, true);
  assert.deepEqual(wakeRes.restoredVaultFiles, ['.env']);
  assert.equal(await fs.readFile(path.join(wtDir, 'index.ts'), 'utf8'), 'export const wt = true;\n');
  assert.equal(
    await fs.readFile(path.join(wtDir, '.env'), 'utf8'),
    'UNTRACKED_SECRET=must_not_leak\n'
  );
  const afterWake = await execFileAsync('git', ['ls-remote', bareDir, shelveRes.wipRef!]);
  assert.equal(afterWake.stdout.trim(), '');
});

test('8. recursive nested repo discovery finds group/subrepo while skipping node_modules and dot-dirs', async () => {
  const nestedRoot = path.join(tempRoot, 'nested-root');
  const subRepo = path.join(nestedRoot, 'group', 'subrepo');
  const skippedDot = path.join(nestedRoot, '.hidden', 'repo');
  const skippedNm = path.join(nestedRoot, 'node_modules', 'dep');

  await fs.mkdir(subRepo, { recursive: true });
  await fs.mkdir(skippedDot, { recursive: true });
  await fs.mkdir(skippedNm, { recursive: true });
  await execFileAsync('git', ['init', '-b', 'main', subRepo]);
  await execFileAsync('git', ['init', '-b', 'main', skippedDot]);
  await execFileAsync('git', ['init', '-b', 'main', skippedNm]);

  const scan = await scanProjects({ roots: [nestedRoot], includeCloud: false, maxDepth: 3 });
  const names = scan.projects.map((p) => p.name);
  assert.ok(names.includes('subrepo'));
  assert.equal(names.includes('repo'), false);
  assert.equal(names.includes('dep'), false);
});

test('9. AI agent handoff docs (REPOSHELF_HANDOFF.md + .reposhelf/handoff.json) injected on shelve and stripped on wake', async () => {
  const { repoDir, bareDir } = await createTempRepoWithRemote('agent-handoff');
  await fs.writeFile(path.join(repoDir, 'package.json'), '{"name":"agent-handoff"}\n');
  await fs.writeFile(path.join(repoDir, 'package-lock.json'), '{}\n');
  await git(repoDir, ['add', 'package.json', 'package-lock.json']);
  await git(repoDir, ['commit', '-m', 'Add package manifest']);
  await git(repoDir, ['push', 'origin', 'main']);

  // Dirty the repo + add .env
  await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const hello = "handoff-wip";\n');
  await fs.unlink(path.join(repoDir, 'delete-me.txt'));
  await fs.writeFile(path.join(repoDir, 'new-feature.ts'), 'export const feat = 1;\n');
  await fs.writeFile(path.join(repoDir, '.env'), 'SUPER_SECRET=never_in_handoff\n');
  const expectedStatus = await git(repoDir, ['status', '--porcelain=v1', '-uall']);

  const shelveRes = await executeShelve(repoDir, {
    note: 'Paused mid-refactor on auth middleware',
  });
  assert.ok(shelveRes.wipSha);

  // Inspect REPOSHELF_HANDOFF.md directly in the bare remote commit
  const mdRes = await execFileAsync('git', [
    '--git-dir',
    bareDir,
    'show',
    `${shelveRes.wipSha}:REPOSHELF_HANDOFF.md`,
  ]);
  const md = mdRes.stdout;
  assert.ok(md.includes('Paused mid-refactor on auth middleware'));
  assert.ok(md.includes('Do NOT merge this branch directly into `main` or `dev`'));
  assert.ok(md.includes('index.ts'));
  assert.ok(md.includes('delete-me.txt'));
  assert.ok(md.includes('new-feature.ts'));
  assert.ok(md.includes('`.env`'));
  assert.ok(md.includes('npm ci'));
  assert.equal(md.includes('never_in_handoff'), false);

  // Inspect .reposhelf/handoff.json
  const jsonRes = await execFileAsync('git', [
    '--git-dir',
    bareDir,
    'show',
    `${shelveRes.wipSha}:.reposhelf/handoff.json`,
  ]);
  const parsed = JSON.parse(jsonRes.stdout) as {
    note: string;
    vaultedSecrets: string[];
    installCommand: string;
    workingTree: { modified: string[]; deleted: string[]; untracked: string[] };
  };
  assert.equal(parsed.note, 'Paused mid-refactor on auth middleware');
  assert.deepEqual(parsed.vaultedSecrets, ['.env']);
  assert.equal(parsed.installCommand, 'npm ci');
  assert.ok(parsed.workingTree.modified.includes('index.ts'));
  assert.ok(parsed.workingTree.deleted.includes('delete-me.txt'));
  assert.ok(parsed.workingTree.untracked.includes('new-feature.ts'));

  // Wake and verify temporary handoff files are cleanly stripped from working tree
  await executeWake(repoDir);
  await assert.rejects(() => fs.stat(path.join(repoDir, 'REPOSHELF_HANDOFF.md')));
  await assert.rejects(() => fs.stat(path.join(repoDir, '.reposhelf', 'handoff.json')));
  const restoredStatus = await git(repoDir, ['status', '--porcelain=v1', '-uall']);
  assert.equal(restoredStatus, expectedStatus);
});

test('10. starring, system disk stats, batch offload (all-unstarred), and UI star/batch endpoints', async () => {
  const batchRoot = path.join(tempRoot, 'batch-root');
  await fs.mkdir(batchRoot, { recursive: true });

  const bareKeep = path.join(tempRoot, 'star-keep.bare.git');
  const bareOffload = path.join(tempRoot, 'star-offload.bare.git');
  const dirKeep = path.join(batchRoot, 'star-keep');
  const dirOffload = path.join(batchRoot, 'star-offload');

  for (const [bare, dir] of [
    [bareKeep, dirKeep],
    [bareOffload, dirOffload],
  ]) {
    await fs.mkdir(bare, { recursive: true });
    await execFileAsync('git', ['init', '--bare', bare]);
    await execFileAsync('git', ['clone', bare, dir]);
    await git(dir, ['config', 'user.name', 'Test User']);
    await git(dir, ['config', 'user.email', 'test@example.com']);
    await git(dir, ['checkout', '-b', 'main']);
    await fs.writeFile(path.join(dir, 'app.ts'), 'export const v = 1;\n');
    await git(dir, ['add', '.']);
    await git(dir, ['commit', '-m', 'init']);
    await git(dir, ['push', '-u', 'origin', 'main']);
    await fs.writeFile(path.join(dir, 'app.ts'), 'export const v = 2;\n');
  }

  // Star dirKeep
  await toggleStar(dirKeep, true);

  const scan = await scanProjects({ roots: [batchRoot], includeCloud: false });
  assert.ok(scan.disk && scan.disk.totalBytes > 0);
  const keepProj = scan.projects.find((p) => p.localPath === dirKeep);
  const offloadProj = scan.projects.find((p) => p.localPath === dirOffload);
  assert.equal(keepProj?.starred, true);
  assert.equal(offloadProj?.starred, false);

  // Batch plan for unstarred should only include star-offload
  const plan = await planBatchShelve({ scope: 'unstarred', roots: [batchRoot] });
  assert.equal(plan.totalCount, 1);
  assert.equal(plan.readyCount, 1);
  assert.equal(plan.items[0].name, 'star-offload');

  // Verify HTTP UI /api/star and /api/shelve/batch/plan
  const server = await startUiServer({ port: 0, roots: [batchRoot], includeCloud: false });
  try {
    const batchApi = await fetch(`${server.url}/api/shelve/batch/plan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ scope: 'unstarred' }),
    });
    assert.equal(batchApi.status, 200);
    const batchJson = (await batchApi.json()) as { readyCount: number };
    assert.equal(batchJson.readyCount, 1);

    const starApi = await fetch(`${server.url}/api/star`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ key: dirKeep, starred: true }),
    });
    assert.equal(starApi.status, 200);
  } finally {
    await server.close();
  }

  // Execute batch shelve for unstarred with handoff note
  const batchRes = await executeBatchShelve({
    scope: 'unstarred',
    roots: [batchRoot],
    note: 'Agent batch handoff',
  });
  assert.equal(batchRes.succeeded.length, 1);
  assert.equal(batchRes.succeeded[0].name, 'star-offload');
  assert.ok(batchRes.succeeded[0].wipRef?.startsWith('refs/heads/dehydrated/'));

  // star-keep must still be active and untouched locally
  assert.equal(await fs.readFile(path.join(dirKeep, 'app.ts'), 'utf8'), 'export const v = 2;\n');
  // star-offload must be stubbed
  assert.ok(await fs.stat(path.join(dirOffload, '.reposhelf.json')));
  await assert.rejects(() => fs.stat(path.join(dirOffload, 'app.ts')));

  // Verify REPOSHELF_HANDOFF.md on bareOffload contains the batch note
  const md = await execFileAsync('git', [
    '--git-dir',
    bareOffload,
    'show',
    `${batchRes.succeeded[0].wipRef}:REPOSHELF_HANDOFF.md`,
  ]);
  assert.ok(md.stdout.includes('Agent batch handoff'));
});

test('11. private keys (.p8) auto-vault with 0600, safe caches (.godot/.vercel/dist-test/*.log) do not block, and blockerKinds classifies accurately', async () => {
  const { repoDir, bareDir } = await createTempRepoWithRemote('keys-and-caches');
  await fs.writeFile(
    path.join(repoDir, '.gitignore'),
    'node_modules/\n.godot/\n.vercel/\ndist-test/\n*.log\n*.p8\nlocal.sqlite\n'
  );
  await git(repoDir, ['add', '.gitignore']);
  await git(repoDir, ['commit', '-m', 'Update gitignore']);
  await git(repoDir, ['push', 'origin', 'main']);

  // Add safe rebuildable caches + log + .p8 private key
  await fs.mkdir(path.join(repoDir, '.godot'), { recursive: true });
  await fs.writeFile(path.join(repoDir, '.godot', 'cache.bin'), 'cache');
  await fs.mkdir(path.join(repoDir, '.vercel'), { recursive: true });
  await fs.writeFile(path.join(repoDir, '.vercel', 'project.json'), '{}');
  await fs.mkdir(path.join(repoDir, 'dist-test'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'dist-test', 'out.js'), 'compiled');
  await fs.writeFile(path.join(repoDir, 'debug.log'), 'log line');
  await fs.writeFile(path.join(repoDir, 'AuthKey_TEST.p8'), 'PRIVATE_KEY_DATA_XYZ');

  // Check blockerKinds with unaccounted local.sqlite first
  await fs.writeFile(path.join(repoDir, 'local.sqlite'), 'db');
  const blockedPlan = await planShelve(repoDir);
  assert.equal(blockedPlan.canProceed, false);
  assert.ok(blockedPlan.blockerKinds.includes('unaccounted-ignored'));
  await fs.unlink(path.join(repoDir, 'local.sqlite'));

  // Now shelve: .godot, .vercel, dist-test, debug.log should not block, and AuthKey_TEST.p8 should auto-vault
  const shelveRes = await executeShelve(repoDir);
  assert.equal(shelveRes.vaultSummary?.fileCount, 1);
  assert.equal(shelveRes.vaultSummary?.files[0].relPath, 'AuthKey_TEST.p8');

  // Verify AuthKey_TEST.p8 did NOT leak into remote tree
  const treeFiles = await execFileAsync('git', [
    '--git-dir',
    bareDir,
    'ls-tree',
    '-r',
    '--name-only',
    shelveRes.wipSha ?? 'refs/heads/main',
  ]);
  assert.equal(treeFiles.stdout.split('\n').includes('AuthKey_TEST.p8'), false);

  // Wake and verify AuthKey_TEST.p8 restored with 0600 mode
  await executeWake(repoDir);
  assert.equal(await fs.readFile(path.join(repoDir, 'AuthKey_TEST.p8'), 'utf8'), 'PRIVATE_KEY_DATA_XYZ');
  const p8Stat = await fs.stat(path.join(repoDir, 'AuthKey_TEST.p8'));
  assert.equal(p8Stat.mode & 0o777, 0o600);
});

test('12. nested agent worktree (.claude/worktrees/*) discovery, parent size deduplication, and shelve/wake', async () => {
  const agentRoot = path.join(tempRoot, 'agent-wt-root');
  await fs.mkdir(agentRoot, { recursive: true });
  const bareDir = path.join(tempRoot, 'agent-parent.bare.git');
  const parentDir = path.join(agentRoot, 'agent-parent');
  await fs.mkdir(bareDir, { recursive: true });
  await execFileAsync('git', ['init', '--bare', bareDir]);
  await execFileAsync('git', ['clone', bareDir, parentDir]);
  await git(parentDir, ['config', 'user.name', 'Test User']);
  await git(parentDir, ['config', 'user.email', 'test@example.com']);
  await git(parentDir, ['checkout', '-b', 'main']);
  await fs.writeFile(path.join(parentDir, 'main.ts'), 'export const a = 1;\n');
  await git(parentDir, ['add', '.']);
  await git(parentDir, ['commit', '-m', 'init']);
  await git(parentDir, ['push', '-u', 'origin', 'main']);

  // Create nested agent worktree inside .claude/worktrees/agent-feat with a 512 KB file
  const nestedWt = path.join(parentDir, '.claude', 'worktrees', 'agent-feat');
  await fs.mkdir(path.dirname(nestedWt), { recursive: true });
  await git(parentDir, ['worktree', 'add', '-b', 'feat/agent-work', nestedWt]);
  await fs.writeFile(path.join(nestedWt, 'payload.bin'), Buffer.alloc(512 * 1024, 7));

  const scan = await scanProjects({ roots: [agentRoot], includeCloud: false });
  const parentProj = scan.projects.find((p) => p.localPath === parentDir);
  const childProj = scan.projects.find((p) => p.localPath === nestedWt);
  assert.ok(parentProj);
  assert.ok(childProj);
  assert.equal(childProj.name, 'agent-parent/agent-feat');
  assert.equal(childProj.isWorktree, true);
  assert.equal(childProj.isAgentWorktree, true);
  assert.ok(childProj.sizeBytes >= 512 * 1024);
  // Parent size must have child size subtracted (not double-counted)
  assert.ok(parentProj.sizeBytes < childProj.sizeBytes);

  // Shelve & wake nested agent worktree cleanly
  const shelveRes = await executeShelve(nestedWt);
  assert.ok(shelveRes.wipRef?.startsWith('refs/heads/dehydrated/feat-agent-work/'));
  await executeWake(nestedWt);
  const restoredBuf = await fs.readFile(path.join(nestedWt, 'payload.bin'));
  assert.equal(restoredBuf.length, 512 * 1024);
});

test('13. large-file strategies (block, exclude, release planning) work cleanly without leaking >threshold files', async () => {
  const { repoDir, bareDir } = await createTempRepoWithRemote('large-strategy');
  await git(repoDir, ['remote', 'set-url', 'origin', 'https://github.com/mikiagent/example-large.git']);
  await fs.writeFile(path.join(repoDir, 'big-video.mp4'), Buffer.alloc(2 * 1024 * 1024, 3));

  // 1) block strategy blocks
  const blockPlan = await planShelve(repoDir, { maxFileSizeMb: 1, largeFileStrategy: 'block' });
  assert.equal(blockPlan.canProceed, false);
  assert.ok(blockPlan.blockerKinds.includes('oversized'));

  // 2) release strategy plans canProceed: true for GitHub repo
  const releasePlan = await planShelve(repoDir, { maxFileSizeMb: 1, largeFileStrategy: 'release' });
  assert.equal(releasePlan.canProceed, true);
  assert.ok(releasePlan.warnings.some((w) => w.includes('GitHub Release')));

  // 3) exclude strategy succeeds against bareDir and excludes big-video.mp4 from dehydrated tree + records in handoff
  await git(repoDir, ['remote', 'set-url', 'origin', bareDir]);
  const shelveRes = await executeShelve(repoDir, {
    maxFileSizeMb: 1,
    largeFileStrategy: 'exclude',
  });
  assert.deepEqual(shelveRes.excludedLargeFiles, ['big-video.mp4']);

  const treeFiles = await execFileAsync('git', [
    '--git-dir',
    bareDir,
    'ls-tree',
    '-r',
    '--name-only',
    shelveRes.wipSha!,
  ]);
  assert.equal(treeFiles.stdout.split('\n').includes('big-video.mp4'), false);

  const mdRes = await execFileAsync('git', [
    '--git-dir',
    bareDir,
    'show',
    `${shelveRes.wipSha}:REPOSHELF_HANDOFF.md`,
  ]);
  assert.ok(mdRes.stdout.includes('Excluded Large Files'));
  assert.ok(mdRes.stdout.includes('big-video.mp4'));
});

test('14. Rust accelerator active in scanProjects and SSE /api/shelve/batch/start streams live events', async () => {
  assert.equal(isRustAccelerated(), true);

  const sseRoot = path.join(tempRoot, 'sse-root');
  await fs.mkdir(sseRoot, { recursive: true });
  const bareDir = path.join(tempRoot, 'sse-repo.bare.git');
  const repoDir = path.join(sseRoot, 'sse-repo');
  await fs.mkdir(bareDir, { recursive: true });
  await execFileAsync('git', ['init', '--bare', bareDir]);
  await execFileAsync('git', ['clone', bareDir, repoDir]);
  await git(repoDir, ['config', 'user.name', 'Test User']);
  await git(repoDir, ['config', 'user.email', 'test@example.com']);
  await git(repoDir, ['checkout', '-b', 'main']);
  await fs.writeFile(path.join(repoDir, 'file.ts'), 'export const x = 1;\n');
  await git(repoDir, ['add', '.']);
  await git(repoDir, ['commit', '-m', 'init']);
  await git(repoDir, ['push', '-u', 'origin', 'main']);
  await fs.writeFile(path.join(repoDir, 'file.ts'), 'export const x = 2;\n');

  const scan = await scanProjects({ roots: [sseRoot], includeCloud: false });
  assert.equal(scan.acceleratedBy, 'rust');
  assert.equal(scan.totals.activeCount, 1);
  assert.ok(scan.projects.some((p) => p.localPath === repoDir));

  const server = await startUiServer({ port: 0, roots: [sseRoot], includeCloud: false });
  try {
    const startRes = await fetch(`${server.url}/api/shelve/batch/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ scope: 'unstarred', note: 'SSE live test' }),
    });
    assert.equal(startRes.status, 200);
    const { jobId } = (await startRes.json()) as { jobId: string };
    assert.ok(jobId);

    const sseRes = await fetch(`${server.url}/api/jobs/${jobId}/events`);
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    const events = sseText
      .split('\n\n')
      .filter((chunk) => chunk.startsWith('data: '))
      .map((chunk) => JSON.parse(chunk.slice('data: '.length)) as { type: string });

    const types = events.map((e) => e.type);
    assert.ok(types.includes('start'));
    assert.ok(types.includes('item-start'));
    assert.ok(types.includes('step'));
    assert.ok(types.includes('item-done'));
    assert.ok(types.includes('done'));
  } finally {
    await server.close();
  }
});

test('15. executeWake streams monotonic progress percentages and POST /api/wake/start emits SSE progress', async () => {
  const wakeRoot = path.join(tempRoot, 'wake-sse-root');
  await fs.mkdir(wakeRoot, { recursive: true });
  const bareDir = path.join(tempRoot, 'wake-sse-repo.bare.git');
  const repoDir = path.join(wakeRoot, 'wake-sse-repo');
  await fs.mkdir(bareDir, { recursive: true });
  await execFileAsync('git', ['init', '--bare', bareDir]);
  await execFileAsync('git', ['clone', bareDir, repoDir]);
  await git(repoDir, ['config', 'user.name', 'Test User']);
  await git(repoDir, ['config', 'user.email', 'test@example.com']);
  await git(repoDir, ['checkout', '-b', 'main']);
  await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 1;\n');
  await git(repoDir, ['add', '.']);
  await git(repoDir, ['commit', '-m', 'init']);
  await git(repoDir, ['push', '-u', 'origin', 'main']);

  // Dirty edit before shelve
  await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const v = 42;\n');
  await executeShelve(repoDir, { roots: [wakeRoot] });

  const percents: number[] = [];
  const wakeRes = await executeWake(repoDir, {
    roots: [wakeRoot],
    onProgress: (_msg, detail) => {
      if (typeof detail?.percent === 'number') {
        percents.push(detail.percent);
      }
    },
  });
  assert.equal(wakeRes.restoredWip, true);
  assert.ok(percents.length >= 4, `expected >=4 progress events, got ${percents.length}`);
  assert.equal(percents[percents.length - 1], 100);
  for (let i = 1; i < percents.length; i++) {
    assert.ok(percents[i] >= percents[i - 1], `percent regressed: ${percents[i - 1]} -> ${percents[i]}`);
  }
  assert.equal(await fs.readFile(path.join(repoDir, 'app.ts'), 'utf8'), 'export const v = 42;\n');

  // Shelve again and wake via /api/wake/start SSE endpoint
  await executeShelve(repoDir, { roots: [wakeRoot] });
  const server = await startUiServer({ port: 0, roots: [wakeRoot], includeCloud: false });
  try {
    const startRes = await fetch(`${server.url}/api/wake/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ target: repoDir }),
    });
    assert.equal(startRes.status, 200);
    const { jobId } = (await startRes.json()) as { jobId: string };
    assert.ok(jobId);

    const sseRes = await fetch(`${server.url}/api/jobs/${jobId}/events`);
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    const events = sseText
      .split('\n\n')
      .filter((chunk) => chunk.startsWith('data: '))
      .map((chunk) => JSON.parse(chunk.slice('data: '.length)) as { type: string; percent?: number });

    const types = events.map((e) => e.type);
    assert.ok(types.includes('start'));
    assert.ok(types.includes('step'));
    assert.ok(types.includes('item-done'));
    assert.ok(types.includes('done'));
    assert.ok(events.some((e) => e.type === 'step' && typeof e.percent === 'number'));
    assert.equal(await fs.readFile(path.join(repoDir, 'app.ts'), 'utf8'), 'export const v = 42;\n');
  } finally {
    await server.close();
  }
});

test('16. keep-local secret strategy keeps .env, nested .env.local, and .p8 (0600) in stub folder and restores on wake', async () => {
  const { repoDir, bareDir } = await createTempRepoWithRemote('keep-local-secrets');
  await fs.mkdir(path.join(repoDir, 'apps', 'api'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'apps', 'api', 'server.ts'), 'export const port = 3000;\n');
  await fs.writeFile(
    path.join(repoDir, '.gitignore'),
    'node_modules/\n.env\n**/.env.local\n*.p8\n'
  );
  await git(repoDir, ['add', '.gitignore', 'apps/api/server.ts']);
  await git(repoDir, ['commit', '-m', 'Add gitignore for secrets']);
  await git(repoDir, ['push', 'origin', 'main']);

  // Add secrets (root .env, nested apps/api/.env.local, and 0600 .p8) + node_modules + dirty WIP
  await fs.writeFile(path.join(repoDir, '.env'), 'ROOT_SECRET=keep_me_local\n');
  await fs.mkdir(path.join(repoDir, 'apps', 'api'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'apps', 'api', '.env.local'), 'API_KEY=nested_secret\n');
  const p8Path = path.join(repoDir, 'AuthKey.p8');
  await fs.writeFile(p8Path, 'PRIVATE_P8_KEY', { mode: 0o600 });
  await fs.chmod(p8Path, 0o600);
  await fs.mkdir(path.join(repoDir, 'node_modules', 'dep'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'node_modules', 'dep', 'index.js'), 'bloat');
  await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const keepLocal = true;\n');

  const shelveRes = await executeShelve(repoDir, { secretStrategy: 'keep-local' });
  assert.equal(shelveRes.executed, true);
  assert.equal(shelveRes.vaultSummary, null);
  assert.ok(shelveRes.keptLocalSecrets && shelveRes.keptLocalSecrets.length === 3);

  // Stub folder still qualifies as stub, source/node_modules are gone, and secrets remain untouched in-place
  assert.equal(await isStubDirectory(repoDir), true);
  await assert.rejects(() => fs.stat(path.join(repoDir, 'index.ts')));
  await assert.rejects(() => fs.stat(path.join(repoDir, 'node_modules')));
  assert.equal(await fs.readFile(path.join(repoDir, '.env'), 'utf8'), 'ROOT_SECRET=keep_me_local\n');
  assert.equal(
    await fs.readFile(path.join(repoDir, 'apps', 'api', '.env.local'), 'utf8'),
    'API_KEY=nested_secret\n'
  );
  const p8Stat = await fs.stat(p8Path);
  assert.equal(p8Stat.mode & 0o777, 0o600);

  // scanProjects recognizes folder as shelved
  const scan = await scanProjects({ roots: [path.dirname(repoDir)], includeCloud: false });
  const proj = scan.projects.find((p) => p.name === 'keep-local-secrets');
  assert.equal(proj?.state, 'shelved');

  // Remote dehydrated branch MUST NOT contain any of the secrets
  const treeList = await git(bareDir, ['ls-tree', '-r', '--name-only', shelveRes.wipRef!]);
  const files = treeList.split('\n');
  assert.equal(files.includes('.env'), false);
  assert.equal(files.includes('apps/api/.env.local'), false);
  assert.equal(files.includes('AuthKey.p8'), false);

  // Wake restores source + WIP AND keeps local secrets intact with 0600 mode
  const wakeRes = await executeWake(repoDir);
  assert.equal(wakeRes.restoredWip, true);
  assert.ok(wakeRes.restoredLocalSecrets && wakeRes.restoredLocalSecrets.length === 3);
  assert.equal(await fs.readFile(path.join(repoDir, 'index.ts'), 'utf8'), 'export const keepLocal = true;\n');
  assert.equal(await fs.readFile(path.join(repoDir, '.env'), 'utf8'), 'ROOT_SECRET=keep_me_local\n');
  assert.equal(
    await fs.readFile(path.join(repoDir, 'apps', 'api', '.env.local'), 'utf8'),
    'API_KEY=nested_secret\n'
  );
  const wokeP8Stat = await fs.stat(p8Path);
  assert.equal(wokeP8Stat.mode & 0o777, 0o600);
});

test('17. symlink escape, intermediate symlink, protected secret/.git paths, and TOCTOU tracked-file guards refuse deletion', async () => {
  const { repoDir } = await createTempRepoWithRemote('safety-guards');
  const outsideDir = path.join(tempRoot, 'outside-precious-dir');
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.writeFile(path.join(outsideDir, 'precious.txt'), 'NEVER_DELETE_ME');

  // 17a. Direct symlink node_modules -> outsideDir must be refused
  const symlinkNm = path.join(repoDir, 'node_modules');
  await fs.symlink(outsideDir, symlinkNm);
  await assert.rejects(
    () => assertSafeArtifactTarget(repoDir, symlinkNm, 'node_modules', true),
    /Symlink escape guard/
  );
  // Also verify scan/dehydrate skips symlinked node_modules cleanly
  const dehydrateRes = await executeDehydrate(repoDir);
  assert.equal(dehydrateRes.removedArtifacts.length, 0);
  assert.equal(await fs.readFile(path.join(outsideDir, 'precious.txt'), 'utf8'), 'NEVER_DELETE_ME');
  await fs.unlink(symlinkNm);

  // 17b. Intermediate symlink parent (apps -> outsideParent where outsideParent/node_modules exists)
  const outsideParent = path.join(tempRoot, 'outside-parent');
  await fs.mkdir(path.join(outsideParent, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(outsideParent, 'node_modules', 'keep.js'), 'outside');
  await fs.symlink(outsideParent, path.join(repoDir, 'apps'));
  await assert.rejects(
    () =>
      assertSafeArtifactTarget(
        repoDir,
        path.join(repoDir, 'apps', 'node_modules'),
        'apps/node_modules',
        true
      ),
    /Symlink escape guard/
  );
  assert.equal(
    await fs.readFile(path.join(outsideParent, 'node_modules', 'keep.js'), 'utf8'),
    'outside'
  );
  await fs.unlink(path.join(repoDir, 'apps'));

  // 17c. Protected paths (.git, .env, .env.local, .p8, .pem, traversal) unconditionally refused
  for (const forbidden of ['.git', '.env', '.env.local', 'AuthKey.p8', 'server.pem', '../outside-precious-dir']) {
    await assert.rejects(
      () => assertSafeArtifactTarget(repoDir, path.join(repoDir, forbidden), forbidden, true),
      /protected path/i
    );
  }

  // 17d. TOCTOU git-tracked file race: untracked .turbo becomes tracked before guard runs
  const turboDir = path.join(repoDir, '.turbo');
  await fs.mkdir(turboDir, { recursive: true });
  await fs.writeFile(path.join(turboDir, 'tracked.json'), '{"tracked":true}');
  await git(repoDir, ['add', '-f', '.turbo/tracked.json']);
  await assert.rejects(
    () => assertSafeArtifactTarget(repoDir, turboDir, '.turbo', true),
    /Git-tracked file guard/
  );
  assert.equal(
    await fs.readFile(path.join(turboDir, 'tracked.json'), 'utf8'),
    '{"tracked":true}'
  );
});

test('18. confirmed-plan enforces SHA-256 hash match, 15-minute TTL, single-use consumption, and UI /api/dehydrate/plan flow', async () => {
  const { repoDir } = await createTempRepoWithRemote('confirmed-plan');
  const cacheDir = path.join(repoDir, '.next');
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(path.join(cacheDir, 'bundle.js'), 'a'.repeat(4096));

  // Create persisted plan
  const baseNow = Date.now();
  const plan = await planDehydrate(repoDir, {
    deletionMode: 'trash',
    persistPlan: true,
    nowMs: baseNow,
  });
  assert.ok(plan.planId.startsWith('plan_'));
  assert.equal(plan.planHash.length, 64);
  assert.equal(plan.itemCount, 1);
  assert.equal(plan.highestDanger, 'Safe');
  assert.equal(plan.ttlMs, 15 * 60 * 1000);

  // 18a. Expired plan (> 15 minutes later) must be rejected and deleted
  await assert.rejects(
    () =>
      executeDehydrate(repoDir, {
        confirmPlanId: plan.planId,
        nowMs: baseNow + 16 * 60 * 1000,
      }),
    /expired/i
  );
  assert.ok(await fs.stat(cacheDir));

  // 18b. Mutating artifacts after planning triggers hash mismatch refusal
  const plan2 = await planDehydrate(repoDir, {
    deletionMode: 'trash',
    persistPlan: true,
    nowMs: baseNow,
  });
  await fs.mkdir(path.join(repoDir, '.turbo'), { recursive: true });
  await fs.writeFile(path.join(repoDir, '.turbo', 'extra.bin'), 'z'.repeat(8192));
  await assert.rejects(
    () =>
      executeDehydrate(repoDir, {
        confirmPlanId: plan2.planId,
        nowMs: baseNow + 1000,
      }),
    /hash mismatch|not found/i
  );
  // Note: because plan2 selected ['.next'], mutate '.next' size directly to test hash drift on selected item
  await fs.writeFile(path.join(cacheDir, 'extra-chunk.js'), 'b'.repeat(65536));
  await assert.rejects(
    () =>
      executeDehydrate(repoDir, {
        confirmPlanId: plan2.planId,
        nowMs: baseNow + 1000,
      }),
    /hash mismatch/i
  );
  assert.ok(await fs.stat(cacheDir));

  // 18c. HTTP UI /api/dehydrate/plan -> /api/dehydrate with planId succeeds once, then replay fails
  const server = await startUiServer({ port: 0, roots: [tempRoot], includeCloud: false });
  try {
    const planRes = await fetch(`${server.url}/api/dehydrate/plan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ target: repoDir, respectRecentDays: 0, deletionMode: 'trash' }),
    });
    assert.equal(planRes.status, 200);
    const httpPlan = (await planRes.json()) as {
      planId: string;
      planHash: string;
      itemCount: number;
      deletionMode: string;
    };
    assert.equal(httpPlan.deletionMode, 'trash');
    assert.equal(httpPlan.itemCount, 2);

    const execRes = await fetch(`${server.url}/api/dehydrate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ target: repoDir, planId: httpPlan.planId }),
    });
    assert.equal(execRes.status, 200);
    const execJson = (await execRes.json()) as {
      deletionMode: string;
      trashedEntries?: Array<{ relPath: string; trashPath: string }>;
    };
    assert.equal(execJson.deletionMode, 'trash');
    assert.equal(execJson.trashedEntries?.length, 2);

    // Replay of consumed planId must fail
    const replayRes = await fetch(`${server.url}/api/dehydrate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reposhelf-Token': server.sessionToken,
      },
      body: JSON.stringify({ target: repoDir, planId: httpPlan.planId }),
    });
    assert.equal(replayRes.status, 500);
  } finally {
    await server.close();
  }
});

test('19. held-back recent-cache protection excludes <7d active caches from bulk dehydrate totals unless explicitly chosen', async () => {
  const recentRoot = path.join(tempRoot, 'recent-holdback-root');
  await fs.mkdir(recentRoot, { recursive: true });
  const repoDir = path.join(recentRoot, 'active-cache-repo');
  await fs.mkdir(repoDir, { recursive: true });
  await execFileAsync('git', ['init', '-b', 'main', repoDir]);
  await git(repoDir, ['config', 'user.name', 'Test User']);
  await git(repoDir, ['config', 'user.email', 'test@example.com']);
  await fs.writeFile(path.join(repoDir, '.gitignore'), 'node_modules/\n.next/\n');
  await fs.writeFile(path.join(repoDir, 'app.ts'), 'export const ok = true;\n');
  await git(repoDir, ['add', '.']);
  await git(repoDir, ['commit', '-m', 'init']);

  // Stale cache (14 days old)
  const staleDir = path.join(repoDir, 'node_modules', 'old-pkg');
  await fs.mkdir(staleDir, { recursive: true });
  const staleFile = path.join(staleDir, 'index.js');
  await fs.writeFile(staleFile, 'x'.repeat(16384));
  const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  await fs.utimes(staleFile, fourteenDaysAgo, fourteenDaysAgo);
  await fs.utimes(staleDir, fourteenDaysAgo, fourteenDaysAgo);
  await fs.utimes(path.join(repoDir, 'node_modules'), fourteenDaysAgo, fourteenDaysAgo);

  // Fresh cache (modified right now)
  const freshDir = path.join(repoDir, '.next');
  await fs.mkdir(freshDir, { recursive: true });
  await fs.writeFile(path.join(freshDir, 'build.js'), 'y'.repeat(16384));

  // Scan with 7-day safety window
  const scan = await scanProjects({
    roots: [recentRoot],
    includeCloud: false,
    respectRecentDays: 7,
  });
  const proj = scan.projects.find((p) => p.localPath === repoDir);
  assert.ok(proj);
  const nmArt = proj.artifacts?.find((a) => a.relPath === 'node_modules');
  const nextArt = proj.artifacts?.find((a) => a.relPath === '.next');
  assert.ok(nmArt);
  assert.ok(nextArt);
  assert.equal(nmArt.heldBack, false);
  assert.equal(nextArt.heldBack, true);
  assert.ok(nextArt.heldBackReason?.includes('7d'));
  assert.equal(proj.heldBackCount, 1);
  assert.equal(proj.reclaimableBytes, nmArt.sizeBytes);
  assert.equal(proj.heldBackBytes, nextArt.sizeBytes);

  // Bulk dehydrate removes ONLY stale node_modules and keeps fresh .next intact
  const bulkRes = await executeDehydrateAll({
    roots: [recentRoot],
    respectRecentDays: 7,
    deletionMode: 'trash',
  });
  assert.equal(bulkRes.count, 1);
  assert.equal(bulkRes.heldBackCount, 1);
  await assert.rejects(() => fs.stat(path.join(repoDir, 'node_modules')));
  assert.equal(await fs.readFile(path.join(freshDir, 'build.js'), 'utf8'), 'y'.repeat(16384));

  // Explicit opt-in includes the held-back .next cache
  const explicitRes = await executeDehydrate(repoDir, {
    respectRecentDays: 7,
    includeHeldBack: true,
    deletionMode: 'trash',
  });
  assert.equal(explicitRes.removedArtifacts.length, 1);
  assert.equal(explicitRes.removedArtifacts[0].relPath, '.next');
  await assert.rejects(() => fs.stat(freshDir));
});

test('20. trash-first dehydration moves artifacts to isolated XDG Trash with .trashinfo metadata while --permanent skips Trash', async () => {
  const { repoDir } = await createTempRepoWithRemote('trash-vs-perm');
  const nmFile = path.join(repoDir, 'node_modules', 'demo', 'payload.txt');
  await fs.mkdir(path.dirname(nmFile), { recursive: true });
  await fs.writeFile(nmFile, 'RECOVERABLE_FROM_TRASH_123');

  const turboFile = path.join(repoDir, '.turbo', 'cache.txt');
  await fs.mkdir(path.dirname(turboFile), { recursive: true });
  await fs.writeFile(turboFile, 'PERMANENT_DELETE_456');

  // 20a. Default Trash-first dehydration of node_modules only
  const trashRes = await executeDehydrate(repoDir, {
    selectedRelPaths: ['node_modules'],
    deletionMode: 'trash',
  });
  assert.equal(trashRes.deletionMode, 'trash');
  assert.equal(trashRes.trashedEntries?.length, 1);
  const rec = trashRes.trashedEntries![0];
  assert.equal(rec.relPath, 'node_modules');
  assert.ok(rec.trashPath.startsWith(trashDir));
  assert.equal(
    await fs.readFile(path.join(rec.trashPath, 'demo', 'payload.txt'), 'utf8'),
    'RECOVERABLE_FROM_TRASH_123'
  );
  assert.ok(rec.infoPath);
  const infoText = await fs.readFile(rec.infoPath!, 'utf8');
  assert.ok(infoText.includes('[Trash Info]'));
  assert.ok(infoText.includes('Path='));
  assert.ok(infoText.includes('DeletionDate='));

  // 20b. Permanent opt-in removes .turbo without adding to Trash
  const trashFilesBefore = (await fs.readdir(path.join(trashDir, 'files'))).length;
  const permRes = await executeDehydrate(repoDir, {
    selectedRelPaths: ['.turbo'],
    permanent: true,
  });
  assert.equal(permRes.deletionMode, 'permanent');
  assert.equal(permRes.trashedEntries, undefined);
  await assert.rejects(() => fs.stat(path.join(repoDir, '.turbo')));
  const trashFilesAfter = (await fs.readdir(path.join(trashDir, 'files'))).length;
  assert.equal(trashFilesAfter, trashFilesBefore);
});

test('21. expanded artifact catalog metadata, vendor/bundle & .terraform risk diagnostics, and trust docs checks', async () => {
  const requiredPatterns = [
    'node_modules',
    '.pnpm-store',
    '.bun',
    '.next',
    '.nuxt',
    '.svelte-kit',
    '.turbo',
    '.parcel-cache',
    'dist',
    'build',
    'target',
    '.venv',
    'venv',
    '__pycache__',
    '.pytest_cache',
    '.mypy_cache',
    '.ruff_cache',
    '.gradle',
    'Pods',
    'DerivedData',
    '.dart_tool',
    'zig-cache',
    'vendor/bundle',
    '.terraform',
    '.cache',
  ];

  const validDangers = new Set(['Safe', 'Low', 'Medium', 'High']);
  for (const pat of requiredPatterns) {
    const rule = lookupArtifactRule(pat);
    assert.ok(rule, `Missing catalog rule for ${pat}`);
    assert.ok(rule.id.length > 0);
    assert.ok(rule.label.length > 0);
    assert.ok(validDangers.has(rule.danger), `Invalid danger tier for ${pat}: ${rule.danger}`);
    assert.ok(rule.whatItIs.length > 10);
    assert.ok(rule.whatHappensOnDelete.length > 10);
    assert.ok(rule.rebuildCommand.length > 3);
    assert.equal(/[\u2014\u2013]/.test(rule.whatItIs + rule.whatHappensOnDelete + rule.rebuildCommand), false);
  }
  assert.equal(lookupArtifactRule('.terraform')?.danger, 'High');
  assert.equal(lookupArtifactRule('apps/web/vendor/bundle')?.id, 'ruby_vendor_bundle');
  assert.ok(ARTIFACT_CATALOG.length >= 35);

  // Detect new Fresher-coverage directories in a real git repo and verify plan metadata
  const { repoDir } = await createTempRepoWithRemote('expanded-catalog-repo');
  await fs.writeFile(
    path.join(repoDir, '.gitignore'),
    '.pnpm-store/\n.bun/\n.svelte-kit/\n.dart_tool/\nzig-cache/\nvendor/bundle/\n.terraform/\n.cache/\n'
  );
  await git(repoDir, ['add', '.gitignore']);
  await git(repoDir, ['commit', '-m', 'ignore expanded caches']);

  for (const rel of [
    '.pnpm-store',
    '.bun',
    '.svelte-kit',
    '.dart_tool',
    'zig-cache',
    'vendor/bundle',
    '.terraform',
    '.cache',
  ]) {
    await fs.mkdir(path.join(repoDir, rel), { recursive: true });
    await fs.writeFile(path.join(repoDir, rel, 'sample.bin'), 'z'.repeat(2048));
  }

  const plan = await planDehydrate(repoDir);
  const foundRels = new Set(plan.artifacts.map((a) => a.relPath));
  for (const rel of [
    '.pnpm-store',
    '.bun',
    '.svelte-kit',
    '.dart_tool',
    'zig-cache',
    'vendor/bundle',
    '.terraform',
    '.cache',
  ]) {
    assert.ok(foundRels.has(rel), `Expected ${rel} in plan.artifacts`);
  }
  assert.equal(plan.highestDanger, 'High');
  const tfArt = plan.artifacts.find((a) => a.relPath === '.terraform');
  assert.equal(tfArt?.danger, 'High');
  assert.equal(tfArt?.rebuildCommand, 'terraform init');

  // Verify README.md and docs/RESTRICTIONS.md exist, cover catalog rules, and contain zero em/en dashes
  const repoRoot = path.resolve(process.cwd());
  const readme = await fs.readFile(path.join(repoRoot, 'README.md'), 'utf8');
  const restrictions = await fs.readFile(path.join(repoRoot, 'docs', 'RESTRICTIONS.md'), 'utf8');
  assert.equal(/[\u2014\u2013]/.test(readme), false, 'README.md must not contain em/en dashes');
  assert.equal(/[\u2014\u2013]/.test(restrictions), false, 'docs/RESTRICTIONS.md must not contain em/en dashes');
  for (const pat of requiredPatterns) {
    assert.ok(readme.includes(`\`${pat}\``), `README.md risk table missing pattern ${pat}`);
  }
});
