import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { ensureReposhelfHome, getReposhelfHome, getVaultDir, safeVaultFileName } from './config.js';
import { tryExecFile } from './exec.js';
import type { VaultFileMeta, VaultSummary } from './types.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const KEYCHAIN_SERVICE = 'reposhelf';
const KEYCHAIN_ACCOUNT = 'master-key';

interface StoredVaultFile {
  relPath: string;
  mode: number;
  sha256: string;
  sizeBytes: number;
  contentBase64: string;
}

interface VaultPayload {
  version: 1;
  repoKey: string;
  createdAt: string;
  files: StoredVaultFile[];
}

interface EncryptedVaultEnvelope {
  version: 1;
  repoKey: string;
  iv: string;
  tag: string;
  ciphertext: string;
  fileCount: number;
  totalBytes: number;
  updatedAt: string;
  files: VaultFileMeta[];
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function shouldUseKeychain(): boolean {
  return !process.env.REPOSHELF_HOME?.trim() && process.platform === 'darwin';
}

async function getOrCreateMasterKey(): Promise<Buffer> {
  await ensureReposhelfHome();

  if (shouldUseKeychain()) {
    const existing = await tryExecFile('security', [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      KEYCHAIN_ACCOUNT,
      '-w',
    ]);
    if (existing.ok) {
      const hex = existing.stdout.trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
  }

  const keyFilePath = path.join(getReposhelfHome(), 'master.key');
  try {
    const raw = (await fs.readFile(keyFilePath, 'utf8')).trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  } catch {
    // Generate new key below
  }

  const newKey = crypto.randomBytes(32);
  const newKeyHex = newKey.toString('hex');

  if (shouldUseKeychain()) {
    const stored = await tryExecFile('security', [
      'add-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      KEYCHAIN_ACCOUNT,
      '-w',
      newKeyHex,
      '-U',
    ]);
    if (stored.ok) {
      return newKey;
    }
  }

  await fs.writeFile(keyFilePath, `${newKeyHex}\n`, { mode: 0o600 });
  await fs.chmod(keyFilePath, 0o600);
  return newKey;
}

export async function isKeychainBacked(): Promise<boolean> {
  if (!shouldUseKeychain()) return false;
  const res = await tryExecFile('security', [
    'find-generic-password',
    '-s',
    KEYCHAIN_SERVICE,
    '-a',
    KEYCHAIN_ACCOUNT,
    '-w',
  ]);
  return res.ok && /^[0-9a-fA-F]{64}$/.test(res.stdout.trim());
}

function getVaultFilePath(repoKey: string): string {
  return path.join(getVaultDir(), safeVaultFileName(repoKey));
}

async function encryptPayload(payload: VaultPayload, key: Buffer): Promise<EncryptedVaultEnvelope> {
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const compressed = await gzip(jsonBuf);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();

  const filesMeta: VaultFileMeta[] = payload.files.map((f) => ({
    relPath: f.relPath,
    sizeBytes: f.sizeBytes,
    sha256: f.sha256,
    mode: f.mode,
  }));

  return {
    version: 1,
    repoKey: payload.repoKey,
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: encrypted.toString('base64'),
    fileCount: payload.files.length,
    totalBytes: payload.files.reduce((acc, f) => acc + f.sizeBytes, 0),
    updatedAt: payload.createdAt,
    files: filesMeta,
  };
}

async function decryptEnvelope(envelope: EncryptedVaultEnvelope, key: Buffer): Promise<VaultPayload> {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(envelope.iv, 'hex')
  );
  decipher.setAuthTag(Buffer.from(envelope.tag, 'hex'));
  const compressed = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final(),
  ]);
  const jsonBuf = await gunzip(compressed);
  return JSON.parse(jsonBuf.toString('utf8')) as VaultPayload;
}

