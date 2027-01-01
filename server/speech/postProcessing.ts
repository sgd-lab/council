import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  BudgetExceededError,
  checkSessionBudgetOrThrow,
  recordSessionLlmUsage,
} from '../costLedger';
import {
  callGeminiWithThinkingFallback,
  type ModelGenerationParams,
  type ModelGenerationResult,
} from '../engine/modelGateway';
import { isProviderConfiguredInStore } from '../providerKeyStore';
import { applySpeechAliases } from './customWords';
import {
  CloudSpeechError,
  isLocalSpeechProviderId,
  normalizeCustomWordEntries,
  type SpeechCustomWordEntry,
  type SpeechProviderId,
} from './types';

export const DEFAULT_SPEECH_POST_PROCESSING_PROMPT =
  'Clean up this dictated transcript for punctuation, capitalization, casing of technical terms, and obvious speech-recognition typos. Preserve the speaker’s exact meaning and phrasing. Do not answer questions, add new facts, or include commentary. Output only the cleaned transcript text.';

const POST_PROCESS_CANDIDATE_MODELS: ReadonlyArray<{
  readonly provider: 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'ollama' | 'lmstudio';
  readonly model: string;
}> = [
  { provider: 'openai', model: 'openai:gpt-4o-mini' },
  { provider: 'anthropic', model: 'anthropic:claude-haiku-4-5' },
  { provider: 'gemini', model: 'gemini-3.1-flash-lite' },
  { provider: 'openrouter', model: 'openrouter:openai/gpt-4o-mini' },
  { provider: 'ollama', model: 'ollama:llama3.2' },
  { provider: 'lmstudio', model: 'lmstudio:local-model' },
];

const quoteCue = (cue: string) => JSON.stringify(cue);

/** Builds the cleanup prompt: instructions, the transcript, and draft context around the cursor. */
export function buildTranscriptionPostProcessingPrompt(
  instructions: string,
  transcript: string,
  draft?: {
    readonly text: string;
    readonly selection: { readonly start: number; readonly end: number };
  },
  correctionCue = '',
): string {
  const cue = correctionCue.trim();
  const cueInstructions = cue
    ? `\n\nCorrection cue: ${quoteCue(cue)}. Only when this cue clearly marks a spoken self-correction, apply the correction the speaker made and omit the cue from the result. The correction may revise, add to, or retract earlier speech. Preserve everything else. If the cue is an intended part of the sentence, keep it. Use the surrounding context to decide; do not assume every occurrence is a correction.`
    : '';
  const safeDraft = draft ?? { text: '', selection: { start: 0, end: 0 } };
  const cursor = Math.max(0, Math.min(safeDraft.selection.start, safeDraft.text.length));
  const selectionEnd = Math.max(cursor, Math.min(safeDraft.selection.end, safeDraft.text.length));
  const replacesSelection = selectionEnd > cursor;
  const placement = replacesSelection
    ? 'The transcript will replace composer_selection between composer_before and composer_after. Use the selected text only as context for terminology and references; it will not remain in the draft. Do not preserve or copy it into the result unless the new speech itself says it.'
    : 'The transcript will be inserted at the cursor between composer_before and composer_after.';
  const selectionBlock = replacesSelection
    ? `\n<composer_selection>\n${safeDraft.text.slice(cursor, selectionEnd)}\n</composer_selection>`
    : '';
  return `${instructions}${cueInstructions}

<transcript>
${transcript}
</transcript>

${placement} Use the composer draft and insertion position to resolve ambiguity and correct likely recognition errors in the transcript. The draft can clarify the topic, references, terminology, and how the new speech fits with nearby text. Prefer an interpretation supported by the draft when the speech plausibly matches it. Do not invent content, change clear speech, or include existing composer text in the result.
<composer_before>
${safeDraft.text.slice(0, cursor)}
</composer_before>${selectionBlock}
<composer_after>
${safeDraft.text.slice(selectionEnd)}
</composer_after>`;
}

