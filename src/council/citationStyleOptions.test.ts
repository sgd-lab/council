import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CSL_STYLES, type CslStyleMeta } from './cslFormatter';
import { buildCitationStyleOptions } from './citationStyleOptions';

describe('buildCitationStyleOptions', () => {
  it('maps built-in styles without redundant group headers when no custom styles exist', () => {
    const options = buildCitationStyleOptions(CSL_STYLES, 'apa');
    assert.equal(options.length, CSL_STYLES.length);
    assert.equal(options.every((o) => o.group === undefined), true);

    const apa = options.find((o) => o.value === 'apa');
    assert.ok(apa);
    assert.equal(apa.label, 'APA 7th Edition');
    assert.equal(apa.shortLabel, 'APA 7');
    assert.equal(apa.meta, '(Smith, 2026)');

    const ieee = options.find((o) => o.value === 'ieee');
    assert.ok(ieee);
    assert.equal(ieee.meta, '[1]');
  });

  it('groups built-in and custom journal styles when custom styles are registered', () => {
    const custom: CslStyleMeta = {
      id: 'custom:lancet',
      label: 'The Lancet',
      shortLabel: 'Lancet',
      citationMode: 'superscript',
      description: 'Custom .csl (superscript, citation order)',
      isCustom: true,
      category: 'medicine',
    };
    const options = buildCitationStyleOptions([...CSL_STYLES, custom], 'custom:lancet');
    const builtinOpt = options.find((o) => o.value === 'apa');
    const customOpt = options.find((o) => o.value === 'custom:lancet');

    assert.equal(builtinOpt?.group, 'Built-in styles');
    assert.equal(customOpt?.group, 'Custom journal styles');
    assert.equal(customOpt?.meta, '¹');
    assert.match(customOpt?.keywords ?? '', /medicine/);
  });

  it('appends a graceful fallback option if the active style id is not yet registered', () => {
    const options = buildCitationStyleOptions(CSL_STYLES, 'custom:neurips');
    const fallback = options.find((o) => o.value === 'custom:neurips');
    assert.ok(fallback);
    assert.equal(fallback.label, 'NEURIPS');
    assert.equal(fallback.meta, '.csl');
  });
});
