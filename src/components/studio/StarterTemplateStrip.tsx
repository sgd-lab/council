import { memo } from 'react';
import { motion } from 'motion/react';
import { FileText, Upload } from 'lucide-react';
import {
  DOCUMENT_STARTER_TEMPLATES,
  type DocumentStarterTemplate,
} from '../../council/documentTemplates';
import { COUNCIL_MOTION } from '../../design/motion';

interface StarterTemplateStripProps {
  onSelectTemplate: (template: DocumentStarterTemplate) => void;
  onOpenImportManuscript?: () => void;
}

export const StarterTemplateStrip = memo(function StarterTemplateStrip({
  onSelectTemplate,
  onOpenImportManuscript,
}: StarterTemplateStripProps) {
  const structuredTemplates = DOCUMENT_STARTER_TEMPLATES.filter((t) => t.id !== 'blank');

  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={COUNCIL_MOTION.springSnappy}
      data-testid="starter-template-strip"
      aria-label="Document starter templates"
      className="print-hide mb-6 rounded-xl border border-hairline bg-desk/65 p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
        <div>
          <h2 className="text-[12.5px] font-medium text-ink">
            Start writing, or pick a manuscript structure
          </h2>
          <p className="text-[11.5px] text-ink-muted mt-0.5">
            Type directly below, press <kbd className="font-mono text-[10.5px] px-1 py-0.5 rounded border border-hairline bg-surface text-ink">@</kbd> to cite any paper from your Library, or apply a template. This bar hides automatically once you begin.
          </p>
        </div>
        {onOpenImportManuscript && (
          <button
            type="button"
            onClick={onOpenImportManuscript}
            data-testid="starter-strip-import-btn"
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-hairline bg-surface hover:bg-recessed text-[12px] font-medium text-ink-secondary hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Upload className="size-3.5 text-accent" aria-hidden="true" />
            <span>Import .docx / .md / .tex</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {structuredTemplates.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            onClick={() => onSelectTemplate(tpl)}
            data-testid={`starter-template-${tpl.id}`}
            className="group flex flex-col items-start text-left p-3 rounded-lg border border-hairline bg-surface hover:border-border-strong hover:bg-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <div className="w-full flex items-center justify-between gap-2 mb-1">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink group-hover:text-accent transition-colors min-w-0">
                <FileText className="size-3.5 text-ink-muted group-hover:text-accent shrink-0" aria-hidden="true" />
                <span className="truncate">{tpl.label}</span>
              </span>
              <span className="font-mono text-[10px] tabular-nums text-ink-muted whitespace-nowrap shrink-0">
                {tpl.sectionCount} sec
              </span>
            </div>
            <span className="text-[11px] text-ink-muted leading-snug">
              {tpl.shortDescription}
            </span>
          </button>
        ))}
      </div>
    </motion.section>
  );
});