export async function packAndVerifyVault(
  repoKey: string,
  repoPath: string,
  relPaths: string[]
): Promise<VaultSummary> {
  const key = await getOrCreateMasterKey();
  const storedFiles: StoredVaultFile[] = [];

  for (const relPath of relPaths) {
    const absPath = path.join(repoPath, relPath);
    const stat = await fs.lstat(absPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Vault candidate is not a regular file: ${relPath}`);
    }
    const content = await fs.readFile(absPath);
    storedFiles.push({
      relPath,
      mode: stat.mode & 0o777,
      sha256: sha256Hex(content),
      sizeBytes: content.length,
      contentBase64: content.toString('base64'),
    });
  }

  const payload: VaultPayload = {
    version: 1,
    repoKey,
    createdAt: new Date().toISOString(),
    files: storedFiles,
  };

  const envelope = await encryptPayload(payload, key);
  const vaultPath = getVaultFilePath(repoKey);
  await fs.mkdir(path.dirname(vaultPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${vaultPath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmpPath, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmpPath, vaultPath);

  // Immediately re-read, decrypt, and verify every SHA-256 before returning
  const rawVerify = await fs.readFile(vaultPath, 'utf8');
  const parsedVerify = JSON.parse(rawVerify) as EncryptedVaultEnvelope;
  const decrypted = await decryptEnvelope(parsedVerify, key);

  if (decrypted.files.length !== storedFiles.length) {
    throw new Error('Vault verification failed: file count mismatch.');
  }
  for (let i = 0; i < storedFiles.length; i += 1) {
    const expected = storedFiles[i];
    const actual = decrypted.files[i];
    const actualBuf = Buffer.from(actual.contentBase64, 'base64');
    if (actual.relPath !== expected.relPath || sha256Hex(actualBuf) !== expected.sha256) {
      throw new Error(`Vault verification failed: SHA-256 mismatch for ${expected.relPath}`);
    }
  }

  return {
    repoKey,
    fileCount: envelope.fileCount,
    totalBytes: envelope.totalBytes,
    updatedAt: envelope.updatedAt,
    files: envelope.files,
  };
}

export async function restoreVault(repoKey: string, targetRepoPath: string): Promise<string[]> {
  const vaultPath = getVaultFilePath(repoKey);
  let raw: string;
  try {
    raw = await fs.readFile(vaultPath, 'utf8');
  } catch {
    return [];
  }

  const envelope = JSON.parse(raw) as EncryptedVaultEnvelope;
  const key = await getOrCreateMasterKey();
  const payload = await decryptEnvelope(envelope, key);
  const restored: string[] = [];

  for (const file of payload.files) {
    const normalizedRel = path.normalize(file.relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const destPath = path.join(targetRepoPath, normalizedRel);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    const buf = Buffer.from(file.contentBase64, 'base64');
    if (sha256Hex(buf) !== file.sha256) {
      throw new Error(`Vault integrity check failed while restoring ${file.relPath}`);
    }
    const baseName = path.basename(normalizedRel);
    const isSecretExt = ['.p8', '.pem', '.key', '.p12', '.jks', '.keystore'].some((ext) =>
      baseName.endsWith(ext)
    );
    const mode = baseName.startsWith('.env') || isSecretExt ? 0o600 : (file.mode || 0o600);
    await fs.writeFile(destPath, buf, { mode });
    await fs.chmod(destPath, mode);
    restored.push(normalizedRel);
  }

  return restored;
}

export async function inspectVault(repoKey: string): Promise<VaultSummary | null> {
  const vaultPath = getVaultFilePath(repoKey);
  try {
    const raw = await fs.readFile(vaultPath, 'utf8');
    const envelope = JSON.parse(raw) as EncryptedVaultEnvelope;
    return {
      repoKey: envelope.repoKey,
      fileCount: envelope.fileCount,
      totalBytes: envelope.totalBytes,
      updatedAt: envelope.updatedAt,
      files: envelope.files,
    };
  } catch {
    return null;
  }
}

export async function listVaults(): Promise<VaultSummary[]> {
  const vaultDir = getVaultDir();
  let entries: string[];
  try {
    entries = await fs.readdir(vaultDir);
  } catch {
    return [];
  }

  const summaries: VaultSummary[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.vault.json')) continue;
    try {
      const raw = await fs.readFile(path.join(vaultDir, entry), 'utf8');
      const envelope = JSON.parse(raw) as EncryptedVaultEnvelope;
      summaries.push({
        repoKey: envelope.repoKey,
        fileCount: envelope.fileCount,
        totalBytes: envelope.totalBytes,
        updatedAt: envelope.updatedAt,
        files: envelope.files,
      });
    } catch {
      // skip corrupt file
    }
  }
  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function deleteVault(repoKey: string): Promise<boolean> {
  const vaultPath = getVaultFilePath(repoKey);
  try {
    await fs.unlink(vaultPath);
    return true;
  } catch {
    return false;
  }
}
