import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateNextFootnoteId,
  allocateNextObjectLabel,
  buildScholarlyRegistry,
  composeMarkdownWithFootnotes,
  formatCrossRefDisplayLabel,
  removeFootnoteFromMarkdown,
  resolveScholarlyCrossRefsInMarkdown,
  splitFootnoteDefinitions,
  upsertFootnoteDefinitionInMarkdown,
} from './scholarlyNodes';
import { buildReportToc, moveOutlineSectionInMarkdown } from './reportToc';
import { markdownToTiptapHtml } from './markdownBridge';

test('footnotes: sequential numbering, lossless split/compose, upsert and deletion', () => {
  const md = [
    '# Archival Essay',
    '',
    'Early chronicles confirm the treaty terms[^arch-a] and later letters corroborate the dates[^fn-2].',
    '',
    '[^fn-2]: Second letter dated 1842.',
    '[^arch-a]: Primary manuscript folio 14r.',
  ].join('\n');

  const reg = buildScholarlyRegistry(md);
  assert.equal(reg.footnotes.length, 2);
  assert.equal(reg.footnotes[0]?.id, 'arch-a');
  assert.equal(reg.footnotes[0]?.number, 1);
  assert.equal(reg.footnotes[0]?.body, 'Primary manuscript folio 14r.');
  assert.equal(reg.footnotes[1]?.id, 'fn-2');
  assert.equal(reg.footnotes[1]?.number, 2);

  assert.equal(allocateNextFootnoteId(md), 'fn-3');

  const split = splitFootnoteDefinitions(md);
  assert.ok(!split.bodyMarkdown.includes('[^arch-a]:'));
  assert.ok(split.bodyMarkdown.includes('[^arch-a]'));
  const recomposed = composeMarkdownWithFootnotes(split.bodyMarkdown, split.definitions);
  assert.ok(recomposed.includes('[^arch-a]: Primary manuscript folio 14r.'));
  assert.ok(recomposed.includes('[^fn-2]: Second letter dated 1842.'));

  const updated = upsertFootnoteDefinitionInMarkdown(md, 'arch-a', 'Updated folio 14v.');
  assert.equal(buildScholarlyRegistry(updated).footnoteById.get('arch-a')?.body, 'Updated folio 14v.');

  const removed = removeFootnoteFromMarkdown(updated, 'arch-a');
  const afterReg = buildScholarlyRegistry(removed);
  assert.equal(afterReg.footnotes.length, 1);
  assert.equal(afterReg.footnotes[0]?.id, 'fn-2');
  assert.equal(afterReg.footnotes[0]?.number, 1);
  assert.ok(!removed.includes('[^arch-a]'));
});

test('captioned figures and tables: independent numbering, auto-renumbering, and cross-ref resolution', () => {
  const md = [
    '# Results',
    '',
    'As shown in [@tbl:outcomes] and illustrated by [@fig:trend], gains persist.',
    '',
    '*Figure: Longitudinal trend across cohorts. {#fig:trend}*',
    '',
    '| Group | Score |',
    '| :--- | :--- |',
    '| Control | 0.50 |',
    '',
    '*Table: Empirical outcome summary. {#tbl:outcomes}*',
    '',
    '*Figure: Sensitivity check. {#fig:sens}*',
  ].join('\n');

  const reg = buildScholarlyRegistry(md);
  assert.equal(reg.figures.length, 2);
  assert.equal(reg.tables.length, 1);
  assert.equal(formatCrossRefDisplayLabel('fig:trend', reg).text, 'Figure 1');
  assert.equal(formatCrossRefDisplayLabel('fig:sens', reg).text, 'Figure 2');
  assert.equal(formatCrossRefDisplayLabel('tbl:outcomes', reg).text, 'Table 1');
  assert.equal(formatCrossRefDisplayLabel('tbl:missing', reg).resolved, false);
  assert.equal(formatCrossRefDisplayLabel('tbl:missing', reg).text, 'Table ?');

  assert.equal(allocateNextObjectLabel(md, 'tbl', 'outcomes'), 'tbl:outcomes-2');
  assert.equal(allocateNextObjectLabel(md, 'fig', 'diagram'), 'fig:diagram');

  const resolved = resolveScholarlyCrossRefsInMarkdown(md);
  assert.ok(resolved.includes('As shown in Table 1 and illustrated by Figure 1, gains persist.'));
  assert.ok(resolved.includes('**Figure 1:** Longitudinal trend across cohorts.'));
  assert.ok(resolved.includes('**Table 1:** Empirical outcome summary.'));
  assert.ok(!resolved.includes('{#fig:trend}'));
});

test('markdownBridge parses inline footnoteRef and crossRef tokens safely (skipping code spans)', () => {
  const html = markdownToTiptapHtml(
    'See [@tbl:summary] and note[^fn-1], but keep `[@tbl:summary]` and `[^fn-1]` literal.',
  );
  assert.ok(html.includes('data-type="cross-ref" data-ref-label="tbl:summary"'));
  assert.ok(html.includes('data-type="footnote-ref" data-footnote-id="fn-1"'));
  assert.ok(html.includes('<code>[@tbl:summary]</code>'));
  assert.ok(html.includes('<code>[^fn-1]</code>'));
});

test('moveOutlineSectionInMarkdown moves heading with nested subsections, preserves footnotes, and renumbers figures', () => {
  const md = [
    '# Paper Title',
    '',
    '## Methods',
    'Method details and reference to [@fig:alpha] and [@fig:beta].',
    '',
    '### Sampling',
    'Sampling table and figure.',
    '*Figure: Alpha chart. {#fig:alpha}*',
    '',
    '## Findings',
    'Primary findings with footnote[^fn-1].',
    '*Figure: Beta chart. {#fig:beta}*',
    '',
    '[^fn-1]: Footnote stays at document bottom.',
  ].join('\n');

  const toc = buildReportToc(md);
  const methodsNode = toc.flat.find((n) => n.text === 'Methods');
  const findingsNode = toc.flat.find((n) => n.text === 'Findings');
  const samplingNode = toc.flat.find((n) => n.text === 'Sampling');
  assert.ok(methodsNode && findingsNode && samplingNode);

  // Guard: cannot move parent into its own descendant
  const blocked = moveOutlineSectionInMarkdown(md, methodsNode.id, samplingNode.id, 'after');
  assert.equal(blocked.moved, false);

  // Move Findings before Methods
  const moved = moveOutlineSectionInMarkdown(md, findingsNode.id, methodsNode.id, 'before');
  assert.equal(moved.moved, true);

  const findingsPos = moved.markdown.indexOf('## Findings');
  const methodsPos = moved.markdown.indexOf('## Methods');
  const samplingPos = moved.markdown.indexOf('### Sampling');
  const fnDefPos = moved.markdown.indexOf('[^fn-1]: Footnote stays at document bottom.');

  assert.ok(findingsPos > 0 && findingsPos < methodsPos, 'Findings should precede Methods');
  assert.ok(methodsPos < samplingPos, 'Nested ### Sampling should stay under ## Methods');
  assert.ok(fnDefPos > samplingPos, 'Footnote definition must remain at bottom');

  // Figures auto-renumber after section reorder!
  const regAfter = buildScholarlyRegistry(moved.markdown);
  assert.equal(formatCrossRefDisplayLabel('fig:beta', regAfter).text, 'Figure 1');
  assert.equal(formatCrossRefDisplayLabel('fig:alpha', regAfter).text, 'Figure 2');
});
