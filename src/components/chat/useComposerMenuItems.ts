/**
 * Unified `@model`, `@agent`, `@source`, and `/` slash-command suggestion builder
 * for the Tiptap composer.
 */

import { useMemo } from 'react';
import type { LibraryCollection, LibraryDocument } from '../../council/client';
import type { ResearchSkill } from '../../council/researchSkills';
import type { CouncilMember, ModelCatalogEntry } from '../../council/types';
import {
  formatAgentMention,
  formatModelMention,
  formatSourceMention,
  rankComposerModelMentions,
  type ComposerMentionChipData,
} from '../../lib/composerMentions';

export type ComposerMenuItem =
  | {
      readonly kind: 'mention';
      readonly id: string;
      readonly category: 'model' | 'agent' | 'source';
      readonly label: string;
      readonly subtitle: string;
      readonly chip: ComposerMentionChipData;
    }
  | {
      readonly kind: 'slash';
      readonly id: string;
      readonly command: string;
      readonly label: string;
      readonly description: string;
      readonly action: 'skill' | 'model' | 'delegate' | 'fork' | 'compact' | 'clear';
      readonly skill?: ResearchSkill;
    };

export interface UseComposerMenuItemsOptions {
  readonly triggerKind: 'mention' | 'slash' | null;
  readonly query: string;
  readonly models: ReadonlyArray<ModelCatalogEntry>;
  readonly members?: ReadonlyArray<CouncilMember>;
  readonly documents: ReadonlyArray<LibraryDocument>;
  readonly collections: ReadonlyArray<LibraryCollection>;
  readonly skills: ReadonlyArray<ResearchSkill>;
}

const BUILTIN_SLASH_COMMANDS: ReadonlyArray<{
  readonly command: string;
  readonly label: string;
  readonly description: string;
  readonly action: 'model' | 'delegate' | 'fork' | 'compact' | 'clear';
}> = [
  {
    command: '/model',
    label: 'Switch Model',
    description: 'Switch the active response model mid-thread (inserts timeline divider)',
    action: 'model',
  },
  {
    command: '/delegate',
    label: 'Delegate Subagents',
    description: 'Dispatch parallel read-only subagent investigations',
    action: 'delegate',
  },
  {
    command: '/fork',
    label: 'Fork Thread',
    description: 'Branch the conversation from the latest turn',
    action: 'fork',
  },
  {
    command: '/compact',
    label: 'Compact Context',
    description: 'Summarize older turns to free context window budget',
    action: 'compact',
  },
  {
    command: '/clear',
    label: 'Clear Draft',
    description: 'Clear composer text and attachments',
    action: 'clear',
  },
];

