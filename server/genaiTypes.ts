import type {
  ThinkingLevel as GenAiThinkingLevel,
  Type as GenAiType,
} from '@google/genai';

/**
 * Zero-cost local string-enum mirrors of `@google/genai`'s `Type` and `ThinkingLevel`.
 * Importing these avoids eagerly loading the multi-megabyte `@google/genai` SDK
 * at server cold-boot time for modules that only declare JSON response schemas
 * or map thinking-level strings.
 */
export type Type = GenAiType;
export const Type = {
  TYPE_UNSPECIFIED: 'TYPE_UNSPECIFIED',
  STRING: 'STRING',
  NUMBER: 'NUMBER',
  INTEGER: 'INTEGER',
  BOOLEAN: 'BOOLEAN',
  ARRAY: 'ARRAY',
  OBJECT: 'OBJECT',
  NULL: 'NULL',
} as const as typeof GenAiType;

export type ThinkingLevel = GenAiThinkingLevel;
export const ThinkingLevel = {
  THINKING_LEVEL_UNSPECIFIED: 'THINKING_LEVEL_UNSPECIFIED',
  MINIMAL: 'MINIMAL',
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  XHIGH: 'XHIGH',
} as const as typeof GenAiThinkingLevel;
