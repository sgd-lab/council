import test from 'node:test';
import assert from 'node:assert/strict';
import { scanDraftForTermDrift } from './termDriftScanner';
import type { TermSourceDefinition, TrackedTerm } from './termDriftTypes';

function makeTerm(id: string, term: string): TrackedTerm {
  return {
    id,
    sessionId: 'sess-overlap-test',
    term,
    canonicalDefinition: `Canonical ${term}`,
    canonicalMeasure: `Scale-${id}`,
    lockedSourceDocId: null,
    updatedAt: 1,
  };
}

function makeSourceDef(id: string, termId: string): TermSourceDefinition {
  return {
    id,
    termId,
    docId: 'ev-1',
    citationLabel: 'Smith (2024)',
    definitionText: `Divergent definition for ${termId}`,
    measurementInstrument: `AltScale-${termId}`,
    quote: `Quoted definition for ${termId}`,
    page: 2,
    compatibility: 'incompatible',
  };
}

test('scanDraftForTermDrift catches partially overlapping multi-word terms in the same phrase', () => {
  const terms = [makeTerm('t1', 'cognitive load'), makeTerm('t2', 'load balancing')];
  const defs = [makeSourceDef('d1', 't1'), makeSourceDef('d2', 't2')];

  const draft = 'Cognitive load balancing improves performance [ev-1].';
  const warnings = scanDraftForTermDrift(draft, terms, defs);

  assert.equal(warnings.length, 2);
  assert.deepEqual(
    warnings.map((w) => [w.term, w.matchedTermText, w.termFrom, w.termTo]),
    [
      ['cognitive load', 'Cognitive load', 0, 14],
      ['load balancing', 'load balancing', 10, 24],
    ],
  );
});

test('scanDraftForTermDrift catches both word-bounded and punctuation-edged overlapping terms (e.g. "c" and "c++")', () => {
  const terms = [makeTerm('t1', 'c'), makeTerm('t2', 'c++')];
  const defs = [makeSourceDef('d1', 't1'), makeSourceDef('d2', 't2')];

  const draft = 'Modern c++ compilers outperform legacy baselines [ev-1].';
  const warnings = scanDraftForTermDrift(draft, terms, defs);

  const warnedTerms = new Set(warnings.map((w) => w.term));
  assert.equal(warnedTerms.has('c++'), true);
  assert.equal(warnedTerms.has('c'), true);
  assert.equal(warnings.length, 2);
});
