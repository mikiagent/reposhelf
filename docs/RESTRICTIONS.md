# RepoShelf Safety Restrictions & Invariants

RepoShelf is built to reclaim gigabytes of developer disk space without risking source code, Git history, or credentials. Every restriction below is enforced in code and verified by automated tests on every build.

## 1. Zero Secret Upload

- **Invariant:** Local secret and key files (`.env`, `.env.*`, `.dev.vars`, `.npmrc`, `.pypirc`, `*.p8`, `*.pem`, `*.key`, `*.p12`, `*.jks`, `*.keystore`, `credentials.json`, `service-account*.json`) are **never uploaded to GitHub**, not even in encrypted form, and their values are **never written into `REPOSHELF_HANDOFF.md` or `.reposhelf/handoff.json`**.
- **Enforcement:**
  - `src/artifacts.ts` (`isVaultCandidatePath`, `classifyIgnoredFiles`, `findUntrackedVaultCandidates`) detects both ignored and untracked secret files before staging.
  - `src/git.ts` (`createAndPushWipSnapshot`) excludes all secret paths from temporary index snapshots.
  - `src/engine.ts` (`executeShelve`) either keeps secrets untouched inside the local stub folder (`keep-local`, default in Web UI and Orca plugin) or encrypts them locally with AES-256-GCM using macOS Keychain or a `0600` local master key (`vault`), verified by SHA-256 round-trip before removal.
  - `src/safety.ts` (`isProtectedRelPath`, `assertSafeArtifactTarget`) unconditionally refuses to delete any secret path during dehydration.
- **Automated Tests:**
  - `test/reposhelf.test.ts`: Test 2 (encrypted vault round-trip hides plaintext and restores exact `0600` mode), Test 3 (lossless shelve + wake restores `.env`), Test 7 (untracked `.env` never leaks into remote `dehydrated/` tree), Test 9 (handoff docs omit secret values), Test 11 (`.p8` auto-vault with `0600`, absent from remote tree), Test 16 (`keep-local` keeps `.env`, nested `.env.local`, and `.p8` in place with `0600`), Test 17 (artifact guard refuses `.env` / `.p8` / `.pem` / `.git`).

## 2. Read-Only Native Rust Scanner

- **Invariant:** The native accelerator (`native/reposhelf-fast/src/main.rs`) is strictly read-only. It inspects directory trees, file sizes, git worktree pointers, and modification timestamps, and outputs JSON over stdout. It contains **zero** filesystem write, rename, chmod, or delete calls.
- **Enforcement:**
  - All mutations (Trash moves, permanent deletions, git snapshots, vault writes) live exclusively in audited TypeScript modules (`src/safety.ts`, `src/engine.ts`, `src/vault.ts`).
  - The Rust scanner explicitly skips symbolic links (`meta.file_type().is_symlink()`) during workspace discovery and repo walks.
- **Automated Tests:**
  - `native/reposhelf-fast/src/main.rs`: `tests::scanner_source_has_zero_write_or_delete_syscalls` statically verifies the entire non-test Rust source contains zero write/delete filesystem calls (`remove_file`, `remove_dir`, `remove_dir_all`, `fs::write`, `File::create`, `create_dir`, `fs::rename`, `OpenOptions`, `set_permissions`).
  - `native/reposhelf-fast/src/main.rs`: `tests::detects_expanded_artifacts_including_vendor_bundle_and_skips_symlinks` verifies symlinked cache directories are never followed or reported.

## 3. Symlink & TOCTOU Canonical Path Guards

- **Invariant:** Right before moving or deleting any build-bloat directory, RepoShelf validates that the target and every intermediate path component resolve strictly inside the canonical repository root, contain zero symbolic links, are not protected paths (`.git`, `.env*`, `*.p8`, `*.pem`, `*.key`), belong to `ARTIFACT_CATALOG`, and contain zero git-tracked files.
- **Enforcement:**
  - `src/safety.ts` (`assertSafeArtifactTarget`):
    1. Rejects empty, absolute, traversal (`..`), null-byte, protected, and non-catalog paths.
    2. Resolves `canonicalRepoRoot = await fs.realpath(repoRoot)`.
    3. Walks every path component from `canonicalRepoRoot` down to the target with `fs.lstat()` and aborts if any component is a symbolic link.
    4. Confirms `canonicalTarget = await fs.realpath(target)` starts strictly with `canonicalRepoRoot + path.sep` and is a real directory.
    5. Re-runs `git ls-files -- <relPath>` right before deletion (defeating time-of-check/time-of-use races) and fails closed if Git reports any tracked file or cannot verify.
