import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { BUILTIN_RESEARCH_SKILLS, type ResearchSkill, type ResearchSkillCategory } from '../src/council/researchSkills';
import { getAppSetting, setAppSetting } from './chatsDb';
import { atomicWriteFileSyncWithRetry, resolveSafeChildPath } from './fsAtomic';
import { getWorkspacesRoot } from './workspaceStore';

export const PLUGIN_SETTING_KEYS = {
  globalEnabled: 'plugins.enabled',
  enabledIds: 'plugins.enabledIds',
} as const;

export const PLUGIN_ALLOWED_TOOLS = [
  'search_library',
  'recall',
  'read_artifact',
  'verify_claim',
  'citation_graph',
  'list_annotations',
  'run_forensics',
  'get_matrix',
  'get_report',
] as const;

export type PluginAllowedTool = (typeof PLUGIN_ALLOWED_TOOLS)[number];

export const PLUGIN_ALLOWED_PERMISSIONS = [
  'library:read',
  'session:read',
  'artifacts:read',
  'verification:run',
  'citation_graph:read',
] as const;

export type PluginAllowedPermission = (typeof PLUGIN_ALLOWED_PERMISSIONS)[number];

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_PROMPT_BYTES = 128 * 1024;
const MAX_INPUT_SCHEMA_BYTES = 8 * 1024;
const SAFE_PLUGIN_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ALLOWED_PROMPT_EXTENSIONS = new Set(['.md', '.txt']);

const SafePromptFileSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((val) => !val.includes('\0'), 'promptFile must not contain null bytes')
  .refine((val) => !path.isAbsolute(val) && !/^[a-zA-Z]:/.test(val), 'promptFile must be a relative path inside the plugin directory')
  .refine((val) => !val.split(/[\\/]+/).some((seg) => seg === '..' || seg === '.'), 'promptFile must not contain path traversal segments')
  .refine((val) => ALLOWED_PROMPT_EXTENSIONS.has(path.extname(val).toLowerCase()), 'promptFile must use a .md or .txt extension');

