import type {
  CouncilSession,
  CouncilSummary,
  ModelCatalogEntry,
  ProviderRoutingMode,
  ResearchMode,
  ThinkingLevelOption,
} from '../../council/types';
import type { ResearchSkill } from '../../council/researchSkills';
import type { LibraryCollection, LibraryDocument } from '../../council/client';
import type { ChatManuscriptActionPayload } from '../../council/manuscriptPatch';
import type { CompactionResultResponse, StreamHealthInfo } from '../../council/longChatTypes';
import type { ChatMessage } from '../../council/types';

export interface ChatPaneSkillInput {
  id: string;
  slug?: string;
  slashCommand?: string;
  title?: string;
  label?: string;
  description: string;
  promptTemplate: string;
  badge?: string;
  recommendedMode?: ResearchMode;
}

export interface QuotedExcerpt {
  id: string;
  text: string;
  sectionHeading?: string;
}

export type QuotedQuickActionMode = 'explain' | 'verify' | 'simplify' | 'challenge';

export interface LargePasteState {
  text: string;
  charCount: number;
}

export type ChatMentionItem =
  | { kind: 'folder'; id: string; label: string; docIds: string[]; count: number }
  | { kind: 'doc'; id: string; label: string; badge: string; doc: LibraryDocument };

export type ChatRoutingMode = 'auto' | 'chat' | 'edit_report' | 'research';

export type ChatRoutingIntent =
  | 'chat_qa'
  | 'report_edit'
  | 'targeted_research_append'
  | 'full_deep_research';

export interface ChatMessageRoutingMeta {
  intent: ChatRoutingIntent;
  updatedReport: boolean;
  subAgentsUsed: number;
  partsCompleted: number;
}

export interface SendChatPromptOptions {
  chatMode?: ChatRoutingMode;
}

export interface MultiPartProgressInfo {
  current: number;
  total: number;
  title?: string;
}

export interface WaveProgressInfo {
  current: number;
  total: number;
}

export interface LiveActivityLike {
  id: string;
  timestamp: string;
  agentName: string;
  role: string;
  model: string;
  kind:
    | 'delegation'
    | 'thinking'
    | 'search'
    | 'read'
    | 'draft'
    | 'audit'
    | 'handoff_report'
    | 'synthesis'
    | 'error';
  status: 'running' | 'done' | 'error';
  title: string;
  detail?: string;
  thoughtText?: string;
  searchQuery?: string;
  provider?: string;
  sources?: Array<{ title: string; url: string; domain: string }>;
  targetAgent?: string;
  wordCount?: number;
  citationCount?: number;
  durationMs?: number;
}

export interface ChatPaneProps {
  session: CouncilSession | null;
  isDraftNewChat: boolean;
  summaries: CouncilSummary[];
  models: ModelCatalogEntry[];
  totalModelCount?: number;
  selectedModel: string;
  selectedThinking: ThinkingLevelOption;
  selectedProvider: ProviderRoutingMode;
  researchMode: ResearchMode;
  chatMode?: ChatRoutingMode;
  submitting: boolean;
  onChangeModel: (model: string) => void;
  onChangeThinking: (level: ThinkingLevelOption) => void;
  onChangeProvider: (provider: ProviderRoutingMode) => void;
  onChangeResearchMode: (mode: ResearchMode) => void;
  onChangeChatMode?: (mode: ChatRoutingMode) => void;
  onSelectSession: (id: string) => void;
  onRenameSession?: (id: string, title: string) => Promise<void>;
  onDeleteSession?: (id: string) => Promise<void>;
  onStartNewChat: () => void;
  onSendPrompt: (prompt: string, opts?: SendChatPromptOptions) => Promise<void>;
  onStopRun: () => Promise<void>;
  onEditMessage: (messageId: string, prompt: string, opts?: SendChatPromptOptions) => Promise<void>;
  onRetryMessage: (messageId: string, opts?: SendChatPromptOptions) => Promise<void>;
  onOpenReport: () => void;
  onOpenOverview?: () => void;
  onOpenSubAgentChat?: (agentName: string) => void;
  onOpenSubAgentInSidePane?: (subagentId: string) => void;
  onRespondToChildApproval?: (
    threadId: string,
    requestId: string,
    decision: 'approved' | 'rejected' | 'answered',
    response?: string,
  ) => Promise<void> | void;
  onOpenBoard: () => void;
  onOpenModelSettings: () => void;
  vaultDocumentCount?: number;
  vaultUploading?: boolean;
  onUploadVaultFiles?: (files: File[]) => Promise<void>;
  onOpenVault?: () => void;
  scopedDocIds?: string[];
  onScopedDocIdsChange?: (ids: string[]) => void;
  onClearScopedDocs?: () => void;
  documents?: LibraryDocument[];
  collections?: LibraryCollection[];
  onOpenDocument?: (doc: LibraryDocument) => void;
  onQuickImportIdentifier?: (identifier: string) => Promise<void>;
  hideSessionDrawer?: boolean;
  onOpenImportModal?: () => void;
  onRunCitationAudit?: () => Promise<void> | void;
  onExportReport?: () => void;
  onDeleteCurrentSession?: () => Promise<void> | void;
  onOpenShortcuts?: () => void;
  onInvokeSkill?: (skill: ResearchSkill) => void;
  researchSkills?: Array<ResearchSkill | ChatPaneSkillInput>;
  quotedExcerpt?: QuotedExcerpt | null;
  onClearQuotedExcerpt?: () => void;
  onInsertIntoManuscript?: (payload: ChatManuscriptActionPayload) => void;
  onProposeManuscriptPatch?: (payload: ChatManuscriptActionPayload) => void;
  streamHealth?: StreamHealthInfo;
  onResyncStream?: () => void;
  onPrependOlderMessages?: (councilId: string, older: ChatMessage[]) => void;
  onResumeRun?: (runId: string) => Promise<void>;
  onCompactNow?: (opts?: { targetRatio?: number }) => Promise<CompactionResultResponse | undefined>;
  onJumpToSeq?: (seq: number) => void;
}
