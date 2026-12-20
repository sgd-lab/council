import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { getWorkspacesRoot } from './workspaceStore';

export function getUploadTempDir(): string {
  const dir = path.join(getWorkspacesRoot(), '.uploads-tmp');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createDiskUploadMiddleware(options: {
  maxFileBytes: number;
  maxFiles: number;
}): multer.Multer {
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, getUploadTempDir());
      } catch (err) {
        cb(err instanceof Error ? err : new Error('Failed to prepare upload temp directory.'), '');
      }
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 12).replace(/[^a-zA-Z0-9.]/g, '');
      const unique = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
      cb(null, unique);
    },
  });

  return multer({
    storage,
    limits: {
      fileSize: options.maxFileBytes,
      files: options.maxFiles,
    },
  });
}

export async function readMulterFileBuffer(file: Express.Multer.File): Promise<Buffer> {
  if (file.path) {
    return fs.promises.readFile(file.path);
  }
  return file.buffer;
}

export async function cleanupUploadedFiles(files: Express.Multer.File[] | undefined): Promise<void> {
  if (!Array.isArray(files) || files.length === 0) return;
  await Promise.all(
    files.map(async (file) => {
      if (!file?.path) return;
      try {
        await fs.promises.unlink(file.path);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'ENOENT') {
          console.warn(`[upload-tmp] Failed to remove temp upload "${file.path}":`, err);
        }
      }
    }),
  );
}
