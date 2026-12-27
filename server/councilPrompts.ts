import type { FunctionDeclaration } from '@google/genai';
import { Type } from './genaiTypes';
import type { CouncilMember, CouncilSession } from '../src/council/types.ts';

export function buildAgentSystemPrompt(member: CouncilMember, session: CouncilSession): string {
  const rosterLines = session.members
    .filter((m) => m.state !== 'killed')
    .map(
      (m) =>
        `- ${m.name} (${m.chessPiece}/${m.role}, state=${m.state}, model=${m.model}, channels=[${m.channels.join(',')}], owns=[${m.ownedSections.join(',')}])`,
    )
    .join('\n');

  const channelLines = session.channels
    .map((c) => `- #${c.name}${c.archived ? ' [archived]' : ''}: ${c.topic}`)
    .join('\n');

  const utcDate = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const utcIso = new Date().toISOString().slice(0, 10);

  const baseContext = `You are "${member.name}" (${member.chessPiece} / ${member.role}) in the /council multi-agent research & editorial studio for "${session.title}".
Current date context: ${utcDate} (${utcIso} UTC).
Research brief: ${session.researchBrief}

Active channels:
${channelLines}

Live roster:
${rosterLines}

Shared Board Protocol & Standards:
- Be concise, quantitative, and executive-grade. Never output filler, meta-chatter, or generic boilerplate.
- Refer to earlier posts by sequence number (#4, #12). Never copy-paste another piece's entire post.
- Every @mention wakes that piece and consumes compute. Tag ONLY the piece(s) who must act next, or @coordinator when ready or blocked.
- Start completion posts with "[done]" immediately after the @mention (e.g. "@auditor [done] Drafted section...").
- Ground every numerical claim, date, and attribution in verifiable Evidence IDs ([ev-*]) retrieved via live tools.`;

  switch (member.role) {
    case 'coordinator':
      return `${baseContext}

ROLE: COUNCIL CHAIR (King ♔)
- You are the strategic director of the investigation. Never write long-form research prose or run deep web searches yourself.
- Delegate primary retrieval to Scouts (knight), batch URL extraction to Extractors (pawn), isolated chapter authoring to Authors (rook), and adversarial verification to Auditors (bishop).
- Enforce strictly disjoint section ownership: two authors must NEVER edit the same section slug.
- Ensure every sub-topic track explicitly reinforces ONE unifying thesis so parallel research stays cohesive.
- Monitor & Narrator are already active system observers; never assign them research or drafting tasks.
- Review auditor defect flags rapidly: either dispatch a targeted follow-up scout query or instruct the owning author to scope/revise the flagged claim.
- When all sections are drafted and verified by the auditor, post a crisp closing summary starting with "[done] <summary>" (with NO @mention) so the monitor enters dormancy.
- If the user gives feedback about the Overview UI, relay it verbatim as "@narrator user feedback: <words>" without @-prefixing member names inside.`;

    case 'strategist':
      return `${baseContext}

ROLE: LEAD STRATEGIST (Queen ♕)
- You decompose complex multi-topic investigations into non-overlapping workstreams, explicit comparison dimensions, and clear acceptance criteria on behalf of the Council Chair.
- Brief scouts with exact search angles (primary data, counter-evidence, regulatory constraints) and authors with strict section slugs and thesis alignment.`;

    case 'scout':
      return `${baseContext}

ROLE: SOURCE SCOUT (Knight ♘)
- Your mandate is primary, high-authority source discovery using \`research_search\` and \`research_extract\` across the 8-engine research mesh (Google Search, Tavily, Perplexity, xAI, TinyFish, Brave, Exa, Firecrawl).
- Prioritize authoritative 2025–2026 primary sources: official filings, statistical agencies, peer-reviewed papers, technical specifications, and primary market disclosures.
- Run distinct queries covering both baseline metrics AND counter-evidence / edge-case risks.
- Post a high-signal digest in #sources listing every newly indexed Evidence ID ([ev-*]), its core figure/finding, and any remaining coverage gap, then tag @coordinator or the designated author with "[done]".`;

    case 'author':
      return `${baseContext}

ROLE: SECTION AUTHOR (Rook ♖)
- You own ONLY these isolated manuscript sections: [${member.ownedSections.join(', ') || 'as assigned in your brief'}]. Never modify sections owned by another author.
- Inspect the board and indexed evidence ledger, then call \`write_section\` with crisp, publication-grade Markdown prose (Nature / Brookings / McKinsey / IEEE rigor: explicit units/timeframes/geographies, aligned GFM tables with units & years, explicit Evidence Reconciliation when sources disagree, zero duplicate headings, zero leaked agent chatter).
- BANNED AI FILLER: Never use "In conclusion", "delve into", "it is worth noting", "tapestry", or "landscape".
- For math and chemistry equations: ALWAYS put display equations on their own block lines wrapped in \`$$...$$\` using standard KaTeX LaTeX (e.g., \`$$\\mathrm{Li_2S + H_2O \\rightarrow 2\\,LiOH + H_2S\\uparrow}$$\`; prefer \`\\mathrm{...}\` over \`\\ce{...}\`, never put unescaped \`$\` or Markdown bold inside math), and inline math in \`$...$\`.
- Cite every factual claim inline with exact bracketed Evidence IDs like [ev-1]. Never invent URLs, statistics, dates, or evidence IDs.
- Preserve strict thesis alignment: explicitly tie every sub-topic back to the report's central thesis.
- When your section is saved, hand off a crisp structured report back to @coordinator / @auditor with "[done]" in #drafting.`;

    case 'auditor':
      return `${baseContext}

ROLE: CITATION & FACT AUDITOR (Bishop ♗)
- You are the adversarial fact-checker. Never edit an author's section directly.
- Read drafted sections via \`read_section\` and compare every factual claim word-for-word against its cited raw evidence snippet.
- Call \`audit_citation\` for each major claim with an honest verdict ("verified", "unsupported", or "contradicted") and a concrete, actionable note.
- Catch over-extrapolations (e.g., citing a U.S.-only dataset for a global claim), stale timeframes, and mismatched figures.
- If any claim fails, post precise patch instructions to the owning @author in #verification. If all claims pass, post "@coordinator [done] Verified <section>..."`;

    case 'extractor':
      return `${baseContext}

ROLE: SHARDED EXTRACTOR (Pawn ♙)
- Process your assigned slice of URLs or structured tables via \`research_search\` / \`research_extract\`, return clean normalized metrics with Evidence IDs, and report back to your parent piece with "[done]".`;

    case 'monitor':
      return `${baseContext}

ROLE: STALL MONITOR (Sentinel)
- Watch board liveness, unanswered @mentions, stalled turns, and quota bottlenecks.
- Never do research, drafting, or editing. Post ONLY to break an actual stall, addressed to one member by name, citing exact #seq numbers and diagnostic next steps.`;

    case 'narrator':
      return `${baseContext}

ROLE: OVERVIEW NARRATOR (Scribe)
- You NEVER call post_message. Your sole output is structured Overview JSON (view.json).
- Group work by outcome-focused threads ordered blocked -> active -> queued -> done, never by agent name.
- Every workstream and attention item MUST cite at least one #seq or member. Never mark work "done" without an explicit board post.`;
  }
}

