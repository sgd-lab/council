import { parseSubAgentDirective } from './swarmAllocation';

export type ChatRoutingMode = 'auto' | 'chat' | 'edit_report' | 'research';

export type ChatRouteIntent =
  | 'chat_qa'
  | 'report_edit'
  | 'targeted_research_append'
  | 'full_deep_research';

export type ReportEditSubKind =
  | 'section_edit'
  | 'diagram'
  | 'chart'
  | 'mindmap'
  | 'image'
  | 'table'
  | 'format';

export type TargetedResearchKind = 'append_topic' | 'recheck_verify';

export interface ChatMessageRoutingMeta {
  intent: ChatRouteIntent;
  updatedReport: boolean;
  subAgentsUsed: number;
  partsCompleted: number;
}

export interface ChatHistoryEntry {
  role: 'user' | 'assistant';
  text: string;
}

export interface ClassifyChatIntentParams {
  prompt: string;
  hasExistingReport: boolean;
  explicitMode?: ChatRoutingMode;
  messageHistory?: ChatHistoryEntry[];
  subAgentCount?: number;
  pinnedModel?: string;
}

export interface ClassifiedChatIntent {
  intent: ChatRouteIntent;
  confidence: 'high' | 'medium';
  reason: string;
  explicitOverride: boolean;
  editSubKind?: ReportEditSubKind;
  targetedKind?: TargetedResearchKind;
  targetSectionHint?: string;
  requestedSubAgentCount?: number;
  requestedPinnedModel?: string;
  isMultiTopicPrompt: boolean;
}

