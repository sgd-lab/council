import { z } from 'zod';
import {
  disableAirGapMode,
  enableAirGapMode,
  getAirGapStatus,
  getAllowedLocalEndpoints,
  isAirGapEnabled,
  normalizeAndValidateAllowedLocalEndpoints,
  setAllowedLocalEndpoints,
  type AirGapConfig,
  type AirGapStatus,
} from './airGapGuard';
import { getAppSetting, setAppSetting } from './chatsDb';
import {
  MAX_CUSTOM_PATTERN_LENGTH,
  MAX_CUSTOM_PII_PATTERNS,
  parsePiiMode,
  validateCustomPiiPattern,
  type CustomPiiPattern,
  type PiiMode,
} from './engine/piiScanner';

export const PRIVACY_SETTING_KEYS = {
  airGapEnabled: 'privacy.airGapEnabled',
  allowedLocalEndpoints: 'privacy.allowedLocalEndpoints',
  piiMode: 'privacy.piiMode',
  customPiiPatterns: 'privacy.customPiiPatterns',
} as const;

export interface PrivacySettings {
  airGapEnabled: boolean;
  allowedLocalEndpoints: string[];
  piiMode: PiiMode;
  customPiiPatterns: CustomPiiPattern[];
}

export const CustomPiiPatternSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(80),
  pattern: z.string().trim().min(1).max(MAX_CUSTOM_PATTERN_LENGTH),
  category: z
    .enum(['api_key', 'private_key', 'email', 'phone', 'ssn', 'credit_card', 'iban', 'custom'])
    .optional(),
  enabled: z.boolean().optional(),
});

export const PrivacySettingsPatchSchema = z.object({
  airGapEnabled: z.boolean().optional(),
  allowedLocalEndpoints: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
  piiMode: z.enum(['off', 'warn', 'redact', 'block']).optional(),
  customPiiPatterns: z.array(CustomPiiPatternSchema).max(MAX_CUSTOM_PII_PATTERNS).optional(),
});

export class PrivacyValidationError extends Error {
  public readonly statusCode = 400;
  public readonly invalidEndpoints?: Array<{ value: string; reason: string }>;
  public readonly invalidPatterns?: Array<{ id: string; reason: string }>;

  constructor(
    message: string,
    details?: {
      invalidEndpoints?: Array<{ value: string; reason: string }>;
      invalidPatterns?: Array<{ id: string; reason: string }>;
    },
  ) {
    super(message);
    this.name = 'PrivacyValidationError';
    this.invalidEndpoints = details?.invalidEndpoints;
    this.invalidPatterns = details?.invalidPatterns;
  }
}

export function getPrivacySettings(): PrivacySettings {
  let persistedAirGap: boolean | null = null;
  let persistedEndpoints: string[] | null = null;
  let persistedPiiMode: PiiMode | null = null;
  let persistedPatterns: CustomPiiPattern[] | null = null;

  try {
    const rawAirGap = getAppSetting<boolean>(PRIVACY_SETTING_KEYS.airGapEnabled);
    if (typeof rawAirGap === 'boolean') persistedAirGap = rawAirGap;

    const rawEndpoints = getAppSetting<string[]>(PRIVACY_SETTING_KEYS.allowedLocalEndpoints);
    if (Array.isArray(rawEndpoints)) {
      persistedEndpoints = normalizeAndValidateAllowedLocalEndpoints(rawEndpoints).valid;
    }

    persistedPiiMode = parsePiiMode(getAppSetting<string>(PRIVACY_SETTING_KEYS.piiMode));

    const rawPatterns = getAppSetting<CustomPiiPattern[]>(PRIVACY_SETTING_KEYS.customPiiPatterns);
    if (Array.isArray(rawPatterns)) {
      persistedPatterns = rawPatterns.filter(
        (item): item is CustomPiiPattern =>
          Boolean(
            item &&
              typeof item.id === 'string' &&
              typeof item.label === 'string' &&
              typeof item.pattern === 'string',
          ),
      );
    }
  } catch {
    // Fallback to runtime state / defaults when DB is unavailable.
  }

  const envPiiMode = parsePiiMode(process.env.COUNCIL_PII_MODE);

  return {
    airGapEnabled: isAirGapEnabled() || Boolean(persistedAirGap),
    allowedLocalEndpoints: persistedEndpoints ?? getAllowedLocalEndpoints(),
    piiMode: persistedPiiMode ?? envPiiMode ?? 'warn',
    customPiiPatterns: persistedPatterns ?? [],
  };
}

