import type { FunctionDeclaration } from '@google/genai';
import { Type } from '../genaiTypes';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { checkSessionBudgetOrThrow } from '../costLedger';
import type {
  DelegationContextAttachment,
  ModelSelection,
  SubagentSource,
  ThreadId,
} from './types';

export const MIN_DELEGATED_TASKS = 1;
export const MAX_DELEGATED_TASKS = 150;

export interface DelegateTaskItemInput {
  readonly prompt: string;
  readonly objective?: string;
  readonly title?: string;
  readonly role?: string;
  readonly wavePhase?: string;
  readonly attachedContext?: ReadonlyArray<DelegationContextAttachment>;
  readonly interactive?: boolean;
  /** Optional `@model` or `provider:model` override for this specific child thread. */
  readonly model?: string;
  readonly thinkingLevel?: string;
}

export interface DelegateTaskToolArgs {
  readonly parentThreadId: ThreadId;
  readonly councilId: string;
  readonly budgetCapUsd?: number | null;
  readonly defaultModelSelection: ModelSelection;
  /** Array of 1..150 delegated task specs. */
  readonly tasks: ReadonlyArray<DelegateTaskItemInput>;
  /** Optional default `@model` override applied to tasks that do not specify their own. */
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly role?: string;
  readonly wavePhase?: string;
  readonly source?: SubagentSource;
  readonly interactive?: boolean;
  readonly attachedContext?: ReadonlyArray<DelegationContextAttachment>;
}

export interface DelegateTaskPlanItem {
  readonly index: number;
  readonly title: string;
  readonly role: string;
  readonly prompt: string;
  readonly objective: string;
  readonly wavePhase: string;
  readonly source: SubagentSource;
  readonly interactive: boolean;
  readonly attachedContext: ReadonlyArray<DelegationContextAttachment>;
  readonly modelSelection: ModelSelection;
  /** Strictly null for read-only research subagents (ZERO Git worktree overhead). */
  readonly worktreePath: null;
}

export interface DelegateTaskToolResult {
  readonly parentThreadId: ThreadId;
  readonly councilId: string;
  readonly spawnedCount: number;
  readonly worktreeOverhead: false;
  readonly childThreadIds: Array<ThreadId>;
  readonly tasks: Array<{
    readonly threadId: ThreadId;
    readonly title: string;
    readonly model: string;
    readonly instanceId: string;
    readonly worktreePath: null;
  }>;
}

/**
 * Resolves an optional `@model` mention (e.g. `@openai:gpt-4o-mini`, `@claude-haiku-4-5`,
 * or bare `gemini-3.1-flash-lite`) into a clean `ModelSelection`.
 */
export function resolveDelegatedModelSelection(
  rawOverride: string | undefined,
  fallback: ModelSelection,
  thinkingLevel?: string,
): ModelSelection {
  const cleaned = rawOverride?.trim().replace(/^@+/, '').trim();
  if (!cleaned) {
    return thinkingLevel ? { ...fallback, thinkingLevel } : fallback;
  }
  const provider = getProviderFromModelId(cleaned);
  return {
    instanceId: `byok:${provider}`,
    provider,
    model: cleaned,
    ...(thinkingLevel ? { thinkingLevel } : fallback.thinkingLevel ? { thinkingLevel: fallback.thinkingLevel } : {}),
  };
}

/**
 * Extracts an inline leading `@model` token from a task prompt if present
 * (e.g., `"@openai:gpt-4o-mini Analyze trial NCT123"`).
 */