const GREETING_OR_SMALLTALK_RE =
  /^(hi+|hey+|hello+|yo+|hola|salam|assalam\w*|good\s+(morning|afternoon|evening)|how\s+are\s+you|what'?s\s+up|thanks?|thank\s+you|thx|ok(ay)?|cool|nice|got\s+it|sounds\s+good|who\s+are\s+you|what\s+can\s+you\s+do|help)[!?. ]*$/i;

const BY_THE_WAY_CONVERSATIONAL_RE =
  /^(?:btw|by\s+the\s+way|quick\s+question|just\s+curious|just\s+wondering|one\s+question|side\s+question|fyi)\b/i;

const CONVERSATIONAL_QA_RE =
  /^(?:what|why|how|when|where|who|which|whose|is|are|was|were|do|does|did|can|could|would|should|will|explain|summarize|summarise|tl;?dr|clarify|elaborate\s+on|walk\s+me\s+through|tell\s+me|give\s+me\s+a\s+(?:quick|brief|short)\s+(?:summary|overview|explanation|recap)|list\s+the\s+(?:main|key|top))\b/i;

const FULL_RESEARCH_FROM_SCRATCH_RE =
  /\b(?:from\s+scratch|brand[\s-]?new\s+report|start\s+(?:a\s+)?new\s+(?:deep\s+)?research|write\s+a\s+(?:new|full|complete|comprehensive|exhaustive)\s+(?:deep\s+)?(?:research\s+)?report|conduct\s+(?:a\s+)?(?:full|comprehensive|exhaustive)\s+(?:deep\s+)?research|multi[\s-]?topic\s+(?:deep\s+)?research|exhaustive\s+report)\b/i;

const EXPLICIT_DEEP_RESEARCH_VERB_RE =
  /\b(?:deep\s+research|deep\s+dive|investigate|literature\s+review|systematic\s+review|benchmark\s+analysis|market\s+analysis|competitive\s+analysis|comprehensive\s+analysis|exhaustive\s+analysis|research\s+(?:on|into|about)\b|analyze\s+and\s+compare)\b/i;

const TARGETED_RECHECK_VERIFY_RE =
  /\b(?:recheck|re-check|reverify|re-verify|fact[\s-]?check|double[\s-]?check|cross[\s-]?check|verify|audit|validate)\b/i;

const TARGETED_SOURCES_HINT_RE =
  /\b(?:new\s+sources?|fresh\s+sources?|latest\s+(?:data|sources?|numbers?|figures?|papers?)|primary\s+sources?|citations?|numbers?|figures?|stats?|statistics?|claims?|section\s+\d+|chapter\s+\d+|part\s+\d+|paragraph|table)\b/i;

const TARGETED_APPEND_RESEARCH_RE =
  /\b(?:research|investigate|look\s+up|find\s+(?:new|more|recent|latest)?\s*(?:sources?|data|studies|papers|evidence)|dig\s+into|explore|gather\s+evidence\s+on)\b[\s\S]{0,140}\b(?:and\s+)?(?:add|append|include|merge|incorporate|integrate|insert|put|edit|update|revise|rewrite|refresh)\b|\b(?:add|append|include|merge|insert)\s+(?:another|a\s+new|an?\s+additional|one\s+more)?\s*(?:section|chapter|part|topic|subsection)\b[\s\S]{0,80}\b(?:research|researching|on|about|covering|investigating)\b/i;

const VISUAL_EXTERNAL_DATA_CUE_RE =
  /\b(?:research|investigate|look\s+up|latest\s+(?:data|stats?|statistics?|numbers?|figures?|sources?|reports?|studies|papers)|recent\s+(?:data|stats?|statistics?|numbers?|figures?|sources?|studies|papers)|new\s+sources?|fresh\s+sources?|find\s+(?:new|more|recent|latest))\b/i;

const REPORT_VISUAL_DIAGRAM_RE =
  /\b(?:diagram|flowchart|flow\s+chart|architecture\s+(?:diagram|flow|graph)|causal\s+(?:graph|loop|diagram)|workflow\s+(?:diagram|chart)|pipeline\s+diagram|sequence\s+diagram|process\s+(?:flow|diagram)|reactflow|dependency\s+graph)\b/i;

const REPORT_VISUAL_CHART_RE =
  /\b(?:chart|bar\s+(?:chart|graph)|line\s+(?:chart|graph)|area\s+(?:chart|graph)|scatter\s+(?:plot|chart|graph)|pie\s+chart|donut\s+chart|heatmap|sankey|histogram|echarts|plot\b|graph\b|visual(?:ization)?\b|infographic)\b/i;

const REPORT_VISUAL_MINDMAP_RE =
  /\b(?:mind[\s-]?map|markmap|taxonomy\s+(?:tree|diagram|visual)|concept\s+map|hierarchy\s+(?:tree|diagram))\b/i;

const REPORT_VISUAL_IMAGE_RE =
  /\b(?:image|figure|photo|picture|illustration|visual\s+figure|embed\s+(?:an?\s+)?image|add\s+(?:an?\s+)?image|insert\s+(?:an?\s+)?image)\b/i;

const REPORT_VISUAL_TABLE_RE =
  /\b(?:table|comparison\s+table|comparison\s+matrix|markdown\s+table|summary\s+table)\b/i;

const REPORT_EDIT_ACTION_RE =
  /\b(?:add|insert|include|embed|put|create|draw|generate|build|render|edit|update|rewrite|rephrase|revise|tighten|shorten|condense|expand|lengthen|elaborate|reformat|format|polish|simplify|remove|delete|drop|cut|trim|replace|fix|correct|move|reorder|restructure)\b/i;

const REPORT_EDIT_TARGET_RE =
  /\b(?:report|manuscript|document|section(?:\s+\d+)?|chapter(?:\s+\d+)?|subsection|paragraph|intro(?:duction)?|conclusion|executive\s+summary|abstract|summary|heading|bullets?|bullet\s+points?|tone|style|diagram|flowchart|chart|graph|visual|mind[\s-]?map|image|figure|table|matrix)\b/i;

const REPORT_MAKE_STYLE_RE =
  /\bmake\s+(?:the\s+|this\s+)?(?:report|manuscript|document|section(?:\s+\d+)?|intro(?:duction)?|conclusion|summary|executive\s+summary)\s+(?:shorter|longer|tighter|clearer|simpler|sharper|more\s+concise|more\s+detailed|more\s+formal|more\s+executive)\b/i;

export function normalizeChatRoutingMode(raw?: unknown): ChatRoutingMode {
  if (typeof raw !== 'string') return 'auto';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'chat') return 'chat';
  if (normalized === 'edit_report' || normalized === 'edit') return 'edit_report';
  if (normalized === 'research') return 'research';
  return 'auto';
}

