import React, { memo } from 'react';
import { ModelStackIcon, type CouncilIconProps } from './CouncilIcons';

/** OpenAI geometric 6-petal blossom mark */
export const OpenAIIcon = memo(function OpenAIIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M12 3.2a4.3 4.3 0 0 1 3.7 2.1l-3.7 2.1V3.2Z" fill="currentColor" fillOpacity="0.12" />
      <path d="M15.7 5.3a4.3 4.3 0 0 1 3.7 6.4l-3.7-2.1V5.3Z" />
      <path d="M19.4 11.7a4.3 4.3 0 0 1-3.7 6.5v-4.3l3.7-2.2Z" />
      <path d="M15.7 18.2a4.3 4.3 0 0 1-7.4 0l3.7-2.1 3.7 2.1Z" />
      <path d="M8.3 18.2a4.3 4.3 0 0 1-3.7-6.5l3.7 2.2v4.3Z" />
      <path d="M4.6 11.7a4.3 4.3 0 0 1 3.7-6.4v4.3l-3.7 2.1Z" />
      <polygon points="12 9.4 14.3 10.7 14.3 13.3 12 14.6 9.7 13.3 9.7 10.7" fill="currentColor" fillOpacity="0.14" />
    </svg>
  );
});

/** Anthropic / Claude sunburst star mark */
export const ClaudeIcon = memo(function ClaudeIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M12 3.2v5.4" />
      <path d="M12 15.4v5.4" />
      <path d="M3.2 12h5.4" />
      <path d="M15.4 12h5.4" />
      <path d="m5.8 5.8 3.8 3.8" />
      <path d="m14.4 14.4 3.8 3.8" />
      <path d="m18.2 5.8-3.8 3.8" />
      <path d="m9.6 14.4-3.8 3.8" />
      <circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none" />
    </svg>
  );
});

/** Google Gemini Labs conical lab flask + four-point spark */
export const GeminiLabsIcon = memo(function GeminiLabsIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M9.5 3.5h5" />
      <path d="M10.5 3.5v5.2L5.3 17.8a1.9 1.9 0 0 0 1.65 2.85h10.1a1.9 1.9 0 0 0 1.65-2.85l-5.2-9.1V3.5" />
      <path d="M7.4 15.2h9.2l1.6 2.8a1 1 0 0 1-.86 1.5H6.66a1 1 0 0 1-.86-1.5l1.6-2.8Z" fill="currentColor" fillOpacity="0.18" stroke="none" />
      <path d="M17.8 4.2c.25 1.15.8 1.7 1.95 1.95-1.15.25-1.7.8-1.95 1.95-.25-1.15-.8-1.7-1.95-1.95 1.15-.25 1.7-.8 1.95-1.95Z" fill="currentColor" stroke="none" />
    </svg>
  );
});

/** xAI / Grok diagonal slash mark */
export const XaiIcon = memo(function XaiIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="m4.5 19.5 15-15" />
      <path d="m5.5 5.5 5 5.5" />
      <path d="m13.5 13 5 6.5" />
    </svg>
  );
});

/** DeepSeek prism wave mark */
export const DeepSeekIcon = memo(function DeepSeekIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M4 13.5c2.2-4.8 6.8-7.5 11.5-6.5 2.4.5 4 2.2 4.5 4.2-2.2 4.8-6.8 7.5-11.5 6.5-2.4-.5-4-2.2-4.5-4.2Z" fill="currentColor" fillOpacity="0.12" />
      <circle cx="14.5" cy="11" r="1.4" fill="currentColor" stroke="none" />
      <path d="M4 13.5 2.5 10.5M4 13.5 2.5 16.5" />
    </svg>
  );
});

/** Mistral geometric M-blocks */
export const MistralIcon = memo(function MistralIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <rect x="3.5" y="5" width="3.5" height="3.5" rx="0.5" />
      <rect x="17" y="5" width="3.5" height="3.5" rx="0.5" />
      <rect x="3.5" y="9.5" width="7" height="3.5" rx="0.5" fillOpacity="0.82" />
      <rect x="13.5" y="9.5" width="7" height="3.5" rx="0.5" fillOpacity="0.82" />
      <rect x="3.5" y="14" width="17" height="3.5" rx="0.5" fillOpacity="0.65" />
      <rect x="3.5" y="18.5" width="3.5" height="2" rx="0.4" />
      <rect x="10.25" y="18.5" width="3.5" height="2" rx="0.4" />
      <rect x="17" y="18.5" width="3.5" height="2" rx="0.4" />
    </svg>
  );
});

