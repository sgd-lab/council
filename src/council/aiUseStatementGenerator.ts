import {
  WRITING_RECORD_HONESTY_CAVEAT,
  type DisclosureStatementOptions,
  type DisclosureTemplateId,
  type GeneratedDisclosureStatement,
  type WritingRecordSummary,
} from './writingRecordTypes';

export interface DisclosureTemplateDescriptor {
  id: DisclosureTemplateId;
  label: string;
  shortLabel: string;
  audience: string;
  description: string;
}

export const DISCLOSURE_TEMPLATES: ReadonlyArray<DisclosureTemplateDescriptor> = [
  {
    id: 'university_thesis',
    label: 'University Thesis / Coursework Disclosure',
    shortLabel: 'University Thesis',
    audience: 'Dissertation committees, supervisors, and academic integrity offices',
    description:
      'Formal declaration of drafting history, active writing time, AI models, and task scope for theses or coursework.',
  },
  {
    id: 'journal_elsevier_nature',
    label: 'Elsevier / Nature / Springer Journal Declaration',
    shortLabel: 'Journal (Elsevier / Nature)',
    audience: 'Peer-reviewed journal submissions following ICMJE / COPE / Elsevier / Nature AI policies',
    description:
      'Standard publisher declaration confirming author oversight, models/tools used, and human responsibility.',
  },
  {
    id: 'apa_mla_methodology',
    label: 'APA / MLA Methodology Note',
    shortLabel: 'APA / MLA Note',
    audience: 'Methods section or appendix note formatted for APA 7th / MLA 9th style guidance',
    description:
      'Compact prose methodology note documenting software environment, model identifiers, dates, and assistance scope.',
  },
  {
    id: 'plain_language',
    label: 'Plain-Language Editorial Note',
    shortLabel: 'Plain-Language',
    audience: 'Collaborators, co-authors, grant panels, or open-science preprints',
    description:
      'Clear, jargon-free summary of how the manuscript was drafted, revised, and verified.',
  },
];

function formatDateUtc(timestampMs: number | null): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return 'N/A';
  const d = new Date(timestampMs);
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDateRange(firstEventAt: number | null, lastEventAt: number | null): string {
  if (!firstEventAt && !lastEventAt) return 'no recorded editor sessions yet';
  const start = formatDateUtc(firstEventAt ?? lastEventAt);
  const end = formatDateUtc(lastEventAt ?? firstEventAt);
  return start === end ? start : `${start} to ${end}`;
}