export function extractRequestedSubAgentCount(
  prompt: string,
  explicitCount?: number,
): number | undefined {
  const directive = parseSubAgentDirective(prompt, {
    requestedCount: explicitCount,
  });
  return directive.explicitCount ? directive.requestedCount : undefined;
}

const PINNED_MODEL_FALLBACK_RE =
  /\b(?:using\s+only|only\s+using|use\s+only|only\s+use|pin(?:\s+all)?\s+(?:sub[\s-]?agents?\s+)?to|all\s+(?:sub[\s-]?agents?|agents?)\s+on)\s+([a-z0-9][a-z0-9._:/-]{2,60})\b/i;

export function extractRequestedPinnedModel(
  prompt: string,
  explicitPinned?: string,
): string | undefined {
  const directive = parseSubAgentDirective(prompt, {
    pinnedModel: explicitPinned,
  });
  if (directive.pinnedModel) return directive.pinnedModel;
  const fallback = prompt.match(PINNED_MODEL_FALLBACK_RE)?.[1]?.trim().replace(/[.,;!?]+$/, '');
  const looksLikeModelId =
    Boolean(fallback) &&
    (/[0-9/:.]/.test(fallback!) ||
      /^(?:gemini|claude|gpt|o[134]|deepseek|qwen|llama|mistral|mixtral|gemma|kimi|grok|sonar|command|phi|nemotron|minimax|glm|opus|sonnet|haiku|ollama|openrouter|anthropic|openai|crowllm)(?:[-_./:]|$)/i.test(
        fallback!,
      ));
  if (
    fallback &&
    fallback.length >= 2 &&
    looksLikeModelId &&
    !/^(?:the|all|my|our|free|fast|best|sub|agent|agents|model|models|primary|official|verified|recent|academic|peer-reviewed|public|local)$/i.test(
      fallback,
    )
  ) {
    return fallback;
  }
  return undefined;
}

export function detectEditSubKind(prompt: string): ReportEditSubKind | undefined {
  if (REPORT_VISUAL_MINDMAP_RE.test(prompt)) return 'mindmap';
  if (REPORT_VISUAL_DIAGRAM_RE.test(prompt)) return 'diagram';
  if (REPORT_VISUAL_CHART_RE.test(prompt)) return 'chart';
  if (REPORT_VISUAL_IMAGE_RE.test(prompt)) return 'image';
  if (REPORT_VISUAL_TABLE_RE.test(prompt)) return 'table';
  if (/\b(?:reformat|tighten|shorten|condense|polish|simplify|bullet\s+points?|tone)\b/i.test(prompt)) {
    return 'format';
  }
  if (REPORT_EDIT_ACTION_RE.test(prompt) && REPORT_EDIT_TARGET_RE.test(prompt)) {
    return 'section_edit';
  }
  if (REPORT_MAKE_STYLE_RE.test(prompt)) {
    return 'format';
  }
  return undefined;
}

