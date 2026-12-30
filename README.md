# RepoShelf

**iCloud Smart Sync for GitHub repositories:** dehydrate build bloat safely into OS Trash, shelve messy work-in-progress with zero-upload local `.env` secrets, and wake any project back on demand.

When your SSD fills up with dozens of coding projects, standard cloud drives corrupt `.git` internals and `node_modules`, while raw `git` forces you to manually commit, push, delete, and re-clone. **RepoShelf** bridges that gap with zero runtime npm dependencies, plain-English risk diagnostics, confirmed-plan guards, and a strictly read-only Rust fast scanner.

## The Three-State Model

Every project in your workspace lives in one of three states (plus `cloud` for uncloned GitHub repos):

1. **Active:** Full working copy on disk, dependencies installed, ready to run.
2. **Dehydrated:** Source code stays local and searchable, while verified rebuildable bloat (`node_modules`, `.venv`, `target/`, `.next/`, `Pods/`, `vendor/bundle`, etc.) is moved to OS Trash (or permanently deleted with `--permanent`). Often frees 80% to 95% of disk space without touching GitHub.
3. **Shelved:** Everything is safely pushed to GitHub (including dirty/untracked WIP via a non-destructive `GIT_INDEX_FILE` snapshot ref) and `.env` / `.p8` local secrets stay 100% local on your machine (either kept untouched in the stub folder via `keep-local`, or encrypted in `~/.reposhelf/vault` via macOS Keychain). The local folder is replaced with a lightweight `.reposhelf.json` stub (or removed with `--no-stub`) and can be woken up anytime.

### Dehydrate vs. Shelve vs. Wake

| Action | What it changes locally | Touches GitHub? | Keeps source code & `.git`? | `.env` / `.p8` secrets | How to undo |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Dehydrate** | Moves verified gitignored caches to OS Trash by default (7-day active cache holdback on bulk runs) | **No** | **Yes** | Untouched in place | Put back from OS Trash or run rebuild command |
| **Shelve** | Pushes code + WIP + `REPOSHELF_HANDOFF.md` to private `dehydrated/...` branch, verifies SHA, leaves `.reposhelf.json` stub | **Yes** | **No** (stored on GitHub) | **Stays local** (`keep-local` in stub folder or local AES-256-GCM vault; **never uploaded**) | Click **Wake** / run `reposhelf wake` |
| **Wake** | Replaces stub folder with full restored repo via atomic staging swap | **Yes** (partial clone + replays WIP + cleans temp ref) | Restores full repo | Kept/restored in place with original `0600` permissions | Re-shelve anytime |

## Trust & Safety Engineering

RepoShelf enforces strict data-loss-prevention invariants documented in [docs/RESTRICTIONS.md](docs/RESTRICTIONS.md):

- **Read-Only Rust Fast Scanner (`native/reposhelf-fast`):** Zero delete or write filesystem calls exist in the native Rust scanner; it only inspects directory sizes, artifacts, and modification times while skipping symlinks.
- **Trash-First Reversible Dehydration (`--trash` default):** Dehydration moves build caches into macOS `~/.Trash` or Linux FreeDesktop XDG Trash (with `.trashinfo` recovery metadata) by default. Pass `--permanent` explicitly for headless CI or maximum speed.
- **Confirmed-Plan Guard (`--plan` + `--confirm-plan <id>`):** Generates a deterministic SHA-256 plan hash, item count, total bytes, highest risk tier, and 15-minute TTL. Refuses execution if workspace artifacts change or the plan expires.
- **Symlink & TOCTOU Canonical Path Guards:** Immediately before moving or deleting any cache, RepoShelf canonicalizes `realpath` inside the repository root, walks every parent component with `lstat` to reject symbolic links, blocks `.git`, `.env*`, `*.p8`, `*.pem`, and re-checks `git ls-files` to guarantee tracked files are never touched.
- **7-Day Recent-Activity Holdback (`--respect-recent`):** Caches modified within the last 7 days are flagged `heldBack` and excluded from bulk dehydrate totals in CLI `--all`, Web UI, and Orca plugin unless you explicitly opt in.
- **Zero-Upload Local Secrets:** `.env*`, `.p8`, `.pem`, `.key`, `.dev.vars`, and `.npmrc` are never uploaded to GitHub and never written into handoff docs.
- **Non-Destructive `GIT_INDEX_FILE` Snapshots & Remote SHA Verification:** Uncommitted WIP snapshots never touch `.git/index`, keep `main`/`dev` clean via `refs/heads/dehydrated/...`, include `REPOSHELF_HANDOFF.md` + `.reposhelf/handoff.json`, and verify remote SHA via `git ls-remote` before freeing local files.
- **Large-File Spillover & Linked Worktrees:** Handles `>95 MB` files via `--spillover-releases` (GitHub Release assets verified by SHA-256) or `--exclude-large`, and natively supports linked Git worktrees plus nested agent worktrees (`.claude/worktrees/*`, `.ideafactory/worktrees/*`, `.worktrees/*`).

