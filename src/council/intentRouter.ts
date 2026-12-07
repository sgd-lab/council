import type {
  ChatIntentKind,
  LlmProviderId,
  ModelCatalogEntry,
  SessionModelPolicy,
} from './types';
import { getModelProvider, matchCatalogModelsByNames } from './modelResilience';

export interface RoutedChatIntent {
  intent: ChatIntentKind;
  confidence: 'high' | 'medium';
  reason: string;
  extractedPolicy?: SessionModelPolicy;
}

const GREETING_OR_SMALLTALK_RE =
  /^(hi+|hey+|hello+|yo+|hola|salam|assalam\w*|good\s+(morning|afternoon|evening)|how\s+are\s+you|what'?s\s+up|thanks?|thank\s+you|thx|ok(ay)?|cool|nice|got\s+it|sounds\s+good|who\s+are\s+you|what\s+can\s+you\s+do)[!?. ]*$/i;

const RESUME_OR_MODEL_CONFIG_RE =
  /\b(continue|resume|keep\s+going|pick\s+up|finish\s+the\s+research|retry|restart)\b.*\b(research|work|run|report|sub[\s-]?agents?|models?|stopped|step)\b|\b(sub[\s-]?agents?|agents?)\b.*\b(only\s+use|use\s+free|select\s+from|switch\s+to|models?)\b|\bdon'?t\s+use\s+(gemini|coarena|subq|crowllm)\b/i;

const EDIT_REPORT_RE =
  /\b(remove|delete|drop|cut|trim|shorten|expand|rewrite|rephrase|polish|edit|update|fix|change|replace|add|insert|append|include)\b.*\b(section|paragraph|chapter|table|chart|graph|diagram|visual|image|figure|summary|intro|conclusion|report|document|manuscript|bullet|heading|citation)\b|\b(make\s+(the\s+)?(report|document|summary|intro|section)\s+(shorter|longer|clearer|simpler|more\s+concise|more\s+detailed))\b/i;

const VERIFY_AUDIT_RE =
  /\b(verify|fact[\s-]?check|double[\s-]?check|audit|validate|cross[\s-]?check)\b/i;

const EXPLICIT_RESEARCH_RE =
  /\b(investigate|deep\s+research|research\s+(on|into|about)|conduct\s+a?\s*research|comprehensive\s+report|deep\s+dive|literature\s+review|benchmark\s+analysis|market\s+analysis|full\s+report\s+on)\b/i;

const QUESTION_ABOUT_EXISTING_RE =
  /^(what|why|how|when|where|who|which|can\s+you\s+explain|explain|summarize|give\s+me\s+a\s+quick|tell\s+me|list\s+the|is\s+it\s+true)\b/i;

const SUB_AGENT_DIRECTIVE_PATTERNS = [
  /(?:only\s+use|use\s+only|use|restrict(?:\s+all)?\s+sub[\s-]?agents?\s+to|assign)\s+([a-z0-9][a-z0-9\s.:/_-]{1,60}?)\s+(?:models?\s+)?(?:for\s+(?:all\s+)?(?:the\s+)?sub[\s-]?agents?|as\s+(?:all\s+)?sub[\s-]?agents?)/i,
  /(?:for\s+)?(?:all\s+)?sub[\s-]?agents?\s*(?:should\s+|must\s+)?(?:only\s+use|use\s+only|use)\s+([a-z0-9][a-z0-9\s.:/_-]{1,60}?)(?:\s+models?)?(?:[.,;!?]|$)/i,
];

const MODEL_DIRECTIVE_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'model',
  'models',
  'only',
  'use',
  'for',
  'all',
  'sub',
  'agent',
  'agents',
  'subagent',
  'subagents',
  'please',
  'just',
  'strictly',
]);