export const PluginManifestSchema = z
  .object({
    id: z.string().trim().regex(SAFE_PLUGIN_ID_RE, 'id must match /^[a-z0-9][a-z0-9._-]{0,63}$/'),
    slug: z.string().trim().regex(SAFE_PLUGIN_SLUG_RE, 'slug must match /^[a-z0-9][a-z0-9-]{0,63}$/'),
    version: z.string().trim().regex(SEMVER_RE, 'version must be valid semver (e.g. 1.0.0)'),
    title: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(500),
    category: z.enum(['verification', 'synthesis', 'review', 'writing', 'custom']).optional().default('custom'),
    badge: z.string().trim().min(1).max(24).optional(),
    promptTemplate: z.string().min(1).max(50_000).optional(),
    promptFile: SafePromptFileSchema.optional(),
    allowedTools: z.array(z.enum(PLUGIN_ALLOWED_TOOLS)).max(16).default([]),
    permissions: z.array(z.enum(PLUGIN_ALLOWED_PERMISSIONS)).max(8).optional(),
    recommendedMode: z.enum(['fast', 'deep', 'balanced', 'max_rigor']).optional().default('deep'),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine(
    (data) => Boolean((data.promptTemplate && data.promptTemplate.trim()) || data.promptFile),
    { message: 'Manifest must declare either "promptTemplate" or "promptFile".' },
  )
  .refine(
    (data) => {
      if (!data.inputSchema) return true;
      return Buffer.byteLength(JSON.stringify(data.inputSchema), 'utf8') <= MAX_INPUT_SCHEMA_BYTES;
    },
    { message: `inputSchema exceeds maximum allowed size (${MAX_INPUT_SCHEMA_BYTES} bytes).` },
  );

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const CreatePluginInputSchema = z.object({
  id: z.string().trim().regex(SAFE_PLUGIN_ID_RE).optional(),
  slug: z.string().trim().regex(SAFE_PLUGIN_SLUG_RE),
  version: z.string().trim().regex(SEMVER_RE).optional().default('1.0.0'),
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(500),
  category: z.enum(['verification', 'synthesis', 'review', 'writing', 'custom']).optional().default('custom'),
  badge: z.string().trim().min(1).max(24).optional(),
  promptTemplate: z.string().trim().min(1).max(50_000),
  savePromptAsFile: z.boolean().optional().default(true),
  allowedTools: z.array(z.enum(PLUGIN_ALLOWED_TOOLS)).max(16).default(['search_library']),
  permissions: z.array(z.enum(PLUGIN_ALLOWED_PERMISSIONS)).max(8).optional(),
  recommendedMode: z.enum(['fast', 'deep', 'balanced', 'max_rigor']).optional().default('deep'),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
});

export type CreatePluginInput = z.infer<typeof CreatePluginInputSchema>;

export interface LoadedFolderPlugin {
  id: string;
  slug: string;
  version: string;
  title: string;
  description: string;
  category: ResearchSkillCategory;
  badge?: string;
  promptTemplate: string;
  promptSource: 'inline' | 'file';
  promptFile?: string;
  allowedTools: PluginAllowedTool[];
  permissions: PluginAllowedPermission[];
  recommendedMode: 'fast' | 'deep' | 'balanced' | 'max_rigor';
  inputSchema?: Record<string, unknown>;
  enabled: boolean;
  effectiveEnabled: boolean;
  valid: true;
  builtIn: false;
  folderName: string;
  manifestPath: string;
}

export interface PluginManifestError {
  folderName: string;
  code:
    | 'ERR_PLUGIN_INVALID_FOLDER'
    | 'ERR_PLUGIN_SYMLINK_ESCAPE'
    | 'ERR_PLUGIN_MISSING_MANIFEST'
    | 'ERR_PLUGIN_FILE_TOO_LARGE'
    | 'ERR_PLUGIN_INVALID_JSON'
    | 'ERR_PLUGIN_VALIDATION_FAILED'
    | 'ERR_PLUGIN_PROMPT_ERROR'
    | 'ERR_PLUGIN_DUPLICATE_ID';
  message: string;
  issues?: string[];
}

export interface PluginsSnapshot {
  globalEnabled: boolean;
  pluginsDir: string;
  builtInSkills: ResearchSkill[];
  plugins: LoadedFolderPlugin[];
  errors: PluginManifestError[];
  allowedTools: readonly PluginAllowedTool[];
  allowedPermissions: readonly PluginAllowedPermission[];
  reloadedAt: string;
}

export class PluginRegistryError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly issues?: string[];

  constructor(statusCode: number, code: string, message: string, issues?: string[]) {
    super(message);
    this.name = 'PluginRegistryError';
    this.statusCode = statusCode;
    this.code = code;
    this.issues = issues;
  }
}

export function getPluginsRoot(override?: string): string {
  return path.resolve(override ?? path.join(getWorkspacesRoot(), 'plugins'));
}

function inferPermissionsFromTools(tools: readonly PluginAllowedTool[]): PluginAllowedPermission[] {
  const perms = new Set<PluginAllowedPermission>();
  for (const tool of tools) {
    switch (tool) {
      case 'search_library':
      case 'list_annotations':
        perms.add('library:read');
        break;
      case 'recall':
      case 'get_matrix':
      case 'get_report':
        perms.add('session:read');
        break;
      case 'read_artifact':
        perms.add('artifacts:read');
        break;
      case 'verify_claim':
      case 'run_forensics':
        perms.add('verification:run');
        break;
      case 'citation_graph':
        perms.add('citation_graph:read');
        break;
    }
  }
  return Array.from(perms);
}

export function getPluginRegistrySettings(): {
  globalEnabled: boolean;
  enabledIds: Record<string, boolean>;
} {
  let globalEnabled = true;
  let enabledIds: Record<string, boolean> = {};
  try {
    const rawGlobal = getAppSetting<boolean>(PLUGIN_SETTING_KEYS.globalEnabled);
    if (typeof rawGlobal === 'boolean') {
      globalEnabled = rawGlobal;
    }
    const rawMap = getAppSetting<Record<string, boolean>>(PLUGIN_SETTING_KEYS.enabledIds);
    if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
      const cleaned: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(rawMap)) {
        if (typeof v === 'boolean') cleaned[k] = v;
      }
      enabledIds = cleaned;
    }
  } catch {
    // Default safely when chats.db is not initialized.
  }
  return { globalEnabled, enabledIds };
}

