import { memo } from 'react';
import {
  FileText,
  X,
} from 'lucide-react';
import { ModelStackIcon, TopologyStarIcon } from '../icons';
import { cn } from '../../lib/utils';
import type { ComposerMentionChipData } from '../../lib/composerMentions';
import { Popover, PopoverPopup, PopoverTrigger } from '../ui';

const CHIP_STYLE_BY_KIND = {
  model: 'border-accent/40 bg-accent-tint text-accent',
  agent: 'border-warn-border bg-warn-tint text-signal-warn',
  source: 'border-hairline-strong bg-desk text-ink-secondary',
} as const;

function MentionIcon({ kind }: { kind: ComposerMentionChipData['kind'] }) {
  switch (kind) {
    case 'model':
      return <ModelStackIcon className="size-3 shrink-0" aria-hidden="true" />;
    case 'agent':
      return <TopologyStarIcon className="size-3 shrink-0" aria-hidden="true" />;
    case 'source':
      return <FileText className="size-3 shrink-0" aria-hidden="true" />;
  }
}

export interface ModelMentionChipProps {
  chip: ComposerMentionChipData;
  onRemove?: (id: string) => void;
  compact?: boolean;
  className?: string;
}

/** Inline chip representing an `@model`, `@agent`, or `@source` routing mention. */
export const ModelMentionChip = memo(function ModelMentionChip({
  chip,
  onRemove,
  compact = false,
  className,
}: ModelMentionChipProps) {
  return (
    <span
      data-slot="mention-chip"
      data-mention-kind={chip.kind}
      data-mention-source={chip.source}
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-tight align-middle whitespace-nowrap',
        CHIP_STYLE_BY_KIND[chip.kind],
        compact ? 'max-w-[160px]' : 'max-w-[220px]',
        className,
      )}
    >
      <Popover>
        <PopoverTrigger
          type="button"
          className="inline-flex items-center gap-1 min-w-0 outline-none hover:underline"
          aria-label={`${chip.kind} mention ${chip.label}`}
        >
          <MentionIcon kind={chip.kind} />
          <span className="truncate">{chip.label}</span>
        </PopoverTrigger>
        <PopoverPopup className="max-w-[260px] p-2.5 space-y-1 text-[12px]">
          <div className="flex items-center gap-1.5 font-semibold text-ink">
            <MentionIcon kind={chip.kind} />
            <span className="truncate">{chip.label}</span>
          </div>
          <div className="text-[11px] uppercase tracking-wider text-ink-faint">{chip.kind} route</div>
          {chip.subtitle && <div className="text-ink-secondary">{chip.subtitle}</div>}
          <div className="font-mono text-[10.5px] text-ink-muted break-all">{chip.source}</div>
        </PopoverPopup>
      </Popover>

      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(chip.id);
          }}
          aria-label={`Remove ${chip.label}`}
          className="rounded hover:bg-black/10 p-0.5 shrink-0"
        >
          <X className="size-2.5" aria-hidden="true" />
        </button>
      )}
    </span>
  );
});
