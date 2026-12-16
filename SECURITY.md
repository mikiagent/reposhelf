# Security Policy

## Local Vault & Master Key

RepoShelf encrypts gitignored local secrets (such as `.env` files) using AES-256-GCM before shelving a project.

- On macOS (when `REPOSHELF_HOME` is not overridden), the 32-byte master key is stored in the macOS Keychain under service `reposhelf`.
- On Linux or when `REPOSHELF_HOME` is set, the master key is stored at `<REPOSHELF_HOME>/master.key` with `0600` file permissions.
- The local web dashboard (`reposhelf ui`) binds exclusively to `127.0.0.1` and protects all mutating `POST` endpoints with a per-process random `X-Reposhelf-Token` header and `Host` validation.

## Reporting a Vulnerability

If you discover a security issue (especially anything related to vault encryption, unintended file deletion, or local server CSRF), please open a private security advisory on GitHub or email `milan.kinzy@gmail.com`.
