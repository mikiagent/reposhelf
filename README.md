# RepoShelf

**iCloud Smart Sync for GitHub repositories** — dehydrate build bloat, shelve messy work-in-progress + `.env` secrets to GitHub, and wake any project back on demand.

When your Mac SSD fills up with dozens of coding projects, standard cloud drives corrupt `.git` internals and `node_modules`, while raw `git` forces you to manually commit, push, delete, and re-clone. **RepoShelf** bridges that gap with zero runtime dependencies.

## The Three-State Model

Every project in your workspace lives in one of three states (plus `cloud` for uncloned GitHub repos):

1. **Active** — Full working copy on disk, dependencies installed, ready to run.
2. **Dehydrated** — Source code stays local and searchable, while verified rebuildable bloat (`node_modules`, `.venv`, `target/`, `.next/`, `build/`, `dist/`, etc.) is stripped. Often frees 80–95% of disk space without touching GitHub.
3. **Shelved** — Everything is safely pushed to GitHub (including dirty/untracked WIP via a non-destructive snapshot ref) and `.env` / `.p8` local secrets stay 100% local on this Mac (either kept untouched in the stub folder via `keep-local`, or encrypted in `~/.reposhelf/vault` via macOS Keychain). The local folder is replaced with a lightweight `.reposhelf.json` stub (or removed with `--no-stub`) and can be woken up anytime.

### Dehydrate vs. Shelve vs. Wake

| Action | What it deletes locally | Touches GitHub? | Keeps source code & `.git`? | `.env` / `.p8` secrets | How to undo |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Dehydrate** | Gitignored rebuildable caches only (`node_modules`, `target`, `.next`, `Pods`, `.venv`) | **No** | **Yes** | Untouched in place | Run `npm install` / `cargo build` |
| **Shelve** | Source code, `.git`, and build artifacts (leaves `.reposhelf.json` stub) | **Yes** (pushes code + WIP + `REPOSHELF_HANDOFF.md` to private `dehydrated/...` branch & verifies SHA) | **No** (stored on GitHub) | **Stays local on this Mac** (`keep-local` in stub folder by default in UI/Orca, or local AES-256-GCM vault) — **never uploaded** | Click **Wake** / run `reposhelf wake` |
| **Wake** | Replaces stub folder with full restored repo | **Yes** (partial clone + replays WIP + cleans temp ref) | Restores full repo | Kept/restored in place with original `0600` permissions | — |

## Safety Guarantees

RepoShelf is designed around strict data-loss prevention:

- **Never touches your `.git/index`** when snapshotting uncommitted work (uses a temporary `GIT_INDEX_FILE`).
- **Keeps `main` and `dev` clean** — dirty repos and linked Git worktrees are pushed to `refs/heads/dehydrated/<branch>/<dir>-<ts>` by default (pass `--push-branch` to push clean commits directly).
- **Never leaks `.env` / `.p8` secrets** — secrets are **NEVER uploaded to GitHub** (always excluded from `dehydrated/` snapshots). In `keep-local` mode (default in Web UI & Orca plugin, `--keep-secrets` on CLI), keys stay untouched right inside the stub folder; in `vault` mode (`--vault-secrets`), they are encrypted locally into `~/.reposhelf/vault/` with a macOS Keychain key.
- **Linked Git worktree support** — detects `.git` file worktrees, gives each worktree its own registry & vault key, and prunes worktree metadata on the main repo when shelved.
- **AI-agent handoff docs (`REPOSHELF_HANDOFF.md` + `.reposhelf/handoff.json`)** — every `dehydrated/` snapshot commit automatically includes a structured handoff README and JSON manifest describing what was in progress, recent commits, changed/untracked files, vaulted secret filenames (never values), and exact git/install commands to resume—plus an optional `--note "..."` from the CLI or Web UI. Automatically stripped on `reposhelf wake`.
- **Large-file spillover (`--spillover-releases` / `--exclude-large`)** — files over 95 MB can be automatically uploaded to a `reposhelf-assets` GitHub Release (up to 2 GB/file, verified by SHA-256) and re-downloaded on `wake`, or excluded cleanly.
- **Private repos by default** — local-only repos without a remote are automatically created as **private** GitHub repos when shelving (pass `--no-create-repo` to opt out).
- **Machine-wide discovery** — automatically scans `~/Documents`, `~/dev`, `~/Code`, `~/Projects`, `~/Desktop`, and `~` (including nested agent worktrees under `.claude/worktrees/*`, `.ideafactory/worktrees/*`, and `.worktrees/*`) when no `--root` is configured.
- **Verifies remote SHA via `git ls-remote`** before deleting any local files.
- **Refuses to shelve** if non-ignored files exceed GitHub's file size limit (default 95 MB) or if unaccounted ignored files (e.g. local `.sqlite` databases, `.glb` assets) are present (unless `--force` is explicitly passed).
- **Encrypted local vault** — `.env*`, `.dev.vars`, `.npmrc`, etc. are compressed, encrypted with AES-256-GCM (master key stored in macOS Keychain or `0600` key file), and verified by SHA-256 round-trip before local deletion.
- **Never deletes tracked directories** during `dehydrate` — checks `git ls-files` on every candidate artifact folder.
- **Atomic `wake`** — clones into a sibling staging directory first, restores WIP + `.env`, and only replaces the stub once everything succeeds.
- **Auto-clean temporary WIP refs** — once `wake` verifies the restored working tree, it automatically deletes the temporary `refs/heads/reposhelf/wip/...` branch on GitHub (pass `--keep-wip` to retain it).
- **Non-Git folder support** — scans non-Git project folders too, safely dehydrates unambiguous dependency caches (`node_modules`, `.venv`, `target/` next to `Cargo.toml`), and can initialize Git + push to a new private GitHub repo with `shelve --create-repo`.