## Build-Bloat Category & Risk Reference

Every recognized artifact rule carries a 4-tier danger rating (`Safe`, `Low`, `Medium`, `High`), plain-English explanation, deletion impact note, and exact rebuild command. All rules strictly require zero git-tracked files inside the folder before dehydration.

| Pattern | Category | Danger | Plain-English Explanation | Rebuild Command |
| :--- | :--- | :---: | :--- | :--- |
| `node_modules` | JavaScript / TypeScript | `Safe` | Installed npm, pnpm, yarn, or bun package tree downloaded from the registry. | `npm install` (or `pnpm install` / `yarn` / `bun install`) |
| `.pnpm-store` | JavaScript / TypeScript | `Safe` | Project-local content-addressable package store created by pnpm. | `pnpm install` |
| `.bun` | JavaScript / TypeScript | `Safe` | Local cache and package metadata generated by Bun. | `bun install` |
| `.next` | JavaScript / TypeScript | `Safe` | Compiled server/client bundles and incremental build cache generated by Next.js. | `npm run build` (or `next dev`) |
| `.nuxt` | JavaScript / TypeScript | `Safe` | Auto-generated Nuxt virtual files, Nitro dev artifacts, and TypeScript shims. | `npx nuxt prepare` |
| `.svelte-kit` | JavaScript / TypeScript | `Safe` | Generated route manifests, ambient types, and Vite build output from SvelteKit. | `npx svelte-kit sync` |
| `.turbo` | JavaScript / TypeScript | `Safe` | Local Turborepo task output cache and execution logs. | `npx turbo run build` |
| `.parcel-cache` | JavaScript / TypeScript | `Safe` | Incremental asset graph and transform cache written by Parcel. | `npx parcel build` |
| `.astro` | JavaScript / TypeScript | `Safe` | Content collection types and build cache created by Astro. | `npx astro sync` |
| `.vite` | JavaScript / TypeScript | `Safe` | Pre-bundled ESM dependency cache created by Vite. | `npm run dev` |
| `.angular` | JavaScript / TypeScript | `Safe` | Persistent disk cache maintained by Angular CLI. | `ng build` |
| `.output` | JavaScript / TypeScript | `Low` | Compiled production server and static assets emitted by Nitro or Nuxt. | `npm run build` |
| `.vercel` | JavaScript / TypeScript | `Low` | Local Vercel CLI build output and project link metadata. | `vercel link && vercel build` |
| `dist` | Build Outputs | `Low` | Gitignored compiled distribution bundle (JS, TS, CSS, or binaries). | `npm run build` |
| `dist-test` | Build Outputs | `Safe` | Temporary compiled test files generated before running test suites. | `npm test` |
| `build` | Build Outputs | `Low` | Gitignored build output directory created by bundlers, CMake, Gradle, or Python. | `npm run build` (or `cmake --build build` / `./gradlew build`) |
| `out` | Build Outputs | `Low` | Gitignored static site export or compiler output directory. | `npm run build` |
| `coverage` | Build Outputs | `Safe` | Generated HTML, LCOV, and JSON code coverage reports from test runs. | `npm test -- --coverage` |
| `target` | Rust / Systems | `Low` | Compiled crates, debug symbols, incremental build caches, or JVM target outputs. | `cargo build` |
| `zig-cache` | Rust / Systems | `Safe` | Incremental compilation artifact cache created by the Zig compiler. | `zig build` |
| `.zig-cache` | Rust / Systems | `Safe` | Modern Zig (0.12+) local incremental compilation cache directory. | `zig build` |
| `.venv` | Python | `Medium` | Isolated Python interpreter symlinks and installed site-packages. | `uv sync` (or `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`) |
| `venv` | Python | `Medium` | Isolated Python virtual environment holding third-party packages. | `python3 -m venv venv && venv/bin/pip install -r requirements.txt` |
| `__pycache__` | Python | `Safe` | Compiled `.pyc` bytecode files generated automatically by CPython. | Auto-regenerated on next python run |
| `.pytest_cache` | Python | `Safe` | Test state cache used by pytest for `--last-failed` runs. | `pytest` |
| `.mypy_cache` | Python | `Safe` | Incremental type-checking metadata generated by mypy. | `mypy .` |
| `.ruff_cache` | Python | `Safe` | File-hash cache created by the Ruff Python linter and formatter. | `ruff check .` |
| `.tox` | Python | `Low` | Matrix of automated Python virtual environments built by tox. | `tox` |
| `.nox` | Python | `Low` | Automated Python test session environments built by nox. | `nox` |
| `.gradle` | JVM / Mobile | `Low` | Project-local Gradle build script and task execution cache. | `./gradlew build` |
| `Pods` | JVM / Mobile | `Medium` | Installed native iOS/macOS CocoaPods libraries generated from `Podfile.lock`. | `pod install` |
| `DerivedData` | JVM / Mobile | `Safe` | Intermediate Swift/Obj-C compiled objects, symbol indexes, and simulator builds. | `xcodebuild` (or open project in Xcode) |
| `.dart_tool` | JVM / Mobile | `Safe` | Package config, analyzer cache, and build runner outputs managed by Dart/Flutter. | `dart pub get` (or `flutter pub get`) |
| `vendor/bundle` | Ruby | `Medium` | Locally vendored Ruby gems installed by Bundler under `vendor/bundle`. | `bundle install` |
| `.bundle` | Ruby | `Low` | Local Bundler configuration and installation metadata. | `bundle install` |
| `.godot` | Game Engines | `Low` | Godot 4 imported texture, mesh, shader, and class cache files. | Open project in Godot Editor (or `godot --headless --import`) |
| `.terraform` | Infrastructure | `High` | Downloaded Terraform provider binaries, installed modules, and active backend pointer. | `terraform init` |
| `.cache` | General Caches | `Medium` | Project-local cache directory written by linters, bundlers, or local tools. | Re-run your project build or tool command |

