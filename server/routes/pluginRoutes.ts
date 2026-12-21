import express from 'express';
import { z } from 'zod';
import {
  createFolderPlugin,
  deleteFolderPlugin,
  loadFolderPlugins,
  PluginRegistryError,
  reloadPlugins,
  setPluginEnabled,
  setPluginGlobalEnabled,
} from '../pluginRegistry';

const GlobalPatchSchema = z.object({
  globalEnabled: z.boolean(),
});

const PluginToggleSchema = z.object({
  enabled: z.boolean(),
});

export interface PluginRouterOptions {
  pluginsRoot?: string;
}

export function createPluginRouter(options: PluginRouterOptions = {}): express.Router {
  const router = express.Router();
  const loadOpts = options.pluginsRoot ? { pluginsRoot: options.pluginsRoot } : undefined;

  router.get('/api/plugins', (_req, res) => {
    try {
      res.json(loadFolderPlugins(loadOpts));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load plugins.',
      });
    }
  });

  router.get('/api/skills', (_req, res) => {
    try {
      const snapshot = loadFolderPlugins(loadOpts);
      const enabledPluginSkills = snapshot.plugins
        .filter((p) => p.effectiveEnabled)
        .map((p) => ({
          id: p.id,
          slug: p.slug,
          title: p.title,
          description: p.description,
          category: p.category,
          promptTemplate: p.promptTemplate,
          builtIn: false,
          recommendedMode: p.recommendedMode === 'fast' ? 'fast' : 'deep',
          badge: p.badge ?? 'Plugin',
          allowedTools: p.allowedTools,
          permissions: p.permissions,
          version: p.version,
        }));
      res.json({
        globalEnabled: snapshot.globalEnabled,
        skills: [...snapshot.builtInSkills, ...enabledPluginSkills],
        plugins: snapshot.plugins,
        errors: snapshot.errors,
        reloadedAt: snapshot.reloadedAt,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load skills.',
      });
    }
  });

  router.post('/api/plugins/reload', (_req, res) => {
    try {
      res.json(reloadPlugins(loadOpts));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to reload plugins.',
      });
    }
  });

  router.patch('/api/plugins', (req, res) => {
    const parsed = GlobalPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Body field "globalEnabled" (boolean) is required.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      setPluginGlobalEnabled(parsed.data.globalEnabled);
      res.json(loadFolderPlugins(loadOpts));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update global plugin state.',
      });
    }
  });

  router.patch('/api/plugins/:id', (req, res) => {
    const id = String(req.params.id ?? '').trim();
    const parsed = PluginToggleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Body field "enabled" (boolean) is required.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const current = loadFolderPlugins(loadOpts);
      const target = current.plugins.find((p) => p.id === id || p.slug === id);
      if (!target) {
        res.status(404).json({
          error: `Plugin "${id}" not found.`,
          code: 'ERR_PLUGIN_NOT_FOUND',
        });
        return;
      }
      setPluginEnabled(target.id, parsed.data.enabled);
      res.json(loadFolderPlugins(loadOpts));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to toggle plugin.',
      });
    }
  });

  router.post('/api/plugins', (req, res) => {
    try {
      const created = createFolderPlugin(req.body ?? {}, loadOpts);
      const snapshot = loadFolderPlugins(loadOpts);
      res.status(201).json({ plugin: created, snapshot });
    } catch (err) {
      if (err instanceof PluginRegistryError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          ...(err.issues ? { issues: err.issues } : {}),
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to create plugin.',
      });
    }
  });

  router.delete('/api/plugins/:id', (req, res) => {
    const id = String(req.params.id ?? '').trim();
    try {
      const deleted = deleteFolderPlugin(id, loadOpts);
      const snapshot = loadFolderPlugins(loadOpts);
      res.json({ ok: true, ...deleted, snapshot });
    } catch (err) {
      if (err instanceof PluginRegistryError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete plugin.',
      });
    }
  });

  return router;
}
