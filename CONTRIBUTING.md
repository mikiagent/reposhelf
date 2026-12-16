# Contributing to RepoShelf

Thanks for your interest in contributing to RepoShelf!

## Development Setup

```bash
git clone https://github.com/mikiagent/reposhelf.git
cd reposhelf
npm install
npm run build
npm test
```

## Architecture Principles

1. **Zero runtime dependencies**: Keep `package.json` free of runtime dependencies so `reposhelf` installs fast and stays easy to audit.
2. **Safety first**: Never delete local files before remote Git verification and encrypted vault verification succeed.
3. **Never touch `.git/index` during WIP snapshots**: Always use a temporary `GIT_INDEX_FILE` when creating WIP snapshot commits.
4. **No shell interpolation**: Always invoke `git` and `gh` with `execFile` and argument arrays.

## Submitting Pull Requests

- Add or update tests in `test/` for any new behavior or bug fix.
- Ensure `npm run build` and `npm test` pass cleanly.
- Keep PRs focused and well-described.