## Quick Start

```bash
git clone https://github.com/mikiagent/reposhelf.git
cd reposhelf
npm install
npm run build
npm link   # optional: installs `reposhelf` globally
```

Initialize your workspace directory, inspect build-bloat risk diagnostics, and dehydrate via confirmed plan:

```bash
reposhelf init ~/Documents/code
reposhelf scan
reposhelf dehydrate my-app --plan
reposhelf dehydrate my-app --confirm-plan plan_xxxxxxxxxxxx
```

Launch the local web dashboard (`127.0.0.1:4747` with per-session CSRF token):

```bash
reposhelf ui
```

## CLI Reference

| Command | Description |
| :--- | :--- |
| `reposhelf init [dir]` | Add a workspace root directory to `~/.reposhelf/config.json` |
| `reposhelf status` (`ls`) | List active, dehydrated, shelved, and GitHub cloud projects with disk & bloat sizes |
| `reposhelf scan [--json]` | Show per-project build-bloat diagnostics, 4-tier danger badges, rebuild commands, and 7-day held-back caches |
| `reposhelf dehydrate <target\|--all>` | Move rebuildable caches to OS Trash (`--trash` default, `--permanent` opt-in, `--plan`, `--confirm-plan <id>`, `--respect-recent`, `--dry-run --json`) |
| `reposhelf shelve <target>` | Snapshot WIP + local `.env` secrets, verify remote SHA, and free disk space |
| `reposhelf wake <target>` | Restore a shelved/cloud repo via partial clone (`--filter=blob:none`), WIP, and `.env` |
| `reposhelf browse <repo> [path]` | Peek at files or folders on GitHub without cloning |
| `reposhelf vault <list\|inspect\|delete>` | Manage local encrypted `.env` vaults |
| `reposhelf ui [--port 4747]` | Start the local web dashboard on `127.0.0.1` |
| `reposhelf doctor` | Check `git`, `gh` CLI auth, Keychain/vault status, Rust accelerator, and configured roots |

## How It Compares

| Tool | Build Bloat Diagnostics & Trash Undo | Confirmed-Plan & TOCTOU Guards | Lossless Dirty WIP | Zero-Upload `.env` Secrets | Remote Peek |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `kondo` / `npkill` | Basic cleanup | No | No | No | No |
| `rererepo` / `ghq` | No | No | No | No | No |
| **RepoShelf** | **Yes (4-tier risk + OS Trash + 7d holdback)** | **Yes (15m TTL + SHA-256 + realpath)** | **Yes (`shelve`/`wake`)** | **Yes (in-folder or Keychain vault)** | **Yes (`browse`)** |

## Orca Desktop Plugin (`orca-plugin/`)

RepoShelf includes an official Orca v2 `trusted-worker` plugin (`orca-plugin/`) that ties Orca's sidebar projects directly to GitHub:

- **SSD Status Bar:** Live disk usage (`SSD 72% (262 GB free)`) and shelved-project warning count in Orca's bottom status bar.
- **Plain-English Bloat Diagnostics:** Displays 4-tier danger badges (`Safe`, `Low`, `Medium`, `High`), 7-day held-back indicators, collapsible per-artifact explanations and rebuild commands, plus toggles for Trash-first dehydration and `<7d` holdback.
- **Orca Projects, Cloud & Batch Offload:** Maps Orca projects to RepoShelf state (`local`, `dehydrated`, `shelved`, `cloud`), highlights missing/shelved folders, and provides one-click **Dehydrate**, **Shelve**, **Wake**, and **Hide Shelved in Orca** (`project.setHidden`).

```bash
npm run build
orca plugin check ./orca-plugin
orca plugin dev load ./orca-plugin --approve <fingerprint>
orca plugin open local.reposhelf
```

## License

MIT © 2026 Milan Kinzy
