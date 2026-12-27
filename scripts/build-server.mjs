import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

export async function buildServerBundle(cwd = process.cwd()) {
  const outfile = path.resolve(cwd, 'dist-server', 'server.mjs');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  await esbuild.build({
    entryPoints: [path.resolve(cwd, 'server.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    outfile,
    logLevel: 'info',
  });

  // Preserve bundled snapshot data expected relative to server module directory
  const srcSnapshot = path.resolve(cwd, 'server', 'data', 'models_dev_snapshot.json');
  const dstSnapshot = path.resolve(cwd, 'dist-server', 'data', 'models_dev_snapshot.json');
  if (fs.existsSync(srcSnapshot)) {
    fs.mkdirSync(path.dirname(dstSnapshot), { recursive: true });
    fs.copyFileSync(srcSnapshot, dstSnapshot);
  }

  return outfile;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  buildServerBundle().catch((err) => {
    console.error('[build:server] Failed to bundle server:', err);
    process.exit(1);
  });
}
