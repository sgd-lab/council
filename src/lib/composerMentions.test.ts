import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildComposerRoutingPayload,
  buildPasteAttachment,
  collectComposerMentions,
  formatBytesCompact,
  LARGE_PASTE_ATTACHMENT_BYTES,
  rankComposerModelMentions,
  shouldConvertPasteToAttachment,
} from './composerMentions';

test('collectComposerMentions and buildComposerRoutingPayload extract @model, @agent, and @source routes', () => {
  const text =
    'Ask model:openai/gpt-5.2 and @agent:methodologist to audit source:doc-42 plus @model:anthropic/claude-opus-4-1.';
  const occurrences = collectComposerMentions(text);
  assert.equal(occurrences.length, 4);

  const payload = buildComposerRoutingPayload(text);
  assert.equal(payload.modelMentions.length, 2);
  assert.equal(payload.primaryModelOverride, 'gpt-5.2');
  assert.deepEqual(
    payload.agentMentions.map((a) => a.agentName),
    ['methodologist'],
  );
  assert.deepEqual(
    payload.sourceMentions.map((s) => s.docId),
    ['doc-42'],
  );
});

test('rankComposerModelMentions matches provider/model prefixes cleanly', () => {
  const ranked = rankComposerModelMentions(
    [
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', provider: 'gemini' },
      { id: 'gpt-5.2', name: 'GPT 5.2', provider: 'openai' },
      { id: 'claude-opus-4-1', name: 'Claude Opus 4.1', provider: 'anthropic' },
    ],
    'opus',
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0]?.id, 'claude-opus-4-1');
});

test('32 KiB paste-to-attachment conversion enforces exact 32,768 UTF-8 byte boundary', () => {
  assert.equal(LARGE_PASTE_ATTACHMENT_BYTES, 32_768);
  assert.equal(shouldConvertPasteToAttachment('a'.repeat(32_767)), false);
  assert.equal(shouldConvertPasteToAttachment('a'.repeat(32_768)), true);

  // Multi-byte UTF-8 characters (4 bytes each): 8,192 emoji = 32,768 bytes!
  assert.equal(shouldConvertPasteToAttachment('🔬'.repeat(8_191)), false);
  assert.equal(shouldConvertPasteToAttachment('🔬'.repeat(8_192)), true);

  const att = buildPasteAttachment('Research notes\n'.repeat(3_000), 1);
  assert.equal(att.kind, 'pasted_text');
  assert.ok(att.byteLength >= 32_768);
  assert.match(att.name, /\.md$/);
  assert.match(formatBytesCompact(att.byteLength), /KiB/);
});