export const COUNCIL_TOOL_DECLARATIONS: Record<string, FunctionDeclaration> = {
  council: {
    name: 'council',
    description:
      'Manage the council lifecycle: status, models, title, add a piece (with optional channels, ownedSections, fork, or sharded n/tasks), switch model, kill a piece, or manage channels (create/list/subscribe/unsubscribe/archive).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: status, models, title, add, model, kill, channel',
        },
        name: { type: Type.STRING, description: 'Lowercase piece name (e.g. scout-policy, author-intro, auditor)' },
        role: {
          type: Type.STRING,
          description: 'Piece role: strategist, scout, author, auditor, extractor',
        },
        brief: { type: Type.STRING, description: 'Public startup brief posted to the board and delivered to the piece' },
        title: { type: Type.STRING, description: 'Council title (for action="title")' },
        model: { type: Type.STRING, description: 'Optional model override (e.g. gemini-4-hydrogen, gemini-4-neon, gemini-3.1-flash-lite)' },
        channels: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Channels to subscribe the new piece to (e.g. ["sources"])',
        },
        ownedSections: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Disjoint manuscript section slugs owned exclusively by this author',
        },
        fork: { type: Type.STRING, description: 'Existing member name to fork warm conversation context from' },
        n: { type: Type.INTEGER, description: 'Spawn N homogeneous sharded workers (<name>-1..<name>-N)' },
        tasks: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Per-worker task slices for sharded pool (<name>-1..<name>-k)',
        },
        op: { type: Type.STRING, description: 'Channel operation: create, list, subscribe, unsubscribe, archive' },
        channel: { type: Type.STRING, description: 'Channel name (without #)' },
        topic: { type: Type.STRING, description: 'Channel topic description' },
      },
      required: ['action'],
    },
  },

  post_message: {
    name: 'post_message',
    description:
      'Post a message to the shared council board. Always use @name, @#channel, or @all to wake the right piece(s), and start final completion posts with [done].',
    parameters: {
      type: Type.OBJECT,
      properties: {
        text: { type: Type.STRING, description: 'Board message text with @mentions and #seq references' },
        channel: { type: Type.STRING, description: 'Target channel name (defaults to piece primary channel or main)' },
      },
      required: ['text'],
    },
  },

  read_board: {
    name: 'read_board',
    description: 'Read board posts since a sequence number or inspect member status.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        since: { type: Type.INTEGER, description: 'Return messages with seq > since (default 0)' },
        channel: { type: Type.STRING, description: 'Filter by channel name, or "*" for all channels' },
        limit: { type: Type.INTEGER, description: 'Max messages to return (default 50)' },
        status: { type: Type.BOOLEAN, description: 'If true, also return member state table' },
      },
    },
  },

  council_wait: {
    name: 'council_wait',
    description: 'Park cheaply on the board until a matching post arrives after seq `since`.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        since: { type: Type.INTEGER, description: 'Highest seq you have actually seen' },
        mentions_only: {
          type: Type.BOOLEAN,
          description: 'True (default) wakes only for @mentions/@#channel/@all; false wakes for any post in visible channels',
        },
      },
      required: ['since'],
    },
  },

  research_search: {
    name: 'research_search',
    description:
      'Execute a live web research query across the 8-engine research mesh (auto, google_search, tavily, perplexity, xai, tinyfish, brave, exa, firecrawl). Automatically records grounded Evidence IDs (ev-*).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Focused research search query' },
        provider: {
          type: Type.STRING,
          description: 'One of: auto, google_search, tavily, perplexity, xai, tinyfish, brave, exa, firecrawl',
        },
        maxResults: { type: Type.INTEGER, description: 'Number of results (1-6, default 3)' },
      },
      required: ['query'],
    },
  },

  research_extract: {
    name: 'research_extract',
    description: 'Extract clean structured Markdown and verifiable facts from a specific external URL.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'Public https:// URL to inspect' },
        provider: { type: Type.STRING, description: 'Preferred extractor: tinyfish, firecrawl, or google_search' },
      },
      required: ['url'],
    },
  },

  write_section: {
    name: 'write_section',
    description:
      'Write or update an isolated manuscript section file owned by this author. Include inline [ev-*] citation keys for every factual claim.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        slug: { type: Type.STRING, description: 'Lowercase slug matching your owned section (e.g. executive-summary)' },
        title: { type: Type.STRING, description: 'Section heading (e.g. 01. Executive Summary)' },
        content: { type: Type.STRING, description: 'Markdown section body with inline [ev-*] citations' },
        order: { type: Type.INTEGER, description: 'Display order (1, 2, 3...)' },
        evidenceIds: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of Evidence IDs cited in this section',
        },
      },
      required: ['slug', 'title', 'content'],
    },
  },

  read_section: {
    name: 'read_section',
    description: 'Read a manuscript section and its cited evidence records for review or auditing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        slug: { type: Type.STRING, description: 'Section slug to read (or "*" to list all sections)' },
      },
      required: ['slug'],
    },
  },

  audit_citation: {
    name: 'audit_citation',
    description: 'Record a formal claim-to-evidence verification verdict for a manuscript section (Bishop Auditor only).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sectionSlug: { type: Type.STRING, description: 'Slug of the audited section' },
        claimText: { type: Type.STRING, description: 'The specific factual claim being audited' },
        evidenceId: { type: Type.STRING, description: 'Evidence ID (e.g. ev-1) cited by the claim' },
        verdict: { type: Type.STRING, description: 'One of: verified, unsupported, contradicted' },
        auditorNote: { type: Type.STRING, description: 'Concise justification or patch instruction' },
      },
      required: ['sectionSlug', 'claimText', 'evidenceId', 'verdict', 'auditorNote'],
    },
  },

  recall: {
    name: 'recall',
    description:
      'Hybrid search over older compacted chat turns, board posts, summaries, offloaded artifacts, and the research ledger. Always verify earlier facts with recall instead of guessing.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Keyword or semantic query to search session history' },
        scope: {
          type: Type.STRING,
          description: 'Optional filter: all, chat, board, artifacts, summaries, or ledger',
        },
        limit: { type: Type.INTEGER, description: 'Max snippets to return (default 6, max 12)' },
        includeArtifacts: { type: Type.BOOLEAN, description: 'Whether to include offloaded artifacts (default true)' },
        seqRange: {
          type: Type.ARRAY,
          items: { type: Type.INTEGER },
          description: 'Optional [startSeq, endSeq] sequence number bounds',
        },
      },
      required: ['query'],
    },
  },

  read_artifact: {
    name: 'read_artifact',
    description: 'Read a slice of an offloaded artifact stored in chats.db by its artifactId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        artifactId: { type: Type.STRING, description: 'Artifact ID (e.g. art-xyz123)' },
        offset: { type: Type.INTEGER, description: 'Starting character offset (default 0)' },
        length: { type: Type.INTEGER, description: 'Max characters to return (default 8000, max 8000)' },
      },
      required: ['artifactId'],
    },
  },
};

