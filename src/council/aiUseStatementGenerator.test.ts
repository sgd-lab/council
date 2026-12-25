import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DISCLOSURE_TEMPLATES,
  formatActiveDuration,
  generateAiUseDisclosureStatement,
} from './aiUseStatementGenerator';
import {
  WRITING_RECORD_HONESTY_CAVEAT,
  type WritingRecordSummary,
} from './writingRecordTypes';

function makeSummary(overrides: Partial<WritingRecordSummary> = {}): WritingRecordSummary {
  return {
    sessionId: 'sess-disclosure-1',
    totalEvents: 48,
    sessionCount: 6,
    totalActiveMinutes: 145, // 2 hours 25 minutes
    totalWordsAdded: 5000,
    totalWordsDeleted: 620,
    netWords: 4380,
    pctTyped: 76.0,
    pctPasted: 8.0,
    pctAiDrafted: 6.0,
    pctAiEdited: 10.0,
    pctImported: 0,
    wordsByOrigin: {
      typed: 3800,
      pasted: 400,
      ai_drafted: 300,
      ai_edited: 500,
      imported: 0,
    },
    firstEventAt: Date.UTC(2026, 1, 10, 9, 0, 0),
    lastEventAt: Date.UTC(2026, 1, 24, 17, 30, 0),
    dailyBuckets: [
      {
        date: '2026-02-10',
        typed: 1800,
        pasted: 200,
        ai_drafted: 150,
        ai_edited: 250,
        imported: 0,
        activeMinutes: 75,
        eventCount: 24,
      },
      {
        date: '2026-02-24',
        typed: 2000,
        pasted: 200,
        ai_drafted: 150,
        ai_edited: 250,
        imported: 0,
        activeMinutes: 70,
        eventCount: 24,
      },
    ],
    modelsUsed: ['gemini-4-hydrogen', 'claude-sonnet-4-6'],
    aiActionsUsed: ['citation verification', 'copyediting'],
    estimatedStorageBytes: 18_420,
    chainIntegrity: {
      valid: true,
      checkedCount: 48,
      latestHash: 'abcdef1234567890',
    },
    caveat: WRITING_RECORD_HONESTY_CAVEAT,
    ...overrides,
  };
}

test('all 4 disclosure templates populate exact dates, active duration, models, tasks, breakdown, and mandatory honesty caveat', () => {
  const summary = makeSummary();
  const fixedNow = new Date(Date.UTC(2026, 2, 1, 12, 0, 0));

  assert.equal(DISCLOSURE_TEMPLATES.length, 4);

  for (const descriptor of DISCLOSURE_TEMPLATES) {
    const out = generateAiUseDisclosureStatement(
      summary,
      {
        template: descriptor.id,
        manuscriptTitle: 'Longitudinal Cortical Plasticity in Bilingual Adults',
        authorName: 'Dr. Elena Vance',
        institutionOrVenue: 'Nature Neuroscience',
        customTasksNote: 'table formatting',
      },
      fixedNow,
    );

    assert.equal(out.template, descriptor.id);
    assert.equal(out.hasRecordedAiUse, true);
    assert.equal(out.caveat, WRITING_RECORD_HONESTY_CAVEAT);

    // Every single template MUST contain the exact honest framing caveat in both body & markdown
    assert.ok(
      out.body.includes(WRITING_RECORD_HONESTY_CAVEAT),
      `Template ${descriptor.id} body missing mandatory honesty caveat`,
    );
    assert.ok(
      out.markdown.includes(WRITING_RECORD_HONESTY_CAVEAT),
      `Template ${descriptor.id} markdown missing mandatory honesty caveat`,
    );

    // Exact date range, duration, percentages, models, and tasks
    assert.ok(out.body.includes('February 10, 2026 to February 24, 2026'));
    assert.ok(out.body.includes('2 hours 25 minutes'));
    assert.ok(out.body.includes('76.0% directly typed'));
    assert.ok(out.body.includes('gemini-4-hydrogen and claude-sonnet-4-6'));
    assert.ok(out.body.includes('citation verification, copyediting, and table formatting'));
    assert.ok(out.body.includes('Longitudinal Cortical Plasticity in Bilingual Adults'));
    assert.ok(out.body.includes('Local hash-chain verification passed across all 48 recorded editing windows'));
  }
});

test('zero-AI manuscripts produce accurate no-generative-AI disclosure across all 4 templates', () => {
  const zeroAiSummary = makeSummary({
    pctTyped: 92.0,
    pctPasted: 8.0,
    pctAiDrafted: 0,
    pctAiEdited: 0,
    wordsByOrigin: {
      typed: 4600,
      pasted: 400,
      ai_drafted: 0,
      ai_edited: 0,
      imported: 0,
    },
    modelsUsed: [],
    aiActionsUsed: [],
  });

  for (const descriptor of DISCLOSURE_TEMPLATES) {
    const out = generateAiUseDisclosureStatement(zeroAiSummary, {
      template: descriptor.id,
      manuscriptTitle: 'Purely Human Draft',
    });

    assert.equal(out.hasRecordedAiUse, false);
    assert.ok(
      out.body.toLowerCase().includes('no generative ai drafting or ai editing was recorded'),
      `Expected explicit zero-AI phrasing in ${descriptor.id}`,
    );
    assert.ok(out.body.includes(WRITING_RECORD_HONESTY_CAVEAT));
  }
});

test('formatActiveDuration formats seconds, minutes, and hours cleanly', () => {
  assert.equal(formatActiveDuration(0.5), '30 seconds');
  assert.equal(formatActiveDuration(1), '1 minute');
  assert.equal(formatActiveDuration(42.4), '42.4 minutes');
  assert.equal(formatActiveDuration(60), '1 hour');
  assert.equal(formatActiveDuration(125), '2 hours 5 minutes');
});
