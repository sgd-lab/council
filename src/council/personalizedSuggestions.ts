import type { CouncilSummary } from './types';
import type { LibraryDocument } from './client';

export interface UserResearchPreferences {
  topics: string[];
  focusStyle: 'balanced' | 'comparative' | 'technical' | 'policy' | 'literature';
  updatedAt: number;
}

export interface PersonalizedBriefItem {
  id: string;
  index: string;
  label: string;
  prompt: string;
  reason: string;
  sourceKind: 'preference' | 'session' | 'library' | 'discovery';
}

export interface ComposerPromptSuggestion {
  id: string;
  label: string;
  prompt: string;
  reason: string;
}

export interface PersonalizedComposerResult {
  placeholder: string;
  suggestions: ComposerPromptSuggestion[];
}

export const USER_RESEARCH_PREFS_STORAGE_KEY = 'council.userResearchPreferences.v1';
export const USER_RESEARCH_PREFS_EVENT = 'council:user-research-preferences-changed';

export const QUICK_TOPIC_PRESETS: ReadonlyArray<string> = [
  'AI Systems & Agents',
  'Climate & Energy Grid',
  'Biotech & Longevity',
  'Semiconductors & Compute',
  'Robotics & Autonomy',
  'Macroeconomics & Policy',
  'Materials Science',
  'Cybersecurity & Cryptography',
];

const DEFAULT_PREFERENCES: UserResearchPreferences = {
  topics: [],
  focusStyle: 'balanced',
  updatedAt: 0,
};

const GENERIC_TITLE_PATTERNS: ReadonlyArray<RegExp> = [
  /^untitled\b/i,
  /^new\s+(?:research|chat|session)\b/i,
  /^ws\d+\b/i,
  /\b(?:route|cache|smoke|e2e|unit)\s+test\b/i,
  /^test\b/i,
  /^draft\b/i,
  /^session\s*\d*$/i,
];

interface DiscoveryTopicTemplate {
  topic: string;
  label: string;
  prompt: string;
}

const DISCOVERY_POOL: ReadonlyArray<DiscoveryTopicTemplate> = [
  {
    topic: 'AI Reasoning & Inference Economics',
    label: 'Test-Time Compute & Inference',
    prompt:
      'Compare test-time compute scaling laws, verifier accuracy gains, and cost-per-solved-task across frontier reasoning models in 2026.',
  },
  {
    topic: 'CRISPR & Base Editing',
    label: 'In-Vivo Gene Editing Delivery',
    prompt:
      'Evaluate lipid nanoparticle vs. viral vector delivery trade-offs for extra-hepatic CRISPR base editing in current Phase 1/2 clinical trials.',
  },
  {
    topic: 'Grid-Scale Storage',
    label: 'Long-Duration Energy Storage',
    prompt:
      'Benchmark iron-air, sodium-ion, and vanadium flow batteries for 24–100 hour grid storage on levelized cost, round-trip efficiency, and bankability.',
  },
  {
    topic: 'Photonic Interconnects',
    label: 'Co-Packaged Optics in AI Clusters',
    prompt:
      'Assess co-packaged optical interconnects vs. copper backplanes for 100k-GPU clusters: energy per bit, thermal budgets, and yield bottlenecks.',
  },
  {
    topic: 'Humanoid & Dexterous Manipulation',
    label: 'Dexterous Manipulation Generalization',
    prompt:
      'Synthesize recent evidence on vision-language-action policies for bimanual manipulation: sim-to-real transfer gaps, tactile sensing, and cycle times.',
  },
  {
    topic: 'Post-Quantum Cryptography',
    label: 'Post-Quantum TLS Migration',
    prompt:
      'Analyze real-world handshake latency, certificate bloat, and hybrid ML-KEM deployment risks across cloud CDNs and enterprise PKI.',
  },
  {
    topic: 'Carbon Removal & Direct Air Capture',
    label: 'Direct Air Capture Energetics',
    prompt:
      'Audit solid-sorbent vs. liquid-solvent DAC plants on GJ/ton CO2 thermal requirements, sorbent degradation rates, and verified 2026 cost curves.',
  },
  {
    topic: 'Clinical AI Diagnostics',
    label: 'Clinical AI Calibration & Drift',
    prompt:
      'Review prospective multi-site trials of radiology and pathology foundation models: subgroup calibration errors, dataset shift, and FDA clearance criteria.',
  },
  {
    topic: 'Semiconductor Packaging',
    label: 'Glass Substrates & 3D Stacking',
    prompt:
      'Compare glass core substrates against organic ABF substrates for next-generation AI accelerators on warpage, via density, and supply-chain readiness.',
  },
  {
    topic: 'Urban Microgrids & DERs',
    label: 'Virtual Power Plants at Scale',
    prompt:
      'Evaluate aggregated residential battery and EV virtual power plants across ERCOT, CAISO, and European grids on dispatch reliability and settlement rules.',
  },
  {
    topic: 'Antibody-Drug Conjugates',
    label: 'Next-Gen ADC Linker Stability',
    prompt:
      'Compare cleavable vs. non-cleavable linkers and topoisomerase payloads in oncology ADCs on bystander effect, therapeutic index, and interstitial lung toxicity.',
  },
  {
    topic: 'Open-Weight Model Governance',
    label: 'Open-Weight Safety Evaluations',
    prompt:
      'Examine empirical evidence on fine-tuning attack resilience, red-teaming benchmarks, and dual-use risk mitigation for open-weight frontier models.',
  },
];