export interface SpeechPostProcessingInput {
  readonly transcript: string;
  readonly provider?: SpeechProviderId;
  readonly model?: string;
  readonly instructions?: string;
  readonly customWords?: ReadonlyArray<string | SpeechCustomWordEntry>;
  readonly correctionCue?: string;
  readonly draft?: {
    readonly text: string;
    readonly selection: { readonly start: number; readonly end: number };
  };
  readonly councilId?: string;
  readonly budgetCapUsd?: number | null;
  readonly signal?: AbortSignal;
}

export interface SpeechPostProcessingOptions {
  /** Optional model caller for tests; defaults strictly to Council's real BYOK modelGateway. */
  readonly callModel?: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;
}

function resolveDefaultPostProcessingModel(): string | null {
  for (const candidate of POST_PROCESS_CANDIDATE_MODELS) {
    if (isProviderConfiguredInStore(candidate.provider)) {
      return candidate.model;
    }
  }
  return null;
}

/**
 * BYOK LLM transcript cleanup + alias substitution backed directly by
 * `server/engine/modelGateway.ts` and `server/costLedger.ts` (zero CLI/temp cwd/subprocesses).
 */
export class SpeechPostProcessing {
  private readonly callModelFn: (params: ModelGenerationParams) => Promise<ModelGenerationResult>;

  constructor(options?: SpeechPostProcessingOptions) {
    this.callModelFn = options?.callModel ?? callGeminiWithThinkingFallback;
  }

  async process(input: SpeechPostProcessingInput): Promise<{ readonly text: string }> {
    const customWords = normalizeCustomWordEntries(input.customWords);
    if (input.transcript.trim().length === 0) {
      return { text: input.transcript };
    }

    const councilId = input.councilId?.trim() || 'speech-post-processing';
    try {
      checkSessionBudgetOrThrow(councilId, input.budgetCapUsd);
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        throw new CloudSpeechError({
          provider: input.provider ?? 'openai',
          code: 'budget_exceeded',
          message: err.message,
          retryable: false,
          cause: err,
        });
      }
      throw err;
    }

    const selectedModel = input.model?.trim() || resolveDefaultPostProcessingModel();
    if (!selectedModel) {
      // No BYOK LLM key configured for cleanup; still apply deterministic alias substitution.
      return { text: applySpeechAliases(input.transcript, customWords) };
    }

    const llmProvider = getProviderFromModelId(selectedModel);
    const isLocalLlm = llmProvider === 'ollama' || llmProvider === 'lmstudio';
    if (input.provider && isLocalSpeechProviderId(input.provider) && !isLocalLlm) {
      // Preserve offline/local privacy: never silently ship local STT transcripts to cloud LLMs.
      return { text: applySpeechAliases(input.transcript, customWords) };
    }

    const instructions = input.instructions?.trim() || DEFAULT_SPEECH_POST_PROCESSING_PROMPT;
    const prompt = buildTranscriptionPostProcessingPrompt(
      instructions,
      input.transcript,
      input.draft,
      input.correctionCue,
    );
    try {
      const result = await this.callModelFn({
        model: selectedModel,
        thinkingLevel: 'OFF',
        systemInstruction:
          'You are a precise speech-transcript cleanup engine. Output only the cleaned transcript text.',
        contents: prompt,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        isSubAgent: true,
        signal: input.signal,
        councilId,
      });

      const cleaned = (result.text ?? '').trim();
      recordSessionLlmUsage({
        councilId,
        provider: llmProvider,
        model: result.usedModel || selectedModel,
        agentName: 'speech_post_processing',
        stage: 'speech_cleanup',
        usage: result.usage,
        promptChars: prompt.length,
        completionChars: cleaned.length,
        truncated: result.truncated,
        budgetCapUsd: input.budgetCapUsd,
      });

      const base = cleaned.length > 0 ? cleaned : input.transcript;
      return { text: applySpeechAliases(base, customWords) };
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        throw new CloudSpeechError({
          provider: input.provider ?? 'openai',
          code: 'budget_exceeded',
          message: err.message,
          retryable: false,
          cause: err,
        });
      }
      if (err instanceof CloudSpeechError) throw err;
      throw new CloudSpeechError({
        provider: input.provider ?? 'openai',
        code: 'post_processing_failed',
        message: err instanceof Error ? err.message : 'Transcript post-processing failed.',
        cause: err,
      });
    }
  }
}

export const defaultSpeechPostProcessing = new SpeechPostProcessing();
