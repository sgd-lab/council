import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, Search, Sparkles, X } from 'lucide-react';
import { AnimatedReasoningIcon, ModelStackIcon, ProviderBrandIcon } from '../icons';
import type { ModelCatalogEntry, ResearchMode, ThinkingLevelOption } from '../../council/types';
import { formatEffortLabel, resolveComposerReasoningState } from '../../council/reasoningSupport';
import { Popover, PopoverPopup, PopoverTrigger } from './popover';
import { PROVIDER_SHORT_LABEL } from '../chat/chatHelpers';
import { formatDisplayModelName, getProviderBrandMeta } from '../chat/SubagentsPanel.logic';
import { cn } from '../../lib/utils';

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

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-7 px-2 text-[11.5px] gap-1',
  sm: 'h-8 px-2.5 text-[12px] gap-1.5',
  md: 'h-9 px-3 text-[12.5px] gap-1.5',
};

const VARIANT_CLASSES: Record<'default' | 'subtle' | 'pill', string> = {
  default:
    'rounded-lg border border-border bg-surface text-foreground hover:bg-recessed hover:border-border-strong',
  subtle:
    'rounded-md border border-transparent bg-transparent text-ink-secondary hover:text-ink hover:bg-recessed',
  pill:
    'rounded-full border border-border bg-surface text-foreground hover:bg-recessed',
};