/** Meta / Llama infinity loop */
export const MetaLlamaIcon = memo(function MetaLlamaIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M6.8 16.5c-2.2 0-3.3-1.8-3.3-4.2 0-2.7 1.6-5.3 3.7-5.3 2 0 3.3 1.7 4.8 4.4 1.5-2.7 2.8-4.4 4.8-4.4 2.1 0 3.7 2.6 3.7 5.3 0 2.4-1.1 4.2-3.3 4.2-1.9 0-3.3-1.6-5.2-4.5-1.9 2.9-3.3 4.5-5.2 4.5Z" />
    </svg>
  );
});

/** Ollama local node mark */
export const OllamaIcon = memo(function OllamaIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M8.5 9V5.2a1.2 1.2 0 0 1 2.2-.6L12 7l1.3-2.4a1.2 1.2 0 0 1 2.2.6V9" />
      <rect x="6.5" y="9" width="11" height="10.5" rx="4.5" fill="currentColor" fillOpacity="0.12" />
      <circle cx="10" cy="13.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="14" cy="13.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
});

/** OpenRouter multi-route mark */
export const OpenRouterIcon = memo(function OpenRouterIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M4 12h4.5l4-5.5H19" />
      <path d="M8.5 12l4 5.5H19" />
      <path d="m16.5 4.2 2.5 2.3-2.5 2.3" />
      <path d="m16.5 15.2 2.5 2.3-2.5 2.3" />
    </svg>
  );
});

/** Perplexity prism mark */
export const PerplexityIcon = memo(function PerplexityIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <path d="M12 3v18" />
      <path d="M6.5 6.5 12 12l5.5-5.5" />
      <path d="M5 10.5h14v7.5l-7-4-7 4v-7.5Z" fill="currentColor" fillOpacity="0.1" />
    </svg>
  );
});

/** Cohere twin-orb glyph */
export const CohereIcon = memo(function CohereIcon({ className = 'w-4 h-4', size, ...props }: CouncilIconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" width={size} height={size} className={className} aria-hidden="true" {...props}>
      <rect x="4" y="6" width="12.5" height="6.5" rx="3.25" fill="currentColor" fillOpacity="0.14" />
      <circle cx="8" cy="16.5" r="2.5" />
      <rect x="13" y="14" width="7" height="5" rx="2.5" />
    </svg>
  );
});

export interface ProviderBrandIconProps extends CouncilIconProps {
  provider?: string | null;
  modelId?: string | null;
}

export function resolveProviderFamily(provider?: string | null, modelId?: string | null): string {
  const p = (provider ?? '').toLowerCase();
  const m = (modelId ?? '').toLowerCase();
  const combined = `${p} ${m}`;
  if (combined.includes('openai') || /\b(gpt-|o1|o3|o4|chatgpt)/.test(m)) return 'openai';
  if (combined.includes('anthropic') || combined.includes('claude')) return 'anthropic';
  if (combined.includes('google') || combined.includes('gemini') || combined.includes('gemma')) return 'gemini';
  if (combined.includes('xai') || combined.includes('grok')) return 'xai';
  if (combined.includes('deepseek')) return 'deepseek';
  if (combined.includes('mistral') || combined.includes('mixtral') || combined.includes('codestral')) return 'mistral';
  if (combined.includes('meta') || combined.includes('llama')) return 'meta';
  if (combined.includes('ollama') || combined.includes('local')) return 'ollama';
  if (combined.includes('openrouter')) return 'openrouter';
  if (combined.includes('perplexity') || combined.includes('sonar')) return 'perplexity';
  if (combined.includes('cohere') || combined.includes('command-r')) return 'cohere';
  return 'generic';
}

export const ProviderBrandIcon = memo(function ProviderBrandIcon({
  provider,
  modelId,
  className = 'w-4 h-4',
  size,
  ...props
}: ProviderBrandIconProps) {
  const family = resolveProviderFamily(provider, modelId);
  switch (family) {
    case 'openai':
      return <OpenAIIcon className={className} size={size} {...props} />;
    case 'anthropic':
      return <ClaudeIcon className={className} size={size} {...props} />;
    case 'gemini':
      return <GeminiLabsIcon className={className} size={size} {...props} />;
    case 'xai':
      return <XaiIcon className={className} size={size} {...props} />;
    case 'deepseek':
      return <DeepSeekIcon className={className} size={size} {...props} />;
    case 'mistral':
      return <MistralIcon className={className} size={size} {...props} />;
    case 'meta':
      return <MetaLlamaIcon className={className} size={size} {...props} />;
    case 'ollama':
      return <OllamaIcon className={className} size={size} {...props} />;
    case 'openrouter':
      return <OpenRouterIcon className={className} size={size} {...props} />;
    case 'perplexity':
      return <PerplexityIcon className={className} size={size} {...props} />;
    case 'cohere':
      return <CohereIcon className={className} size={size} {...props} />;
    default:
      return <ModelStackIcon className={className} size={size} {...props} />;
  }
});
