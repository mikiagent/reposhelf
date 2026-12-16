import { execFile } from 'node:child_process';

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
