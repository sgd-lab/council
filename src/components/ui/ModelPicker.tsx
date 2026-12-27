import { memo, useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { AnimatedReasoningIcon, ModelStackIcon, ProviderBrandIcon } from '../icons';
import type { ModelCatalogEntry, ResearchMode, ThinkingLevelOption } from '../../council/types';
import { OptionSelect, type SelectOption, type SelectOptionBadge } from './option-select';
import { formatReasoningTag, PROVIDER_SHORT_LABEL } from '../chat/chatHelpers';
import { getProviderBrandMeta } from '../chat/SubagentsPanel.logic';

export interface ModelPickerProps {
  id?: string;
  testId?: string;
  ariaLabel?: string;
  value: string;
  models: ReadonlyArray<ModelCatalogEntry>;
  onChange: (modelId: string) => void;
  /** Optional synthetic first option such as "Auto / Default" or "Inherit". */
  defaultOption?: {
    value: string;
    label: string;
    description?: string;
  };
  /** Fallback display label if `value` is not present in `models`. */
  fallbackLabel?: string;
  /** Optional link rendered in the picker footer to open Providers & Models settings. */
  onManageModels?: () => void;
  totalCatalogCount?: number;
  size?: 'xs' | 'sm' | 'md';
  variant?: 'default' | 'subtle' | 'pill';
  direction?: 'up' | 'down';
  align?: 'left' | 'right';
  fullWidth?: boolean;
  disabled?: boolean;
  className?: string;
  thinkingLevel?: ThinkingLevelOption;
  thinkingLevels?: ReadonlyArray<{
    value: ThinkingLevelOption;
    label: string;
    description?: string;
  }>;
  onThinkingLevelChange?: (level: ThinkingLevelOption) => void;
  searchMeshEnabled?: boolean;
  onToggleSearchMesh?: () => void;
  researchMode?: ResearchMode;
  onResearchModeChange?: (mode: ResearchMode) => void;
  onOpenChange?: (open: boolean) => void;
}

const PROVIDER_ORDER = [
  'gemini',
  'anthropic',
  'openai',
  'openrouter',
  'ollama',
  'lmstudio',
  'custom',
  'subq',
  'coarena',
  'crowllm',
];

function inferProviderFromModel(model: Pick<ModelCatalogEntry, 'id' | 'provider'>): string {
  if (model.provider) return model.provider.toLowerCase();
  const id = model.id.toLowerCase();
  if (id.includes(':')) return id.slice(0, id.indexOf(':'));
  if (id.startsWith('gemini') || id.startsWith('google/')) return 'gemini';
  if (id.startsWith('claude') || id.startsWith('anthropic/')) return 'anthropic';
  if (id.startsWith('gpt-') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4')) {
    return 'openai';
  }
  return 'custom';
}

function formatContextWindow(tokens?: number): string | null {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1000)}k`;
}

export function ProviderMonogram({
  provider,
  size = 'md',
}: {
  provider?: string | null;
  size?: 'sm' | 'md';
}) {
  const brand = getProviderBrandMeta(provider);
  const dim = size === 'sm' ? 'size-4 text-[9px] rounded-[5px]' : 'size-5.5 text-[10px] rounded-md';
  return (
    <span
      title={brand.label}
      aria-hidden="true"
      className={`inline-flex items-center justify-center border font-mono font-semibold shrink-0 select-none ${dim} ${brand.badgeClass}`}
    >
      {brand.code}
    </span>
  );
}

/**
 * Studio-grade, searchable, provider-grouped Model Picker used uniformly across
 * main chat, subagent side-chat, Home launchpad, STORM personas, and provider settings.
 */
export const ModelPicker = memo(function ModelPicker({
  id,
  testId,
  ariaLabel = 'Select AI model',
  value,
  models,
  onChange,
  defaultOption,
  fallbackLabel,
  onManageModels,
  totalCatalogCount,
  size = 'sm',
  variant = 'default',
  direction = 'up',
  align = 'left',
  fullWidth = false,
  disabled = false,
  className = '',
  onOpenChange,
}: ModelPickerProps) {
  const [providerFilter, setProviderFilter] = useState<string>('all');

  const sortedModels = useMemo(() => {
    return [...models].sort((a, b) => {
      const pa = inferProviderFromModel(a);
      const pb = inferProviderFromModel(b);
      const ia = PROVIDER_ORDER.indexOf(pa);
      const ib = PROVIDER_ORDER.indexOf(pb);
      const ra = ia === -1 ? 99 : ia;
      const rb = ib === -1 ? 99 : ib;
      if (ra !== rb) return ra - rb;
      return (a.shortLabel || a.label).localeCompare(b.shortLabel || b.label);
    });
  }, [models]);

  const availableProviders = useMemo(() => {
    const counts = new Map<string, number>();
    let freeCount = 0;
    for (const m of sortedModels) {
      const p = inferProviderFromModel(m);
      counts.set(p, (counts.get(p) ?? 0) + 1);
      if (m.isFree) freeCount += 1;
    }
    const entries = Array.from(counts.entries()).map(([key, count]) => ({
      id: key,
      label: PROVIDER_SHORT_LABEL[key] ?? getProviderBrandMeta(key).label,
      count,
    }));
    return { entries, freeCount };
  }, [sortedModels]);

  const effectiveFilter =
    providerFilter === 'all' ||
    providerFilter === 'free' ||
    availableProviders.entries.some((p) => p.id === providerFilter)
      ? providerFilter
      : 'all';

  const options = useMemo<Array<SelectOption<string>>>(() => {
    const list: Array<SelectOption<string>> = [];

    if (defaultOption) {
      list.push({
        value: defaultOption.value,
        label: defaultOption.label,
        description: defaultOption.description,
        group: 'Routing',
        icon: (
          <span
            aria-hidden="true"
            className="inline-flex size-5.5 items-center justify-center rounded-md border border-hairline bg-desk text-ink-muted"
          >
            <AnimatedReasoningIcon active={false} className="size-3.5" />
          </span>
        ),
      });
    }

    const visible = sortedModels.filter((m) => {
      if (effectiveFilter === 'all') return true;
      if (effectiveFilter === 'free') return Boolean(m.isFree);
      return inferProviderFromModel(m) === effectiveFilter;
    });

    for (const m of visible) {
      const prov = inferProviderFromModel(m);
      const providerLabel = PROVIDER_SHORT_LABEL[prov] ?? getProviderBrandMeta(prov).label;
      const badges: SelectOptionBadge[] = [];

      const ctx = formatContextWindow(m.inputTokenLimit);
      if (ctx) badges.push({ label: ctx, tone: 'muted' });

      if (m.reasoningSupport?.supported && m.reasoningSupport.mode !== 'none') {
        badges.push({
          label: m.reasoningSupport.mode === 'fixed' ? 'Reasoning' : 'Think',
          tone: 'accent',
        });
      }

      if (m.isFree) {
        badges.push({ label: 'Free', tone: 'done' });
      } else if (m.tier === 'deep') {
        badges.push({ label: 'Deep', tone: 'neutral' });
      } else if (m.tier === 'fast') {
        badges.push({ label: 'Fast', tone: 'muted' });
      }

      const reasonTag = formatReasoningTag(m.reasoningSupport);
      const descParts = [reasonTag, m.quotaNote || m.description].filter(Boolean);

      list.push({
        value: m.id,
        label: m.shortLabel || m.label || m.id,
        description: descParts.join(' · ') || undefined,
        group: providerLabel,
        badges,
        keywords: `${m.id} ${m.label} ${providerLabel} ${m.tier} ${m.isFree ? 'free' : ''} ${
          m.reasoningSupport?.supported ? 'reasoning thinking' : ''
        }`,
        icon: <ProviderBrandIcon provider={prov} modelId={m.id} className="size-4 shrink-0" />,
      });
    }

    // Preserve a currently selected model even if filtered out or not in the catalog list
    const selectedPresent = list.some((o) => o.value === value);
    if (value && !selectedPresent) {
      const catalogMatch = models.find((m) => m.id === value);
      if (catalogMatch) {
        const prov = inferProviderFromModel(catalogMatch);
        list.unshift({
          value: catalogMatch.id,
          label: catalogMatch.shortLabel || catalogMatch.label || catalogMatch.id,
          description: catalogMatch.quotaNote || catalogMatch.description,
          group: 'Selected',
          icon: <ProviderBrandIcon provider={prov} modelId={value} className="size-4 shrink-0" />,
        });
      } else if (fallbackLabel) {
        const prov = inferProviderFromModel({ id: value });
        list.unshift({
          value,
          label: fallbackLabel,
          group: 'Selected',
          icon: <ProviderMonogram provider={prov} size="md" />,
        });
      }
    }

    return list;
  }, [sortedModels, effectiveFilter, defaultOption, value, models, fallbackLabel]);

  const activeModel = useMemo(() => models.find((m) => m.id === value), [models, value]);
  const triggerIcon = activeModel ? (
    <ProviderBrandIcon provider={inferProviderFromModel(activeModel)} modelId={activeModel.id} className="size-3.5 shrink-0" />
  ) : value && defaultOption && value === defaultOption.value ? (
    <AnimatedReasoningIcon active={false} className="size-3.5 text-accent" aria-hidden="true" />
  ) : (
    <ModelStackIcon className="size-3.5 text-ink-muted" aria-hidden="true" />
  );

  const showProviderPills =
    availableProviders.entries.length > 1 || availableProviders.freeCount > 0;

  const headerSlot = showProviderPills ? (
    <div
      role="group"
      aria-label="Filter models by provider"
      className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setProviderFilter('all');
        }}
        className={`shrink-0 px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors ${
          effectiveFilter === 'all'
            ? 'bg-ink text-paper'
            : 'bg-desk text-ink-muted hover:text-ink hover:bg-recessed'
        }`}
      >
        All ({models.length})
      </button>
      {availableProviders.freeCount > 0 && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setProviderFilter('free');
          }}
          className={`shrink-0 px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors ${
            effectiveFilter === 'free'
              ? 'bg-done-tint text-signal-done border border-done-border'
              : 'bg-desk text-ink-muted hover:text-ink hover:bg-recessed'
          }`}
        >
          Free ({availableProviders.freeCount})
        </button>
      )}
      {availableProviders.entries.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setProviderFilter(p.id);
          }}
          className={`shrink-0 px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors ${
            effectiveFilter === p.id
              ? 'bg-accent-tint text-accent border border-accent/30'
              : 'bg-desk text-ink-muted hover:text-ink hover:bg-recessed'
          }`}
        >
          {p.label}
        </button>
      ))}
    </div>
  ) : undefined;

  const footerSlot = (
    <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
      <span className="font-mono tabular-nums">
        {models.length}
        {typeof totalCatalogCount === 'number' && totalCatalogCount > models.length
          ? ` / ${totalCatalogCount}`
          : ''}{' '}
        model{models.length === 1 ? '' : 's'}
      </span>
      {onManageModels && (
        <button
          type="button"
          onClick={() => {
            onManageModels();
          }}
          className="inline-flex items-center gap-1 font-medium text-ink hover:text-accent transition-colors"
        >
          <span>Manage models</span>
          <ArrowUpRight className="size-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );

  return (
    <OptionSelect
      id={id}
      testId={testId}
      ariaLabel={ariaLabel}
      value={value}
      options={options}
      onChange={onChange}
      leadingIcon={triggerIcon}
      searchable={models.length > 4}
      searchPlaceholder="Search models, providers, reasoning…"
      size={size}
      variant={variant}
      direction={direction}
      align={align}
      minMenuWidth="w-[min(340px,calc(100vw-24px))]"
      fullWidth={fullWidth}
      disabled={disabled}
      className={className}
      headerSlot={headerSlot}
      footerSlot={footerSlot}
      emptyMessage="No models match your filter"
      onOpenChange={onOpenChange}
    />
  );
});