export function sanitizeTopicLabel(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[-•*\d.)\s]+/, '')
    .trim()
    .slice(0, 64);
}

export function normalizeTopics(topics: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of topics) {
    const cleaned = sanitizeTopicLabel(raw);
    if (cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 12) break;
  }
  return result;
}

export function loadUserResearchPreferences(): UserResearchPreferences {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_PREFERENCES };
    }
    const raw = window.localStorage.getItem(USER_RESEARCH_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<UserResearchPreferences>;
    const focusStyle =
      parsed.focusStyle === 'comparative' ||
      parsed.focusStyle === 'technical' ||
      parsed.focusStyle === 'policy' ||
      parsed.focusStyle === 'literature' ||
      parsed.focusStyle === 'balanced'
        ? parsed.focusStyle
        : 'balanced';
    return {
      topics: Array.isArray(parsed.topics) ? normalizeTopics(parsed.topics) : [],
      focusStyle,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function saveUserResearchPreferences(
  prefs: UserResearchPreferences,
): UserResearchPreferences {
  const normalized: UserResearchPreferences = {
    topics: normalizeTopics(prefs.topics),
    focusStyle: prefs.focusStyle,
    updatedAt: Date.now(),
  };
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(USER_RESEARCH_PREFS_STORAGE_KEY, JSON.stringify(normalized));
      window.dispatchEvent(new CustomEvent(USER_RESEARCH_PREFS_EVENT, { detail: normalized }));
    }
  } catch {
    // ignore storage quota failures
  }
  return normalized;
}