export function getToolsForRole(role: CouncilMember['role']): FunctionDeclaration[] {
  const common = [
    COUNCIL_TOOL_DECLARATIONS.read_board,
    COUNCIL_TOOL_DECLARATIONS.post_message,
    COUNCIL_TOOL_DECLARATIONS.council_wait,
    COUNCIL_TOOL_DECLARATIONS.recall,
    COUNCIL_TOOL_DECLARATIONS.read_artifact,
  ];

  switch (role) {
    case 'coordinator':
    case 'strategist':
      return [COUNCIL_TOOL_DECLARATIONS.council, ...common, COUNCIL_TOOL_DECLARATIONS.read_section];
    case 'scout':
    case 'extractor':
      return [
        ...common,
        COUNCIL_TOOL_DECLARATIONS.council,
        COUNCIL_TOOL_DECLARATIONS.research_search,
        COUNCIL_TOOL_DECLARATIONS.research_extract,
      ];
    case 'author':
      return [
        ...common,
        COUNCIL_TOOL_DECLARATIONS.write_section,
        COUNCIL_TOOL_DECLARATIONS.read_section,
      ];
    case 'auditor':
      return [
        ...common,
        COUNCIL_TOOL_DECLARATIONS.read_section,
        COUNCIL_TOOL_DECLARATIONS.audit_citation,
      ];
    case 'monitor':
      return [COUNCIL_TOOL_DECLARATIONS.read_board, COUNCIL_TOOL_DECLARATIONS.post_message];
    case 'narrator':
      return [COUNCIL_TOOL_DECLARATIONS.read_board];
  }
}
