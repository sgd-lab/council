import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const bundlePath = path.resolve(process.cwd(), 'dist-server', 'server.mjs');
if (!fs.existsSync(bundlePath)) {
  const { buildServerBundle } = await import('./build-server.mjs');
  await buildServerBundle();
}

await import(pathToFileURL(bundlePath).href);
