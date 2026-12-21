import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import express from 'express';
import { closeChatsDb } from './chatsDb';
import {
  createFolderPlugin,
  deleteFolderPlugin,
  loadFolderPlugins,
  PLUGIN_SETTING_KEYS,
  setPluginEnabled,
  setPluginGlobalEnabled,
} from './pluginRegistry';
import { createPluginRouter } from './routes/pluginRoutes';
import { setWorkspacesRootForTests } from './workspaceStore';

function withTempPluginEnv(fn: (tmpDir: string, pluginsDir: string) => Promise<void>) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-plugins-test-'));
    const workspacesDir = path.join(tmpDir, 'workspaces');
    const pluginsDir = path.join(workspacesDir, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    setWorkspacesRootForTests(workspacesDir);
    try {
      await fn(tmpDir, pluginsDir);
    } finally {
      closeChatsDb();
      setWorkspacesRootForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function writePluginFolder(
  pluginsDir: string,
  folderName: string,
  manifest: Record<string, unknown>,
  extraFiles?: Record<string, string>,
): string {
  const dir = path.join(pluginsDir, folderName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify(manifest, null, 2), 'utf8');
  if (extraFiles) {
    for (const [name, content] of Object.entries(extraFiles)) {
      fs.writeFileSync(path.join(dir, name), content, 'utf8');
    }
  }
  return dir;
}

function startPluginTestServer(pluginsRoot: string): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(createPluginRouter({ pluginsRoot }));
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

describe('Sandboxed Folder-Based Plugin Registry (WS6)', () => {
  it(
    'loads valid inline and prompt.md plugins while isolating invalid, traversal, and forbidden-tool manifests',
    withTempPluginEnv(async (tmpDir, pluginsDir) => {
      // Valid inline plugin
      writePluginFolder(pluginsDir, 'inline-skill', {
        id: 'plugin-inline-skill',
        slug: 'inline-skill',
        version: '1.2.0',
        title: 'Inline Skill',
        description: 'Checks statistical robustness.',
        promptTemplate: 'Run robustness checks across cited outcomes.',
        allowedTools: ['search_library', 'run_forensics'],
      });

      // Valid external prompt.md plugin
      writePluginFolder(
        pluginsDir,
        'file-skill',
        {
          id: 'plugin-file-skill',
          slug: 'file-skill',
          version: '0.4.0',
          title: 'File Skill',
          description: 'Loads prompt from prompt.md inside the confined folder.',
          promptFile: 'prompt.md',
          allowedTools: ['verify_claim', 'citation_graph'],
        },
        { 'prompt.md': 'Trace every citation chain thoroughly.' },
      );

      // Rejected: path traversal in promptFile
      writePluginFolder(pluginsDir, 'traversal-skill', {
        id: 'plugin-traversal-skill',
        slug: 'traversal-skill',
        version: '1.0.0',
        title: 'Traversal Skill',
        description: 'Should be rejected.',
        promptFile: '../secret.md',
        allowedTools: ['search_library'],
      });

      // Rejected: unknown executable field (script/command) via strict Zod schema
      writePluginFolder(pluginsDir, 'exec-skill', {
        id: 'plugin-exec-skill',
        slug: 'exec-skill',
        version: '1.0.0',
        title: 'Executable Skill',
        description: 'Must fail strict validation.',
        promptTemplate: 'Do something.',
        allowedTools: ['search_library'],
        script: 'index.js',
      });

      // Rejected: forbidden tool permission
      writePluginFolder(pluginsDir, 'bad-tool-skill', {
        id: 'plugin-bad-tool-skill',
        slug: 'bad-tool-skill',
        version: '1.0.0',
        title: 'Bad Tool Skill',
        description: 'Requests disallowed shell tool.',
        promptTemplate: 'Run shell.',
        allowedTools: ['shell_exec'],
      });

      // Rejected: symlink escaping plugin directory (when OS allows symlinks)
      const outsideSecret = path.join(tmpDir, 'outside-secret.md');
      fs.writeFileSync(outsideSecret, 'TOP SECRET', 'utf8');
      const symlinkDir = writePluginFolder(pluginsDir, 'symlink-escape', {
        id: 'plugin-symlink-escape',
        slug: 'symlink-escape',
        version: '1.0.0',
        title: 'Symlink Escape',
        description: 'Points outside plugin folder.',
        promptFile: 'prompt.md',
        allowedTools: ['search_library'],
      });
      let symlinkCreated = false;
      try {
        fs.symlinkSync(outsideSecret, path.join(symlinkDir, 'prompt.md'));
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode/Admin may disallow file symlinks; remove folder so missing-file doesn't confuse check.
        fs.rmSync(symlinkDir, { recursive: true, force: true });
      }

      const snapshot = loadFolderPlugins({ pluginsRoot: pluginsDir });
      assert.equal(snapshot.plugins.length, 2);
      assert.deepEqual(
        snapshot.plugins.map((p) => p.slug),
        ['file-skill', 'inline-skill'],
      );
      const filePlugin = snapshot.plugins.find((p) => p.slug === 'file-skill');
      assert.equal(filePlugin?.promptSource, 'file');
      assert.equal(filePlugin?.promptTemplate, 'Trace every citation chain thoroughly.');
      assert.ok(filePlugin?.permissions.includes('verification:run'));
      assert.ok(filePlugin?.permissions.includes('citation_graph:read'));

      const errorFolders = new Set(snapshot.errors.map((e) => e.folderName));
      assert.ok(errorFolders.has('traversal-skill'));
      assert.ok(errorFolders.has('exec-skill'));
      assert.ok(errorFolders.has('bad-tool-skill'));
      if (symlinkCreated) {
        const symErr = snapshot.errors.find((e) => e.folderName === 'symlink-escape');
        assert.equal(symErr?.code, 'ERR_PLUGIN_SYMLINK_ESCAPE');
      }
      assert.ok(PLUGIN_SETTING_KEYS.globalEnabled);
    }),
  );

  it(
    'persists enable/disable toggles in app_settings and supports reload + safe create/delete',
    withTempPluginEnv(async (_tmpDir, pluginsDir) => {
      const created = createFolderPlugin(
        {
          slug: 'clinical-bias',
          version: '1.0.0',
          title: 'Clinical Bias Audit',
          description: 'Audits risk of bias.',
          promptTemplate: 'Evaluate randomization, blinding, and attrition.',
          allowedTools: ['search_library', 'get_matrix'],
          savePromptAsFile: true,
        },
        { pluginsRoot: pluginsDir },
      );
      assert.equal(created.enabled, true);
      assert.equal(created.effectiveEnabled, true);
      assert.ok(fs.existsSync(path.join(pluginsDir, 'clinical-bias', 'prompt.md')));

      // Disable single plugin
      setPluginEnabled(created.id, false);
      const afterSingleDisable = loadFolderPlugins({ pluginsRoot: pluginsDir });
      assert.equal(afterSingleDisable.plugins[0].enabled, false);
      assert.equal(afterSingleDisable.plugins[0].effectiveEnabled, false);

      // Re-enable single plugin, disable globally
      setPluginEnabled(created.id, true);
      setPluginGlobalEnabled(false);
      const afterGlobalDisable = loadFolderPlugins({ pluginsRoot: pluginsDir });
      assert.equal(afterGlobalDisable.globalEnabled, false);
      assert.equal(afterGlobalDisable.plugins[0].enabled, true);
      assert.equal(afterGlobalDisable.plugins[0].effectiveEnabled, false);

      // Re-enable globally and delete safely
      setPluginGlobalEnabled(true);
      const deleted = deleteFolderPlugin(created.id, { pluginsRoot: pluginsDir });
      assert.equal(deleted.deletedSlug, 'clinical-bias');
      assert.equal(fs.existsSync(path.join(pluginsDir, 'clinical-bias')), false);
      assert.equal(loadFolderPlugins({ pluginsRoot: pluginsDir }).plugins.length, 0);
    }),
  );

  it(
    'supports full REST API round-trip across /api/plugins and /api/skills',
    withTempPluginEnv(async (_tmpDir, pluginsDir) => {
      const srv = await startPluginTestServer(pluginsDir);
      try {
        // Create valid plugin
        const createRes = await fetch(`${srv.baseUrl}/api/plugins`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'patent-landscape',
            version: '1.1.0',
            title: 'Patent Landscape',
            description: 'Maps prior art and claim overlap.',
            promptTemplate: 'Summarize key patent families and freedom-to-operate risks.',
            allowedTools: ['search_library', 'read_artifact'],
          }),
        });
        assert.equal(createRes.status, 201);
        const createJson = (await createRes.json()) as {
          plugin: { id: string; slug: string };
        };
        assert.equal(createJson.plugin.slug, 'patent-landscape');

        // Duplicate slug rejected with 409
        const dupRes = await fetch(`${srv.baseUrl}/api/plugins`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'patent-landscape',
            title: 'Dup',
            description: 'Dup',
            promptTemplate: 'Dup',
            allowedTools: ['search_library'],
          }),
        });
        assert.equal(dupRes.status, 409);

        // Forbidden tool rejected with 400
        const badRes = await fetch(`${srv.baseUrl}/api/plugins`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'evil-plugin',
            title: 'Evil',
            description: 'Requests forbidden tool.',
            promptTemplate: 'Nope',
            allowedTools: ['exec_bash'],
          }),
        });
        assert.equal(badRes.status, 400);

        // GET /api/skills merges built-in + enabled folder plugins
        const skillsRes = await fetch(`${srv.baseUrl}/api/skills`);
        assert.equal(skillsRes.status, 200);
        const skillsJson = (await skillsRes.json()) as {
          skills: Array<{ slug: string }>;
          plugins: Array<{ slug: string }>;
        };
        assert.ok(skillsJson.skills.some((s) => s.slug === 'patent-landscape'));
        assert.ok(skillsJson.skills.some((s) => s.slug === 'citation-check'));

        // Toggle plugin off -> disappears from enabled /api/skills list
        const patchRes = await fetch(`${srv.baseUrl}/api/plugins/${createJson.plugin.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        });
        assert.equal(patchRes.status, 200);
        const skillsAfterDisable = (await (await fetch(`${srv.baseUrl}/api/skills`)).json()) as {
          skills: Array<{ slug: string }>;
        };
        assert.equal(
          skillsAfterDisable.skills.some((s) => s.slug === 'patent-landscape'),
          false,
        );

        // Global toggle
        const globalRes = await fetch(`${srv.baseUrl}/api/plugins`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ globalEnabled: false }),
        });
        assert.equal(globalRes.status, 200);
        const globalJson = (await globalRes.json()) as { globalEnabled: boolean };
        assert.equal(globalJson.globalEnabled, false);

        // Reload picks up disk-dropped plugin directly
        writePluginFolder(pluginsDir, 'disk-dropped', {
          id: 'plugin-disk-dropped',
          slug: 'disk-dropped',
          version: '1.0.0',
          title: 'Disk Dropped',
          description: 'Added straight to disk.',
          promptTemplate: 'Analyze disk-dropped evidence.',
          allowedTools: ['search_library'],
        });
        const reloadRes = await fetch(`${srv.baseUrl}/api/plugins/reload`, { method: 'POST' });
        assert.equal(reloadRes.status, 200);
        const reloadJson = (await reloadRes.json()) as { plugins: Array<{ slug: string }> };
        assert.ok(reloadJson.plugins.some((p) => p.slug === 'disk-dropped'));

        // Built-in skill deletion is refused
        const delBuiltin = await fetch(`${srv.baseUrl}/api/plugins/citation-check`, {
          method: 'DELETE',
        });
        assert.equal(delBuiltin.status, 400);

        // Delete created plugin succeeds
        const delRes = await fetch(`${srv.baseUrl}/api/plugins/${createJson.plugin.id}`, {
          method: 'DELETE',
        });
        assert.equal(delRes.status, 200);
        const listAfter = (await (await fetch(`${srv.baseUrl}/api/plugins`)).json()) as {
          plugins: Array<{ slug: string }>;
        };
        assert.equal(
          listAfter.plugins.some((p) => p.slug === 'patent-landscape'),
          false,
        );
      } finally {
        await srv.close();
      }
    }),
  );
});