- **Automated Tests:**
  - `test/reposhelf.test.ts`: Test 1 (preserves tracked `dist/keep.txt`), Test 6 (preserves `dist` in non-Git folders), Test 17 (refuses symlink escape outside repo root, intermediate symlink parent, `.git`, `.env`, `AuthKey.p8`, `server.pem`, and newly git-tracked artifact files).

## 4. Confirmed-Plan Execution (SHA-256 Plan Hash & 15-Minute TTL)

- **Invariant:** Agents, scripts, and UI flows can generate an immutable dehydrate plan (`--plan` or `POST /api/dehydrate/plan`) containing a unique `planId`, canonical SHA-256 `planHash`, `itemCount`, `reclaimBytes`, `highestDanger` tier, and 15-minute `expiresAt` TTL. Executing with `--confirm-plan <id>` refuses execution if the plan is unknown, already consumed, expired, targets a different repo, or if workspace artifacts changed after planning.
- **Enforcement:**
  - `src/safety.ts` (`computeDehydratePlanHash`, `saveDehydratePlan`, `loadDehydratePlan`, `validateConfirmedPlan`, `deleteDehydratePlan`).
  - `src/engine.ts` (`planDehydrate`, `executeDehydrate`) recomputes the live plan hash before touching disk and deletes the plan file immediately after single-use execution.
  - Plans are stored in `<REPOSHELF_HOME>/plans/<planId>.json` with `0600` permissions.
- **Automated Tests:**
  - `test/reposhelf.test.ts`: Test 18 (valid confirmed plan succeeds and consumes plan ID, replay fails, modified artifact triggers hash mismatch refusal, expired TTL plan is rejected and deleted).

## 5. Trash-First Reversible Dehydration

- **Invariant:** Dehydration defaults to moving verified build caches to the OS Trash (`--trash`, default in CLI, Web UI, and Orca plugin) rather than unlinking them permanently. Permanent deletion (`--permanent`) is an explicit opt-in for headless CI or maximum speed.
- **Enforcement:**
  - `src/safety.ts` (`moveToTrash`, `resolveOsTrashLocation`):
    - macOS: moves atomically into `~/.Trash` with collision-free naming.
    - Linux: moves into FreeDesktop XDG Trash (`${XDG_DATA_HOME:-~/.local/share}/Trash/files`) with matching `.trashinfo` recovery metadata (`Path` and `DeletionDate`).
    - Cross-device (`EXDEV`) moves use copy with verbatim symlinks, verify the destination exists, and only then remove the source.
    - Supports `REPOSHELF_TRASH_DIR` so automated tests stay 100% isolated from the host OS Trash.
- **Automated Tests:**
  - `test/reposhelf.test.ts`: Test 20 (Trash-first dehydration moves `node_modules` into isolated XDG Trash with valid `.trashinfo` metadata and exact file contents intact; `--permanent` removes without writing to Trash).

## 6. Recent-Activity Holdback Window

- **Invariant:** When active safety mode is enabled (`--respect-recent`, bulk `dehydrate --all`, Web UI dashboard, and Orca plugin), build caches modified within the recent window (default 7 days) are marked `heldBack: true` with a plain-English reason and excluded from reclaimable totals and bulk dehydration unless explicitly opted in (`--include-recent` or UI checkbox).
- **Enforcement:**
  - `src/artifacts.ts` (`getLatestMtimeMs`, `buildArtifactEntry`, `DEFAULT_RECENT_HOLD_DAYS = 7`).
  - `src/engine.ts` (`scanProjects`, `planDehydrate`, `executeDehydrate`, `executeDehydrateAll`).
- **Automated Tests:**
  - `test/reposhelf.test.ts`: Test 19 (stale 14-day cache is dehydrated while fresh cache is held back and excluded from bulk reclaimable totals until explicitly included).

## 7. Non-Destructive `GIT_INDEX_FILE` Snapshots, Remote SHA Verification & Atomic Wake

- **Invariant:** Shelving never mutates your working `.git/index`, never pushes dirty state directly onto `main`/`dev`, always verifies the pushed commit SHA via `git ls-remote` before freeing local files, blocks unaccounted ignored files and oversized (>95 MB) files unless explicitly handled, and wakes projects into a sibling staging folder before atomic swap.
- **Enforcement:**
  - `src/git.ts` (`createAndPushWipSnapshot`, `verifyRemoteRefSha`, `restoreWipSnapshot`).
  - `src/engine.ts` (`planShelve`, `executeShelve`, `executeWake`).
- **Automated Tests:**
  - `test/reposhelf.test.ts`: Tests 3, 4, 7, 9, 10, 12, 13, 15, and 16.