export function formatActiveDuration(totalActiveMinutes: number): string {
  const safeMinutes = Math.max(0, Number.isFinite(totalActiveMinutes) ? totalActiveMinutes : 0);
  if (safeMinutes < 1) {
    return `${Math.round(safeMinutes * 60)} seconds`;
  }
  if (safeMinutes < 60) {
    const rounded = Math.round(safeMinutes * 10) / 10;
    return `${rounded} ${rounded === 1 ? 'minute' : 'minutes'}`;
  }
  const hours = Math.floor(safeMinutes / 60);
  const mins = Math.round(safeMinutes % 60);
  if (mins === 0) {
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} ${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
}

function formatListEnglish(items: ReadonlyArray<string>): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function buildTasksList(summary: WritingRecordSummary, customTasksNote?: string): string[] {
  const tasks: string[] = [];
  for (const action of summary.aiActionsUsed) {
    const cleaned = action.trim();
    if (cleaned && !tasks.includes(cleaned)) {
      tasks.push(cleaned);
    }
  }
  if (customTasksNote && customTasksNote.trim()) {
    const pieces = customTasksNote
      .split(/[;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const p of pieces) {
      if (!tasks.includes(p)) tasks.push(p);
    }
  }
  if (tasks.length === 0) {
    if (summary.wordsByOrigin.ai_drafted > 0 && summary.wordsByOrigin.ai_edited > 0) {
      tasks.push('draft synthesis', 'prose editing and revision');
    } else if (summary.wordsByOrigin.ai_drafted > 0) {
      tasks.push('assisted draft generation');
    } else if (summary.wordsByOrigin.ai_edited > 0) {
      tasks.push('copyediting and stylistic refinement');
    }
  }
  return tasks;
}

/**
 * Deterministically generates a standards-aligned academic AI-Use Disclosure Statement
 * directly from local writing record telemetry (0 LLM tokens).
 */
export function generateAiUseDisclosureStatement(
  summary: WritingRecordSummary,
  options: DisclosureStatementOptions,
  nowDate: Date = new Date(),
): GeneratedDisclosureStatement {
  const descriptor =
    DISCLOSURE_TEMPLATES.find((t) => t.id === options.template) ?? DISCLOSURE_TEMPLATES[0];

  const toolName = (options.toolName ?? 'Council Research Studio').trim() || 'Council Research Studio';
  const manuscriptTitle = (options.manuscriptTitle ?? '').trim() || 'this manuscript';
  const authorName = (options.authorName ?? '').trim();
  const institutionOrVenue = (options.institutionOrVenue ?? '').trim();

  const aiWordsTotal = summary.wordsByOrigin.ai_drafted + summary.wordsByOrigin.ai_edited;
  const hasRecordedAiUse =
    aiWordsTotal > 0 || summary.modelsUsed.length > 0 || summary.aiActionsUsed.length > 0;

  const dateRange = formatDateRange(summary.firstEventAt, summary.lastEventAt);
  const activeDuration = formatActiveDuration(summary.totalActiveMinutes);
  const modelsText =
    summary.modelsUsed.length > 0
      ? formatListEnglish(summary.modelsUsed)
      : 'local editor-logged AI assistance (model identifier not recorded)';
  const tasks = buildTasksList(summary, options.customTasksNote);
  const tasksText = tasks.length > 0 ? formatListEnglish(tasks) : 'editing assistance';

  const breakdownLine = [
    `${summary.pctTyped.toFixed(1)}% directly typed (${summary.wordsByOrigin.typed.toLocaleString('en-US')} words)`,
    `${summary.pctPasted.toFixed(1)}% pasted (${summary.wordsByOrigin.pasted.toLocaleString('en-US')} words)`,
    `${summary.pctAiDrafted.toFixed(1)}% AI-drafted (${summary.wordsByOrigin.ai_drafted.toLocaleString('en-US')} words)`,
    `${summary.pctAiEdited.toFixed(1)}% AI-edited (${summary.wordsByOrigin.ai_edited.toLocaleString('en-US')} words)`,
    ...(summary.wordsByOrigin.imported > 0
      ? [
          `${summary.pctImported.toFixed(1)}% imported (${summary.wordsByOrigin.imported.toLocaleString('en-US')} words)`,
        ]
      : []),
  ].join('; ');

  const chainNote =
    summary.totalEvents > 0
      ? summary.chainIntegrity.valid
        ? `Local hash-chain verification passed across all ${summary.chainIntegrity.checkedCount} recorded editing windows.`
        : `Local hash-chain verification flagged an inconsistency at event ${summary.chainIntegrity.brokenAtEventId ?? 'unknown'}.`
      : 'No editing windows have been recorded for this manuscript yet.';

  const generatedAtIso = nowDate.toISOString();
  let heading = '';
  let body = '';

  switch (descriptor.id) {
    case 'university_thesis': {
      heading = 'Declaration of Authorship Process and Generative AI Use';
      const authorClause = authorName ? `${authorName} prepared` : 'The author prepared';
      const venueClause = institutionOrVenue ? ` for submission to ${institutionOrVenue}` : '';
      const aiParagraph = hasRecordedAiUse
        ? `During preparation of ${manuscriptTitle}${venueClause}, generative AI features within ${toolName} (${modelsText}) were used solely for ${tasksText}. Across ${summary.totalEvents.toLocaleString('en-US')} recorded drafting windows (${summary.sessionCount} ${summary.sessionCount === 1 ? 'session' : 'sessions'}, ${activeDuration} of active drafting between ${dateRange}), recorded text additions comprised ${breakdownLine}. All AI-assisted suggestions were critically reviewed, verified against primary literature, and edited by the author, who takes full scholarly responsibility for the final text.`
        : `During preparation of ${manuscriptTitle}${venueClause} in ${toolName} between ${dateRange} (${summary.sessionCount} ${summary.sessionCount === 1 ? 'session' : 'sessions'}, ${activeDuration} of active drafting across ${summary.totalEvents.toLocaleString('en-US')} editing windows), no generative AI drafting or AI editing was recorded. Recorded text additions comprised ${breakdownLine}.`;

      body = [
        `${authorClause} ${manuscriptTitle}${venueClause} in ${toolName}.`,
        aiParagraph,
        chainNote,
        `Disclosure Note: ${WRITING_RECORD_HONESTY_CAVEAT}`,
      ].join('\n\n');
      break;
    }

    case 'journal_elsevier_nature': {
      heading = 'Declaration of Generative AI and AI-Assisted Technologies in the Writing Process';
      const venuePrefix = institutionOrVenue ? `For submission to ${institutionOrVenue}: ` : '';
      const aiParagraph = hasRecordedAiUse
        ? `${venuePrefix}During the preparation of ${manuscriptTitle} (${dateRange}; ${activeDuration} of logged active drafting across ${summary.sessionCount} writing ${summary.sessionCount === 1 ? 'session' : 'sessions'}), the author(s) used ${modelsText} via ${toolName} for ${tasksText}. Based on local editor telemetry, recorded word additions were ${breakdownLine}. After using this tool/service, the author(s) reviewed and edited the content as needed and take full responsibility for the content of the published article.`
        : `${venuePrefix}During the preparation of ${manuscriptTitle} (${dateRange}; ${activeDuration} of logged active drafting across ${summary.sessionCount} writing ${summary.sessionCount === 1 ? 'session' : 'sessions'}), no generative AI drafting or AI editing was recorded in ${toolName}. Recorded word additions were ${breakdownLine}. The author(s) take full responsibility for the content of the published article.`;

      body = [
        aiParagraph,
        chainNote,
        `Methodological Caveat: ${WRITING_RECORD_HONESTY_CAVEAT}`,
      ].join('\n\n');
      break;
    }

    case 'apa_mla_methodology': {
      heading = 'AI-Assisted Writing and Verification Methodology Note';
      const authorPrefix = authorName ? `${authorName} drafted` : 'This manuscript was drafted';
      const venueSegment = institutionOrVenue ? ` (${institutionOrVenue})` : '';
      const aiSentence = hasRecordedAiUse
        ? `Generative AI assistance was accessed through ${toolName} using ${modelsText} between ${dateRange} for ${tasksText}. Editor session logs (${summary.sessionCount} ${summary.sessionCount === 1 ? 'session' : 'sessions'}, ${activeDuration} active drafting, ${summary.totalWordsAdded.toLocaleString('en-US')} words added) record the following origin breakdown: ${breakdownLine}. All citations, factual claims, and analytical conclusions were verified by the author.`
        : `No generative AI drafting or AI editing was recorded in ${toolName} between ${dateRange}. Editor session logs (${summary.sessionCount} ${summary.sessionCount === 1 ? 'session' : 'sessions'}, ${activeDuration} active drafting, ${summary.totalWordsAdded.toLocaleString('en-US')} words added) record the following origin breakdown: ${breakdownLine}.`;

      body = [
        `${authorPrefix} ${manuscriptTitle}${venueSegment} using ${toolName}. ${aiSentence}`,
        chainNote,
        WRITING_RECORD_HONESTY_CAVEAT,
      ].join('\n\n');
      break;
    }

    case 'plain_language': {
      heading = 'How This Manuscript Was Written (Writing Record Summary)';
      const authorLine = authorName ? `Author: ${authorName}. ` : '';
      const venueLine = institutionOrVenue ? `Prepared for: ${institutionOrVenue}. ` : '';
      const aiPlain = hasRecordedAiUse
        ? `AI tools (${modelsText}) were used inside ${toolName} for ${tasksText}. Everything suggested by AI was checked and edited by a human author.`
        : `No generative AI drafting or AI editing was recorded during the logged editor sessions in ${toolName}.`;

      body = [
        `${authorLine}${venueLine}Work on ${manuscriptTitle} spanned ${dateRange} across ${summary.sessionCount} writing ${summary.sessionCount === 1 ? 'session' : 'sessions'} totaling ${activeDuration} of active editor time.`,
        `Text origin summary: ${breakdownLine}. ${aiPlain}`,
        chainNote,
        WRITING_RECORD_HONESTY_CAVEAT,
      ].join('\n\n');
      break;
    }
  }

  const markdown = [
    `## ${heading}`,
    '',
    body,
    '',
    `> *Compiled locally from ${summary.totalEvents.toLocaleString('en-US')} editor windows on ${formatDateUtc(nowDate.getTime())}. ${WRITING_RECORD_HONESTY_CAVEAT}*`,
  ].join('\n');

  return {
    template: descriptor.id,
    templateLabel: descriptor.label,
    heading,
    body,
    markdown,
    caveat: WRITING_RECORD_HONESTY_CAVEAT,
    generatedAtIso,
    hasRecordedAiUse,
  };
}
