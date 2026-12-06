export type ReasoningMode = 'effort' | 'toggle' | 'fixed' | 'none';

export type ReasoningSource =
  | 'user_override'
  | 'provider_api'
  | 'models_dev'
  | 'snapshot'
  | 'unknown';

export type ReasoningOverrideMode = 'auto' | 'effort' | 'toggle' | 'fixed' | 'none';

export interface ReasoningSupport {
  supported: boolean;
  mode: ReasoningMode;
  levels: string[];
  default: string | null;
  source: ReasoningSource;
}

export interface ReasoningOverrideEntry {
  mode: ReasoningOverrideMode;
  levels?: string[];
  updatedAt: string;
}

export interface ComposerReasoningOption {
  value: string;
  label: string;
}

export interface ComposerReasoningState {
  visible: boolean;
  interactive: boolean;
  mode: ReasoningMode;
  options: ComposerReasoningOption[];
  effectiveValue: string;
  resetNeeded: boolean;
  badgeLabel?: string;
}

export interface OpenAiReasoningPayloadParams {
  provider: string;
  modelId: string;
  support?: ReasoningSupport;
  selectedLevel?: string;
}

export interface OpenAiReasoningPayloadResult {
  bodyPatch: Record<string, unknown>;
  omitTemperature?: boolean;
}

const CANONICAL_EFFORT_MAP: Record<string, string> = {
  auto: 'auto',
  default: 'auto',
  minimal: 'minimal',
  min: 'minimal',
  low: 'low',
  medium: 'medium',
  med: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  extra_high: 'xhigh',
  extrahigh: 'xhigh',
  max: 'max',
  maximum: 'max',
  ultra_fast: 'ultra_fast',
  ultrafast: 'ultra_fast',
  fast: 'fast',
  on: 'on',
  enabled: 'on',
  true: 'on',
  off: 'off',
  disabled: 'off',
  false: 'off',
};

const EFFORT_LABELS: Record<string, string> = {
  auto: 'Auto',
  ultra_fast: 'Ultra Fast',
  fast: 'Fast',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  on: 'On',
  off: 'Off',
};

