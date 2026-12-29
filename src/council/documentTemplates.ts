export interface DocumentStarterTemplate {
  id: 'blank' | 'imrad' | 'literature_review' | 'thesis_chapter' | 'humanities_essay';
  label: string;
  shortDescription: string;
  defaultTitle: string;
  sectionCount: number;
  markdown: string;
}

export const DOCUMENT_STARTER_TEMPLATES: readonly DocumentStarterTemplate[] = [
  {
    id: 'blank',
    label: 'Blank Manuscript',
    shortDescription: 'Unstructured page ready for free-form drafting and inline @ citations.',
    defaultTitle: 'Untitled Manuscript',
    sectionCount: 0,
    markdown: '',
  },
  {
    id: 'imrad',
    label: 'Research Article (IMRaD)',
    shortDescription: 'Abstract, Introduction, Methods, Results, Discussion, and Limitations.',
    defaultTitle: 'Untitled Research Article',
    sectionCount: 6,
    markdown: [
      '# Untitled Research Article',
      '',
      '## Abstract',
      'Summarize the core research question, empirical design, key findings, and significance in 150–250 words.',
      '',
      '## 1. Introduction',
      'Establish the problem context, identify the gap in prior scholarship (type `@` to cite a paper from your Library), and state the central hypothesis or research questions.',
      '',
      '## 2. Methods',
      'Describe the study design, sample or dataset construction, measurement instruments, and analytical procedures with sufficient detail for replication.',
      '',
      '## 3. Results',
      'Present primary findings objectively with supporting tables, figures, and effect estimates.',
      '',
      '## 4. Discussion',
      'Interpret how the findings advance or challenge existing theory, address competing explanations, and articulate practical or policy implications.',
      '',
      '## 5. Limitations & Future Work',
      'Note methodological constraints, boundary conditions, and concrete directions for subsequent investigation.',
      '',
    ].join('\n'),
  },
  {
    id: 'literature_review',
    label: 'Systematic Literature Review',
    shortDescription: 'Scope, Search Strategy, Thematic Synthesis, Critical Appraisal, and Research Agenda.',
    defaultTitle: 'Untitled Literature Review',
    sectionCount: 5,
    markdown: [
      '# Untitled Literature Review',
      '',
      '## 1. Scope & Review Questions',
      'Define the conceptual boundaries, inclusion criteria, and overarching questions guiding this synthesis.',
      '',
      '## 2. Search & Screening Protocol',
      'Document databases queried, date ranges, deduplication rules, and quality appraisal criteria.',
      '',
      '## 3. Thematic Synthesis',
      'Organize the evidence base by recurring mechanisms, theoretical lenses, or methodological paradigms. Cite directly from your Library using `@`.',
      '',
      '## 4. Methodological & Empirical Gaps',
      'Contrast convergent findings with unresolved contradictions, sampling biases, and under-studied contexts.',
      '',
      '## 5. Agenda for Future Research',
      'Propose prioritized empirical tests, theoretical refinements, and measurement standards.',
      '',
    ].join('\n'),
  },
  {
    id: 'thesis_chapter',
    label: 'Thesis / Dissertation Chapter',
    shortDescription: 'Chapter Overview, Theoretical Framing, Core Analysis, and Transition to Next Chapter.',
    defaultTitle: 'Chapter 1: Untitled Chapter',
    sectionCount: 4,
    markdown: [
      '# Chapter 1: Untitled Chapter',
      '',
      '## 1.1 Chapter Overview & Aims',
      'Orient the reader to how this chapter advances the dissertation’s central thesis and state its main claims.',
      '',
      '## 1.2 Theoretical & Historiographical Framing',
      'Situate the argument within foundational debates and key primary or secondary literature using `@` citations.',
      '',
      '## 1.3 Core Analysis',
      'Develop the chapter’s main evidentiary sections, integrating quotes and empirical observations.',
      '',
      '## 1.4 Chapter Summary & Transition',
      'Synthesize what this chapter has established and bridge directly into the next chapter.',
      '',
    ].join('\n'),
  },
  {
    id: 'humanities_essay',
    label: 'Humanities / Historical Essay',
    shortDescription: 'Argumentative Opening, Primary Evidence Analysis, Counter-Arguments, and Conclusion.',
    defaultTitle: 'Untitled Essay',
    sectionCount: 4,
    markdown: [
      '# Untitled Essay',
      '',
      '## Introduction & Central Argument',
      'Frame the historical, philosophical, or literary question and articulate your interpretive thesis.',
      '',
      '## Primary Evidence & Close Reading',
      'Examine archival documents, primary texts, or cultural artifacts in depth, grounding claims with `@` citations.',
      '',
      '## Historiographical Dialogue & Counter-Arguments',
      'Engage directly with alternative interpretations and clarify where your analysis departs from prevailing consensus.',
      '',
      '## Conclusion',
      'Revisit the stakes of the argument and reflect on its broader scholarly resonance.',
      '',
    ].join('\n'),
  },
] as const;

export function getDocumentStarterTemplate(id: string): DocumentStarterTemplate | undefined {
  return DOCUMENT_STARTER_TEMPLATES.find((tpl) => tpl.id === id);
}

/**
 * Returns true when a manuscript draft has no meaningful body text yet
 * (blank, whitespace-only, or containing only a single empty/default H1 heading).
 */
export function isEmptyDraftDocument(markdown: string | null | undefined): boolean {
  if (!markdown) return true;
  const trimmed = markdown.trim();
  if (!trimmed) return true;
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return true;
  if (lines.length === 1 && /^#\s+(untitled\b.*|new document.*)?$/i.test(lines[0]!)) {
    return true;
  }
  return false;
}