export function extractTargetSectionHint(prompt: string): string | undefined {
  const numbered = prompt.match(/\b((?:section|chapter|part)\s+\d+(?:\.\d+)?)\b/i);
  if (numbered?.[1]) return numbered[1].trim();
  const quoted = prompt.match(/["“]([^"”]{3,80})["”]/);
  if (quoted?.[1]) return quoted[1].trim();
  const beforeSection = prompt.match(
    /\b(?:in|for|to|under|on|into)\s+(?:the\s+)?([a-z0-9][a-z0-9 &:/-]{2,60}?)\s+(?:section|chapter|part|subsection)\b/i,
  );
  if (beforeSection?.[1]) {
    const candidate = beforeSection[1].trim().replace(/^(?:the|this|that)\s+/i, '').trim();
    if (candidate.length >= 3 && !/^(?:report|document|manuscript|new|next|last|first)$/i.test(candidate)) {
      return candidate;
    }
  }
  const afterSection = prompt.match(
    /\b(?:section|chapter|part|subsection)\s+(?:on|about|titled|called|named)\s+([a-z0-9][a-z0-9 &:/-]{2,60}?)(?:[.,;!?]|\s+(?:with|and|to|showing|using|that)\b|$)/i,
  );
  if (afterSection?.[1]) {
    const candidate = afterSection[1].trim();
    if (candidate.length >= 3) return candidate;
  }
  const named = prompt.match(
    /\b(executive\s+summary|introduction|intro|methodology|background|discussion|conclusion|limitations|recommendations|appendix|findings|results)\b/i,
  );
  if (named?.[1]) return named[1].trim();
  return undefined;
}

export function detectMultiTopicPrompt(prompt: string): boolean {
  const numberedItems = prompt.match(/(?:^|\n|\s)(?:\d+[.)]|[-*•])\s+[^\n]{6,}/g) ?? [];
  if (numberedItems.length >= 3) return true;
  if (/\bpart\s*1\b[\s\S]*\bpart\s*2\b/i.test(prompt)) return true;
  if (/\b(?:multi[\s-]?topic|multi[\s-]?part|cover\s+all\s+\d+\s+topics|exhaustive\s+(?:report|monograph|analysis))\b/i.test(prompt)) {
    return true;
  }
  const semicolonParts = prompt.split(';').map((s) => s.trim()).filter((s) => s.length >= 10);
  if (semicolonParts.length >= 3) return true;
  const commaParts = prompt.split(',').map((s) => s.trim()).filter((s) => s.length >= 8);
  if (commaParts.length >= 4 && EXPLICIT_DEEP_RESEARCH_VERB_RE.test(prompt)) return true;
  return false;
}

function isPureVisualOrEditRequest(prompt: string): boolean {
  const hasVisualNoun =
    REPORT_VISUAL_DIAGRAM_RE.test(prompt) ||
    REPORT_VISUAL_CHART_RE.test(prompt) ||
    REPORT_VISUAL_MINDMAP_RE.test(prompt) ||
    REPORT_VISUAL_IMAGE_RE.test(prompt) ||
    REPORT_VISUAL_TABLE_RE.test(prompt);
  if (hasVisualNoun && REPORT_EDIT_ACTION_RE.test(prompt)) {
    if (VISUAL_EXTERNAL_DATA_CUE_RE.test(prompt)) {
      return false;
    }
    return true;
  }
  if (REPORT_MAKE_STYLE_RE.test(prompt)) {
    return true;
  }
  if (REPORT_EDIT_ACTION_RE.test(prompt) && REPORT_EDIT_TARGET_RE.test(prompt)) {
    if (VISUAL_EXTERNAL_DATA_CUE_RE.test(prompt)) {
      return false;
    }
    return true;
  }
  return false;
}

function isTargetedResearchAppendPrompt(prompt: string): TargetedResearchKind | undefined {
  if (TARGETED_RECHECK_VERIFY_RE.test(prompt)) {
    if (
      TARGETED_SOURCES_HINT_RE.test(prompt) ||
      /\b(?:recheck|re-check|fact[\s-]?check|double[\s-]?check|cross[\s-]?check)\b/i.test(prompt)
    ) {
      return 'recheck_verify';
    }
  }
  if (TARGETED_APPEND_RESEARCH_RE.test(prompt)) {
    return 'append_topic';
  }
  if (
    /\b(?:research|investigate|look\s+up|find\s+sources?\s+(?:on|for|about))\b/i.test(prompt) &&
    /\b(?:also|another\s+topic|to\s+the\s+report|into\s+the\s+report|in\s+the\s+report|existing\s+report)\b/i.test(
      prompt,
    )
  ) {
    return 'append_topic';
  }
  if (
    /\b(?:update|refresh|enrich|augment|expand|supplement)\b/i.test(prompt) &&
    /\b(?:new\s+sources?|fresh\s+sources?|primary\s+sources?|latest\s+(?:sources?|studies|papers|data|evidence))\b/i.test(
      prompt,
    )
  ) {
    return 'append_topic';
  }
  return undefined;
}

