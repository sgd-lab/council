import type { RefObject } from 'react';
import { VoiceDictationControl } from '../chat/VoiceInputPill';

interface StudioMarkdownSourceEditorProps {
  draftMarkdown: string;
  wordCount: number;
  onChangeMarkdown: (next: string) => void;
  onSaveShortcut: () => void;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
}

export function StudioMarkdownSourceEditor({
  draftMarkdown,
  wordCount,
  onChangeMarkdown,
  onSaveShortcut,
  textareaRef,
}: StudioMarkdownSourceEditorProps) {
  return (
    <div className="flex-1 min-w-0 h-full flex flex-col bg-paper">
      <div className="shrink-0 border-b border-hairline px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-muted">
        <span>Raw Markdown source — changes sync directly with Document view</span>
        <div className="flex items-center gap-3 ml-auto">
          <VoiceDictationControl
            ownerKey="studio-markdown-source"
            getText={() => draftMarkdown}
            setDraftText={onChangeMarkdown}
            testId="studio-source-voice-dictate-btn"
            label="Dictate markdown draft"
          />
          <span className="font-mono tabular-nums whitespace-nowrap">
            {wordCount.toLocaleString()} words · {draftMarkdown.split('\n').length} lines
          </span>
        </div>
      </div>
      <label htmlFor="report-markdown-source" className="sr-only">
        Raw Markdown source editor
      </label>
      <textarea
        ref={textareaRef}
        id="report-markdown-source"
        value={draftMarkdown}
        onChange={(e) => onChangeMarkdown(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            onSaveShortcut();
          }
        }}
        spellCheck={false}
        className="flex-1 w-full resize-none px-6 sm:px-10 py-6 font-mono text-[13px] leading-[1.75] text-ink bg-paper focus:outline-none"
      />
    </div>
  );
}
