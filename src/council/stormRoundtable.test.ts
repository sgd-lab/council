import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatStormCritiqueForSynthesis,
  normalizeStormRoundtable,
  selectStormPersonasForTopic,
} from './stormRoundtable';

describe('stormRoundtable (Method 4: Multi-Perspective Peer-Review Debate)', () => {
  it('selects domain-specific expert personas across biomedical, math/CS, energy, and general topics', () => {
    const bio = selectStormPersonasForTopic('CRISPR base editing clinical trial safety');
    assert.equal(bio.length, 3);
    assert.ok(bio.some((p) => /biostat|clinical/i.test(p.disciplineLens)));

    const math = selectStormPersonasForTopic('Transformer neural scaling laws asymptotic bounds');
    assert.equal(math.length, 3);
    assert.ok(math.some((p) => /mathematical|theoretical/i.test(p.disciplineLens)));

    const energy = selectStormPersonasForTopic('Hyperscale grid transmission queues and commercial SMR deployment');
    assert.equal(energy.length, 3);
    assert.ok(energy.some((p) => /cost|economics/i.test(p.disciplineLens)));
  });

  it('normalizes roundtable output, strips ungrounded evidence IDs, and deduplicates follow-up queries', () => {
    const validIds = new Set(['ev-1', 'ev-2']);
    const normalized = normalizeStormRoundtable(
      {
        focusPrompt: 'Challenge SMR timelines',
        personas: [
          {
            personaName: 'Dr. David Okafor',
            disciplineLens: 'Capital Economics',
            model: 'gemini-4-hydrogen',
            coreThesisChallenge: 'FOAK SMR costs routinely exceed vendor quotes by 2x.',
            keyCritiques: [
              {
                point: 'NuScale CFPP cancellation illustrates FOAK LCOE escalation.',
                severity: 'high',
                citedEvidenceIds: ['ev-1', 'ev-999'],
              },
            ],
            probingQuestions: ['What financing WACC assumes 2030 parity?'],
            recommendedQueries: ['SMR FOAK cost overrun LCOE 2026 empirical study'],
          },
        ],
        consensusPoints: ['Grid interconnection queues are the binding 2026-2029 constraint.'],
        unresolvedTensions: [
          {
            topic: 'Commercial SMR fleet year',
            positionA: 'Vendors project 2029–2030 FOAK.',
            positionB: 'Independent licensing analyses point to 2032–2035.',
            evidenceIds: ['ev-2', 'ev-404'],
          },
        ],
        blindSpots: [
          {
            title: 'Behind-the-meter FERC tariff litigation',
            description: 'Co-located nuclear PPAs face active FERC cost-allocation disputes.',
            raisedBy: 'Dr. Claire Beaumont',
            severity: 'high',
            suggestedQuery: 'SMR FOAK cost overrun LCOE 2026 empirical study',
          },
        ],
      },
      validIds,
    );

    assert.equal(normalized.personas.length, 1);
    assert.deepEqual(normalized.personas[0].keyCritiques[0].citedEvidenceIds, ['ev-1']);
    assert.deepEqual(normalized.unresolvedTensions[0].evidenceIds, ['ev-2']);
    assert.equal(normalized.targetedFollowUpQueries.length, 1);

    const synthBrief = formatStormCritiqueForSynthesis(normalized);
    assert.ok(synthBrief.includes('Unresolved Literature Tensions'));
    assert.ok(synthBrief.includes('Behind-the-meter FERC tariff litigation'));
  });

  it('extracts readable text from object-shaped consensusPoints and never emits [object Object]', () => {
    const normalized = normalizeStormRoundtable(
      {
        personas: [
          {
            personaName: 'Dr. Astrid Lindholm',
            disciplineLens: 'Systems Engineering',
            coreThesisChallenge: { summary: 'Sulfide cell yields remain below 80% on pilot lines.' },
            keyCritiques: [{ point: { claim: 'Stack pressure above 5 MPa complicates pack design.' }, severity: 'high' }],
            probingQuestions: [{ question: 'What defect rate is observed at 100 mAh/cm2?' }],
            recommendedQueries: [{ query: 'sulfide solid state battery pilot line yield 2026' }],
          },
        ],
        consensusPoints: [
          { text: 'Dry-room dew point control drives 18-25% of sulfide capex.' },
          { point: 'Oxide separators avoid H2S gas evolution at higher sintering energy cost.' },
          { title: 'Commercial Timeline', summary: 'GWh-scale automotive shipments slip past 2028.' },
          { claim: 'Polymer composites remain competitive for lower-voltage stationary storage.' },
          '[object Object]',
        ],
      },
      new Set(['ev-1']),
    );

    assert.equal(normalized.consensusPoints.length, 4);
    assert.equal(
      normalized.consensusPoints[0],
      'Dry-room dew point control drives 18-25% of sulfide capex.',
    );
    assert.equal(
      normalized.consensusPoints[1],
      'Oxide separators avoid H2S gas evolution at higher sintering energy cost.',
    );
    assert.equal(
      normalized.consensusPoints[2],
      'Commercial Timeline: GWh-scale automotive shipments slip past 2028.',
    );
    assert.equal(
      normalized.consensusPoints[3],
      'Polymer composites remain competitive for lower-voltage stationary storage.',
    );
    assert.ok(normalized.consensusPoints.every((c) => !c.includes('[object Object]')));
    assert.equal(
      normalized.personas[0].probingQuestions[0],
      'What defect rate is observed at 100 mAh/cm2?',
    );
    assert.equal(
      normalized.personas[0].recommendedQueries[0],
      'sulfide solid state battery pilot line yield 2026',
    );
  });
});