export function updatePrivacySettings(patch: z.infer<typeof PrivacySettingsPatchSchema>): {
  settings: PrivacySettings;
  airGapStatus: AirGapStatus;
} {
  let normalizedEndpoints: string[] | undefined;
  if (patch.allowedLocalEndpoints !== undefined) {
    const check = normalizeAndValidateAllowedLocalEndpoints(patch.allowedLocalEndpoints);
    if (check.invalid.length > 0) {
      throw new PrivacyValidationError(
        `Invalid allowed local endpoint "${check.invalid[0].value}": ${check.invalid[0].reason}`,
        { invalidEndpoints: check.invalid },
      );
    }
    normalizedEndpoints = check.valid;
  }

  let validatedPatterns: CustomPiiPattern[] | undefined;
  if (patch.customPiiPatterns !== undefined) {
    const invalidPatterns: Array<{ id: string; reason: string }> = [];
    const cleaned: CustomPiiPattern[] = [];
    for (const pat of patch.customPiiPatterns) {
      const check = validateCustomPiiPattern(pat.pattern);
      if (!check.ok) {
        invalidPatterns.push({ id: pat.id, reason: check.reason });
        continue;
      }
      cleaned.push({
        id: pat.id.trim(),
        label: pat.label.trim(),
        pattern: pat.pattern.trim(),
        category: pat.category ?? 'custom',
        enabled: pat.enabled ?? true,
      });
    }
    if (invalidPatterns.length > 0) {
      throw new PrivacyValidationError(
        `Invalid custom PII pattern "${invalidPatterns[0].id}": ${invalidPatterns[0].reason}`,
        { invalidPatterns },
      );
    }
    validatedPatterns = cleaned;
  }

  if (normalizedEndpoints !== undefined) {
    setAllowedLocalEndpoints(normalizedEndpoints);
    setAppSetting(PRIVACY_SETTING_KEYS.allowedLocalEndpoints, normalizedEndpoints);
  }
  if (patch.piiMode !== undefined) {
    setAppSetting(PRIVACY_SETTING_KEYS.piiMode, patch.piiMode);
  }
  if (validatedPatterns !== undefined) {
    setAppSetting(PRIVACY_SETTING_KEYS.customPiiPatterns, validatedPatterns);
  }
  if (patch.airGapEnabled !== undefined) {
    if (patch.airGapEnabled) {
      enableAirGapMode('runtime');
      setAppSetting(PRIVACY_SETTING_KEYS.airGapEnabled, true);
    } else {
      disableAirGapMode();
      setAppSetting(PRIVACY_SETTING_KEYS.airGapEnabled, false);
    }
  }

  return {
    settings: getPrivacySettings(),
    airGapStatus: getAirGapStatus(),
  };
}

/**
 * Loads persisted allowed local endpoints and air-gap toggle from app_settings
 * on server startup. CLI (--air-gap) and COUNCIL_AIR_GAP=1 always win over a
 * persisted false value.
 */
export function applyPersistedPrivacyOnStartup(cliEnvConfig: AirGapConfig): AirGapStatus {
  try {
    const rawEndpoints = getAppSetting<string[]>(PRIVACY_SETTING_KEYS.allowedLocalEndpoints);
    if (Array.isArray(rawEndpoints)) {
      const { valid } = normalizeAndValidateAllowedLocalEndpoints(rawEndpoints);
      setAllowedLocalEndpoints(valid);
    }
    const persistedAirGap = getAppSetting<boolean>(PRIVACY_SETTING_KEYS.airGapEnabled);
    if (cliEnvConfig.enabled) {
      enableAirGapMode(cliEnvConfig.source);
    } else if (persistedAirGap === true) {
      enableAirGapMode('persisted');
    }
  } catch {
    if (cliEnvConfig.enabled) {
      enableAirGapMode(cliEnvConfig.source);
    }
  }
  return getAirGapStatus();
}