export function stripModelDirectivesFromPrompt(prompt: string): string {
  return prompt
    .replace(
      /(?:[.;,]\s*|\s+)(?:and\s+)?(?:please\s+)?(?:only\s+use|use\s+only|use|restrict(?:\s+all)?\s+sub[\s-]?agents?\s+to)\s+[a-z0-9][a-z0-9\s.:/_-]{1,60}?\s+(?:models?\s+)?(?:for\s+(?:all\s+)?(?:the\s+)?sub[\s-]?agents?|as\s+(?:all\s+)?sub[\s-]?agents?)[.!?]*/gi,
      '',
    )
    .replace(
      /(?:[.;,]\s*|\s+)(?:and\s+)?(?:for\s+)?(?:all\s+)?sub[\s-]?agents?\s*(?:should\s+|must\s+)?(?:only\s+use|use\s+only|use)\s+[a-z0-9][a-z0-9\s.:/_-]{1,60}?(?:\s+models?)?[.!?]*/gi,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function matchCatalogModelsByPhrase(
  phrase: string,
  catalog: ModelCatalogEntry[],
  blockedProviders: LlmProviderId[],
  preferredProvider?: LlmProviderId,
): ModelCatalogEntry[] {
  const rawTokens = phrase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !MODEL_DIRECTIVE_STOPWORDS.has(t));

  if (rawTokens.length === 0) return [];

  const eligible = catalog.filter((entry) => {
    const prov = getModelProvider(entry.id, entry);
    if (blockedProviders.includes(prov)) return false;
    if (preferredProvider && prov !== preferredProvider) return false;
    return true;
  });

  const wantsThinking = rawTokens.includes('thinking') || rawTokens.includes('reasoner') || rawTokens.includes('r1');
  const wantsFast = rawTokens.some((t) => ['flash', 'lite', 'mini', 'fast', 'haiku'].includes(t));

  const searchable = (entry: ModelCatalogEntry) =>
    `${entry.id} ${entry.label} ${entry.shortLabel}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');

  const rankMatches = (list: ModelCatalogEntry[]) =>
    [...list].sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      const aThink = /thinking|reasoner/.test(a.id.toLowerCase());
      const bThink = /thinking|reasoner/.test(b.id.toLowerCase());
      if (!wantsThinking && aThink !== bThink) return aThink ? 1 : -1;
      if (Boolean(a.discoveredLive) !== Boolean(b.discoveredLive)) return a.discoveredLive ? -1 : 1;
      if (Boolean(a.isFree) !== Boolean(b.isFree)) return a.isFree ? -1 : 1;
      return a.id.localeCompare(b.id);
    });

  const exactAllTokens = eligible.filter((entry) => {
    const hay = searchable(entry);
    return rawTokens.every((tok) => hay.includes(tok));
  });
  if (exactAllTokens.length > 0) {
    return rankMatches(exactAllTokens);
  }

  const primaryToken = rawTokens[0];
  const familyMatches = eligible.filter((entry) => searchable(entry).includes(primaryToken));
  if (familyMatches.length === 0) return [];

  return [...familyMatches].sort((a, b) => {
    const aHay = searchable(a);
    const bHay = searchable(b);
    const aHits = rawTokens.filter((t) => aHay.includes(t)).length;
    const bHits = rawTokens.filter((t) => bHay.includes(t)).length;
    if (aHits !== bHits) return bHits - aHits;
    if (wantsFast && a.tier !== b.tier) {
      if (a.tier === 'fast') return -1;
      if (b.tier === 'fast') return 1;
    }
    if (a.available !== b.available) return a.available ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
}

export function extractModelPolicyFromPrompt(
  prompt: string,
  catalog: ModelCatalogEntry[],
): SessionModelPolicy | undefined {
  const lower = prompt.toLowerCase();
  const blockedProviders: LlmProviderId[] = [];
  let preferredProvider: LlmProviderId | undefined;

  if (
    /\b(don'?t|do\s+not|never|avoid|no|without|exclude)\s+(use\s+)?gemini(\s+api(\s+key)?)?(\s+models?)?\b/i.test(
      lower,
    )
  ) {
    blockedProviders.push('gemini');
  }
  if (
    /\b(don'?t|do\s+not|never|avoid|no|without|exclude)\s+(use\s+)?coarena(\.ai)?(\s+models?)?\b/i.test(
      lower,
    )
  ) {
    blockedProviders.push('coarena');
  }
  if (
    /\b(don'?t|do\s+not|never|avoid|no|without|exclude)\s+(use\s+)?subq(\.ai)?(\s+models?)?\b/i.test(
      lower,
    )
  ) {
    blockedProviders.push('subq');
  }
  if (
    /\b(don'?t|do\s+not|never|avoid|no|without|exclude)\s+(use\s+)?crowllm(\.com)?(\s+models?)?\b/i.test(
      lower,
    )
  ) {
    blockedProviders.push('crowllm');
  }

  if (/\bsubq(\.ai)?\b/i.test(lower) && !blockedProviders.includes('subq')) {
    preferredProvider = 'subq';
  } else if (/\bcrowllm(\.com)?\b/i.test(lower) && !blockedProviders.includes('crowllm')) {
    preferredProvider = 'crowllm';
  } else if (/\bcoarena(\.ai)?\b/i.test(lower) && !blockedProviders.includes('coarena')) {
    preferredProvider = 'coarena';
  } else if (
    /\bgemini\b/i.test(lower) &&
    !blockedProviders.includes('gemini') &&
    !/\b(coarena|subq|crowllm)\b/i.test(lower)
  ) {
    preferredProvider = 'gemini';
  }

  let subAgentAllowedModelIds: string[] | undefined;
  for (const re of SUB_AGENT_DIRECTIVE_PATTERNS) {
    const m = prompt.match(re);
    if (m?.[1]) {
      const matchedSub = matchCatalogModelsByPhrase(
        m[1].trim(),
        catalog,
        blockedProviders,
        preferredProvider,
      );
      if (matchedSub.length > 0) {
        subAgentAllowedModelIds = matchedSub.map((entry) => entry.id);
        break;
      }
    }
  }

  const candidateNames: string[] = [];
  const bracketMatch = prompt.match(/\[([^\]]{3,240})\]/);
  if (bracketMatch) {
    for (const part of bracketMatch[1].split(/,|\band\b/i)) {
      const cleaned = part.trim();
      if (cleaned.length >= 2) candidateNames.push(cleaned);
    }
  }

  const matchedFromBrackets = matchCatalogModelsByNames(
    candidateNames,
    catalog,
    preferredProvider,
  );

  const matchedDirect: ModelCatalogEntry[] = [];
  const seen = new Set(matchedFromBrackets.map((m) => m.id));
  const promptCompact = lower.replace(/[^a-z0-9]+/g, '');
  for (const entry of catalog) {
    const prov = getModelProvider(entry.id, entry);
    if (blockedProviders.includes(prov)) continue;
    if (preferredProvider && prov !== preferredProvider) continue;
    if (seen.has(entry.id)) continue;

    const shortCompact = entry.shortLabel.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const labelCompact = entry.label.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (
      (shortCompact.length >= 4 && promptCompact.includes(shortCompact)) ||
      (labelCompact.length >= 4 && promptCompact.includes(labelCompact))
    ) {
      seen.add(entry.id);
      matchedDirect.push(entry);
    }
  }

  const allMatched = [...matchedFromBrackets, ...matchedDirect];
  const allowedModelIds = allMatched.length > 0 ? allMatched.map((m) => m.id) : undefined;

  if (
    !allowedModelIds &&
    !subAgentAllowedModelIds &&
    blockedProviders.length === 0 &&
    !preferredProvider
  ) {
    return undefined;
  }

  const parts: string[] = [];
  if (preferredProvider) parts.push(`provider=${preferredProvider}`);
  if (blockedProviders.length > 0) parts.push(`blocked=${blockedProviders.join(',')}`);
  if (allowedModelIds) parts.push(`models=${allowedModelIds.length}`);
  if (subAgentAllowedModelIds) parts.push(`subAgents=${subAgentAllowedModelIds.length}`);

  return {
    ...(allowedModelIds ? { allowedModelIds } : {}),
    ...(subAgentAllowedModelIds ? { subAgentAllowedModelIds } : {}),
    ...(blockedProviders.length > 0 ? { blockedProviders } : {}),
    ...(preferredProvider ? { preferredProvider } : {}),
    note: `User constraint (${parts.join(' · ')})`,
  };
}

export function classifyChatIntent(params: {
  prompt: string;
  hasExistingReport: boolean;
  hasExistingEvidence: boolean;
  lastRunStoppedWithError: boolean;
  isNewSession: boolean;
  catalog: ModelCatalogEntry[];
}): RoutedChatIntent {
  const prompt = params.prompt.trim();
  const wordCount = prompt.split(/\s+/).filter(Boolean).length;

  const hasExplicitAction =
    EXPLICIT_RESEARCH_RE.test(prompt) ||
    EDIT_REPORT_RE.test(prompt) ||
    VERIFY_AUDIT_RE.test(prompt) ||
    RESUME_OR_MODEL_CONFIG_RE.test(prompt);

  if (GREETING_OR_SMALLTALK_RE.test(prompt) || (wordCount <= 2 && !hasExplicitAction)) {
    return {
      intent: 'chat',
      confidence: 'high',
      reason: 'Short greeting or conversational message',
    };
  }

  if (!params.isNewSession && wordCount <= 3 && !hasExplicitAction) {
    return {
      intent: 'chat',
      confidence: 'high',
      reason: 'Short conversational follow-up',
    };
  }

  const extractedPolicy = extractModelPolicyFromPrompt(prompt, params.catalog);
  if (
    !params.isNewSession &&
    (RESUME_OR_MODEL_CONFIG_RE.test(prompt) ||
      (params.lastRunStoppedWithError && Boolean(extractedPolicy)))
  ) {
    return {
      intent: 'resume_or_configure',
      confidence: 'high',
      reason: 'User asked to continue/resume research or configure sub-agent models',
      extractedPolicy,
    };
  }

  if (!params.isNewSession && params.hasExistingReport && EDIT_REPORT_RE.test(prompt)) {
    return {
      intent: 'edit_report',
      confidence: 'high',
      reason: 'User requested a direct edit to the right-side report document',
      extractedPolicy,
    };
  }

  if (!params.isNewSession && (params.hasExistingReport || params.hasExistingEvidence) && VERIFY_AUDIT_RE.test(prompt)) {
    return {
      intent: 'verify_or_audit',
      confidence: 'high',
      reason: 'User requested fact verification or citation auditing',
      extractedPolicy,
    };
  }

  if (EXPLICIT_RESEARCH_RE.test(prompt)) {
    return {
      intent: 'deep_research',
      confidence: 'high',
      reason: 'Explicit research investigation request',
      extractedPolicy,
    };
  }

  if (
    !params.isNewSession &&
    (params.hasExistingReport || params.hasExistingEvidence) &&
    (QUESTION_ABOUT_EXISTING_RE.test(prompt) || prompt.endsWith('?')) &&
    wordCount <= 28
  ) {
    return {
      intent: 'chat',
      confidence: 'medium',
      reason: 'Follow-up question about the active research workspace',
      extractedPolicy,
    };
  }

  if (params.isNewSession && wordCount >= 3) {
    return {
      intent: 'deep_research',
      confidence: 'medium',
      reason: 'Substantive new research topic on a fresh workspace',
      extractedPolicy,
    };
  }

  return {
    intent: 'chat',
    confidence: 'medium',
    reason: 'Conversational follow-up handled directly without launching full research pipeline',
    extractedPolicy,
  };
}