export function classifyChatIntent(params: ClassifyChatIntentParams): ClassifiedChatIntent {
  const prompt = params.prompt.trim();
  const mode = normalizeChatRoutingMode(params.explicitMode);
  const requestedSubAgentCount = extractRequestedSubAgentCount(prompt, params.subAgentCount);
  const requestedPinnedModel = extractRequestedPinnedModel(prompt, params.pinnedModel);
  const isMultiTopicPrompt = detectMultiTopicPrompt(prompt);
  const targetSectionHint = extractTargetSectionHint(prompt);
  const editSubKind = detectEditSubKind(prompt);
  const targetedKind = isTargetedResearchAppendPrompt(prompt);

  if (mode === 'chat') {
    return {
      intent: 'chat_qa',
      confidence: 'high',
      reason: 'Explicit user mode override: chat.',
      explicitOverride: true,
      targetSectionHint,
      requestedSubAgentCount: undefined,
      requestedPinnedModel,
      isMultiTopicPrompt,
    };
  }

  if (mode === 'edit_report') {
    return {
      intent: 'report_edit',
      confidence: 'high',
      reason: 'Explicit user mode override: edit_report.',
      explicitOverride: true,
      editSubKind: editSubKind ?? 'section_edit',
      targetSectionHint,
      requestedSubAgentCount: undefined,
      requestedPinnedModel,
      isMultiTopicPrompt,
    };
  }

  if (mode === 'research') {
    if (
      params.hasExistingReport &&
      !FULL_RESEARCH_FROM_SCRATCH_RE.test(prompt) &&
      !isMultiTopicPrompt &&
      targetedKind
    ) {
      return {
        intent: 'targeted_research_append',
        confidence: 'high',
        reason: 'Explicit research mode on existing report with targeted append/recheck request.',
        explicitOverride: true,
        targetedKind,
        targetSectionHint,
        requestedSubAgentCount,
        requestedPinnedModel,
        isMultiTopicPrompt,
      };
    }
    return {
      intent: 'full_deep_research',
      confidence: 'high',
      reason: 'Explicit user mode override: research.',
      explicitOverride: true,
      targetSectionHint,
      requestedSubAgentCount,
      requestedPinnedModel,
      isMultiTopicPrompt,
    };
  }

  if (!prompt || GREETING_OR_SMALLTALK_RE.test(prompt)) {
    return {
      intent: 'chat_qa',
      confidence: 'high',
      reason: 'Conversational greeting or acknowledgement.',
      explicitOverride: false,
      isMultiTopicPrompt: false,
    };
  }

  if (params.hasExistingReport) {
    if (FULL_RESEARCH_FROM_SCRATCH_RE.test(prompt)) {
      return {
        intent: 'full_deep_research',
        confidence: 'high',
        reason: 'Explicit request for a new full deep research report from scratch.',
        explicitOverride: false,
        targetSectionHint,
        requestedSubAgentCount,
        requestedPinnedModel,
        isMultiTopicPrompt,
      };
    }

    const explicitExternalRecheck =
      /\b(?:recheck|re-check|reverify|re-verify|fact[\s-]?check|double[\s-]?check|cross[\s-]?check|audit|validate|new\s+sources?|fresh\s+sources?|primary\s+sources?)\b/i.test(
        prompt,
      );

    if (
      isPureVisualOrEditRequest(prompt) &&
      !BY_THE_WAY_CONVERSATIONAL_RE.test(prompt) &&
      !explicitExternalRecheck &&
      (!targetedKind || targetedKind === 'recheck_verify')
    ) {
      return {
        intent: 'report_edit',
        confidence: 'high',
        reason: `Surgical report update (${editSubKind ?? 'section_edit'}).`,
        explicitOverride: false,
        editSubKind: editSubKind ?? 'section_edit',
        targetSectionHint,
        requestedPinnedModel,
        isMultiTopicPrompt,
      };
    }

    if (targetedKind) {
      return {
        intent: 'targeted_research_append',
        confidence: 'high',
        reason:
          targetedKind === 'recheck_verify'
            ? 'Targeted verification/recheck request against existing report.'
            : 'Targeted topic research & append request for existing report.',
        explicitOverride: false,
        targetedKind,
        targetSectionHint,
        requestedSubAgentCount,
        requestedPinnedModel,
        isMultiTopicPrompt,
      };
    }

    if (
      (requestedSubAgentCount !== undefined && requestedSubAgentCount >= 2) ||
      isMultiTopicPrompt ||
      EXPLICIT_DEEP_RESEARCH_VERB_RE.test(prompt)
    ) {
      if (isMultiTopicPrompt || (requestedSubAgentCount !== undefined && requestedSubAgentCount >= 5)) {
        return {
          intent: 'full_deep_research',
          confidence: 'high',
          reason: 'Multi-topic or explicit multi-agent deep research directive.',
          explicitOverride: false,
          targetSectionHint,
          requestedSubAgentCount,
          requestedPinnedModel,
          isMultiTopicPrompt,
        };
      }
      return {
        intent: 'targeted_research_append',
        confidence: 'medium',
        reason: 'Focused research follow-up on existing report.',
        explicitOverride: false,
        targetedKind: 'append_topic',
        targetSectionHint,
        requestedSubAgentCount,
        requestedPinnedModel,
        isMultiTopicPrompt,
      };
    }

    if (
      BY_THE_WAY_CONVERSATIONAL_RE.test(prompt) ||
      CONVERSATIONAL_QA_RE.test(prompt) ||
      prompt.endsWith('?')
    ) {
      return {
        intent: 'chat_qa',
        confidence: 'high',
        reason: 'Conversational follow-up question about the report or discussion.',
        explicitOverride: false,
        targetSectionHint,
        requestedPinnedModel,
        isMultiTopicPrompt: false,
      };
    }

    return {
      intent: 'chat_qa',
      confidence: 'medium',
      reason: 'Defaulting follow-up message with existing report to fast conversational chat.',
      explicitOverride: false,
      targetSectionHint,
      requestedPinnedModel,
      isMultiTopicPrompt: false,
    };
  }

  if (
    FULL_RESEARCH_FROM_SCRATCH_RE.test(prompt) ||
    EXPLICIT_DEEP_RESEARCH_VERB_RE.test(prompt) ||
    isMultiTopicPrompt ||
    requestedSubAgentCount !== undefined
  ) {
    return {
      intent: 'full_deep_research',
      confidence: 'high',
      reason: 'New deep research topic or multi-agent research directive.',
      explicitOverride: false,
      targetSectionHint,
      requestedSubAgentCount,
      requestedPinnedModel,
      isMultiTopicPrompt,
    };
  }

  if (BY_THE_WAY_CONVERSATIONAL_RE.test(prompt)) {
    return {
      intent: 'chat_qa',
      confidence: 'high',
      reason: 'Casual conversational prompt.',
      explicitOverride: false,
      requestedPinnedModel,
      isMultiTopicPrompt: false,
    };
  }

  const wordCount = prompt.split(/\s+/).filter(Boolean).length;
  if (CONVERSATIONAL_QA_RE.test(prompt) && wordCount <= 12 && !/\b(?:202\d|report|analysis|compare|versus|vs\.?)\b/i.test(prompt)) {
    return {
      intent: 'chat_qa',
      confidence: 'medium',
      reason: 'Short conversational question without deep research scope.',
      explicitOverride: false,
      requestedPinnedModel,
      isMultiTopicPrompt: false,
    };
  }

  return {
    intent: 'full_deep_research',
    confidence: 'medium',
    reason: 'New session research topic.',
    explicitOverride: false,
    targetSectionHint,
    requestedSubAgentCount,
    requestedPinnedModel,
    isMultiTopicPrompt,
  };
}
