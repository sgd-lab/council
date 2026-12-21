import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  callStructuredJsonWithRepair,
  parseAndValidateStructuredJson,
  repairJsonText,
  StructuredOutputError,
} from './structuredOutputRepair';

const ReportSchema = z.object({
  title: z.string().min(1),
  score: z.number().min(0).max(100),
  tags: z.array(z.string()).min(1),
});

describe('WS3 structuredOutputRepair', () => {
  it('strips think tags, markdown fences, and extracts balanced JSON ignoring string braces', () => {
    const raw = [
      '<think>Let me format this as JSON with {internal} braces.</think>',
      'Sure, here is the payload:',
      '```json',
      '{"title": "Study {A}", "score": 92, "tags": ["a,}", "b"],}',
      '```',
      'Hope that helps!',
    ].join('\n');

    const res = parseAndValidateStructuredJson(raw, ReportSchema);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.repaired, true);
      assert.deepEqual(res.data, { title: 'Study {A}', score: 92, tags: ['a,}', 'b'] });
      assert.ok(res.repairsApplied.includes('strip_think_tags'));
      assert.ok(res.repairsApplied.includes('strip_markdown_fence'));
      assert.ok(res.repairsApplied.includes('strip_trailing_commas'));
    }
  });

  it('escapes unescaped newlines and tabs inside JSON string literals', () => {
    const raw = '{"title": "Line 1\nLine 2\tTab", "score": 88, "tags": ["x"]}';
    const res = parseAndValidateStructuredJson(raw, ReportSchema);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.data.title, 'Line 1\nLine 2\tTab');
      assert.ok(res.repairsApplied.includes('escape_string_controls'));
    }
  });

  it('repairs truncated JSON with unclosed string, dangling key, and missing closing brackets', () => {
    const truncated = '{"title": "Battery Study", "score": 95, "tags": ["solid-state", "lithium';
    const repaired = repairJsonText(truncated);
    assert.ok(repaired.repairsApplied.includes('close_truncated_json'));
    const res = parseAndValidateStructuredJson(truncated, ReportSchema);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.data.title, 'Battery Study');
      assert.deepEqual(res.data.tags, ['solid-state', 'lithium']);
    }

    const danglingKey = '{"title": "Battery", "score": 80, "tags": ["a"], "extra":';
    const res2 = parseAndValidateStructuredJson(danglingKey, ReportSchema);
    assert.equal(res2.ok, true);
    if (res2.ok) {
      assert.equal(res2.data.score, 80);
    }
  });

  it('runs a bounded repair prompt retry when Zod validation fails and succeeds on attempt 2', async () => {
    let repairPromptSeen = '';
    const outcome = await callStructuredJsonWithRepair({
      schema: ReportSchema,
      label: 'TestReport',
      maxRepairAttempts: 1,
      callInitial: async () => ({
        text: '{"title": "Draft", "score": 150, "tags": []}',
        usedModel: 'mock:v1',
      }),
      callRepair: async (prompt) => {
        repairPromptSeen = prompt;
        return {
          text: '```json\n{"title": "Draft", "score": 85, "tags": ["ok"]}\n```',
          usedModel: 'mock:v1',
        };
      },
    });
    assert.equal(outcome.attempts, 2);
    assert.equal(outcome.repaired, true);
    assert.deepEqual(outcome.data, { title: 'Draft', score: 85, tags: ['ok'] });
    assert.match(repairPromptSeen, /score/);
    assert.match(repairPromptSeen, /tags/);
  });

  it('fails loudly with StructuredOutputError when retries are exhausted', async () => {
    let repairCalls = 0;
    await assert.rejects(
      () =>
        callStructuredJsonWithRepair({
          schema: ReportSchema,
          label: 'StrictReport',
          maxRepairAttempts: 1,
          callInitial: async () => ({ text: '{"title": "", "score": "bad"}' }),
          callRepair: async () => {
            repairCalls += 1;
            return { text: 'not json at all' };
          },
        }),
      (err: unknown) =>
        err instanceof StructuredOutputError &&
        err.code === 'STRUCTURED_OUTPUT_INVALID' &&
        err.attempts === 2 &&
        err.validationIssues.length >= 1,
    );
    assert.equal(repairCalls, 1);
  });
});