## Quick Start

```bash
git clone https://github.com/mikiagent/reposhelf.git
cd reposhelf
npm install
npm run build
npm link   # optional: installs `reposhelf` globally
```

Initialize your workspace directory and inspect disk usage:

```bash
reposhelf init ~/Documents/code
reposhelf status
```

Launch the local web dashboard:

```bash
reposhelf ui
```

## CLI Reference

| Command | Description |
| :--- | :--- |
| `reposhelf init [dir]` | Add a workspace root directory to `~/.reposhelf/config.json` |
| `reposhelf status` (`ls`) | List active, dehydrated, shelved, and GitHub cloud projects with disk & bloat sizes |
| `reposhelf dehydrate <target\|--all>` | Strip rebuildable build/dependency folders (supports `--dry-run`) |
| `reposhelf shelve <target>` | Snapshot WIP + `.env` vault, verify remote SHA, and free disk space |
| `reposhelf wake <target>` | Restore a shelved/cloud repo via partial clone (`--filter=blob:none`), WIP, and `.env` |
| `reposhelf browse <repo> [path]` | Peek at files or folders on GitHub without cloning |
| `reposhelf vault <list\|inspect\|delete>` | Manage local encrypted `.env` vaults |
| `reposhelf ui [--port 4747]` | Start the local web dashboard on `127.0.0.1` |
| `reposhelf doctor` | Check `git`, `gh` CLI auth, Keychain/vault status, and configured roots |

## How It Compares

| Tool | Build Bloat Cleanup | Lossless Dirty WIP | `.env` Secret Vault | Remote Peek |
| :--- | :---: | :---: | :---: | :---: |
| `kondo` / `npkill` | Yes | No | No | No |
| `rererepo` / `ghq` | No | No | No | No |
| **RepoShelf** | **Yes (`dehydrate`)** | **Yes (`shelve`/`wake`)** | **Yes (AES-256-GCM)** | **Yes (`browse`)** |

## Orca Desktop Plugin (`orca-plugin/`)

RepoShelf includes an official Orca v2 `trusted-worker` plugin (`orca-plugin/`) that ties Orca's sidebar projects directly to GitHub:

- **Mac SSD Status Bar:** Live disk usage (`SSD 72% (262 GB free)`) and shelved-project warning count in Orca's bottom status bar.
- **Orca Projects Tab:** Maps Orca projects to RepoShelf state (`local`, `dehydrated`, `shelved`, `cloud`), highlights missing/shelved folders (`⚠️`), and provides one-click **Dehydrate**, **Shelve**, **Wake**, and **Hide Shelved in Orca** (`project.setHidden`).
- **GitHub Cloud & Batch Offload:** Browse all local and GitHub repos, star/unstar important repos, preview non-starred batch offloads, and wake cloud repos back into Orca workspaces.

```bash
npm run build
orca plugin check ./orca-plugin
orca plugin dev load ./orca-plugin --approve <fingerprint>
orca plugin open local.reposhelf
```

## License

MIT © 2026 Milan Kinzy