export function parseInlineModelMention(prompt: string): {
  readonly model?: string;
  readonly cleanedPrompt: string;
} {
  const trimmed = prompt.trim();
  const match = /^@([a-zA-Z0-9][a-zA-Z0-9._:/-]{1,96})\s+([\s\S]+)$/.exec(trimmed);
  if (!match) return { cleanedPrompt: trimmed };
  const token = match[1]!;
  // Treat token as a model mention only if it looks like a model ID or provider:model.
  if (
    token.includes(':') ||
    token.includes('/') ||
    /^(gemini|gpt|o[134]|claude|deepseek|llama|mistral|qwen|grok|sonar|subq|coarena|crowllm)/i.test(
      token,
    )
  ) {
    return { model: token, cleanedPrompt: match[2]!.trim() };
  }
  return { cleanedPrompt: trimmed };
}

export function buildDelegateTaskPlan(input: DelegateTaskToolArgs): Array<DelegateTaskPlanItem> {
  if (!Array.isArray(input.tasks)) {
    throw new Error('delegate_task requires a tasks array.');
  }
  if (input.tasks.length < MIN_DELEGATED_TASKS || input.tasks.length > MAX_DELEGATED_TASKS) {
    throw new Error(
      `delegate_task accepts between ${MIN_DELEGATED_TASKS} and ${MAX_DELEGATED_TASKS} tasks (got ${input.tasks.length}).`,
    );
  }

  // Enforce hard USD budget circuit breaker before spawning any child threads.
  checkSessionBudgetOrThrow(input.councilId, input.budgetCapUsd ?? undefined);

  return input.tasks.map((task, idx) => {
    const rawPrompt = String(task?.prompt ?? '').trim();
    if (!rawPrompt) {
      throw new Error(`delegate_task task[${idx}] must have a non-empty prompt.`);
    }
    const parsed = parseInlineModelMention(rawPrompt);
    const chosenOverride = task.model ?? parsed.model ?? input.model;
    const modelSelection = resolveDelegatedModelSelection(
      chosenOverride,
      input.defaultModelSelection,
      task.thinkingLevel ?? input.thinkingLevel,
    );
    const title = task.title?.trim() || `Subagent ${idx + 1}: ${parsed.cleanedPrompt.slice(0, 48)}`;
    const objective = task.objective?.trim() || parsed.cleanedPrompt.slice(0, 240);
    const wavePhase = task.wavePhase?.trim() || input.wavePhase?.trim() || 'Delegate';
    const source: SubagentSource = input.source ?? 'delegate_task';
    const interactive = task.interactive ?? input.interactive ?? true;
    const attachedContext = [
      ...(input.attachedContext ?? []),
      ...(task.attachedContext ?? []),
    ];
    return {
      index: idx,
      title,
      role: task.role?.trim() || input.role?.trim() || 'researcher',
      prompt: parsed.cleanedPrompt,
      objective,
      wavePhase,
      source,
      interactive,
      attachedContext,
      modelSelection,
      worktreePath: null,
    };
  });
}

export const DELEGATE_TASK_DECLARATION: FunctionDeclaration = {
  name: 'delegate_task',
  description:
    'Spawn 1 to 150 parallel read-only BYOK research child threads (zero Git worktree overhead) with optional per-task @model overrides. All children share the parent session budget circuit breaker and cancel automatically if the parent thread is interrupted.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      model: {
        type: Type.STRING,
        description:
          'Optional default @model override for all spawned child threads (e.g. "openai:gpt-4o-mini" or "@gemini-3.1-flash-lite").',
      },
      role: {
        type: Type.STRING,
        description: 'Default research role for child threads (e.g. "researcher", "verifier", "extractor").',
      },
      tasks: {
        type: Type.ARRAY,
        description: '1 to 150 independent read-only research subtasks to execute in parallel.',
        items: {
          type: Type.OBJECT,
          properties: {
            prompt: {
              type: Type.STRING,
              description: 'Focused research prompt for this child thread (supports leading @model mention).',
            },
            title: { type: Type.STRING, description: 'Optional short display title.' },
            model: { type: Type.STRING, description: 'Optional per-task @model override.' },
            role: { type: Type.STRING, description: 'Optional per-task role.' },
          },
          required: ['prompt'],
        },
      },
    },
    required: ['tasks'],
  },
};
