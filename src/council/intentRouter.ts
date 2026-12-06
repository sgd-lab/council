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
  /\b(continue|resume|keep\s+going|pick\s+up|finish\s+the\s+research|retry|restart|cont[a-z]{0,4}ue|controiue)\b.*\b(research|work|run|report|sub[\s-]?agents?|models?|stopped|step|steop)\b|\b(sub[\s-]?agents?|agents?)\b.*\b(only\s+use|use\s+free|select\s+from|slecet\s+from|switch\s+to|models?)\b|\bdon'?t\s+use\s+(gemini|coarena)\b/i;

const EDIT_REPORT_RE =
  /\b(remove|delete|drop|cut|trim|shorten|expand|rewrite|rephrase|polish|edit|update|fix|change|replace|add|insert|append|include)\b.*\b(section|paragraph|chapter|table|chart|graph|diagram|visual|image|figure|summary|intro|conclusion|report|document|manuscript|bullet|heading|citation)\b|\b(make\s+(the\s+)?(report|document|summary|intro|section)\s+(shorter|longer|clearer|simpler|more\s+concise|more\s+detailed))\b/i;

const VERIFY_AUDIT_RE =
  /\b(verify|fact[\s-]?check|double[\s-]?check|audit|validate|cross[\s-]?check)\b/i;

const EXPLICIT_RESEARCH_RE =
  /\b(investigate|deep\s+research|research\s+(on|into|about)|conduct\s+a?\s*research|comprehensive\s+report|deep\s+dive|literature\s+review|benchmark\s+analysis|market\s+analysis|full\s+report\s+on)\b/i;

const QUESTION_ABOUT_EXISTING_RE =
  /^(what|why|how|when|where|who|which|can\s+you\s+explain|explain|summarize|give\s+me\s+a\s+quick|tell\s+me|list\s+the|is\s+it\s+true)\b/i;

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

  if (!allowedModelIds && blockedProviders.length === 0 && !preferredProvider) {
    return undefined;
  }

  const parts: string[] = [];
  if (preferredProvider) parts.push(`provider=${preferredProvider}`);
  if (blockedProviders.length > 0) parts.push(`blocked=${blockedProviders.join(',')}`);
  if (allowedModelIds) parts.push(`models=${allowedModelIds.length}`);

  return {
    ...(allowedModelIds ? { allowedModelIds } : {}),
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

  if (GREETING_OR_SMALLTALK_RE.test(prompt) || (wordCount <= 3 && !EXPLICIT_RESEARCH_RE.test(prompt) && !EDIT_REPORT_RE.test(prompt) && !VERIFY_AUDIT_RE.test(prompt) && !RESUME_OR_MODEL_CONFIG_RE.test(prompt))) {
    return {
      intent: 'chat',
      confidence: 'high',
      reason: 'Short greeting or conversational message',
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

  if (params.isNewSession && wordCount >= 5) {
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
