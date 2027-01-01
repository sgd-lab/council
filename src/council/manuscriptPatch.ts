import type { ChatMessage } from './types';

export type ManuscriptActionMode = 'insert' | 'patch';

export interface ChatManuscriptActionPayload {
  id: string;
  messageId: string;
  mode: ManuscriptActionMode;
  content: string;
  targetExcerpt?: string;
  sectionHeading?: string;
  title?: string;
}

export interface ManuscriptPatchComputation {
  originalText: string;
  proposedText: string;
  strategy: 'replace' | 'append';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function insertContentIntoManuscript(
  manuscript: string,
  content: string,
  sectionHeading?: string,
): string {
  const cleaned = content.trim();
  if (!cleaned) return manuscript;
  const trimmedManuscript = manuscript.trimEnd();
  if (!trimmedManuscript) return `${cleaned}\n`;

  const targetHeading = sectionHeading?.trim();
  if (targetHeading) {
    const lines = trimmedManuscript.split('\n');
    const headingPattern = new RegExp(`^(#{1,6})\\s+${escapeRegExp(targetHeading)}\\s*$`, 'i');
    const matchIndex = lines.findIndex((line) => headingPattern.test(line.trim()));
    if (matchIndex >= 0) {
      const headingMatch = lines[matchIndex].trim().match(/^(#{1,6})\s+/);
      const level = headingMatch ? headingMatch[1].length : 2;
      let insertAt = lines.length;
      for (let i = matchIndex + 1; i < lines.length; i++) {
        const nextHeading = lines[i].trim().match(/^(#{1,6})\s+/);
        if (nextHeading && nextHeading[1].length <= level) {
          insertAt = i;
          break;
        }
      }
      const before = lines.slice(0, insertAt).join('\n').trimEnd();
      const after = lines.slice(insertAt).join('\n').trimStart();
      if (!after) {
        return `${before}\n\n${cleaned}\n`;
      }
      return `${before}\n\n${cleaned}\n\n${after}\n`;
    }
  }

  return `${trimmedManuscript}\n\n${cleaned}\n`;
}

export function buildManuscriptPatchProposal(
  manuscript: string,
  payload: Pick<ChatManuscriptActionPayload, 'content' | 'targetExcerpt'>,
): ManuscriptPatchComputation {
  const proposedText = payload.content.trim();
  const target = payload.targetExcerpt?.trim() ?? '';
  if (target && manuscript.includes(target)) {
    return {
      originalText: target,
      proposedText,
      strategy: 'replace',
    };
  }
  return {
    originalText: '',
    proposedText,
    strategy: 'append',
  };
}

export function applyManuscriptPatch(
  manuscript: string,
  originalText: string,
  proposedText: string,
  sectionHeading?: string,
): string {
  const trimmedProposed = proposedText.trim();
  if (!trimmedProposed) return manuscript;
  const trimmedOriginal = originalText.trim();
  if (trimmedOriginal && manuscript.includes(trimmedOriginal)) {
    return manuscript.replace(trimmedOriginal, () => trimmedProposed);
  }
  return insertContentIntoManuscript(manuscript, trimmedProposed, sectionHeading);
}

export function extractQuotedContextForAssistant(
  messages: readonly ChatMessage[],
  assistantIndex: number,
): { targetExcerpt?: string; sectionHeading?: string } {
  for (let i = assistantIndex - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'user') continue;
    const text = msg.text;
    const sectionMatch = text.match(/\(section:\s*"([^"]+)"\)/i);
    const quoteMatch = text.match(/^>\s*"?([\s\S]+?)"?\s*$/m);
    const targetExcerpt = quoteMatch?.[1]?.trim();
    const sectionHeading = sectionMatch?.[1]?.trim();
    return {
      targetExcerpt: targetExcerpt && targetExcerpt.length > 0 ? targetExcerpt : undefined,
      sectionHeading: sectionHeading && sectionHeading.length > 0 ? sectionHeading : undefined,
    };
  }
  return {};
}
