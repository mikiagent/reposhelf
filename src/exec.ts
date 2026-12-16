import { execFile, spawn } from 'node:child_process';

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  maxBuffer?: number;
  input?: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export class ExecError extends Error {
  readonly cmd: string;
  readonly args: string[];
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;

  constructor(cmd: string, args: string[], exitCode: number, stdout: string, stderr: string) {
    const detail = stderr.trim() || stdout.trim() || `exit code ${exitCode}`;
    super(`Command failed: ${cmd} ${args.join(' ')} — ${detail}`);
    this.name = 'ExecError';
    this.cmd = cmd;
    this.args = args;
    this.exitCode = exitCode;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export function execFileAsync(
  cmd: string,
  args: string[],
  options: ExecOptions = {}
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const mergedEnv = options.env
      ? { ...process.env, ...options.env }
      : process.env;

    const child = execFile(
      cmd,
      args,
      {
        cwd: options.cwd,
        env: mergedEnv,
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: options.maxBuffer ?? 20 * 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          const code = typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : 1;
          reject(new ExecError(cmd, args, code, stdout ?? '', stderr ?? error.message));
          return;
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '', exitCode: 0 });
      }
    );

    if (options.input !== undefined && child.stdin) {
      child.stdin.write(options.input);
      child.stdin.end();
    }
  });
}

export interface ExecStreamOptions extends ExecOptions {
  onStderrLine?: (line: string) => void;
  onStdoutLine?: (line: string) => void;
}

export function execFileStream(
  cmd: string,
  args: string[],
  options: ExecStreamOptions = {}
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const mergedEnv = options.env
      ? { ...process.env, ...options.env }
      : process.env;

    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const maxBuffer = options.maxBuffer ?? 20 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let stdoutLineBuf = '';
    let stderrLineBuf = '';
    let settled = false;
    let timedOut = false;

    const timeoutMs = options.timeoutMs ?? 120_000;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGTERM');
          }, timeoutMs)
        : null;

    const flushBuffer = (buf: string, cb?: (line: string) => void): string => {
      const parts = buf.split(/[\r\n]/);
      const tail = parts.pop() ?? '';
      if (cb) {
        for (const part of parts) {
          const trimmed = part.trim();
          if (trimmed) cb(trimmed);
        }
      }
      return tail;
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < maxBuffer) {
        stdout += chunk;
      }
      if (options.onStdoutLine) {
        stdoutLineBuf = flushBuffer(stdoutLineBuf + chunk, options.onStdoutLine);
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < maxBuffer) {
        stderr += chunk;
      }
      if (options.onStderrLine) {
        stderrLineBuf = flushBuffer(stderrLineBuf + chunk, options.onStderrLine);
      }
    });

    if (options.input !== undefined && child.stdin) {
      child.stdin.write(options.input);
    }
    child.stdin?.end();

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(new ExecError(cmd, args, 1, stdout, err.message));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);

      if (options.onStdoutLine && stdoutLineBuf.trim()) {
        options.onStdoutLine(stdoutLineBuf.trim());
      }
      if (options.onStderrLine && stderrLineBuf.trim()) {
        options.onStderrLine(stderrLineBuf.trim());
      }

      if (timedOut) {
        reject(new ExecError(cmd, args, 124, stdout, stderr || `Timed out after ${timeoutMs}ms`));
        return;
      }

      const exitCode = typeof code === 'number' ? code : 1;
      if (exitCode !== 0) {
        reject(new ExecError(cmd, args, exitCode, stdout, stderr));
        return;
      }

      resolve({ stdout, stderr, exitCode: 0 });
    });
  });
}

export async function tryExecFileStream(
  cmd: string,
  args: string[],
  options: ExecStreamOptions = {}
): Promise<ExecResult & { ok: boolean }> {
  try {
    const res = await execFileStream(cmd, args, options);
    return { ...res, ok: true };
  } catch (err) {
    if (err instanceof ExecError) {
      return { stdout: err.stdout, stderr: err.stderr, exitCode: err.exitCode, ok: false };
    }
    return { stdout: '', stderr: String(err), exitCode: 1, ok: false };
  }
}

export async function tryExecFile(
  cmd: string,
  args: string[],
  options: ExecOptions = {}
): Promise<ExecResult & { ok: boolean }> {
  try {
    const res = await execFileAsync(cmd, args, options);
    return { ...res, ok: true };
  } catch (err) {
    if (err instanceof ExecError) {
      return { stdout: err.stdout, stderr: err.stderr, exitCode: err.exitCode, ok: false };
    }
    return { stdout: '', stderr: String(err), exitCode: 1, ok: false };
  }
}
