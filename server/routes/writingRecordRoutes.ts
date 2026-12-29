import express from 'express';
import {
  getWritingRecordSummary,
  insertWritingRecordBatch,
  listWritingRecordTimeline,
} from '../writingRecordDb';
import {
  WRITING_RECORD_EXPORT_QUERY_SCHEMA,
  WRITING_RECORD_HONESTY_CAVEAT,
  WRITING_RECORD_TIMELINE_QUERY_SCHEMA,
  WritingRecordBatchRequestSchema,
  type WritingRecordSummary,
  type WritingRecordTimelineItem,
} from '../../src/council/writingRecordTypes';
import {
  formatActiveDuration,
  generateAiUseDisclosureStatement,
} from '../../src/council/aiUseStatementGenerator';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFilenameSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (cleaned || 'manuscript').slice(0, 64);
}

function formatOriginLabel(origin: string): string {
  switch (origin) {
    case 'typed':
      return 'Directly Typed';
    case 'pasted':
      return 'Pasted';
    case 'ai_drafted':
      return 'AI-Drafted';
    case 'ai_edited':
      return 'AI-Edited';
    case 'imported':
      return 'Imported';
    default:
      return origin;
  }
}

function buildMarkdownPacket(
  summary: WritingRecordSummary,
  statementMarkdown: string,
  timeline: ReadonlyArray<WritingRecordTimelineItem>,
  totalWindows?: number,
): string {
  const lines: string[] = [
    '# Local Writing Record & AI-Use Disclosure Packet',
    '',
    `> **Disclosure Caveat:** ${WRITING_RECORD_HONESTY_CAVEAT}`,
    '',
    '## Summary Metrics',
    '',
    `- **Session ID:** \`${summary.sessionId}\``,
    `- **Active Drafting Time:** ${formatActiveDuration(summary.totalActiveMinutes)} across ${summary.sessionCount} writing ${summary.sessionCount === 1 ? 'session' : 'sessions'}`,
    `- **Recorded Windows:** ${summary.totalEvents.toLocaleString('en-US')}`,
    `- **Words Added / Deleted (Net):** +${summary.totalWordsAdded.toLocaleString('en-US')} / -${summary.totalWordsDeleted.toLocaleString('en-US')} (net ${summary.netWords >= 0 ? '+' : ''}${summary.netWords.toLocaleString('en-US')})`,
    `- **Origin Breakdown:** ${summary.pctTyped.toFixed(1)}% Typed · ${summary.pctPasted.toFixed(1)}% Pasted · ${summary.pctAiDrafted.toFixed(1)}% AI-Drafted · ${summary.pctAiEdited.toFixed(1)}% AI-Edited · ${summary.pctImported.toFixed(1)}% Imported`,
    `- **Models Recorded:** ${summary.modelsUsed.length > 0 ? summary.modelsUsed.join(', ') : 'None recorded'}`,
    `- **Local Hash Chain:** ${summary.chainIntegrity.valid ? `Verified (${summary.chainIntegrity.checkedCount} events)` : `Broken at ${summary.chainIntegrity.brokenAtEventId ?? 'unknown'}`}`,
    '',
    statementMarkdown,
    '',
    '## Daily Activity Breakdown',
    '',
    '| Date (UTC) | Typed | Pasted | AI-Drafted | AI-Edited | Imported | Active Min |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  if (summary.dailyBuckets.length === 0) {
    lines.push('| — | 0 | 0 | 0 | 0 | 0 | 0 |');
  } else {
    for (const day of summary.dailyBuckets) {
      lines.push(
        `| ${day.date} | ${day.typed} | ${day.pasted} | ${day.ai_drafted} | ${day.ai_edited} | ${day.imported} | ${day.activeMinutes.toFixed(1)} |`,
      );
    }
  }

  lines.push(
    '',
    '## Chronological Activity Log',
    '',
    '| Timestamp (UTC) | Origin | +Words | -Words | Section | Model / Task | Revision |',
    '| --- | --- | ---: | ---: | --- | --- | --- |',
  );

  if (timeline.length === 0) {
    lines.push('| — | — | 0 | 0 | — | — | — |');
  } else {
    for (const item of timeline) {
      const ts = new Date(item.createdAt).toISOString().replace('T', ' ').slice(0, 19);
      const safeSec = (item.sectionHeading || '—').replace(/\|/g, '\\|');
      const detail = [item.modelId, item.promptSummary]
        .filter(Boolean)
        .join(' · ')
        .replace(/\|/g, '\\|') || '—';
      const rev = item.linkedRevision
        ? `Rev ${item.linkedRevision.revisionNumber} (${item.linkedRevision.label.replace(/\|/g, '\\|')})`
        : '—';
      lines.push(
        `| ${ts} | ${formatOriginLabel(item.origin)} | +${item.wordsAdded} | -${item.wordsDeleted} | ${safeSec} | ${detail} | ${rev} |`,
      );
    }
  }

  if (typeof totalWindows === 'number' && totalWindows > timeline.length) {
    lines.push(
      '',
      `> **Note:** Export truncated — showing first ${timeline.length.toLocaleString('en-US')} of ${totalWindows.toLocaleString('en-US')} recorded windows.`,
    );
  }

  return lines.join('\n');
}