export const KNOWN_EFFORT_TOKENS = new Set<string>([
  'ultra_fast',
  'fast',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export function normalizeEffortToken(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!cleaned) return null;
  return CANONICAL_EFFORT_MAP[cleaned] ?? null;
}

export function formatEffortLabel(level: string): string {
  const normalized = normalizeEffortToken(level);
  if (normalized && EFFORT_LABELS[normalized]) {
    return EFFORT_LABELS[normalized];
  }
  const trimmed = String(level ?? '').trim();
  if (!trimmed) return 'Auto';
  return trimmed
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

function isAutoSelection(value: string | undefined | null): boolean {
  if (!value || !value.trim()) return true;
  return value.trim().toUpperCase() === 'AUTO';
}

export function resolveComposerReasoningState(
  support: ReasoningSupport | undefined | null,
  currentSelection: string | undefined | null,
): ComposerReasoningState {
  const selectionIsAuto = isAutoSelection(currentSelection);

  if (!support || !support.supported || support.mode === 'none') {
    return {
      visible: false,
      interactive: false,
      mode: 'none',
      options: [],
      effectiveValue: 'AUTO',
      resetNeeded: !selectionIsAuto,
    };
  }

  if (support.mode === 'fixed') {
    return {
      visible: false,
      interactive: false,
      mode: 'fixed',
      options: [],
      effectiveValue: 'AUTO',
      resetNeeded: !selectionIsAuto,
      badgeLabel: 'Fixed Thinking',
    };
  }

  if (support.mode === 'toggle') {
    const options: ComposerReasoningOption[] = [
      { value: 'AUTO', label: 'Auto' },
      { value: 'off', label: 'Off' },
      { value: 'on', label: 'On' },
    ];
    if (selectionIsAuto) {
      return {
        visible: true,
        interactive: true,
        mode: 'toggle',
        options,
        effectiveValue: 'AUTO',
        resetNeeded: false,
      };
    }
    const normalized = normalizeEffortToken(currentSelection);
    if (normalized === 'on' || normalized === 'off') {
      return {
        visible: true,
        interactive: true,
        mode: 'toggle',
        options,
        effectiveValue: normalized,
        resetNeeded: false,
      };
    }
    return {
      visible: true,
      interactive: true,
      mode: 'toggle',
      options,
      effectiveValue: 'AUTO',
      resetNeeded: true,
    };
  }

  // mode === 'effort'
  const uniqueLevels: string[] = [];
  const seen = new Set<string>();
  for (const rawLevel of support.levels ?? []) {
    const trimmed = String(rawLevel ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (key === 'auto' || seen.has(key)) continue;
    seen.add(key);
    uniqueLevels.push(trimmed);
  }

  if (uniqueLevels.length === 0) {
    return {
      visible: false,
      interactive: false,
      mode: 'fixed',
      options: [],
      effectiveValue: 'AUTO',
      resetNeeded: !selectionIsAuto,
      badgeLabel: 'Fixed Thinking',
    };
  }

  const options: ComposerReasoningOption[] = [
    { value: 'AUTO', label: 'Auto' },
    ...uniqueLevels.map((level) => ({
      value: level,
      label: formatEffortLabel(level),
    })),
  ];

  if (selectionIsAuto) {
    return {
      visible: true,
      interactive: true,
      mode: 'effort',
      options,
      effectiveValue: 'AUTO',
      resetNeeded: false,
    };
  }

  const rawSelection = String(currentSelection).trim();
  const normalizedSelection = normalizeEffortToken(rawSelection);
  const matchedLevel = uniqueLevels.find((level) => {
    if (level === rawSelection || level.toLowerCase() === rawSelection.toLowerCase()) {
      return true;
    }
    const normLevel = normalizeEffortToken(level);
    return Boolean(normalizedSelection && normLevel && normLevel === normalizedSelection);
  });

  if (matchedLevel) {
    return {
      visible: true,
      interactive: true,
      mode: 'effort',
      options,
      effectiveValue: matchedLevel,
      resetNeeded: false,
    };
  }

  return {
    visible: true,
    interactive: true,
    mode: 'effort',
    options,
    effectiveValue: 'AUTO',
    resetNeeded: true,
  };
}

function isSubqSavantModel(provider: string, modelId: string): boolean {
  const p = provider.trim().toLowerCase();
  const m = modelId.trim().toLowerCase();
  return (p === 'subq' && m.includes('savant')) || m.includes('subq-savant') || m.includes('subq:savant');
}

function mapEffortToSupportedLevel(normalized: string, allowedLevels: string[]): string | null {
  if (allowedLevels.length === 0) return normalized;

  const exact = allowedLevels.find(
    (level) =>
      level.toLowerCase() === normalized || normalizeEffortToken(level) === normalized,
  );
  if (exact) return exact;

  // Ordered fallback chains when a generic effort token is passed for a narrower model
  const fallbackChains: Record<string, string[]> = {
    ultra_fast: ['fast', 'minimal', 'low'],
    fast: ['minimal', 'low'],
    minimal: ['low', 'fast'],
    low: ['minimal', 'medium'],
    medium: ['high', 'low'],
    high: ['xhigh', 'max', 'medium'],
    xhigh: ['max', 'high'],
    max: ['xhigh', 'high'],
  };

  const candidates = fallbackChains[normalized] ?? [];
  for (const candidate of candidates) {
    const match = allowedLevels.find(
      (level) =>
        level.toLowerCase() === candidate || normalizeEffortToken(level) === candidate,
    );
    if (match) return match;
  }

  return null;
}

export function buildOpenAiReasoningPayload(
  params: OpenAiReasoningPayloadParams,
): OpenAiReasoningPayloadResult {
  const { provider, modelId, support, selectedLevel } = params;
  const subqSavant = isSubqSavantModel(provider, modelId);
  const omitTemperature = subqSavant ? true : undefined;

  if (isAutoSelection(selectedLevel)) {
    return omitTemperature ? { bodyPatch: {}, omitTemperature } : { bodyPatch: {} };
  }

  const mode: ReasoningMode = support
    ? support.supported
      ? support.mode
      : 'none'
    : 'effort';

  if (mode === 'fixed' || mode === 'none') {
    return omitTemperature ? { bodyPatch: {}, omitTemperature } : { bodyPatch: {} };
  }

  const rawSelected = String(selectedLevel).trim();
  const normalized = normalizeEffortToken(rawSelected);

  if (mode === 'toggle') {
    if (normalized === 'on') {
      return {
        bodyPatch: { enable_thinking: true },
        ...(omitTemperature ? { omitTemperature } : {}),
      };
    }
    if (normalized === 'off') {
      return {
        bodyPatch: { enable_thinking: false },
        ...(omitTemperature ? { omitTemperature } : {}),
      };
    }
    return omitTemperature ? { bodyPatch: {}, omitTemperature } : { bodyPatch: {} };
  }

  // mode === 'effort'
  if (!normalized || normalized === 'auto') {
    // Allow pass-through if support explicitly lists a custom level token
    const customMatch = support?.levels?.find(
      (level) => level.toLowerCase() === rawSelected.toLowerCase(),
    );
    if (customMatch) {
      if (subqSavant && customMatch.toLowerCase() === 'none') {
        return { bodyPatch: {}, omitTemperature: true };
      }
      return {
        bodyPatch: { reasoning_effort: customMatch },
        ...(omitTemperature ? { omitTemperature } : {}),
      };
    }
    return omitTemperature ? { bodyPatch: {}, omitTemperature } : { bodyPatch: {} };
  }

  // SubQ Savant NEVER accepts 'none' or 'off' for reasoning_effort
  if (normalized === 'off' || rawSelected.toLowerCase() === 'none') {
    if (subqSavant) {
      return { bodyPatch: {}, omitTemperature: true };
    }
    const supportsOff = support?.levels?.some((l) => {
      const low = l.toLowerCase();
      return low === 'off' || low === 'none';
    });
    if (!supportsOff) {
      return omitTemperature ? { bodyPatch: {}, omitTemperature } : { bodyPatch: {} };
    }
  }

  if (normalized === 'on') {
    const defaultLevel = support?.default ?? (subqSavant ? 'high' : 'medium');
    return {
      bodyPatch: { reasoning_effort: defaultLevel },
      ...(omitTemperature ? { omitTemperature } : {}),
    };
  }

  const allowedLevels =
    support?.levels && support.levels.length > 0
      ? support.levels
      : subqSavant
        ? ['low', 'high', 'max']
        : [];

  const mapped = mapEffortToSupportedLevel(normalized, allowedLevels);
  if (!mapped || (subqSavant && mapped.toLowerCase() === 'none')) {
    return omitTemperature ? { bodyPatch: {}, omitTemperature } : { bodyPatch: {} };
  }

  return {
    bodyPatch: { reasoning_effort: mapped },
    ...(omitTemperature ? { omitTemperature } : {}),
  };
}

export function stripUnsupportedReasoningParams(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = { ...body };
  delete cleaned.reasoning_effort;
  delete cleaned.reasoning;
  delete cleaned.enable_thinking;
  delete cleaned.thinking;
  if ('temperature' in cleaned && cleaned.temperature !== 1) {
    delete cleaned.temperature;
  }
  return cleaned;
}