export function setPluginGlobalEnabled(enabled: boolean): boolean {
  const next = Boolean(enabled);
  setAppSetting(PLUGIN_SETTING_KEYS.globalEnabled, next);
  return next;
}

export function setPluginEnabled(pluginId: string, enabled: boolean): Record<string, boolean> {
  const settings = getPluginRegistrySettings();
  const nextMap: Record<string, boolean> = {
    ...settings.enabledIds,
    [pluginId]: Boolean(enabled),
  };
  setAppSetting(PLUGIN_SETTING_KEYS.enabledIds, nextMap);
  return nextMap;
}

function isConfinedPath(parentRealPath: string, candidateRealPath: string): boolean {
  const normParent = path.resolve(parentRealPath);
  const normCandidate = path.resolve(candidateRealPath);
  return normCandidate === normParent || normCandidate.startsWith(normParent + path.sep);
}

function formatZodIssues(err: z.ZodError): string[] {
  return err.issues.map((issue) => {
    const loc = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
    return `${loc}${issue.message}`;
  });
}

let lastSnapshotCache: PluginsSnapshot | null = null;

export function loadFolderPlugins(options?: { pluginsRoot?: string }): PluginsSnapshot {
  const pluginsDir = getPluginsRoot(options?.pluginsRoot);
  const { globalEnabled, enabledIds } = getPluginRegistrySettings();
  const plugins: LoadedFolderPlugin[] = [];
  const errors: PluginManifestError[] = [];
  const seenIds = new Set<string>(BUILTIN_RESEARCH_SKILLS.map((s) => s.id));
  const seenSlugs = new Set<string>(BUILTIN_RESEARCH_SKILLS.map((s) => s.slug));

  const reloadedAt = new Date().toISOString();

  if (!fs.existsSync(pluginsDir)) {
    const snapshot: PluginsSnapshot = {
      globalEnabled,
      pluginsDir,
      builtInSkills: BUILTIN_RESEARCH_SKILLS,
      plugins,
      errors,
      allowedTools: PLUGIN_ALLOWED_TOOLS,
      allowedPermissions: PLUGIN_ALLOWED_PERMISSIONS,
      reloadedAt,
    };
    if (!options?.pluginsRoot) lastSnapshotCache = snapshot;
    return snapshot;
  }

  let realPluginsRoot: string;
  try {
    realPluginsRoot = fs.realpathSync(pluginsDir);
  } catch (err) {
    errors.push({
      folderName: '.',
      code: 'ERR_PLUGIN_INVALID_FOLDER',
      message: err instanceof Error ? err.message : 'Unable to resolve plugins root directory.',
    });
    const snapshot: PluginsSnapshot = {
      globalEnabled,
      pluginsDir,
      builtInSkills: BUILTIN_RESEARCH_SKILLS,
      plugins,
      errors,
      allowedTools: PLUGIN_ALLOWED_TOOLS,
      allowedPermissions: PLUGIN_ALLOWED_PERMISSIONS,
      reloadedAt,
    };
    if (!options?.pluginsRoot) lastSnapshotCache = snapshot;
    return snapshot;
  }

  const entries = fs.readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const folderName = entry.name;
    if (folderName.startsWith('.')) continue;

    if (!SAFE_PLUGIN_SLUG_RE.test(folderName)) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_INVALID_FOLDER',
        message: `Plugin directory "${folderName}" has an invalid name. Use lowercase letters, numbers, and hyphens only.`,
      });
      continue;
    }

    let pluginDir: string;
    try {
      pluginDir = resolveSafeChildPath(pluginsDir, folderName);
    } catch (err) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
        message: err instanceof Error ? err.message : 'Plugin directory escapes plugins root.',
      });
      continue;
    }

    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(pluginDir);
    } catch {
      continue;
    }

    if (lstat.isSymbolicLink()) {
      try {
        const realTarget = fs.realpathSync(pluginDir);
        if (!isConfinedPath(realPluginsRoot, realTarget)) {
          errors.push({
            folderName,
            code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
            message: `Plugin folder "${folderName}" is a symlink escaping ${pluginsDir}.`,
          });
          continue;
        }
      } catch {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
          message: `Plugin folder "${folderName}" is a broken or unsafe symlink.`,
        });
        continue;
      }
    } else if (!lstat.isDirectory()) {
      continue;
    }

    let realPluginDir: string;
    try {
      realPluginDir = fs.realpathSync(pluginDir);
      if (!isConfinedPath(realPluginsRoot, realPluginDir)) {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
          message: `Resolved plugin directory for "${folderName}" escapes plugins root.`,
        });
        continue;
      }
    } catch {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_INVALID_FOLDER',
        message: `Unable to resolve realpath for plugin "${folderName}".`,
      });
      continue;
    }

    let manifestPath: string;
    try {
      manifestPath = resolveSafeChildPath(pluginDir, 'skill.json');
    } catch (err) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
        message: err instanceof Error ? err.message : 'Invalid manifest path.',
      });
      continue;
    }

    if (!fs.existsSync(manifestPath)) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_MISSING_MANIFEST',
        message: `Missing required skill.json inside "${folderName}".`,
      });
      continue;
    }

    let realManifestPath: string;
    let manifestStat: fs.Stats;
    try {
      manifestStat = fs.statSync(manifestPath);
      realManifestPath = fs.realpathSync(manifestPath);
      if (!isConfinedPath(realPluginDir, realManifestPath)) {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
          message: `skill.json in "${folderName}" resolves outside the plugin directory.`,
        });
        continue;
      }
    } catch (err) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
        message: err instanceof Error ? err.message : 'Unable to validate skill.json containment.',
      });
      continue;
    }

    if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_FILE_TOO_LARGE',
        message: `skill.json in "${folderName}" exceeds ${MAX_MANIFEST_BYTES} byte limit.`,
      });
      continue;
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(fs.readFileSync(realManifestPath, 'utf8'));
    } catch (err) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_INVALID_JSON',
        message: `Invalid JSON in "${folderName}/skill.json": ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    const parsed = PluginManifestSchema.safeParse(rawJson);
    if (!parsed.success) {
      const issues = formatZodIssues(parsed.error);
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_VALIDATION_FAILED',
        message: `Manifest validation failed for "${folderName}": ${issues[0] ?? 'invalid schema'}`,
        issues,
      });
      continue;
    }

    const manifest = parsed.data;
    if (manifest.slug !== folderName) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_VALIDATION_FAILED',
        message: `Manifest slug "${manifest.slug}" must match folder name "${folderName}".`,
      });
      continue;
    }

    if (seenIds.has(manifest.id) || seenSlugs.has(manifest.slug)) {
      errors.push({
        folderName,
        code: 'ERR_PLUGIN_DUPLICATE_ID',
        message: `Plugin id "${manifest.id}" or slug "${manifest.slug}" collides with an existing built-in or loaded plugin.`,
      });
      continue;
    }

    let promptTemplate = manifest.promptTemplate?.trim() ?? '';
    let promptSource: 'inline' | 'file' = 'inline';

    if (manifest.promptFile) {
      let promptPath: string;
      try {
        promptPath = resolveSafeChildPath(pluginDir, manifest.promptFile);
      } catch (err) {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
          message: err instanceof Error ? err.message : `promptFile "${manifest.promptFile}" escapes plugin directory.`,
        });
        continue;
      }

      if (!fs.existsSync(promptPath)) {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_PROMPT_ERROR',
          message: `Declared promptFile "${manifest.promptFile}" was not found in "${folderName}".`,
        });
        continue;
      }

      let realPromptPath: string;
      let promptStat: fs.Stats;
      try {
        promptStat = fs.statSync(promptPath);
        realPromptPath = fs.realpathSync(promptPath);
        if (!isConfinedPath(realPluginDir, realPromptPath)) {
          errors.push({
            folderName,
            code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
            message: `promptFile "${manifest.promptFile}" in "${folderName}" resolves outside the plugin directory.`,
          });
          continue;
        }
      } catch (err) {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_SYMLINK_ESCAPE',
          message: err instanceof Error ? err.message : 'Unable to validate promptFile containment.',
        });
        continue;
      }

      if (!promptStat.isFile() || promptStat.size > MAX_PROMPT_BYTES) {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_FILE_TOO_LARGE',
          message: `promptFile "${manifest.promptFile}" exceeds ${MAX_PROMPT_BYTES} byte limit.`,
        });
        continue;
      }

      promptTemplate = fs.readFileSync(realPromptPath, 'utf8').trim();
      if (!promptTemplate) {
        errors.push({
          folderName,
          code: 'ERR_PLUGIN_PROMPT_ERROR',
          message: `promptFile "${manifest.promptFile}" in "${folderName}" is empty.`,
        });
        continue;
      }
      promptSource = 'file';
    }

    const dedupedTools = Array.from(new Set(manifest.allowedTools));
    const permissions = manifest.permissions
      ? Array.from(new Set(manifest.permissions))
      : inferPermissionsFromTools(dedupedTools);
    const enabled = enabledIds[manifest.id] !== undefined ? enabledIds[manifest.id] : true;

    seenIds.add(manifest.id);
    seenSlugs.add(manifest.slug);

    plugins.push({
      id: manifest.id,
      slug: manifest.slug,
      version: manifest.version,
      title: manifest.title,
      description: manifest.description,
      category: manifest.category,
      badge: manifest.badge ?? 'Plugin',
      promptTemplate,
      promptSource,
      ...(manifest.promptFile ? { promptFile: manifest.promptFile } : {}),
      allowedTools: dedupedTools,
      permissions,
      recommendedMode: manifest.recommendedMode,
      ...(manifest.inputSchema ? { inputSchema: manifest.inputSchema } : {}),
      enabled,
      effectiveEnabled: globalEnabled && enabled,
      valid: true,
      builtIn: false,
      folderName,
      manifestPath: path.relative(pluginsDir, manifestPath).replace(/\\/g, '/'),
    });
  }

  const snapshot: PluginsSnapshot = {
    globalEnabled,
    pluginsDir,
    builtInSkills: BUILTIN_RESEARCH_SKILLS,
    plugins,
    errors,
    allowedTools: PLUGIN_ALLOWED_TOOLS,
    allowedPermissions: PLUGIN_ALLOWED_PERMISSIONS,
    reloadedAt,
  };
  if (!options?.pluginsRoot) lastSnapshotCache = snapshot;
  return snapshot;
}

export function reloadPlugins(options?: { pluginsRoot?: string }): PluginsSnapshot {
  return loadFolderPlugins(options);
}

export function getCachedPluginsSnapshot(options?: { pluginsRoot?: string }): PluginsSnapshot {
  if (!options?.pluginsRoot && lastSnapshotCache) {
    return lastSnapshotCache;
  }
  return loadFolderPlugins(options);
}

export function createFolderPlugin(
  rawInput: unknown,
  options?: { pluginsRoot?: string },
): LoadedFolderPlugin {
  const parsed = CreatePluginInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const issues = formatZodIssues(parsed.error);
    throw new PluginRegistryError(
      400,
      'ERR_PLUGIN_VALIDATION_FAILED',
      `Invalid plugin definition: ${issues[0] ?? 'schema validation failed'}`,
      issues,
    );
  }

  const input = parsed.data;
  const pluginId = input.id ?? `plugin-${input.slug}`;
  if (BUILTIN_RESEARCH_SKILLS.some((s) => s.id === pluginId || s.slug === input.slug)) {
    throw new PluginRegistryError(
      409,
      'ERR_PLUGIN_DUPLICATE_ID',
      `Plugin id "${pluginId}" or slug "${input.slug}" conflicts with a built-in research skill.`,
    );
  }

  const pluginsDir = getPluginsRoot(options?.pluginsRoot);
  fs.mkdirSync(pluginsDir, { recursive: true });
  const pluginDir = resolveSafeChildPath(pluginsDir, input.slug);
  if (fs.existsSync(pluginDir)) {
    throw new PluginRegistryError(
      409,
      'ERR_PLUGIN_EXISTS',
      `A plugin folder named "${input.slug}" already exists.`,
    );
  }

  const dedupedTools = Array.from(new Set(input.allowedTools));
  const permissions = input.permissions
    ? Array.from(new Set(input.permissions))
    : inferPermissionsFromTools(dedupedTools);

  const manifest: PluginManifest = {
    id: pluginId,
    slug: input.slug,
    version: input.version,
    title: input.title,
    description: input.description,
    category: input.category,
    badge: input.badge ?? 'Plugin',
    ...(input.savePromptAsFile ? { promptFile: 'prompt.md' } : { promptTemplate: input.promptTemplate }),
    allowedTools: dedupedTools,
    permissions,
    recommendedMode: input.recommendedMode,
    ...(input.inputSchema ? { inputSchema: input.inputSchema } : {}),
  };

  // Validate final manifest strictly before writing to disk.
  const manifestCheck = PluginManifestSchema.safeParse(manifest);
  if (!manifestCheck.success) {
    const issues = formatZodIssues(manifestCheck.error);
    throw new PluginRegistryError(
      400,
      'ERR_PLUGIN_VALIDATION_FAILED',
      `Generated manifest failed validation: ${issues[0] ?? 'invalid manifest'}`,
      issues,
    );
  }

  fs.mkdirSync(pluginDir, { recursive: true });
  if (input.savePromptAsFile) {
    atomicWriteFileSyncWithRetry(resolveSafeChildPath(pluginDir, 'prompt.md'), `${input.promptTemplate.trim()}\n`);
  }
  atomicWriteFileSyncWithRetry(
    resolveSafeChildPath(pluginDir, 'skill.json'),
    `${JSON.stringify(manifestCheck.data, null, 2)}\n`,
  );

  const snapshot = loadFolderPlugins(options);
  const created = snapshot.plugins.find((p) => p.id === pluginId || p.slug === input.slug);
  if (!created) {
    throw new PluginRegistryError(
      500,
      'ERR_PLUGIN_LOAD_FAILED',
      `Plugin "${input.slug}" was written but failed to reload.`,
    );
  }
  return created;
}

export function deleteFolderPlugin(
  idOrSlug: string,
  options?: { pluginsRoot?: string },
): { deletedId: string; deletedSlug: string } {
  const clean = idOrSlug.trim();
  if (!clean) {
    throw new PluginRegistryError(400, 'ERR_PLUGIN_INVALID_ID', 'Plugin ID must be non-empty.');
  }
  if (BUILTIN_RESEARCH_SKILLS.some((s) => s.id === clean || s.slug === clean)) {
    throw new PluginRegistryError(
      400,
      'ERR_PLUGIN_BUILTIN_PROTECTED',
      `Built-in research skill "${clean}" cannot be deleted.`,
    );
  }

  const snapshot = loadFolderPlugins(options);
  const target = snapshot.plugins.find((p) => p.id === clean || p.slug === clean);
  if (!target) {
    throw new PluginRegistryError(404, 'ERR_PLUGIN_NOT_FOUND', `Plugin "${clean}" was not found.`);
  }

  const pluginsDir = getPluginsRoot(options?.pluginsRoot);
  const realPluginsRoot = fs.realpathSync(pluginsDir);
  const pluginDir = resolveSafeChildPath(pluginsDir, target.folderName);
  const realPluginDir = fs.realpathSync(pluginDir);
  if (!isConfinedPath(realPluginsRoot, realPluginDir) || realPluginDir === realPluginsRoot) {
    throw new PluginRegistryError(
      400,
      'ERR_PLUGIN_SYMLINK_ESCAPE',
      `Refusing to delete path outside plugins root: "${target.folderName}".`,
    );
  }

  fs.rmSync(realPluginDir, { recursive: true, force: true });

  const settings = getPluginRegistrySettings();
  if (target.id in settings.enabledIds) {
    const nextMap = { ...settings.enabledIds };
    delete nextMap[target.id];
    setAppSetting(PLUGIN_SETTING_KEYS.enabledIds, nextMap);
  }

  loadFolderPlugins(options);
  return { deletedId: target.id, deletedSlug: target.slug };
}
