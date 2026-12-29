import express from 'express';
import { getCouncilSession } from '../councilEngine';
import type { CouncilSession } from '../../src/council/types';
import {
  deleteMetaStudy,
  getMetaStudyById,
  insertMetaStudy,
  listMetaAnalysisNames,
  listMetaStudies,
  seedMetaStudiesFromSession,
  updateMetaStudy,
} from '../metaAnalysisDb';
import { runMetaAnalysis } from '../../src/council/metaAnalysisMath';
import {
  CreateMetaStudyRequestSchema,
  MetaAnalysisExportQuerySchema,
  SeedMetaAnalysisRequestSchema,
  UpdateMetaStudyRequestSchema,
  type MetaAnalysisComputation,
  type MetaModelMode,
} from '../../src/council/metaAnalysisTypes';

function sanitizeFilename(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (cleaned || 'meta-analysis').slice(0, 64);
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function csvCell(value: string | number | boolean | null | undefined, isNumeric = false): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Neutralize spreadsheet formula injection on text cells
  if (!isNumeric && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function fmtNum(v: number, digits = 3): string {
  return Number.isFinite(v) ? v.toFixed(digits) : '';
}

function buildMetaAnalysisCsv(
  analysisName: string,
  model: MetaModelMode,
  comp: MetaAnalysisComputation,
): string {
  const headers = [
    'Analysis',
    'Study',
    'Year',
    'Metric',
    'Confirmed',
    'IncludedInPool',
    'ExcludedReason',
    'Effect',
    'SE',
    'CI95_Low',
    'CI95_High',
    'DisplayEffect',
    'DisplayCI95_Low',
    'DisplayCI95_High',
    'FixedWeightPct',
    'RandomWeightPct',
    'ContinuityCorrected',
    'PdfPage',
    'SourceCellText',
  ];
  const lines: string[] = [headers.join(',')];

  for (const s of comp.studies) {
    lines.push(
      [
        csvCell(analysisName),
        csvCell(s.studyLabel),
        csvCell(s.year, true),
        csvCell(s.effectMetric),
        csvCell(s.confirmed ? 'YES' : 'NO'),
        csvCell(s.includedInPool ? 'YES' : 'NO'),
        csvCell(s.excludedReason ?? ''),
        csvCell(fmtNum(s.effect, 5), true),
        csvCell(fmtNum(s.se, 5), true),
        csvCell(fmtNum(s.ciLow, 5), true),
        csvCell(fmtNum(s.ciHigh, 5), true),
        csvCell(fmtNum(s.displayEffect, 5), true),
        csvCell(fmtNum(s.displayCiLow, 5), true),
        csvCell(fmtNum(s.displayCiHigh, 5), true),
        csvCell(fmtNum(s.fixedWeightPct, 2), true),
        csvCell(fmtNum(s.randomWeightPct, 2), true),
        csvCell(s.continuityCorrected ? 'YES' : 'NO'),
        csvCell(s.pdfPage, true),
        csvCell(s.sourceTableCellText),
      ].join(','),
    );
  }

  if (comp.fixed) {
    lines.push(
      [
        csvCell(analysisName),
        csvCell('POOLED (Fixed-Effect IV)'),
        '',
        csvCell(comp.effectMetric),
        csvCell(`${comp.includedStudiesCount}/${comp.totalStudies}`),
        csvCell(model === 'fixed' ? 'ACTIVE' : 'REF'),
        '',
        csvCell(fmtNum(comp.fixed.effect, 5), true),
        csvCell(fmtNum(comp.fixed.se, 5), true),
        csvCell(fmtNum(comp.fixed.ciLow, 5), true),
        csvCell(fmtNum(comp.fixed.ciHigh, 5), true),
        csvCell(fmtNum(comp.fixed.displayEffect, 5), true),
        csvCell(fmtNum(comp.fixed.displayCiLow, 5), true),
        csvCell(fmtNum(comp.fixed.displayCiHigh, 5), true),
        csvCell('100.00', true),
        '',
        '',
        '',
        csvCell(`Z=${fmtNum(comp.fixed.zScore, 3)}; p=${fmtNum(comp.fixed.pValue, 5)}`),
      ].join(','),
    );
  }

  if (comp.random) {
    lines.push(
      [
        csvCell(analysisName),
        csvCell('POOLED (Random-Effects DL)'),
        '',
        csvCell(comp.effectMetric),
        csvCell(`${comp.includedStudiesCount}/${comp.totalStudies}`),
        csvCell(model === 'random' ? 'ACTIVE' : 'REF'),
        '',
        csvCell(fmtNum(comp.random.effect, 5), true),
        csvCell(fmtNum(comp.random.se, 5), true),
        csvCell(fmtNum(comp.random.ciLow, 5), true),
        csvCell(fmtNum(comp.random.ciHigh, 5), true),
        csvCell(fmtNum(comp.random.displayEffect, 5), true),
        csvCell(fmtNum(comp.random.displayCiLow, 5), true),
        csvCell(fmtNum(comp.random.displayCiHigh, 5), true),
        '',
        csvCell('100.00', true),
        '',
        '',
        csvCell(`Z=${fmtNum(comp.random.zScore, 3)}; p=${fmtNum(comp.random.pValue, 5)}`),
      ].join(','),
    );
  }

  if (comp.heterogeneity) {
    const h = comp.heterogeneity;
    lines.push(
      [
        csvCell(analysisName),
        csvCell('HETEROGENEITY'),
        '',
        csvCell(comp.effectMetric),
        '',
        '',
        '',
        csvCell(fmtNum(h.q, 4), true),
        csvCell(h.df, true),
        csvCell(fmtNum(h.pQ, 5), true),
        csvCell(fmtNum(h.iSquared, 2), true),
        csvCell(fmtNum(h.tauSquared, 5), true),
        '',
        '',
        '',
        '',
        '',
        '',
        csvCell(
          `Q=${fmtNum(h.q, 2)} (df=${h.df}, p=${fmtNum(h.pQ, 4)}); I2=${fmtNum(h.iSquared, 1)}%; tau2=${fmtNum(h.tauSquared, 4)}`,
        ),
      ].join(','),
    );
  }

  return lines.join('\n');
}

/**
 * Generates a publication-grade vector SVG Forest Plot directly from confirmed studies,
 * strictly escaping all dynamic text to prevent SVG XSS.
 */
function buildPublicationForestSvg(
  analysisName: string,
  model: MetaModelMode,
  comp: MetaAnalysisComputation,
): string {
  const included = comp.studies.filter((s) => s.includedInPool);
  const pooled = model === 'fixed' ? comp.fixed : comp.random;
  const rowH = 28;
  const topPad = 76;
  const bottomPad = 72;
  const plotLeft = 240;
  const plotWidth = 340;
  const plotRight = plotLeft + plotWidth;
  const width = 820;
  const totalRows = Math.max(1, included.length) + (pooled ? 1 : 0);
  const height = topPad + totalRows * rowH + bottomPad;

  // Determine x domain on analysis scale (symmetric around nullValue 0 if needed)
  let minX = -1;
  let maxX = 1;
  if (included.length > 0) {
    const vals: number[] = [0];
    for (const s of included) {
      vals.push(s.ciLow, s.ciHigh);
    }
    if (pooled) vals.push(pooled.ciLow, pooled.ciHigh);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const pad = Math.max(0.25, (rawMax - rawMin) * 0.12);
    minX = rawMin - pad;
    maxX = rawMax + pad;
  }

  const scaleX = (x: number): number => {
    const t = (x - minX) / Math.max(1e-9, maxX - minX);
    return plotLeft + Math.max(0, Math.min(1, t)) * plotWidth;
  };

  const nullX = scaleX(0);
  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, -apple-system, sans-serif">`,
    `<rect width="${width}" height="${height}" fill="#FCFBF8" />`,
    `<text x="20" y="28" font-size="15" font-weight="600" fill="#12171D">${escapeXml(analysisName)} — Forest Plot (${model === 'fixed' ? 'Fixed-Effect IV' : 'Random-Effects DL'})</text>`,
    `<text x="20" y="46" font-size="11" fill="#626C7A">Metric: ${escapeXml(comp.effectMetric)} · ${comp.includedStudiesCount} of ${comp.totalStudies} studies human-confirmed${comp.pendingCount > 0 ? ` (${comp.pendingCount} unconfirmed excluded)` : ''}</text>`,
    `<line x1="20" y1="60" x2="${width - 20}" y2="60" stroke="#DDD8CC" stroke-width="1" />`,
    `<text x="20" y="56" font-size="10.5" font-weight="600" fill="#3A434F">Study</text>`,
    `<text x="${plotLeft + plotWidth / 2}" y="56" text-anchor="middle" font-size="10.5" font-weight="600" fill="#3A434F">${comp.isRatioScale ? 'Ratio (95% CI, log scale)' : 'Effect Size (95% CI)'}</text>`,
    `<text x="${plotRight + 16}" y="56" font-size="10.5" font-weight="600" fill="#3A434F">Effect [95% CI]</text>`,
    `<text x="${width - 24}" y="56" text-anchor="end" font-size="10.5" font-weight="600" fill="#3A434F">Weight</text>`,
    `<line x1="${nullX.toFixed(1)}" y1="${topPad - 12}" x2="${nullX.toFixed(1)}" y2="${topPad + totalRows * rowH + 6}" stroke="#94A3B8" stroke-width="1.2" stroke-dasharray="4 3" />`,
  ];

  if (included.length === 0) {
    parts.push(
      `<text x="${width / 2}" y="${topPad + 24}" text-anchor="middle" font-size="12" fill="#626C7A">No human-confirmed studies available for pooling.</text>`,
    );
  } else {
    included.forEach((s, idx) => {
      const cy = topPad + idx * rowH + rowH / 2;
      const xEff = scaleX(s.effect);
      const xLo = scaleX(s.ciLow);
      const xHi = scaleX(s.ciHigh);
      const weight = model === 'fixed' ? s.fixedWeightPct : s.randomWeightPct;
      const sqSize = Math.max(5, Math.min(15, 4 + Math.sqrt(weight) * 1.4));
      const label = s.year ? `${s.studyLabel} (${s.year})` : s.studyLabel;
      const effText = `${s.displayEffect.toFixed(2)} [${s.displayCiLow.toFixed(2)}, ${s.displayCiHigh.toFixed(2)}]`;

      parts.push(
        `<text x="20" y="${(cy + 4).toFixed(1)}" font-size="11" fill="#12171D">${escapeXml(label.slice(0, 32))}</text>`,
        `<line x1="${xLo.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${xHi.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="#3A434F" stroke-width="1.5" />`,
        `<rect x="${(xEff - sqSize / 2).toFixed(1)}" y="${(cy - sqSize / 2).toFixed(1)}" width="${sqSize.toFixed(1)}" height="${sqSize.toFixed(1)}" fill="#164E63" />`,
        `<text x="${plotRight + 16}" y="${(cy + 4).toFixed(1)}" font-size="10.5" font-family="ui-monospace, monospace" fill="#12171D">${escapeXml(effText)}</text>`,
        `<text x="${width - 24}" y="${(cy + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-family="ui-monospace, monospace" fill="#3A434F">${weight.toFixed(1)}%</text>`,
      );
    });

    if (pooled) {
      const cy = topPad + included.length * rowH + rowH / 2 + 4;
      const xEff = scaleX(pooled.effect);
      const xLo = scaleX(pooled.ciLow);
      const xHi = scaleX(pooled.ciHigh);
      const effText = `${pooled.displayEffect.toFixed(2)} [${pooled.displayCiLow.toFixed(2)}, ${pooled.displayCiHigh.toFixed(2)}]`;
      const pts = `${xLo.toFixed(1)},${cy.toFixed(1)} ${xEff.toFixed(1)},${(cy - 7).toFixed(1)} ${xHi.toFixed(1)},${cy.toFixed(1)} ${xEff.toFixed(1)},${(cy + 7).toFixed(1)}`;
      parts.push(
        `<line x1="20" y1="${(cy - 14).toFixed(1)}" x2="${width - 20}" y2="${(cy - 14).toFixed(1)}" stroke="#DDD8CC" stroke-width="1" />`,
        `<text x="20" y="${(cy + 4).toFixed(1)}" font-size="11.5" font-weight="700" fill="#12171D">Pooled (${model === 'fixed' ? 'FE' : 'RE-DL'})</text>`,
        `<polygon points="${pts}" fill="#15803D" stroke="#0F5132" stroke-width="1" />`,
        `<text x="${plotRight + 16}" y="${(cy + 4).toFixed(1)}" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace" fill="#12171D">${escapeXml(effText)}</text>`,
        `<text x="${width - 24}" y="${(cy + 4).toFixed(1)}" text-anchor="end" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace" fill="#12171D">100.0%</text>`,
      );
    }
  }

  // Axis ticks & heterogeneity footer
  const axisY = topPad + totalRows * rowH + 14;
  parts.push(`<line x1="${plotLeft}" y1="${axisY}" x2="${plotRight}" y2="${axisY}" stroke="#3A434F" stroke-width="1" />`);
  const tickCount = 5;
  for (let i = 0; i < tickCount; i += 1) {
    const val = minX + ((maxX - minX) * i) / (tickCount - 1);
    const tx = scaleX(val);
    const disp = comp.isRatioScale ? Math.exp(val).toFixed(2) : val.toFixed(2);
    parts.push(
      `<line x1="${tx.toFixed(1)}" y1="${axisY}" x2="${tx.toFixed(1)}" y2="${axisY + 4}" stroke="#3A434F" stroke-width="1" />`,
      `<text x="${tx.toFixed(1)}" y="${axisY + 16}" text-anchor="middle" font-size="10" font-family="ui-monospace, monospace" fill="#626C7A">${escapeXml(disp)}</text>`,
    );
  }

  if (comp.heterogeneity && pooled) {
    const h = comp.heterogeneity;
    const footer = `Heterogeneity: Q = ${h.q.toFixed(2)} (df = ${h.df}, p = ${h.pQ.toFixed(4)}) · I² = ${h.iSquared.toFixed(1)}% · τ² = ${h.tauSquared.toFixed(4)} · Overall Z = ${pooled.zScore.toFixed(2)} (p = ${pooled.pValue < 0.0001 ? '<0.0001' : pooled.pValue.toFixed(4)})`;
    parts.push(
      `<text x="20" y="${height - 16}" font-size="10" font-family="ui-monospace, monospace" fill="#3A434F">${escapeXml(footer)}</text>`,
    );
  }

  parts.push('</svg>');
  return parts.join('\n');
}

export interface MetaAnalysisRouterDeps {
  getSession?: (sessionId: string) => Pick<CouncilSession, 'id' | 'evidence' | 'extractionMatrix'> | undefined;
}

export function createMetaAnalysisRouter(deps?: MetaAnalysisRouterDeps): express.Router {
  const router = express.Router();
  const resolveSession = deps?.getSession ?? ((sid: string) => getCouncilSession(sid));

  // POST /api/meta-analysis/:sessionId/seed-from-matrix
  router.post('/:sessionId/seed-from-matrix', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    const parsed = SeedMetaAnalysisRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid seed-from-matrix payload.',
        details: parsed.error.issues.slice(0, 6),
      });
      return;
    }

    const session = resolveSession(sessionId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }

    try {
      const seeded = seedMetaStudiesFromSession(session, parsed.data);
      const studies = listMetaStudies(sessionId, parsed.data.analysisName);
      const computation = runMetaAnalysis(studies, parsed.data.effectMetric);
      res.status(200).json({
        ok: true,
        seededCount: seeded.length,
        analysisName: parsed.data.analysisName,
        studies,
        computation,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to seed meta-analysis studies.';
      res.status(500).json({ error: message });
    }
  });

  // POST /api/meta-analysis/:sessionId/study — add a study row manually (always starts confirmed: false)
  router.post('/:sessionId/study', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    const parsed = CreateMetaStudyRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid study payload.',
        details: parsed.error.issues.slice(0, 6),
      });
      return;
    }

    try {
      const d = parsed.data;
      const study = insertMetaStudy({
        sessionId,
        analysisName: d.analysisName,
        effectMetric: d.effectMetric,
        docId: d.docId ?? null,
        studyLabel: d.studyLabel,
        year: d.year ?? null,
        rawInputs: d.rawInputs,
        pdfPage: d.pdfPage ?? null,
        pdfBbox: d.pdfBbox ? { page: d.pdfBbox.page ?? d.pdfPage ?? 1, x: d.pdfBbox.x, y: d.pdfBbox.y, w: d.pdfBbox.w, h: d.pdfBbox.h } : null,
        sourceTableCellText: d.sourceTableCellText,
      });
      const studies = listMetaStudies(sessionId, study.analysisName);
      const computation = runMetaAnalysis(studies);
      res.status(201).json({ ok: true, study, computation });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create meta-analysis study.';
      res.status(500).json({ error: message });
    }
  });

  // PATCH /api/meta-analysis/study/:id — edit numbers, metadata, exclusion, or toggle human confirmation
  router.patch('/study/:id', (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id || id.length > 160) {
      res.status(400).json({ error: 'Invalid study id.' });
      return;
    }

    const parsed = UpdateMetaStudyRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid study update payload.',
        details: parsed.error.issues.slice(0, 6),
      });
      return;
    }

    try {
      const d = parsed.data;
      const updated = updateMetaStudy(id, {
        analysisName: d.analysisName,
        effectMetric: d.effectMetric,
        docId: d.docId,
        studyLabel: d.studyLabel,
        year: d.year,
        rawInputs: d.rawInputs,
        pdfPage: d.pdfPage,
        pdfBbox:
          d.pdfBbox === undefined
            ? undefined
            : d.pdfBbox === null
              ? null
              : {
                  page: d.pdfBbox.page ?? d.pdfPage ?? 1,
                  x: d.pdfBbox.x,
                  y: d.pdfBbox.y,
                  w: d.pdfBbox.w,
                  h: d.pdfBbox.h,
                },
        sourceTableCellText: d.sourceTableCellText,
        confirmed: d.confirmed,
        excludedReason: d.excludedReason,
      });
      if (!updated) {
        res.status(404).json({ error: 'Meta-analysis study not found.' });
        return;
      }
      const studies = listMetaStudies(updated.sessionId, updated.analysisName);
      const computation = runMetaAnalysis(studies);
      res.status(200).json({ ok: true, study: updated, computation });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update meta-analysis study.';
      res.status(500).json({ error: message });
    }
  });

  // DELETE /api/meta-analysis/study/:id
  router.delete('/study/:id', (req, res) => {
    const id = String(req.params.id ?? '').trim();
    const existing = getMetaStudyById(id);
    if (!existing) {
      res.status(404).json({ error: 'Meta-analysis study not found.' });
      return;
    }
    deleteMetaStudy(id);
    const studies = listMetaStudies(existing.sessionId, existing.analysisName);
    const computation = runMetaAnalysis(studies);
    res.status(200).json({ ok: true, computation });
  });

  // GET /api/meta-analysis/:sessionId/export — CSV or publication SVG
  router.get('/:sessionId/export', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    const parsed = MetaAnalysisExportQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid export query parameters.',
        details: parsed.error.issues.slice(0, 6),
      });
      return;
    }

    try {
      const available = listMetaAnalysisNames(sessionId);
      const analysisName =
        parsed.data.analysisName?.trim() || available[0] || 'Primary Outcome';
      const studies = listMetaStudies(sessionId, analysisName);
      const computation = runMetaAnalysis(studies);
      const slug = sanitizeFilename(`${analysisName}-${parsed.data.model}`);
      const wantsDownload = parsed.data.download === '1' || parsed.data.download === 'true';

      if (parsed.data.format === 'svg') {
        const svg = buildPublicationForestSvg(analysisName, parsed.data.model, computation);
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
        );
        if (wantsDownload) {
          res.setHeader('Content-Disposition', `attachment; filename="forest-plot-${slug}.svg"`);
        }
        res.status(200).send(svg);
        return;
      }

      const csv = buildMetaAnalysisCsv(analysisName, parsed.data.model, computation);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      if (wantsDownload) {
        res.setHeader('Content-Disposition', `attachment; filename="meta-analysis-${slug}.csv"`);
      }
      res.status(200).send(csv);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to export meta-analysis.';
      res.status(500).json({ error: message });
    }
  });

  // GET /api/meta-analysis/:sessionId
  router.get('/:sessionId', (req, res) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId || sessionId.length > 160) {
      res.status(400).json({ error: 'Invalid sessionId parameter.' });
      return;
    }

    try {
      const availableAnalyses = listMetaAnalysisNames(sessionId);
      const requested = typeof req.query.analysisName === 'string' ? req.query.analysisName.trim() : '';
      const analysisName = requested || availableAnalyses[0] || 'Primary Outcome';
      const studies = listMetaStudies(sessionId, analysisName);
      const computation = runMetaAnalysis(studies);
      res.status(200).json({
        ok: true,
        sessionId,
        analysisName,
        availableAnalyses: availableAnalyses.length > 0 ? availableAnalyses : [analysisName],
        studies,
        computation,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load meta-analysis.';
      res.status(500).json({ error: message });
    }
  });

  return router;
}
