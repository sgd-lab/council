import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyManuscriptPatch,
  buildManuscriptPatchProposal,
  extractQuotedContextForAssistant,
  insertContentIntoManuscript,
} from './manuscriptPatch';
import type { ChatMessage } from './types';

describe('manuscriptPatch', () => {
  it('appends content cleanly to the end of a manuscript when no section is given', () => {
    const manuscript = '# Introduction\nExisting prose.';
    const next = insertContentIntoManuscript(manuscript, 'New synthesized finding.');
    assert.equal(next, '# Introduction\nExisting prose.\n\nNew synthesized finding.\n');
  });

  it('inserts content at the end of a matching section before the next sibling heading', () => {
    const manuscript = '# Title\n\n## Methods\nMethod text.\n\n## Results\nResult text.\n';
    const next = insertContentIntoManuscript(manuscript, 'Additional method note.', 'Methods');
    assert.equal(
      next,
      '# Title\n\n## Methods\nMethod text.\n\nAdditional method note.\n\n## Results\nResult text.\n',
    );
  });

  it('builds replace patch when targetExcerpt matches manuscript and append patch otherwise', () => {
    const manuscript = '# Draft\nBattery density reached 350 Wh/kg in pilot lines.';
    const replaceProposal = buildManuscriptPatchProposal(manuscript, {
      content: 'Battery density reached 380 Wh/kg in 2026 pilot lines [ev-1].',
      targetExcerpt: 'Battery density reached 350 Wh/kg in pilot lines.',
    });
    assert.equal(replaceProposal.strategy, 'replace');
    assert.equal(
      replaceProposal.originalText,
      'Battery density reached 350 Wh/kg in pilot lines.',
    );

    const applied = applyManuscriptPatch(
      manuscript,
      replaceProposal.originalText,
      replaceProposal.proposedText,
    );
    assert.equal(applied, '# Draft\nBattery density reached 380 Wh/kg in 2026 pilot lines [ev-1].');

    const appendProposal = buildManuscriptPatchProposal(manuscript, {
      content: 'Unmatched new paragraph.',
      targetExcerpt: 'Non-existent passage',
    });
    assert.equal(appendProposal.strategy, 'append');
    assert.equal(appendProposal.originalText, '');
  });

  it('extracts quoted excerpt and section heading from preceding user message', () => {
    const messages: ChatMessage[] = [
      {
        id: 'u-1',
        role: 'user',
        text: 'Regarding this passage from the report (section: "Methods"):\n\n> "Sample size was 42 participants."\n\nVerify this claim.',
        timestamp: '2026-01-01T00:00:00Z',
      },
      {
        id: 'a-1',
        role: 'assistant',
        text: 'The cohort actually included 48 participants [ev-2].',
        timestamp: '2026-01-01T00:00:05Z',
      },
    ];

    const ctx = extractQuotedContextForAssistant(messages, 1);
    assert.equal(ctx.sectionHeading, 'Methods');
    assert.equal(ctx.targetExcerpt, 'Sample size was 42 participants.');
  });
});
