import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExportCatalog,
  DEFAULT_PREFERRED_EXPORT,
  loadPreferredExportChoice,
  sanitizeFilenameSegment,
  savePreferredExportChoice,
} from './exportCatalog';

describe('exportCatalog', () => {
  it('sanitizes unsafe characters in session IDs and custom CSL style slugs', () => {
    assert.equal(sanitizeFilenameSegment('custom:nature/v2.0 (2026)'), 'custom-nature-v2-0-2026');
    assert.equal(sanitizeFilenameSegment('   '), 'report');
    assert.equal(sanitizeFilenameSegment('///', 'fallback'), 'fallback');
  });

  it('partitions all 14 downloadable formats into primary and 3 advanced tabs with zero duplicates', () => {
    const catalog = buildExportCatalog({
      sessionId: 'thesis-ch-01',
      cslStyle: 'ieee',
      cslLabel: 'IEEE',
      includeReferences: true,
    });

    assert.equal(catalog.primary.length, 2);
    assert.equal(catalog.academic.length, 3);
    assert.equal(catalog.citations.length, 3);
    assert.equal(catalog.share.length, 6);
    assert.equal(catalog.all.length, 14);

    const uniqueKinds = new Set(catalog.all.map((item) => item.kind));
    assert.equal(uniqueKinds.size, 14);

    const docx = catalog.primary.find((i) => i.kind === 'docx');
    assert.ok(docx);
    assert.equal(docx.filename, 'thesis-ch-01-ieee.docx');
    assert.match(docx.description, /IEEE/);
  });

  it('adapts descriptions when includeReferences is disabled', () => {
    const withoutRefs = buildExportCatalog({
      sessionId: 'draft-1',
      cslStyle: 'apa',
      cslLabel: 'APA 7',
      includeReferences: false,
    });
    const docx = withoutRefs.primary.find((i) => i.kind === 'docx');
    const tex = withoutRefs.academic.find((i) => i.kind === 'tex');
    assert.match(docx?.description ?? '', /without refs/i);
    assert.match(tex?.description ?? '', /without bibliography/i);
  });

  it('persists and safely restores preferred quick export choice with fallback on corruption', () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
    };

    assert.deepEqual(loadPreferredExportChoice(storage), DEFAULT_PREFERRED_EXPORT);

    savePreferredExportChoice({ kind: 'docx', shortLabel: 'Word' }, storage);
    assert.deepEqual(loadPreferredExportChoice(storage), { kind: 'docx', shortLabel: 'Word' });

    savePreferredExportChoice({ kind: 'pdf', shortLabel: 'PDF' }, storage);
    assert.deepEqual(loadPreferredExportChoice(storage), { kind: 'pdf', shortLabel: 'PDF' });

    // Corrupted JSON falls back cleanly
    backing.set('council.studio.preferredExportFormat.v1', '{not valid json');
    assert.deepEqual(loadPreferredExportChoice(storage), DEFAULT_PREFERRED_EXPORT);

    // Unknown format kind falls back cleanly
    backing.set(
      'council.studio.preferredExportFormat.v1',
      JSON.stringify({ kind: 'unknown-format', shortLabel: 'Bad' }),
    );
    assert.deepEqual(loadPreferredExportChoice(storage), DEFAULT_PREFERRED_EXPORT);
  });
});
