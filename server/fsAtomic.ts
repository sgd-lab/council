import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

let atomicSeq = 0;

export function resolveSafeChildPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal rejected: ${segments.join('/')}`);
  }
  if (fs.existsSync(resolvedBase)) {
    const realBase = fs.realpathSync(resolvedBase);
    let probe = resolvedTarget;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (realProbe !== realBase && !realProbe.startsWith(realBase + path.sep)) {
        throw new Error(`Symlink escape rejected: ${segments.join('/')}`);
      }
    }
  }
  return resolvedTarget;
}

function isRetryableRenameError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

function sleepSyncMs(ms: number): void {
  if (ms <= 0) return;
  try {
    const sab = new SharedArrayBuffer(4);
    const view = new Int32Array(sab);
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // spin fallback only if SharedArrayBuffer is unavailable
    }
  }
}

function sleepAsyncMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface RenameRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  mode?: number;
}

export function renameWithRetrySync(
  tmpPath: string,
  targetPath: string,
  options?: RenameRetryOptions,
): void {
  const maxRetries = Math.max(0, options?.maxRetries ?? 6);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 15);
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      fs.renameSync(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isRetryableRenameError(err) || attempt === maxRetries) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore temp cleanup failure
        }
        throw lastErr;
      }
      const delayMs = Math.min(480, baseDelayMs * Math.pow(2, attempt));
      sleepSyncMs(delayMs);
    }
  }
  throw lastErr;
}

export async function renameWithRetryAsync(
  tmpPath: string,
  targetPath: string,
  options?: RenameRetryOptions,
): Promise<void> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 6);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 15);
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      await fsPromises.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isRetryableRenameError(err) || attempt === maxRetries) {
        await fsPromises.unlink(tmpPath).catch(() => undefined);
        throw lastErr;
      }
      const delayMs = Math.min(480, baseDelayMs * Math.pow(2, attempt));
      await sleepAsyncMs(delayMs);
    }
  }
  throw lastErr;
}

export function atomicWriteFileSyncWithRetry(
  filePath: string,
  content: string | Buffer,
  options?: RenameRetryOptions,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicSeq = (atomicSeq + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${atomicSeq}.tmp`;
  try {
    if (typeof content === 'string') {
      fs.writeFileSync(tmpPath, content, options?.mode !== undefined ? { encoding: 'utf8', mode: options.mode } : 'utf8');
    } else {
      fs.writeFileSync(tmpPath, content, options?.mode !== undefined ? { mode: options.mode } : undefined);
    }
    if (options?.mode !== undefined) {
      try {
        fs.chmodSync(tmpPath, options.mode);
      } catch {
        // ignore chmod failures on filesystems without POSIX permissions
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // best-effort cleanup
    }
    throw err;
  }
  renameWithRetrySync(tmpPath, filePath, options);
}

export async function atomicWriteFileAsyncWithRetry(
  filePath: string,
  content: string | Buffer,
  options?: RenameRetryOptions,
): Promise<void> {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  atomicSeq = (atomicSeq + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${atomicSeq}.tmp`;
  try {
    if (typeof content === 'string') {
      await fsPromises.writeFile(
        tmpPath,
        content,
        options?.mode !== undefined ? { encoding: 'utf8', mode: options.mode } : 'utf8',
      );
    } else {
      await fsPromises.writeFile(
        tmpPath,
        content,
        options?.mode !== undefined ? { mode: options.mode } : undefined,
      );
    }
    if (options?.mode !== undefined) {
      try {
        await fsPromises.chmod(tmpPath, options.mode);
      } catch {
        // ignore chmod failures on filesystems without POSIX permissions
      }
    }
  } catch (err) {
    await fsPromises.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
  await renameWithRetryAsync(tmpPath, filePath, options);
}
