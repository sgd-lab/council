import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Upload } from 'lucide-react';
import type { ChatMessage, ThinkingLevelOption } from '../council/types';
import { resolveComposerReasoningState } from '../council/reasoningSupport';
import {
  extractQuotedContextForAssistant,
  type ChatManuscriptActionPayload,
  type ManuscriptActionMode,
} from '../council/manuscriptPatch';
import type { SelectOption } from './CustomSelect';
import {
  loadComposerDraft,
  saveComposerDraft,
} from './InlineLibraryScopePopover';
import { ChatComposer } from './chat/ChatComposer';
import { ChatHeaderBar } from './chat/ChatHeaderBar';
import { ChatMessageList } from './chat/ChatMessageList';
import {
  buildQuotedExcerptPrompt,
  extractClipboardFiles,
  formatCompactTimestamp,
  formatReasoningTag,
  LARGE_PASTE_THRESHOLD,
  PROVIDER_SHORT_LABEL,
} from './chat/chatHelpers';
import type {
  ChatPaneProps,
  ChatPaneSkillInput,
  ChatRoutingMode,
  LargePasteState,
  QuotedQuickActionMode,
} from './chat/types';

export type { ChatPaneSkillInput };

export const ChatPane = memo(function ChatPane({
  session,
  isDraftNewChat,
  summaries,
  models,
  totalModelCount,
  selectedModel,
  selectedThinking,
  selectedProvider,
  researchMode,
  chatMode,
  submitting,
  onChangeModel,
  onChangeThinking,
  onChangeProvider,
  onChangeResearchMode,
  onChangeChatMode,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onStartNewChat,
  onSendPrompt,
  onStopRun,
  onEditMessage,
  onRetryMessage,
  onOpenReport,
  onOpenOverview,
  onOpenSubAgentChat,
  onOpenBoard,
  onOpenModelSettings,
  vaultDocumentCount = 0,
  vaultUploading = false,
  onUploadVaultFiles,
  onOpenVault,
  scopedDocIds = [],
  onScopedDocIdsChange,
  onClearScopedDocs,
  documents = [],
  collections = [],
  onOpenDocument,
  onQuickImportIdentifier,
  hideSessionDrawer = false,
  onOpenImportModal,
  onRunCitationAudit,
  onExportReport,
  onDeleteCurrentSession,
  onOpenShortcuts,
  onInvokeSkill,
  researchSkills,
  quotedExcerpt = null,
  onClearQuotedExcerpt,
  onInsertIntoManuscript,
  onProposeManuscriptPatch,
}: ChatPaneProps) {
  const [internalChatMode, setInternalChatMode] = useState<ChatRoutingMode>('auto');
  const activeChatMode: ChatRoutingMode = chatMode ?? internalChatMode;
  const handleChangeChatMode = onChangeChatMode ?? setInternalChatMode;
  const [copiedChatMd, setCopiedChatMd] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuView, setPlusMenuView] = useState<'menu' | 'scope'>('menu');
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [pastingUploadLabel, setPastingUploadLabel] = useState<string | null>(null);
  const [largePaste, setLargePaste] = useState<LargePasteState | null>(null);
  const [savingLargePaste, setSavingLargePaste] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepthRef = useRef(0);

  const draftStorageKey = isDraftNewChat || !session ? 'draft' : session.id;
  const [draft, setDraft] = useState<string>(() => loadComposerDraft(draftStorageKey));
  const [formError, setFormError] = useState<string | null>(null);
  const [showSearchSettings, setShowSearchSettings] = useState(false);

  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const modelsById = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const activeModelObj = modelsById.get(selectedModel);
  const reasoningState = useMemo(
    () => resolveComposerReasoningState(activeModelObj?.reasoningSupport, selectedThinking),
    [activeModelObj?.reasoningSupport, selectedThinking],
  );
  const messages = isDraftNewChat || !session ? [] : session.chat;
  const isOrchestrating =
    !isDraftNewChat &&
    session !== null &&
    (session.orchestrationStage === 'planning' ||
      session.orchestrationStage === 'researching' ||
      session.orchestrationStage === 'synthesizing' ||
      session.orchestrationStage === 'auditing');

  useEffect(() => {
    if (!isOrchestrating) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOrchestrating, session?.id]);

  useEffect(() => {
    setFormError(null);
    setEditingMsgId(null);
    setEditDraft('');
    setLargePaste(null);
    setDraft(loadComposerDraft(draftStorageKey));
  }, [draftStorageKey]);

  useEffect(() => {
    if (!quotedExcerpt?.id) return;
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [quotedExcerpt?.id]);

  useEffect(() => {
    saveComposerDraft(draftStorageKey, draft);
  }, [draftStorageKey, draft]);

  useEffect(() => {
    if (activeModelObj?.reasoningSupport && reasoningState.resetNeeded) {
      onChangeThinking('AUTO');
    }
  }, [activeModelObj?.id, activeModelObj?.reasoningSupport, reasoningState.resetNeeded, onChangeThinking]);

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    return models.map((m) => {
      const providerName = PROVIDER_SHORT_LABEL[m.provider ?? 'gemini'] ?? m.provider ?? 'Gemini';
      const metaParts = [providerName];
      if (m.isFree) metaParts.push('Free');
      const reasoningTag = formatReasoningTag(m.reasoningSupport);
      const descParts = [reasoningTag, m.quotaNote].filter(Boolean);
      return {
        value: m.id,
        label: m.shortLabel,
        description: descParts.join(' · ') || undefined,
        meta: metaParts.join(' · '),
      };
    });
  }, [models]);

  const thinkingOptions = useMemo<Array<SelectOption<ThinkingLevelOption>>>(
    () =>
      reasoningState.options.map((opt) => ({
        value: opt.value as ThinkingLevelOption,
        label: opt.label,
        description:
          opt.value === 'AUTO'
            ? 'Use provider native default'
            : reasoningState.mode === 'toggle'
              ? opt.value === 'on'
                ? 'Enable extended thinking'
                : 'Disable extended thinking'
              : undefined,
      })),
    [reasoningState.options, reasoningState.mode],
  );

  const handleCopyMessage = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text);
      setCopiedMsgId(msg.id);
      window.setTimeout(() => {
        setCopiedMsgId((prev) => (prev === msg.id ? null : prev));
      }, 1800);
    } catch {
      setFormError('Clipboard copy was blocked by your browser.');
    }
  };

  const handleCopyChatAsMarkdown = async () => {
    if (!session || isDraftNewChat) return;
    const lines: string[] = [`# ${session.title || 'Research Session'}`, ''];
    for (const m of messages) {
      const speaker = m.role === 'user' ? 'You' : 'Council Chair';
      lines.push(`**${speaker}:**`, '', m.text.trim(), '', '---', '');
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n').trim());
      setCopiedChatMd(true);
      window.setTimeout(() => setCopiedChatMd(false), 1800);
    } catch {
      setFormError('Clipboard copy was blocked by your browser.');
    }
  };

  const handleManuscriptAction = (
    msg: ChatMessage,
    msgIndex: number,
    mode: ManuscriptActionMode,
  ) => {
    const content = msg.text.trim();
    if (!content) return;
    const context = extractQuotedContextForAssistant(messages, msgIndex);
    const payload: ChatManuscriptActionPayload = {
      id: `${msg.id}-${mode}-${Date.now()}`,
      messageId: msg.id,
      mode,
      content,
      targetExcerpt: context.targetExcerpt,
      sectionHeading: context.sectionHeading,
      title: mode === 'patch' ? 'Proposed Patch from Council Chat' : 'Insert from Council Chat',
    };
    if (mode === 'insert') {
      onInsertIntoManuscript?.(payload);
    } else {
      onProposeManuscriptPatch?.(payload);
    }
  };

  const handleQuoteMessage = (msg: ChatMessage) => {
    const collapsed = msg.text.replace(/\s+/g, ' ').trim();
    const snippet = collapsed.length > 220 ? `${collapsed.slice(0, 220).trimEnd()}…` : collapsed;
    const quotePrefix = `> ${snippet}\n\n`;
    setDraft((prev) => {
      const base = prev.trimStart();
      return base ? `${quotePrefix}${base}` : quotePrefix;
    });
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    });
  };

  const handleBeginEdit = (msg: ChatMessage) => {
    setEditingMsgId(msg.id);
    setEditDraft(msg.text);
    setFormError(null);
  };

  const handleCancelEdit = () => {
    setEditingMsgId(null);
    setEditDraft('');
  };

  const handleSaveEdit = async (messageId: string) => {
    const cleaned = editDraft.trim();
    if (!cleaned) {
      setFormError('Edited prompt cannot be empty.');
      return;
    }
    setActionBusyId(messageId);
    setFormError(null);
    try {
      setEditingMsgId(null);
      setEditDraft('');
      await onEditMessage(messageId, cleaned, { chatMode: activeChatMode });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to resend edited message.');
      setEditingMsgId(messageId);
      setEditDraft(cleaned);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRetry = async (messageId: string) => {
    setActionBusyId(messageId);
    setFormError(null);
    try {
      await onRetryMessage(messageId, { chatMode: activeChatMode });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to retry this turn.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    setFormError(null);
    try {
      await onStopRun();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to stop the active run.');
    } finally {
      setStopping(false);
    }
  };

  const handleQuotedQuickAction = async (mode: QuotedQuickActionMode) => {
    if (!quotedExcerpt || submitting || isOrchestrating) return;
    const instructions: Record<QuotedQuickActionMode, string> = {
      explain:
        "Explain this passage clearly and simply, grounding every point in the report's cited evidence.",
      verify:
        'Adversarially verify this claim against the underlying primary sources and evidence ledger. Highlight any unsupported leaps, missing caveats, or exact source confirmations.',
      simplify:
        'Provide a concise plain-language breakdown of this passage—key takeaways, jargon translated, and why it matters.',
      challenge:
        'Surface counter-evidence, methodological limitations, alternative interpretations, or blind spots that challenge this passage.',
    };
    const fullPrompt = buildQuotedExcerptPrompt(quotedExcerpt, instructions[mode]);
    setFormError(null);
    onClearQuotedExcerpt?.();
    try {
      await onSendPrompt(fullPrompt, { chatMode: activeChatMode });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to send prompt.');
    }
  };

  const activeDraftKeyRef = useRef(draftStorageKey);
  activeDraftKeyRef.current = draftStorageKey;

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) {
      setFormError('Enter a question, report edit, or research brief first.');
      return;
    }
    const submittedKey = draftStorageKey;
    const finalPrompt = quotedExcerpt
      ? buildQuotedExcerptPrompt(quotedExcerpt, cleaned)
      : cleaned;
    setFormError(null);
    setDraft('');
    setLargePaste(null);
    saveComposerDraft(submittedKey, '');
    if (quotedExcerpt) {
      onClearQuotedExcerpt?.();
    }
    try {
      await onSendPrompt(finalPrompt, { chatMode: activeChatMode });
    } catch (err) {
      if (activeDraftKeyRef.current !== submittedKey) return;
      setFormError(err instanceof Error ? err.message : 'Unable to send prompt.');
      setDraft(cleaned);
    }
  };

  const handleComposerPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length > 0 && onUploadVaultFiles) {
      e.preventDefault();
      setFormError(null);
      setPastingUploadLabel(
        files.length === 1
          ? `Uploading pasted file (${files[0].name})…`
          : `Uploading ${files.length} pasted files…`,
      );
      void onUploadVaultFiles(files)
        .catch((err) => {
          setFormError(
            err instanceof Error ? err.message : 'Unable to upload pasted file.',
          );
        })
        .finally(() => {
          setPastingUploadLabel(null);
        });
      return;
    }

    const pastedText = e.clipboardData?.getData('text/plain') ?? '';
    if (pastedText.length >= LARGE_PASTE_THRESHOLD && onUploadVaultFiles) {
      setLargePaste({ text: pastedText, charCount: pastedText.length });
    }
  };

  const handleSaveLargePasteAsMd = async () => {
    if (!largePaste || !onUploadVaultFiles || savingLargePaste) return;
    const submittedKey = draftStorageKey;
    setSavingLargePaste(true);
    setFormError(null);
    const filename = `pasted-notes-${formatCompactTimestamp()}.md`;
    const file = new File([largePaste.text], filename, { type: 'text/markdown' });
    const textToRemove = largePaste.text;
    try {
      await onUploadVaultFiles([file]);
      if (activeDraftKeyRef.current !== submittedKey) return;
      setDraft((prev) =>
        prev.replace(textToRemove, '').replace(/\n{3,}/g, '\n\n').trim(),
      );
      setLargePaste(null);
    } catch (err) {
      if (activeDraftKeyRef.current !== submittedKey) return;
      setFormError(
        err instanceof Error ? err.message : 'Unable to save pasted notes to library.',
      );
    } finally {
      setSavingLargePaste(false);
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    if (!onUploadVaultFiles) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      void onUploadVaultFiles(files).catch((err) => {
        setFormError(err instanceof Error ? err.message : 'Unable to upload dropped files.');
      });
    }
  };

  const shownCount = models.length;
  const catalogTotal = totalModelCount ?? models.length;

  return (
    <section
      aria-label="Research chat"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="h-full flex flex-col bg-paper min-w-0 relative"
    >
      <AnimatePresence>
        {isDraggingFiles && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            data-testid="chat-drop-overlay"
            className="absolute inset-0 z-50 pointer-events-none flex items-center justify-center bg-paper/85 backdrop-blur-[2px] p-6"
          >
            <div className="rounded-2xl border-2 border-dashed border-accent bg-elevated/95 px-6 py-5 shadow-[var(--shadow-popover)] text-center space-y-2 max-w-xs">
              <div className="w-10 h-10 rounded-full bg-accent-tint text-accent flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="text-[13.5px] font-semibold text-ink">
                Drop files to upload &amp; scope to this chat
              </div>
              <p className="text-[11.5px] text-ink-muted">
                PDF, DOCX, XLSX, CSV, or Markdown indexed immediately
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <ChatHeaderBar
        session={session}
        isDraftNewChat={isDraftNewChat}
        summaries={summaries}
        hideSessionDrawer={hideSessionDrawer}
        scopedDocCount={scopedDocIds.length}
        hasDraft={draft.trim().length > 0}
        showSearchSettings={showSearchSettings}
        copiedChatMd={copiedChatMd}
        onSelectSession={onSelectSession}
        onRenameSession={onRenameSession}
        onDeleteSession={onDeleteSession}
        onDeleteCurrentSession={onDeleteCurrentSession}
        onStartNewChat={onStartNewChat}
        onOpenScopePicker={() => {
          if (onScopedDocIdsChange) {
            setPlusMenuView('scope');
            setPlusMenuOpen(true);
          } else {
            onOpenVault?.();
          }
        }}
        onOpenImportModal={onOpenImportModal}
        onOpenVault={onOpenVault}
        onToggleSearchSettings={() => setShowSearchSettings((v) => !v)}
        onOpenShortcuts={onOpenShortcuts}
        onClearDraft={() => {
          setDraft('');
          saveComposerDraft(draftStorageKey, '');
        }}
        onRunCitationAudit={onRunCitationAudit}
        onExportReport={onExportReport}
        onOpenReport={onOpenReport}
        onCopyChatAsMarkdown={handleCopyChatAsMarkdown}
      />

      <ChatMessageList
        session={session}
        messages={messages}
        selectedModel={selectedModel}
        isOrchestrating={isOrchestrating}
        elapsedSec={elapsedSec}
        stopping={stopping}
        copiedMsgId={copiedMsgId}
        editingMsgId={editingMsgId}
        editDraft={editDraft}
        actionBusyId={actionBusyId}
        onChangeEditDraft={setEditDraft}
        onSelectStarterPrompt={(prompt) => {
          setDraft(prompt);
          setFormError(null);
        }}
        onCopyMessage={handleCopyMessage}
        onBeginEdit={handleBeginEdit}
        onCancelEdit={handleCancelEdit}
        onSaveEdit={handleSaveEdit}
        onRetry={handleRetry}
        onStop={handleStop}
        onQuoteMessage={handleQuoteMessage}
        onManuscriptAction={handleManuscriptAction}
        canInsertIntoManuscript={Boolean(onInsertIntoManuscript)}
        canProposeManuscriptPatch={Boolean(onProposeManuscriptPatch)}
        onOpenReport={onOpenReport}
        onOpenOverview={onOpenOverview}
        onOpenSubAgentChat={onOpenSubAgentChat}
        onOpenBoard={onOpenBoard}
      />

      <ChatComposer
        draft={draft}
        setDraft={setDraft}
        formError={formError}
        setFormError={setFormError}
        textareaRef={textareaRef}
        messages={messages}
        submitting={submitting}
        isOrchestrating={isOrchestrating}
        stopping={stopping}
        selectedModel={selectedModel}
        modelOptions={modelOptions}
        onChangeModel={onChangeModel}
        reasoningState={reasoningState}
        thinkingOptions={thinkingOptions}
        onChangeThinking={onChangeThinking}
        selectedProvider={selectedProvider}
        onChangeProvider={onChangeProvider}
        showSearchSettings={showSearchSettings}
        onToggleSearchSettings={() => setShowSearchSettings((v) => !v)}
        shownCount={shownCount}
        catalogTotal={catalogTotal}
        onOpenModelSettings={onOpenModelSettings}
        researchMode={researchMode}
        onChangeResearchMode={onChangeResearchMode}
        chatMode={activeChatMode}
        onChangeChatMode={handleChangeChatMode}
        vaultDocumentCount={vaultDocumentCount}
        vaultUploading={vaultUploading}
        onUploadVaultFiles={onUploadVaultFiles}
        onOpenVault={onOpenVault}
        onOpenImportModal={onOpenImportModal}
        scopedDocIds={scopedDocIds}
        onScopedDocIdsChange={onScopedDocIdsChange}
        onClearScopedDocs={onClearScopedDocs}
        documents={documents}
        collections={collections}
        onOpenDocument={onOpenDocument}
        plusMenuOpen={plusMenuOpen}
        setPlusMenuOpen={setPlusMenuOpen}
        plusMenuView={plusMenuView}
        setPlusMenuView={setPlusMenuView}
        onQuickImportIdentifier={onQuickImportIdentifier}
        onInvokeSkill={onInvokeSkill}
        researchSkills={researchSkills}
        quotedExcerpt={quotedExcerpt}
        onClearQuotedExcerpt={onClearQuotedExcerpt}
        onQuotedQuickAction={handleQuotedQuickAction}
        pastingUploadLabel={pastingUploadLabel}
        largePaste={largePaste}
        savingLargePaste={savingLargePaste}
        onComposerPaste={handleComposerPaste}
        onSaveLargePasteAsMd={handleSaveLargePasteAsMd}
        onDismissLargePaste={() => setLargePaste(null)}
        onSubmit={handleSubmit}
        onStop={handleStop}
      />
    </section>
  );
});
