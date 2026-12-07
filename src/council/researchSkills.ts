import type { ResearchMode } from './types';

export type ResearchSkillCategory =
  | 'verification'
  | 'synthesis'
  | 'review'
  | 'writing'
  | 'custom';

export interface ResearchSkill {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: ResearchSkillCategory;
  promptTemplate: string;
  builtIn: boolean;
  recommendedMode?: ResearchMode;
  badge?: string;
}

const CUSTOM_SKILLS_STORAGE_KEY = 'council.customResearchSkills.v1';

export const BUILTIN_RESEARCH_SKILLS: ResearchSkill[] = [
  {
    id: 'citation-check',
    slug: 'citation-check',
    title: 'Citation Check',
    description:
      'Audit every factual claim, statistic, and inline citation against primary evidence and flag unsupported assertions.',
    category: 'verification',
    recommendedMode: 'deep',
    badge: 'Audit',
    builtIn: true,
    promptTemplate:
      'Run a rigorous citation verification audit on our current research topic. For every major quantitative claim and citation, check primary source provenance, highlight any unsupported or misattributed claims, and provide exact corrections with verified citations.',
  },
  {
    id: 'address-reviewer-feedback',
    slug: 'reviewer-feedback',
    title: 'Address Reviewer Feedback',
    description:
      'Draft a structured, point-by-point peer-review response letter and targeted manuscript revision plan.',
    category: 'review',
    recommendedMode: 'deep',
    badge: 'Peer Review',
    builtIn: true,
    promptTemplate:
      'Analyze the reviewer critiques and blind spots for this manuscript. Produce a point-by-point response-to-reviewers table with (1) Reviewer concern, (2) Evidence-backed response, and (3) Exact manuscript revision to apply.',
  },
  {
    id: 'systematic-matrix',
    slug: 'systematic-matrix',
    title: 'Systematic Matrix',
    description:
      'Extract a structured comparative evidence matrix across sources: methodology, sample/scope, key findings, limitations, and epistemic tier.',
    category: 'synthesis',
    recommendedMode: 'deep',
    badge: 'PRISMA',
    builtIn: true,
    promptTemplate:
      'Build a systematic comparative evidence matrix across the key studies and sources for this topic. Include columns for Source, Year, Methodology, Scope/Sample, Core Quantitative Findings, Key Limitations, and Epistemic Strength, followed by a synthesis of cross-study patterns.',
  },
  {
    id: 'counter-evidence-audit',
    slug: 'counter-evidence',
    title: 'Counter-Evidence Audit',
    description:
      'Steelman the strongest counter-arguments, null findings, and methodological critiques against the main thesis.',
    category: 'verification',
    recommendedMode: 'deep',
    badge: 'Adversarial',
    builtIn: true,
    promptTemplate:
      'Conduct an adversarial counter-evidence audit. Actively search for null results, replication failures, competing hypotheses, and methodological weaknesses that challenge our current conclusions, and weigh how each affects our confidence level.',
  },
  {
    id: 'data-chart-synthesis',
    slug: 'data-chart-synthesis',
    title: 'Data & Chart Synthesis',
    description:
      'Compile normalized quantitative benchmarks, time-series comparisons, and publication-ready chart specifications.',
    category: 'synthesis',
    recommendedMode: 'deep',
    badge: 'Quantitative',
    builtIn: true,
    promptTemplate:
      'Synthesize all primary quantitative metrics, cost/performance trajectories, and comparative benchmarks into clean markdown tables with units, dates, and source citations, plus recommended chart specifications highlighting the key inflection points.',
  },
  {
    id: 'literature-survey',
    slug: 'literature-survey',
    title: 'Literature Survey',
    description:
      'Produce a thematic literature review mapping consensus, chronological evolution, competing schools, and open gaps.',
    category: 'writing',
    recommendedMode: 'deep',
    badge: 'Survey',
    builtIn: true,
    promptTemplate:
      'Conduct a comprehensive thematic literature survey on this topic. Organize findings by major research themes, trace how consensus has evolved over time, contrast competing methodologies, and conclude with high-leverage open research gaps.',
  },
];

function normalizeSlug(input: string): string {
  const cleaned = input
    .toLowerCase()
    .trim()
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `skill-${Date.now()}`;
}

export function loadCustomResearchSkills(): ResearchSkill[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_SKILLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ResearchSkill =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.title === 'string' &&
          typeof item.promptTemplate === 'string',
      )
      .map((item) => ({
        ...item,
        slug: normalizeSlug(item.slug || item.title),
        category: item.category || 'custom',
        builtIn: false,
      }));
  } catch {
    return [];
  }
}

export function saveCustomResearchSkills(skills: ResearchSkill[]): void {
  if (typeof window === 'undefined') return;
  try {
    const customOnly = skills.filter((s) => !s.builtIn);
    window.localStorage.setItem(CUSTOM_SKILLS_STORAGE_KEY, JSON.stringify(customOnly));
  } catch {
    // Ignore storage quota errors
  }
}

export function getAllResearchSkills(): ResearchSkill[] {
  const custom = loadCustomResearchSkills();
  const customIds = new Set(custom.map((c) => c.id));
  const builtins = BUILTIN_RESEARCH_SKILLS.filter((b) => !customIds.has(b.id));
  return [...builtins, ...custom];
}

export function upsertCustomResearchSkill(input: {
  id?: string;
  slug?: string;
  title: string;
  description: string;
  category?: ResearchSkillCategory;
  promptTemplate: string;
  recommendedMode?: ResearchMode;
  badge?: string;
}): ResearchSkill[] {
  const existing = loadCustomResearchSkills();
  const slug = normalizeSlug(input.slug || input.title);
  const id = input.id?.trim() || `custom-${slug}-${Date.now().toString(36)}`;
  const nextSkill: ResearchSkill = {
    id,
    slug,
    title: input.title.trim() || 'Untitled Skill',
    description: input.description.trim() || 'Custom research workflow prompt.',
    category: input.category ?? 'custom',
    promptTemplate: input.promptTemplate.trim(),
    recommendedMode: input.recommendedMode ?? 'deep',
    badge: input.badge?.trim() || 'Custom',
    builtIn: false,
  };
  const idx = existing.findIndex((s) => s.id === id);
  const updated =
    idx >= 0
      ? existing.map((s, i) => (i === idx ? nextSkill : s))
      : [nextSkill, ...existing];
  saveCustomResearchSkills(updated);
  return getAllResearchSkills();
}

export function deleteCustomResearchSkill(id: string): ResearchSkill[] {
  const existing = loadCustomResearchSkills();
  const updated = existing.filter((s) => s.id !== id);
  saveCustomResearchSkills(updated);
  return getAllResearchSkills();
}

export function filterResearchSkills(query: string, skills?: ResearchSkill[]): ResearchSkill[] {
  const list = skills ?? getAllResearchSkills();
  const q = query.trim().toLowerCase().replace(/^\/+/, '');
  if (!q) return list;
  return list.filter(
    (s) =>
      s.title.toLowerCase().includes(q) ||
      s.slug.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q),
  );
}
