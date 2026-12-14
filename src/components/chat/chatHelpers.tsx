import { useState } from 'react';
import { FileText, Image as ImageIcon } from 'lucide-react';
import type { ProviderRoutingMode } from '../../council/types';
import {
  getAllResearchSkills,
  type ResearchSkill,
} from '../../council/researchSkills';
import {
  formatEffortLabel,
  type ReasoningSupport,
} from '../../council/reasoningSupport';
import { councilClient, type LibraryDocument } from '../../council/client';
import type { SelectOption } from '../CustomSelect';
import type { ChatPaneSkillInput } from './types';

export const LARGE_PASTE_THRESHOLD = 2500;

export function formatCompactTimestamp(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}${mm}${ss}`;
}

export function getImageExtension(mimeType: string): string {
  const t = mimeType.toLowerCase();
  if (t.includes('jpeg') || t.includes('jpg')) return '.jpg';
  if (t.includes('webp')) return '.webp';
  if (t.includes('gif')) return '.gif';
  if (t.includes('svg')) return '.svg';
  return '.png';
}

export function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const rawFiles: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) rawFiles.push(f);
      }
    }
  }
  if (rawFiles.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    rawFiles.push(...Array.from(clipboardData.files));
  }
  if (rawFiles.length === 0) return [];

  const stamp = formatCompactTimestamp();
  return rawFiles.map((file, idx) => {
    const trimmedName = (file.name || '').trim();
    const isGenericImage =
      file.type.startsWith('image/') &&
      (!trimmedName ||
        /^image\.(png|jpe?g|webp|gif|svg)$/i.test(trimmedName) ||
        /^blob$/i.test(trimmedName));
    if (isGenericImage) {
      const ext = getImageExtension(file.type);
      const suffix = rawFiles.length > 1 ? `-${idx + 1}` : '';
      return new File([file], `pasted-image-${stamp}${suffix}${ext}`, {
        type: file.type || 'image/png',
        lastModified: Date.now(),
      });
    }
    return file;
  });
}

export function isImageDocument(doc?: LibraryDocument | null): boolean {
  if (!doc) return false;
  if (doc.kind === 'image') return true;
  if (doc.mimeType?.toLowerCase().startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|svg)$/i.test(doc.filename || '');
}

export function ScopedDocBadgeIcon({ doc }: { doc?: LibraryDocument }) {
  const [imgFailed, setImgFailed] = useState(false);
  if (doc && isImageDocument(doc)) {
    if (!imgFailed) {
      return (
        <img
          src={councilClient.getLibraryFileUrl(doc.id)}
          alt=""
          onError={() => setImgFailed(true)}
          className="w-4 h-4 rounded object-cover shrink-0 border border-accent/20"
        />
      );
    }
    return <ImageIcon className="w-3 h-3 shrink-0" aria-hidden="true" />;
  }
  return <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />;
}

export const STARTER_PROMPTS = [
  {
    index: '01',
    label: 'Energy & Nuclear SMRs',
    prompt:
      'Compare 2026–2030 hyperscale AI power demand, transmission queue bottlenecks, flexible compute load shifting, and commercial SMR timelines across North America and Europe.',
  },
  {
    index: '02',
    label: 'Solid-State Batteries',
    prompt:
      'Investigate 2026 commercial solid-state EV battery manufacturing readiness across Toyota, QuantumScape, and CATL, covering cathode chemistry, pack $/kWh economics, and 2027–2030 supply chain risks.',
  },
  {
    index: '03',
    label: 'Autonomous Logistics',
    prompt:
      'Analyze 2026 autonomous freight trucking and warehouse robotics deployment: regulatory approvals, unit economics per mile, sensor stack trade-offs, and labor market effects.',
  },
];

export const PROVIDER_SHORT_LABEL: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  custom: 'Custom',
  subq: 'SubQ',
  coarena: 'Coarena',
  crowllm: 'CrowLLM',
};

export function formatModelBadge(modelId?: string | null): string {
  if (!modelId) return 'Default';
  const raw = modelId.trim();
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    const prov = raw.slice(0, colonIdx).toLowerCase();
    const rest = raw.slice(colonIdx + 1);
    const shortName = rest.includes('/') ? rest.slice(rest.lastIndexOf('/') + 1) : rest;
    const provLabel = PROVIDER_SHORT_LABEL[prov] ?? prov;
    return `${provLabel} · ${shortName}`;
  }
  if (/^gemini-/i.test(raw)) {
    return raw
      .replace(/^gemini-/i, 'Gemini ')
      .replace(/-preview$/i, '')
      .replace(/-/g, ' ')
      .replace(/\b([a-z])/g, (m) => m.toUpperCase());
  }
  return raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
}

export function formatReasoningTag(support?: ReasoningSupport): string | null {
  if (!support || !support.supported || support.mode === 'none') return null;
  if (support.mode === 'fixed') return 'Fixed thinking';
  if (support.mode === 'toggle') return 'Thinking toggle';
  if (support.mode === 'effort' && support.levels.length > 0) {
    return `Effort: ${support.levels.map(formatEffortLabel).join(' / ')}`;
  }
  return 'Reasoning';
}

export const PROVIDER_OPTIONS: Array<SelectOption<ProviderRoutingMode>> = [
  {
    value: 'auto',
    label: 'Auto Research Mesh',
    description: 'Routes web & scholarly queries across active engines',
  },
  { value: 'google_search', label: 'Google Search', description: 'Built-in live search grounding' },
  {
    value: 'context_dev',
    label: 'Context.dev (Keyless)',
    description: 'Zero-key live web search & Markdown scraper',
  },
  { value: 'openalex', label: 'OpenAlex Scholar', description: 'Free 250M+ works, DOIs & citation graph' },
  { value: 'arxiv', label: 'arXiv Preprints', description: 'Free physics, math, CS & quant-bio preprints' },
  { value: 'pubmed', label: 'PubMed / NCBI', description: 'Free biomedical & clinical peer-reviewed index' },
  { value: 'crossref', label: 'Crossref Registry', description: 'Free DOI verification & retraction registry' },
  { value: 'tavily', label: 'Tavily Research', description: 'Structured multi-source synthesis' },
  { value: 'perplexity', label: 'Perplexity Search', description: 'Citation-ranked web search & Sonar' },
  { value: 'xai', label: 'xAI Live Search', description: 'Real-time breaking web & X intelligence' },
  { value: 'tinyfish', label: 'TinyFish Agent', description: 'Deep web page extraction & tracking' },
  { value: 'brave', label: 'Brave Search', description: 'Independent web index' },
  { value: 'exa', label: 'Exa Neural', description: 'Semantic academic & technical discovery' },
  { value: 'firecrawl', label: 'Firecrawl', description: 'Full-document Markdown retrieval' },
];

export function renderInlineChatProse(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={i}
          className="font-mono text-[12px] bg-recessed text-ink px-1.5 py-0.5 rounded"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={i} className="italic text-ink-secondary">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function buildQuotedExcerptPrompt(
  excerpt: { text: string; sectionHeading?: string },
  instruction: string,
): string {
  const section = excerpt.sectionHeading?.trim();
  return `Regarding this passage from the report${section ? ` (${section})` : ''}:\n\n> "${excerpt.text.trim()}"\n\n${instruction}`;
}

export function normalizeResearchSkills(
  researchSkills?: Array<ResearchSkill | ChatPaneSkillInput>,
): ResearchSkill[] {
  if (researchSkills && researchSkills.length > 0) {
    return researchSkills.map((s) => {
      if ('slug' in s && 'title' in s && 'category' in s && 'builtIn' in s) {
        return s as ResearchSkill;
      }
      const item = s as ChatPaneSkillInput;
      const rawSlug = item.slug || item.slashCommand || item.label || item.title || item.id;
      return {
        id: item.id,
        slug: rawSlug.replace(/^\/+/, '').toLowerCase(),
        title: item.title || item.label || item.id,
        description: item.description,
        category: 'custom',
        promptTemplate: item.promptTemplate,
        builtIn: false,
        recommendedMode: item.recommendedMode,
        badge: item.badge,
      };
    });
  }
  return getAllResearchSkills();
}