export function subscribeUserResearchPreferences(
  listener: (prefs: UserResearchPreferences) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = (evt: Event) => {
    const detail = (evt as CustomEvent<UserResearchPreferences>).detail;
    listener(detail ?? loadUserResearchPreferences());
  };
  const onStorage = (evt: StorageEvent) => {
    if (evt.key === USER_RESEARCH_PREFS_STORAGE_KEY) {
      listener(loadUserResearchPreferences());
    }
  };
  window.addEventListener(USER_RESEARCH_PREFS_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(USER_RESEARCH_PREFS_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}

export function isMeaningfulResearchTitle(title: string | undefined | null): boolean {
  const clean = sanitizeTopicLabel(title ?? '');
  if (clean.length < 5) return false;
  return !GENERIC_TITLE_PATTERNS.some((re) => re.test(clean));
}

export function shortenTopic(topic: string, maxLen = 36): string {
  const clean = sanitizeTopicLabel(topic)
    .replace(/\.(pdf|docx?|xlsx?|csv|md|txt)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 16 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickVariant<T>(items: ReadonlyArray<T>, seed: number, offset: number): T {
  const idx = Math.abs(seed + offset * 7) % items.length;
  return items[idx];
}

function buildTopicPrompt(
  topic: string,
  focusStyle: UserResearchPreferences['focusStyle'],
  seed: number,
  slot: number,
): { label: string; prompt: string } {
  const short = shortenTopic(topic, 34);
  const comparativeAngles = [
    {
      label: `${short}: Trade-offs`,
      prompt: `Compare leading approaches in ${topic}: benchmark real-world performance, unit economics, deployment bottlenecks, and where expert consensus diverges.`,
    },
    {
      label: `${short}: Counter-Evidence`,
      prompt: `Investigate the strongest counter-evidence and failure modes challenging mainstream claims in ${topic}, citing primary empirical studies and 2025–2026 data.`,
    },
    {
      label: `${short}: Frontier Outlook`,
      prompt: `Synthesize the latest peer-reviewed breakthroughs and commercial readiness milestones in ${topic}, separating lab results from production-scale evidence.`,
    },
  ];
  const technicalAngles = [
    {
      label: `${short}: Architecture Deep Dive`,
      prompt: `Analyze core technical bottlenecks, quantitative scaling limits, and benchmark methodologies in ${topic} with primary citations and sensitivity bounds.`,
    },
    {
      label: `${short}: Replication & Rigor`,
      prompt: `Audit recent quantitative claims and evaluation protocols in ${topic}: identify methodological weaknesses, confounders, and reproducible baselines.`,
    },
    {
      label: `${short}: Engineering Constraints`,
      prompt: `Break down physical, algorithmic, and cost constraints governing ${topic} over the next 3–5 years, comparing top competing architectures.`,
    },
  ];
  const policyAngles = [
    {
      label: `${short}: Regulation & Risk`,
      prompt: `Evaluate regulatory frameworks, compliance timelines, and institutional adoption barriers shaping ${topic} across the US, EU, and Asia.`,
    },
    {
      label: `${short}: Market & Policy Impact`,
      prompt: `Examine how subsidies, standards, and supply-chain policy affect real deployment trajectories and capital allocation in ${topic}.`,
    },
  ];
  const literatureAngles = [
    {
      label: `${short}: Literature Synthesis`,
      prompt: `Conduct a structured evidence synthesis on ${topic}: map consensus findings, conflicting trials or studies, sample limitations, and open research gaps.`,
    },
    {
      label: `${short}: Systematic Comparison`,
      prompt: `Build a comparative literature review of ${topic} highlighting primary sources, effect sizes, study quality, and unresolved methodological debates.`,
    },
  ];

  const pool =
    focusStyle === 'technical'
      ? technicalAngles
      : focusStyle === 'policy'
        ? policyAngles
        : focusStyle === 'literature'
          ? literatureAngles
          : focusStyle === 'comparative'
            ? comparativeAngles
            : [...comparativeAngles, ...technicalAngles, ...literatureAngles];

  return pickVariant(pool, seed, slot);
}

function buildSessionFollowUpBrief(
  summary: CouncilSummary,
  seed: number,
  slot: number,
): PersonalizedBriefItem {
  const title = sanitizeTopicLabel(summary.title);
  const short = shortenTopic(title, 30);
  const templates = [
    {
      label: `Stress-test: ${short}`,
      prompt: `Build a counter-evidence dossier challenging the main conclusions of "${title}": find contradicting studies, edge cases, and unexamined assumptions.`,
    },
    {
      label: `Next step: ${short}`,
      prompt: `Extend our research on "${title}" by comparing implementation costs, operational risks, and 2026–2028 inflection points with primary sources.`,
    },
    {
      label: `Deep dive: ${short}`,
      prompt: `Quantify the key mechanisms and unresolved disagreements behind "${title}", organizing primary studies into a structured comparison table.`,
    },
  ];
  const chosen = pickVariant(templates, seed, slot);
  return {
    id: `session-${summary.id}-${slot}-${seed}`,
    index: '',
    label: chosen.label,
    prompt: chosen.prompt,
    reason: 'Based on recent session',
    sourceKind: 'session',
  };
}

function buildLibraryBrief(
  doc: LibraryDocument,
  seed: number,
  slot: number,
): PersonalizedBriefItem {
  const title = sanitizeTopicLabel(doc.title || doc.filename).replace(
    /\.(pdf|docx?|xlsx?|csv|md|txt)$/i,
    '',
  );
  const short = shortenTopic(title, 30);
  const templates = [
    {
      label: `Synthesize: ${short}`,
      prompt: `Critically synthesize "${title}" from my library against recent external literature: verify core claims, extract key metrics, and flag methodological gaps.`,
    },
    {
      label: `Audit claims: ${short}`,
      prompt: `Extract the central empirical claims and quantitative tables from "${title}", then cross-check them against independent peer-reviewed sources.`,
    },
  ];
  const chosen = pickVariant(templates, seed, slot);
  return {
    id: `library-${doc.id}-${slot}-${seed}`,
    index: '',
    label: chosen.label,
    prompt: chosen.prompt,
    reason: 'From your library',
    sourceKind: 'library',
  };
}

export function extractUserHistoryTopics(
  summaries: ReadonlyArray<CouncilSummary>,
  documents: ReadonlyArray<LibraryDocument>,
): { recentSessions: CouncilSummary[]; libraryDocs: LibraryDocument[] } {
  const sortedSessions = [...summaries]
    .filter((s) => isMeaningfulResearchTitle(s.title))
    .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));

  const seenSessionTitles = new Set<string>();
  const recentSessions: CouncilSummary[] = [];
  for (const s of sortedSessions) {
    const key = sanitizeTopicLabel(s.title).toLowerCase();
    if (seenSessionTitles.has(key)) continue;
    seenSessionTitles.add(key);
    recentSessions.push(s);
    if (recentSessions.length >= 8) break;
  }

  const seenDocTitles = new Set<string>();
  const libraryDocs: LibraryDocument[] = [];
  for (const d of documents) {
    const label = sanitizeTopicLabel(d.title || d.filename).replace(
      /\.(pdf|docx?|xlsx?|csv|md|txt)$/i,
      '',
    );
    if (!isMeaningfulResearchTitle(label)) continue;
    const key = label.toLowerCase();
    if (seenDocTitles.has(key)) continue;
    seenDocTitles.add(key);
    libraryDocs.push(d);
    if (libraryDocs.length >= 6) break;
  }

  return { recentSessions, libraryDocs };
}

export function generatePersonalizedBriefs(params: {
  preferences: UserResearchPreferences;
  summaries: ReadonlyArray<CouncilSummary>;
  documents: ReadonlyArray<LibraryDocument>;
  seed: number;
  count?: number;
}): PersonalizedBriefItem[] {
  const { preferences, summaries, documents, seed, count = 3 } = params;
  const { recentSessions, libraryDocs } = extractUserHistoryTopics(summaries, documents);
  const topics = normalizeTopics(preferences.topics);
  const items: PersonalizedBriefItem[] = [];
  const usedLabels = new Set<string>();

  const pushUnique = (item: PersonalizedBriefItem): boolean => {
    const key = item.label.toLowerCase();
    if (usedLabels.has(key)) return false;
    usedLabels.add(key);
    items.push(item);
    return true;
  };

  // 1. Prioritize user's explicit preferred topics (rotating across topics + angles by seed)
  if (topics.length > 0) {
    const maxFromTopics =
      recentSessions.length > 0 || libraryDocs.length > 0
        ? Math.min(2, topics.length, count)
        : Math.min(count, topics.length);
    for (let i = 0; i < maxFromTopics; i += 1) {
      const topic = topics[(Math.abs(seed) + i) % topics.length];
      const topicSeed = hashSeed(`${topic}:${seed}:${i}:${preferences.focusStyle}`);
      const built = buildTopicPrompt(topic, preferences.focusStyle, topicSeed, i);
      pushUnique({
        id: `pref-${i}-${topicSeed}`,
        index: '',
        label: built.label,
        prompt: built.prompt,
        reason: 'Your topic',
        sourceKind: 'preference',
      });
    }
  }

  // 2. Mine recent research sessions for relevant follow-up angles
  if (items.length < count && recentSessions.length > 0) {
    const sessionIdx = Math.abs(seed) % recentSessions.length;
    const chosenSession = recentSessions[sessionIdx];
    const sSeed = hashSeed(`${chosenSession.id}:${seed}`);
    pushUnique(buildSessionFollowUpBrief(chosenSession, sSeed, items.length));
  }

  // 3. Mine user's uploaded library documents when available
  if (items.length < count && libraryDocs.length > 0) {
    const docIdx = Math.abs(seed + 1) % libraryDocs.length;
    const chosenDoc = libraryDocs[docIdx];
    const dSeed = hashSeed(`${chosenDoc.id}:${seed}`);
    pushUnique(buildLibraryBrief(chosenDoc, dSeed, items.length));
  }

  // 4. Add a second recent session if user has multiple sessions & no explicit topics
  if (items.length < count && recentSessions.length > 1) {
    const secondIdx = (Math.abs(seed) + 1) % recentSessions.length;
    const secondSession = recentSessions[secondIdx];
    const sSeed = hashSeed(`${secondSession.id}:${seed}:2`);
    pushUnique(buildSessionFollowUpBrief(secondSession, sSeed, items.length));
  }

  // 5. Fill remaining slots from rotating fresh discovery pool (avoiding repeats across seeds)
  const stride = 3;
  const startOffset = Math.abs(seed * stride) % DISCOVERY_POOL.length;
  for (let step = 0; step < DISCOVERY_POOL.length && items.length < count; step += 1) {
    const template = DISCOVERY_POOL[(startOffset + step) % DISCOVERY_POOL.length];
    pushUnique({
      id: `discovery-${(startOffset + step) % DISCOVERY_POOL.length}-${seed}`,
      index: '',
      label: template.label,
      prompt: template.prompt,
      reason: 'Fresh topic',
      sourceKind: 'discovery',
    });
  }

  return items.slice(0, count).map((item, idx) => ({
    ...item,
    index: String(idx + 1).padStart(2, '0'),
  }));
}

export function generatePersonalizedComposerPrompts(params: {
  preferences: UserResearchPreferences;
  summaries: ReadonlyArray<CouncilSummary>;
  documents: ReadonlyArray<LibraryDocument>;
  sessionTitle?: string | null;
  hasMessages?: boolean;
  chatMode?: string;
  seed: number;
  count?: number;
}): PersonalizedComposerResult {
  const {
    preferences,
    summaries,
    documents,
    sessionTitle,
    hasMessages = false,
    chatMode = 'auto',
    seed,
    count = 3,
  } = params;

  const topics = normalizeTopics(preferences.topics);
  const { recentSessions, libraryDocs } = extractUserHistoryTopics(summaries, documents);

  const suggestions: ComposerPromptSuggestion[] = [];
  const used = new Set<string>();
  const add = (item: ComposerPromptSuggestion) => {
    const key = item.label.toLowerCase();
    if (used.has(key)) return;
    used.add(key);
    suggestions.push(item);
  };

  // Active conversation follow-ups tailored to current session + user focus style
  if (hasMessages && sessionTitle && isMeaningfulResearchTitle(sessionTitle)) {
    const shortTitle = shortenTopic(sessionTitle, 24);
    const followUps: ComposerPromptSuggestion[] = [
      {
        id: `ctx-counter-${seed}`,
        label: 'Find counter-evidence',
        prompt: `Search for the strongest contradicting studies and boundary conditions for our findings on "${sessionTitle}".`,
        reason: 'Follow-up',
      },
      {
        id: `ctx-matrix-${seed}`,
        label: 'Compare in a table',
        prompt: `Synthesize the key claims, sample sizes, and trade-offs from "${sessionTitle}" into a structured comparison matrix.`,
        reason: 'Follow-up',
      },
      {
        id: `ctx-gaps-${seed}`,
        label: 'Audit weak citations',
        prompt: `Identify which conclusions in "${sessionTitle}" rely on weak, outdated, or single-source evidence and find stronger primary sources.`,
        reason: 'Follow-up',
      },
      {
        id: `ctx-exec-${seed}`,
        label: 'Executive brief',
        prompt: `Distill "${sessionTitle}" into a decision-ready executive summary with quantified risks and concrete next steps.`,
        reason: 'Follow-up',
      },
    ];
    for (let i = 0; i < followUps.length && suggestions.length < count; i += 1) {
      add(followUps[(Math.abs(seed) + i) % followUps.length]);
    }

    return {
      placeholder: `Follow up on ${shortTitle}, or ask for a comparison…`,
      suggestions: suggestions.slice(0, count),
    };
  }

  // User preferred topics -> direct tailored prompt starters
  for (let i = 0; i < topics.length && suggestions.length < count; i += 1) {
    const topic = topics[(Math.abs(seed) + i) % topics.length];
    const tSeed = hashSeed(`composer:${topic}:${seed}:${i}`);
    const built = buildTopicPrompt(topic, preferences.focusStyle, tSeed, i);
    add({
      id: `comp-pref-${i}-${tSeed}`,
      label: shortenTopic(built.label, 30),
      prompt: built.prompt,
      reason: 'Your topic',
    });
  }

  // Library documents -> document-grounded prompt starter
  if (suggestions.length < count && libraryDocs.length > 0) {
    const doc = libraryDocs[Math.abs(seed) % libraryDocs.length];
    const cleanDoc = sanitizeTopicLabel(doc.title || doc.filename).replace(
      /\.(pdf|docx?|xlsx?|csv|md|txt)$/i,
      '',
    );
    add({
      id: `comp-lib-${doc.id}-${seed}`,
      label: `Analyze ${shortenTopic(cleanDoc, 22)}`,
      prompt: `Extract key findings, quantitative evidence, and methodological limits from "${cleanDoc}" in my library and compare with 2026 literature.`,
      reason: 'Library',
    });
  }

  // Recent sessions -> comparative follow-up
  if (suggestions.length < count && recentSessions.length > 0) {
    const sess = recentSessions[Math.abs(seed) % recentSessions.length];
    const sSeed = hashSeed(`comp-sess:${sess.id}:${seed}`);
    const brief = buildSessionFollowUpBrief(sess, sSeed, suggestions.length);
    add({
      id: `comp-sess-${sess.id}-${seed}`,
      label: shortenTopic(brief.label, 30),
      prompt: brief.prompt,
      reason: 'Recent',
    });
  }

  // Fill any remaining slots from rotating discovery pool
  const start = Math.abs(seed * 5 + 2) % DISCOVERY_POOL.length;
  for (let i = 0; i < DISCOVERY_POOL.length && suggestions.length < count; i += 1) {
    const tpl = DISCOVERY_POOL[(start + i) % DISCOVERY_POOL.length];
    add({
      id: `comp-disc-${(start + i) % DISCOVERY_POOL.length}-${seed}`,
      label: shortenTopic(tpl.label, 30),
      prompt: tpl.prompt,
      reason: 'Suggested',
    });
  }

  // Tailored placeholder (concise so it fits cleanly in split-pane chat & home composer)
  let placeholder: string;
  if (chatMode === 'edit_report') {
    placeholder = 'Describe a section to revise or verify with new sources…';
  } else if (topics.length > 0) {
    const leadTopic = shortenTopic(topics[Math.abs(seed) % topics.length], 24);
    placeholder = `Investigate ${leadTopic}, or type @ to attach sources…`;
  } else if (libraryDocs.length > 0) {
    const leadDoc = shortenTopic(libraryDocs[0].title || libraryDocs[0].filename, 22);
    placeholder = `Ask across "${leadDoc}" or type @ to scope files…`;
  } else if (recentSessions.length > 0) {
    const leadSession = shortenTopic(recentSessions[0].title, 24);
    placeholder = `Continue exploring ${leadSession}, or ask a new question…`;
  } else {
    const discovery = DISCOVERY_POOL[Math.abs(seed) % DISCOVERY_POOL.length];
    placeholder = `Explore ${shortenTopic(discovery.label.toLowerCase(), 24)}, or type @ to attach PDFs…`;
  }

  return {
    placeholder,
    suggestions: suggestions.slice(0, count),
  };
}