/**
 * T3 Code-grade, concise Model Picker with integrated hover/focus thinking-level
 * flyout so users pick both model and reasoning depth without composer bloat.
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
  thinkingLevel,
  onThinkingLevelChange,
  onOpenChange,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [hoveredModelId, setHoveredModelId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const thinkingEnabled = typeof onThinkingLevelChange === 'function';

  useEffect(() => {
    if (open) {
      setHoveredModelId(value || null);
      if (models.length > 5) {
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
    } else {
      setSearchQuery('');
      setHoveredModelId(null);
    }
  }, [open, value, models.length]);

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

  const groupedModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = sortedModels.filter((m) => {
      if (effectiveFilter === 'free' && !m.isFree) return false;
      if (
        effectiveFilter !== 'all' &&
        effectiveFilter !== 'free' &&
        inferProviderFromModel(m) !== effectiveFilter
      ) {
        return false;
      }
      if (!q) return true;
      const prov = inferProviderFromModel(m);
      const providerLabel = PROVIDER_SHORT_LABEL[prov] ?? getProviderBrandMeta(prov).label;
      const hay = `${m.id} ${m.label} ${m.shortLabel ?? ''} ${providerLabel} ${m.isFree ? 'free' : ''}`.toLowerCase();
      return hay.includes(q);
    });

    const groups: Array<{ group: string; items: ModelCatalogEntry[] }> = [];
    const byGroup = new Map<string, ModelCatalogEntry[]>();
    for (const m of filtered) {
      const prov = inferProviderFromModel(m);
      const providerLabel = PROVIDER_SHORT_LABEL[prov] ?? getProviderBrandMeta(prov).label;
      let bucket = byGroup.get(providerLabel);
      if (!bucket) {
        bucket = [];
        byGroup.set(providerLabel, bucket);
        groups.push({ group: providerLabel, items: bucket });
      }
      bucket.push(m);
    }
    return groups;
  }, [sortedModels, effectiveFilter, searchQuery]);

  const activeModel = useMemo(() => models.find((m) => m.id === value), [models, value]);
  const hoveredModel = useMemo(
    () => models.find((m) => m.id === hoveredModelId) ?? activeModel ?? null,
    [models, hoveredModelId, activeModel],
  );

  const hoveredReasoningState = useMemo(() => {
    if (!hoveredModel) return null;
    const seedSelection = hoveredModel.id === value ? thinkingLevel : 'AUTO';
    return resolveComposerReasoningState(hoveredModel.reasoningSupport, seedSelection);
  }, [hoveredModel, value, thinkingLevel]);

  const activeReasoningState = useMemo(() => {
    if (!activeModel) return null;
    return resolveComposerReasoningState(activeModel.reasoningSupport, thinkingLevel);
  }, [activeModel, thinkingLevel]);

  const triggerLabel = activeModel
    ? formatDisplayModelName(activeModel.id, activeModel.shortLabel || activeModel.label)
    : value && defaultOption && value === defaultOption.value
      ? defaultOption.label
      : fallbackLabel
        ? formatDisplayModelName(value, fallbackLabel)
        : value
          ? formatDisplayModelName(value)
          : 'Select model';

  const triggerThinkingBadge = useMemo(() => {
    if (!thinkingEnabled || !activeReasoningState) return null;
    if (activeReasoningState.interactive) {
      const eff = activeReasoningState.effectiveValue;
      return eff === 'AUTO' ? 'Auto' : formatEffortLabel(eff);
    }
    if (activeReasoningState.mode === 'fixed') return 'Fixed';
    return null;
  }, [thinkingEnabled, activeReasoningState]);

  const triggerIcon = activeModel ? (
    <ProviderBrandIcon
      provider={inferProviderFromModel(activeModel)}
      modelId={activeModel.id}
      className="size-3.5 shrink-0"
    />
  ) : value && defaultOption && value === defaultOption.value ? (
    <AnimatedReasoningIcon active={false} className="size-3.5 text-accent" aria-hidden="true" />
  ) : (
    <ModelStackIcon className="size-3.5 text-ink-muted" aria-hidden="true" />
  );

  const showProviderPills =
    availableProviders.entries.length > 1 || availableProviders.freeCount > 0;

  const handleSelectModel = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
    onOpenChange?.(false);
  };

  const handleSelectModelAndThinking = (modelId: string, level: ThinkingLevelOption) => {
    if (modelId !== value) {
      onChange(modelId);
    }
    onThinkingLevelChange?.(level);
    setOpen(false);
    onOpenChange?.(false);
  };

  const flatSelectableIds = useMemo(() => {
    const ids: string[] = [];
    if (defaultOption) ids.push(defaultOption.value);
    for (const grp of groupedModels) {
      for (const m of grp.items) ids.push(m.id);
    }
    return ids;
  }, [defaultOption, groupedModels]);

  const handlePopoverKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      onOpenChange?.(false);
      return;
    }
    if (flatSelectableIds.length === 0) return;

    const target = e.target as HTMLElement | null;
    const inFlyout = Boolean(target && flyoutRef.current?.contains(target));

    if (inFlyout) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const activeBtn = listboxRef.current?.querySelector<HTMLButtonElement>(
          `[data-model-id="${CSS.escape(hoveredModelId ?? value)}"]`,
        );
        (activeBtn ?? searchInputRef.current)?.focus();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = Array.from(
          flyoutRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
        );
        if (items.length > 0) {
          e.preventDefault();
          const cur = items.indexOf(document.activeElement as HTMLButtonElement);
          const nextIdx =
            e.key === 'ArrowDown'
              ? (cur + 1) % items.length
              : (cur <= 0 ? items.length - 1 : cur - 1);
          items[nextIdx]?.focus();
        }
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const currentId = hoveredModelId ?? value;
      const curIdx = flatSelectableIds.indexOf(currentId);
      const nextIdx =
        e.key === 'ArrowDown'
          ? (curIdx + 1) % flatSelectableIds.length
          : (curIdx <= 0 ? flatSelectableIds.length - 1 : curIdx - 1);
      const nextId = flatSelectableIds[nextIdx];
      if (nextId !== undefined) {
        setHoveredModelId(nextId);
        const btn = listboxRef.current?.querySelector<HTMLButtonElement>(
          `[data-model-id="${CSS.escape(nextId)}"]`,
        );
        btn?.scrollIntoView({ block: 'nearest' });
      }
      return;
    }

    if (e.key === 'ArrowRight' && thinkingEnabled && flyoutRef.current) {
      const firstOpt = flyoutRef.current.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
      if (firstOpt) {
        e.preventDefault();
        firstOpt.focus();
      }
      return;
    }

    if (e.key === 'Enter' && target === searchInputRef.current) {
      const chosenId =
        hoveredModelId && flatSelectableIds.includes(hoveredModelId)
          ? hoveredModelId
          : flatSelectableIds[0];
      if (chosenId !== undefined) {
        e.preventDefault();
        handleSelectModel(chosenId);
      }
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <PopoverTrigger
        render={
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            data-testid={testId || (id ? `${id}-trigger` : 'model-picker-trigger')}
            className={cn(
              'inline-flex items-center justify-between font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:opacity-50 disabled:pointer-events-none',
              SIZE_CLASSES[size],
              VARIANT_CLASSES[variant],
              fullWidth && 'w-full',
              className,
            )}
          />
        }
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {triggerIcon}
          <span className="truncate">{triggerLabel}</span>
          {triggerThinkingBadge && (
            <span
              data-testid="model-picker-thinking-chip"
              className="hidden sm:inline-flex items-center text-[10.5px] font-normal text-muted-foreground shrink-0 before:content-['·'] before:mr-1 before:opacity-60"
            >
              {triggerThinkingBadge}
            </span>
          )}
        </span>
        <ChevronDown
          className={cn(
            'size-3 text-ink-faint shrink-0 transition-transform duration-150',
            open && 'rotate-180',
          )}
          aria-hidden="true"
        />
      </PopoverTrigger>

      <PopoverPopup
        side={direction === 'up' ? 'top' : 'bottom'}
        align={align === 'right' ? 'end' : 'start'}
        sideOffset={6}
        data-testid="model-picker-popover"
        className="p-0 overflow-visible border-0 bg-transparent shadow-none w-auto max-w-[calc(100vw-24px)]"
      >
        <div className="flex items-stretch gap-1.5" onKeyDown={handlePopoverKeyDown}>
          {/* Primary Model List */}
          <div className="w-[min(296px,calc(100vw-24px))] rounded-xl border border-border-strong bg-surface shadow-xl overflow-hidden flex flex-col">
            {/* Search & Compact Provider Filter Strip */}
            {(models.length > 5 || showProviderPills) && (
              <div className="px-2.5 pt-2 pb-1.5 border-b border-border space-y-1.5 bg-desk/35">
                {models.length > 5 && (
                  <div className="relative">
                    <Search
                      className="size-3.5 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter models…"
                      aria-label="Filter models"
                      className="w-full h-7 pl-7 pr-6 rounded-md bg-surface border border-border text-[12px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-accent"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}

                {showProviderPills && (
                  <div
                    role="group"
                    aria-label="Filter models by provider"
                    className="flex items-center gap-0.5 overflow-x-auto no-scrollbar"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setProviderFilter('all');
                      }}
                      className={cn(
                        'shrink-0 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors',
                        effectiveFilter === 'all'
                          ? 'bg-recessed text-foreground'
                          : 'text-muted-foreground hover:text-foreground hover:bg-recessed/60',
                      )}
                    >
                      All
                    </button>
                    {availableProviders.freeCount > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setProviderFilter('free');
                        }}
                        className={cn(
                          'shrink-0 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors',
                          effectiveFilter === 'free'
                            ? 'bg-done-tint text-signal-done'
                            : 'text-muted-foreground hover:text-foreground hover:bg-recessed/60',
                        )}
                      >
                        Free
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
                        className={cn(
                          'shrink-0 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors',
                          effectiveFilter === p.id
                            ? 'bg-recessed text-foreground'
                            : 'text-muted-foreground hover:text-foreground hover:bg-recessed/60',
                        )}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Clean Single-Line Model Rows */}
            <div ref={listboxRef} className="max-h-[300px] overflow-y-auto py-1" role="listbox" aria-label={ariaLabel}>
              {defaultOption && (
                <div className="px-1 pb-1 mb-1 border-b border-border/60">
                  <button
                    type="button"
                    role="option"
                    data-model-id={defaultOption.value}
                    aria-selected={value === defaultOption.value}
                    onMouseEnter={() => setHoveredModelId(defaultOption.value)}
                    onFocus={() => setHoveredModelId(defaultOption.value)}
                    onClick={() => handleSelectModel(defaultOption.value)}
                    className={cn(
                      'w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors',
                      value === defaultOption.value || hoveredModelId === defaultOption.value
                        ? 'bg-recessed text-foreground'
                        : 'text-ink-secondary hover:bg-recessed/70 hover:text-foreground',
                    )}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <AnimatedReasoningIcon active={false} className="size-3.5 text-accent shrink-0" />
                      <span className="text-[12.5px] font-medium truncate">{defaultOption.label}</span>
                    </span>
                    {value === defaultOption.value && (
                      <Check className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}

              {groupedModels.length === 0 ? (
                <div className="px-3 py-6 text-center text-[12px] text-muted-foreground">
                  No models match your filter
                </div>
              ) : (
                groupedModels.map(({ group, items }) => (
                  <div key={group} className="px-1 py-0.5">
                    <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-[0.06em] text-muted-foreground/80">
                      {group}
                    </div>
                    {items.map((m) => {
                      const prov = inferProviderFromModel(m);
                      const isSelected = m.id === value;
                      const isHovered = m.id === hoveredModel?.id;
                      const ctx = formatContextWindow(m.inputTokenLimit);
                      const supportsEffort =
                        m.reasoningSupport?.supported &&
                        (m.reasoningSupport.mode === 'effort' || m.reasoningSupport.mode === 'toggle');

                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="option"
                          data-model-id={m.id}
                          aria-selected={isSelected}
                          data-testid={`model-option-${m.id}`}
                          onMouseEnter={() => setHoveredModelId(m.id)}
                          onFocus={() => setHoveredModelId(m.id)}
                          onClick={() => handleSelectModel(m.id)}
                          className={cn(
                            'w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors',
                            isHovered || isSelected
                              ? 'bg-recessed text-foreground'
                              : 'text-ink-secondary hover:bg-recessed/70 hover:text-foreground',
                          )}
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            <ProviderBrandIcon
                              provider={prov}
                              modelId={m.id}
                              className="size-3.5 shrink-0"
                            />
                            <span className="text-[12.5px] font-medium truncate">
                              {formatDisplayModelName(m.id, m.shortLabel || m.label)}
                            </span>
                          </span>

                          <span className="inline-flex items-center gap-1.5 shrink-0">
                            {m.isFree && (
                              <span className="text-[10px] font-mono text-signal-done">Free</span>
                            )}
                            {ctx && (
                              <span className="text-[10.5px] font-mono tabular-nums text-muted-foreground">
                                {ctx}
                              </span>
                            )}
                            {isSelected && (
                              <Check className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                            )}
                            {thinkingEnabled && (
                              <ChevronRight
                                className={cn(
                                  'size-3 shrink-0 transition-opacity',
                                  isHovered
                                    ? 'text-foreground opacity-100'
                                    : supportsEffort
                                      ? 'text-muted-foreground opacity-50'
                                      : 'opacity-20',
                                )}
                                aria-hidden="true"
                              />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            {/* Minimal Footer */}
            <div className="px-3 py-2 border-t border-border bg-desk/35 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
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
                    setOpen(false);
                    onOpenChange?.(false);
                    onManageModels();
                  }}
                  className="inline-flex items-center gap-0.5 font-medium text-foreground hover:text-accent transition-colors"
                >
                  <span>Manage</span>
                  <ArrowUpRight className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Integrated Thinking-Level Flyout (shown seamlessly beside hovered/active model) */}
          {thinkingEnabled && hoveredModel && hoveredReasoningState && (
            <div
              ref={flyoutRef}
              data-testid="model-thinking-flyout"
              className="w-[172px] rounded-xl border border-border-strong bg-surface shadow-xl overflow-hidden flex flex-col self-start"
            >
              <div className="px-2.5 py-2 border-b border-border bg-desk/35">
                <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.06em] text-muted-foreground">
                  <Sparkles className="size-3 text-accent shrink-0" aria-hidden="true" />
                  <span>Thinking</span>
                </div>
                <div className="mt-0.5 text-[11.5px] font-medium text-foreground truncate">
                  {formatDisplayModelName(hoveredModel.id, hoveredModel.shortLabel || hoveredModel.label)}
                </div>
              </div>

              {hoveredReasoningState.interactive && hoveredReasoningState.options.length > 0 ? (
                <div className="p-1 space-y-0.5" role="menu" aria-label="Thinking depth">
                  {hoveredReasoningState.options.map((opt) => {
                    const isCurrentModel = hoveredModel.id === value;
                    const isSelectedLevel =
                      isCurrentModel &&
                      hoveredReasoningState.effectiveValue.toLowerCase() ===
                        opt.value.toLowerCase();
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelectedLevel}
                        data-testid={`thinking-option-${opt.value.toLowerCase()}`}
                        onClick={() =>
                          handleSelectModelAndThinking(
                            hoveredModel.id,
                            opt.value as ThinkingLevelOption,
                          )
                        }
                        className={cn(
                          'w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12px] transition-colors',
                          isSelectedLevel
                            ? 'bg-recessed text-foreground font-medium'
                            : 'text-ink-secondary hover:bg-recessed/70 hover:text-foreground',
                        )}
                      >
                        <span className="truncate">{opt.label}</span>
                        {isSelectedLevel && (
                          <Check className="size-3.5 text-accent shrink-0" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="px-3 py-3 text-[11.5px] text-muted-foreground leading-relaxed">
                  {hoveredReasoningState.mode === 'fixed'
                    ? 'Uses built-in fixed reasoning. Effort level cannot be changed.'
                    : 'This model does not support configurable thinking levels.'}
                </div>
              )}
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