export function useComposerMenuItems({
  triggerKind,
  query,
  models,
  members = [],
  documents,
  collections,
  skills,
}: UseComposerMenuItemsOptions): ComposerMenuItem[] {
  return useMemo(() => {
    if (!triggerKind) return [];
    const q = query.trim().toLowerCase();

    if (triggerKind === 'slash') {
      const cleanQ = q.replace(/^\//, '');
      const items: ComposerMenuItem[] = [];

      for (const cmd of BUILTIN_SLASH_COMMANDS) {
        if (
          !cleanQ ||
          cmd.command.slice(1).includes(cleanQ) ||
          cmd.label.toLowerCase().includes(cleanQ)
        ) {
          items.push({
            kind: 'slash',
            id: `builtin:${cmd.command}`,
            command: cmd.command,
            label: cmd.label,
            description: cmd.description,
            action: cmd.action,
          });
        }
      }

      for (const skill of skills) {
        const slug = (skill.slug || skill.title).toLowerCase();
        if (
          !cleanQ ||
          slug.includes(cleanQ) ||
          skill.title.toLowerCase().includes(cleanQ) ||
          skill.description.toLowerCase().includes(cleanQ)
        ) {
          items.push({
            kind: 'slash',
            id: `skill:${skill.id}`,
            command: `/${skill.slug}`,
            label: skill.title,
            description: skill.description,
            action: 'skill',
            skill,
          });
        }
      }
      return items.slice(0, 12);
    }

    // '@' mention menu: supports @model / @agent / @source prefixes or free search
    const items: ComposerMenuItem[] = [];
    const filterModel = !q.startsWith('agent:') && !q.startsWith('source:');
    const filterAgent = !q.startsWith('model:') && !q.startsWith('source:');
    const filterSource = !q.startsWith('model:') && !q.startsWith('agent:');

    if (filterModel) {
      const modelQuery = q.replace(/^model:/, '');
      const ranked = rankComposerModelMentions(
        models.map((m) => ({
          id: m.id,
          name: m.label || m.shortLabel || m.id,
          provider: m.provider || 'auto',
          raw: m,
        })),
        modelQuery,
      );
      for (const m of ranked.slice(0, 5)) {
        const source = formatModelMention(m.provider, m.id);
        items.push({
          kind: 'mention',
          id: `model:${m.provider}/${m.id}`,
          category: 'model',
          label: m.name,
          subtitle: `${m.provider} · ${m.id}`,
          chip: {
            id: `chip-model-${m.id}`,
            kind: 'model',
            label: m.name,
            source,
            provider: m.provider,
            model: m.id,
            subtitle: `${m.provider} model route`,
          },
        });
      }
    }

    if (filterAgent) {
      const agentQuery = q.replace(/^agent:/, '');
      const defaultAgents: Array<{ name: string; role: string }> =
        members.length > 0
          ? members.map((m) => ({ name: m.name, role: m.role }))
          : [
              { name: 'coordinator', role: 'Lead Chair' },
              { name: 'methodologist', role: 'Methodology & RoB Reviewer' },
              { name: 'citation-auditor', role: 'Citation Verifier' },
              { name: 'synthesizer', role: 'Manuscript Synthesizer' },
            ];
      for (const ag of defaultAgents) {
        if (
          !agentQuery ||
          ag.name.toLowerCase().includes(agentQuery) ||
          ag.role.toLowerCase().includes(agentQuery)
        ) {
          items.push({
            kind: 'mention',
            id: `agent:${ag.name}`,
            category: 'agent',
            label: ag.name,
            subtitle: ag.role,
            chip: {
              id: `chip-agent-${ag.name}`,
              kind: 'agent',
              label: `@${ag.name}`,
              source: formatAgentMention(ag.name),
              agentName: ag.name,
              role: ag.role,
              subtitle: ag.role,
            },
          });
        }
        if (items.filter((x) => x.kind === 'mention' && x.category === 'agent').length >= 4) break;
      }
    }

    if (filterSource) {
      const sourceQuery = q.replace(/^source:/, '');
      const colNames = new Map(collections.map((c) => [c.id, c.name]));
      for (const doc of documents) {
        const title = (doc.title || doc.filename || '').toLowerCase();
        const colMatch = (doc.collectionIds ?? []).some((id) =>
          (colNames.get(id) ?? '').toLowerCase().includes(sourceQuery),
        );
        if (!sourceQuery || title.includes(sourceQuery) || colMatch) {
          items.push({
            kind: 'mention',
            id: `source:${doc.id}`,
            category: 'source',
            label: doc.title || doc.filename,
            subtitle: doc.kind?.toUpperCase() || 'SOURCE',
            chip: {
              id: `chip-source-${doc.id}`,
              kind: 'source',
              label: doc.title || doc.filename,
              source: formatSourceMention(doc.id),
              docId: doc.id,
              subtitle: doc.filename,
            },
          });
        }
        if (items.filter((x) => x.kind === 'mention' && x.category === 'source').length >= 4) break;
      }
    }

    return items.slice(0, 10);
  }, [triggerKind, query, models, members, documents, collections, skills]);
}
