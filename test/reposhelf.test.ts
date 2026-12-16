import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { executeDehydrate, executeShelve, executeWake, scanProjects } from '../src/engine.js';
import { execFileAsync } from '../src/exec.js';
import { startUiServer } from '../src/ui/server.js';
import { inspectVault, packAndVerifyVault, restoreVault } from '../src/vault.js';

let tempRoot = '';
let reposhelfHome = '';
const origHomeEnv = process.env.REPOSHELF_HOME;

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
  process.env.REPOSHELF_HOME = reposhelfHome;
});

after(async () => {
  if (origHomeEnv === undefined) {
    delete process.env.REPOSHELF_HOME;
  } else {
    process.env.REPOSHELF_HOME = origHomeEnv;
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