function buildPrintableHtmlPacket(
  summary: WritingRecordSummary,
  statementHeading: string,
  statementBody: string,
  timeline: ReadonlyArray<WritingRecordTimelineItem>,
  manuscriptTitle?: string,
  totalWindows?: number,
): string {
  const titleText = manuscriptTitle?.trim() || `Writing Record (${summary.sessionId})`;
  const paragraphsHtml = statementBody
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join('\n');

  const dailyRowsHtml =
    summary.dailyBuckets.length === 0
      ? '<tr><td colspan="7" class="muted">No daily writing windows recorded yet.</td></tr>'
      : summary.dailyBuckets
          .map(
            (b) => `<tr>
              <td class="mono">${escapeHtml(b.date)}</td>
              <td class="num">${b.typed.toLocaleString('en-US')}</td>
              <td class="num">${b.pasted.toLocaleString('en-US')}</td>
              <td class="num">${b.ai_drafted.toLocaleString('en-US')}</td>
              <td class="num">${b.ai_edited.toLocaleString('en-US')}</td>
              <td class="num">${b.imported.toLocaleString('en-US')}</td>
              <td class="num">${b.activeMinutes.toFixed(1)}</td>
            </tr>`,
          )
          .join('\n');

  const timelineRowsHtml =
    timeline.length === 0
      ? '<tr><td colspan="7" class="muted">No writing record events captured yet.</td></tr>'
      : timeline
          .map((item) => {
            const ts = new Date(item.createdAt).toISOString().replace('T', ' ').slice(0, 19);
            const detail = [item.modelId, item.promptSummary].filter(Boolean).join(' · ') || '—';
            const rev = item.linkedRevision
              ? `Rev ${item.linkedRevision.revisionNumber}: ${item.linkedRevision.label}`
              : '—';
            return `<tr>
              <td class="mono">${escapeHtml(ts)}</td>
              <td>${escapeHtml(formatOriginLabel(item.origin))}</td>
              <td class="num">+${item.wordsAdded}</td>
              <td class="num">-${item.wordsDeleted}</td>
              <td>${escapeHtml(item.sectionHeading || '—')}</td>
              <td>${escapeHtml(detail)}</td>
              <td>${escapeHtml(rev)}</td>
            </tr>`;
          })
          .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(titleText)} — Local Writing Record</title>
  <style>
    :root { color-scheme: light; }
    body {
      font-family: Georgia, "Times New Roman", serif;
      color: #1c1917;
      background: #ffffff;
      max-width: 880px;
      margin: 32px auto;
      padding: 0 24px 48px;
      line-height: 1.55;
    }
    h1 { font-size: 1.55rem; margin: 0 0 8px; }
    h2 { font-size: 1.15rem; margin: 28px 0 10px; border-bottom: 1px solid #e7e5e4; padding-bottom: 4px; }
    .caveat {
      background: #fafaf9;
      border: 1px solid #d6d3d1;
      border-left: 4px solid #78716c;
      padding: 12px 14px;
      margin: 16px 0 22px;
      font-size: 0.92rem;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin: 14px 0 20px;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .metric {
      border: 1px solid #e7e5e4;
      border-radius: 6px;
      padding: 10px 12px;
    }
    .metric-label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; color: #57534e; }
    .metric-val { font-size: 1.1rem; font-weight: 600; margin-top: 2px; font-variant-numeric: tabular-nums; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 0.82rem;
      margin-top: 8px;
    }
    th, td {
      border-bottom: 1px solid #e7e5e4;
      padding: 6px 8px;
      text-align: left;
      vertical-align: top;
    }
    th { font-weight: 600; color: #44403c; background: #fafaf9; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.78rem; white-space: nowrap; }
    .muted { color: #78716c; text-align: center; padding: 14px; }
    @media print {
      body { margin: 0; max-width: none; }
      .caveat, th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(titleText)} — Local Writing Record</h1>
  <div class="caveat"><strong>Disclosure Caveat:</strong> ${escapeHtml(WRITING_RECORD_HONESTY_CAVEAT)}</div>

  <div class="grid">
    <div class="metric"><div class="metric-label">Active Time</div><div class="metric-val">${escapeHtml(formatActiveDuration(summary.totalActiveMinutes))}</div></div>
    <div class="metric"><div class="metric-label">Directly Typed</div><div class="metric-val">${summary.pctTyped.toFixed(1)}%</div></div>
    <div class="metric"><div class="metric-label">AI-Drafted / Edited</div><div class="metric-val">${(summary.pctAiDrafted + summary.pctAiEdited).toFixed(1)}%</div></div>
    <div class="metric"><div class="metric-label">Hash Chain</div><div class="metric-val">${summary.chainIntegrity.valid ? 'Verified' : 'Flagged'} (${summary.chainIntegrity.checkedCount})</div></div>
  </div>

  <h2>${escapeHtml(statementHeading)}</h2>
  ${paragraphsHtml}

  <h2>Daily Activity Breakdown</h2>
  <table>
    <thead>
      <tr><th>Date (UTC)</th><th class="num">Typed</th><th class="num">Pasted</th><th class="num">AI-Drafted</th><th class="num">AI-Edited</th><th class="num">Imported</th><th class="num">Active Min</th></tr>
    </thead>
    <tbody>${dailyRowsHtml}</tbody>
  </table>

  <h2>Chronological Writing Log (${timeline.length} entries)</h2>
  <table>
    <thead>
      <tr><th>Timestamp (UTC)</th><th>Origin</th><th class="num">+Words</th><th class="num">-Words</th><th>Section</th><th>Model / Task</th><th>Revision</th></tr>
    </thead>
    <tbody>${timelineRowsHtml}</tbody>
  </table>
  ${
    typeof totalWindows === 'number' && totalWindows > timeline.length
      ? `<div class="caveat"><strong>Note:</strong> Export truncated &mdash; showing first ${timeline.length.toLocaleString('en-US')} of ${totalWindows.toLocaleString('en-US')} recorded windows.</div>`
      : ''
  }
</body>
</html>`;
}

export function createWritingRecordRouter(): express.Router {
  const router = express.Router();

  // Accept text/plain as well as application/json because navigator.sendBeacon
  // may send JSON payloads under text/plain in some browser contexts.
  router.use(
    express.text({
      type: ['text/plain'],
      limit: '512kb',
    }),
  );

  // POST /api/writing-record/:sessionId/batch
  router.post('/:sessionId/batch', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    let rawBody: unknown = req.body;
    if (typeof rawBody === 'string') {
      try {
        rawBody = JSON.parse(rawBody);
      } catch {
        res.status(400).json({ error: 'Malformed JSON batch payload.' });
        return;
      }
    }

    const parsed = WritingRecordBatchRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid writing record batch payload.',
        details: parsed.error.issues.slice(0, 6),
      });
      return;
    }

    try {
      const inserted = insertWritingRecordBatch(sessionId, parsed.data.events);
      const summary = getWritingRecordSummary(sessionId);
      res.status(200).json({
        ok: true,
        insertedCount: inserted.length,
        summary,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to store writing record batch.';
      res.status(500).json({ error: message });
    }
  });

  // GET /api/writing-record/:sessionId/summary
  router.get('/:sessionId/summary', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    try {
      const summary = getWritingRecordSummary(sessionId);
      res.status(200).json({ ok: true, summary });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to compute writing record summary.';
      res.status(500).json({ error: message });
    }
  });

  // GET /api/writing-record/:sessionId/timeline
  router.get('/:sessionId/timeline', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    const parsedQuery = WRITING_RECORD_TIMELINE_QUERY_SCHEMA.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'Invalid timeline query parameters.',
        details: parsedQuery.error.issues.slice(0, 6),
      });
      return;
    }

    try {
      const page = listWritingRecordTimeline(sessionId, parsedQuery.data);
      res.status(200).json({
        ok: true,
        sessionId,
        ...page,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load writing record timeline.';
      res.status(500).json({ error: message });
    }
  });

  // GET /api/writing-record/:sessionId/export
  router.get('/:sessionId/export', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    const parsedQuery = WRITING_RECORD_EXPORT_QUERY_SCHEMA.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'Invalid export query parameters.',
        details: parsedQuery.error.issues.slice(0, 6),
      });
      return;
    }

    try {
      const { format, template, download, manuscriptTitle, authorName, institutionOrVenue, customTasksNote } =
        parsedQuery.data;
      const summary = getWritingRecordSummary(sessionId);
      const timelineResult = listWritingRecordTimeline(sessionId, {
        limit: 200,
        offset: 0,
        order: 'asc',
      });
      const totalWindows = timelineResult.total;
      const truncated = totalWindows > 200;
      const statement = generateAiUseDisclosureStatement(summary, {
        template,
        manuscriptTitle,
        authorName,
        institutionOrVenue,
        customTasksNote,
      });

      const baseSlug = sanitizeFilenameSegment(manuscriptTitle || sessionId);
      const wantsDownload = download === '1' || download === 'true';

      if (format === 'json') {
        const packet = {
          schemaVersion: 1,
          exportedAtIso: new Date().toISOString(),
          caveat: WRITING_RECORD_HONESTY_CAVEAT,
          truncated,
          totalWindows,
          summary,
          disclosureStatement: statement,
          timeline: timelineResult.items,
        };
        if (wantsDownload) {
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="writing-record-${baseSlug}.json"`,
          );
        }
        res.status(200).json(packet);
        return;
      }

      if (format === 'html') {
        const html = buildPrintableHtmlPacket(
          summary,
          statement.heading,
          statement.body,
          timelineResult.items,
          manuscriptTitle,
          truncated ? totalWindows : undefined,
        );
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'",
        );
        if (wantsDownload) {
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="writing-record-${baseSlug}.html"`,
          );
        }
        res.status(200).send(html);
        return;
      }

      const md = buildMarkdownPacket(
        summary,
        statement.markdown,
        timelineResult.items,
        truncated ? totalWindows : undefined,
      );
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      if (wantsDownload) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="writing-record-${baseSlug}.md"`,
        );
      }
      res.status(200).send(md);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to export writing record packet.';
      res.status(500).json({ error: message });
    }
  });

  return router;
}
