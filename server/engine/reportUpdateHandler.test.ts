import test from 'node:test';
import assert from 'node:assert/strict';
import { createCouncilSession, removeCouncilSession } from '../councilEngine';
import { classifyChatIntent } from './chatIntentRouter';
import {
  applySurgicalSectionUpdate,
  handleChatQa,
  handleReportEdit,
  handleTargetedResearchAppend,
  validateAndNormalizeVisualBlock,
  type ChatMessageWithRoutingMeta,
} from './reportUpdateHandler';

const SAMPLE_REPORT = [
  '# Global Grid & AI Power Analysis',
  '',
  '## 01. Executive Summary',
  'Data center electricity demand is rising rapidly across North America and Europe [ev-1].',
  '',
  '## 02. Transmission Bottlenecks',
  'Interconnection queues in PJM and MISO currently average 4.5 years [ev-1].',
  '',
  '## 03. Nuclear & Baseload Outlook',
  'Brownfield restarts bridge supply ahead of commercial SMRs [ev-2].',
].join('\n');

function createFixtureSession() {
  const session = createCouncilSession({
    title: 'Global Grid & AI Power Analysis',
    researchBrief: 'Analyze AI power demand and transmission bottlenecks.',
    autoRun: false,
    skipPresetWorkers: true,
  });
  session.report = {
    title: 'Global Grid & AI Power Analysis',
    markdown: SAMPLE_REPORT,
    updatedAt: new Date().toISOString(),
    revision: 2,
    wordCount: 42,
    editedByUser: false,
  };
  session.evidence = [
    {
      id: 'ev-1',
      provider: 'brave',
      query: 'PJM interconnection queue',
      url: 'https://example.org/pjm-2026',
      title: 'PJM Queue Report 2026',
      rawSnippet: 'Average queue duration reached 4.5 years in 2026.',
      extractedFacts: [],
      retrievedBy: 'scout-1',
      retrievedAt: new Date().toISOString(),
    },
    {
      id: 'ev-2',
      provider: 'openalex',
      query: 'nuclear restarts 2026',
      url: 'https://example.org/nuclear-2026',
      title: 'Nuclear Restart Outlook',
      rawSnippet: 'Brownfield restarts add 2.7 GW before 2029.',
      extractedFacts: [],
      retrievedBy: 'scout-2',
      retrievedAt: new Date().toISOString(),
    },
  ];
  return session;
}

test('handleChatQa replies in left chat with 0 sub-agents and leaves right-side report byte-for-byte untouched', async () => {
  const session = createFixtureSession();
  try {
    const originalReport = session.report.markdown;
    const originalRevision = session.report.revision;
    const assistantMsg: ChatMessageWithRoutingMeta = {
      id: 'msg-qa-1',
      role: 'assistant',
      text: 'Replying...',
      timestamp: new Date().toISOString(),
      stage: 'planning',
    };
    session.chat.push(assistantMsg);

    const classification = classifyChatIntent({
      prompt: 'By the way, how long is the PJM queue according to the report?',
      hasExistingReport: true,
    });
    assert.equal(classification.intent, 'chat_qa');

    const meta = await handleChatQa({
      session,
      prompt: 'By the way, how long is the PJM queue according to the report?',
      assistantMsgId: assistantMsg.id,
      model: 'mock-model',
      thinkingLevel: 'LOW',
      classification,
      signal: new AbortController().signal,
      deps: {
        broadcastSession: () => {},
        callModel: async () => ({
          text: 'According to Section 02, PJM and MISO interconnection queues average 4.5 years [ev-1].',
          usedModel: 'mock-model',
          durationMs: 12,
          truncated: false,
        }),
      },
    });

    assert.equal(meta.intent, 'chat_qa');
    assert.equal(meta.updatedReport, false);
    assert.equal(meta.subAgentsUsed, 0);
    assert.equal(session.report.markdown, originalReport);
    assert.equal(session.report.revision, originalRevision);
    assert.equal(assistantMsg.stage, 'done');
    assert.equal(assistantMsg.reportUpdated, false);
    assert.equal(assistantMsg.routingMeta?.subAgentsUsed, 0);
    assert.match(assistantMsg.text, /4\.5 years/);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('handleReportEdit inserts valid reactflow diagram into target section while preserving untouched sections', async () => {
  const session = createFixtureSession();
  try {
    const assistantMsg: ChatMessageWithRoutingMeta = {
      id: 'msg-edit-1',
      role: 'assistant',
      text: 'Updating...',
      timestamp: new Date().toISOString(),
      stage: 'planning',
    };
    session.chat.push(assistantMsg);

    let snapshotSaved = false;
    const diagramJson = JSON.stringify(
      {
        kind: 'reactflow',
        title: 'Interconnection Queue Flow',
        direction: 'LR',
        sourceIds: ['ev-1'],
        nodes: [
          { id: 'n1', label: 'Queue Request', position: { x: 0, y: 0 } },
          { id: 'n2', label: 'Grid Study', position: { x: 0, y: 0 } },
          { id: 'n3', label: 'Energization', position: { x: 0, y: 0 } },
        ],
        edges: [
          { source: 'n1', target: 'n2', label: '18 mo' },
          { source: 'n2', target: 'n3', label: '36 mo' },
        ],
      },
      null,
      2,
    );

    const classification = classifyChatIntent({
      prompt: 'Add a flowchart diagram showing the interconnection queue in section 2',
      hasExistingReport: true,
    });
    assert.equal(classification.intent, 'report_edit');
    assert.equal(classification.editSubKind, 'diagram');

    const meta = await handleReportEdit({
      session,
      prompt: 'Add a flowchart diagram showing the interconnection queue in section 2',
      assistantMsgId: assistantMsg.id,
      model: 'mock-model',
      thinkingLevel: 'LOW',
      classification,
      signal: new AbortController().signal,
      deps: {
        broadcastSession: () => {},
        saveRevisionSnapshot: () => {
          snapshotSaved = true;
          return {
            id: 'rev-1',
            councilId: session.id,
            revision: 3,
            markdown: session.report.markdown,
            wordCount: 55,
            label: 'test',
            author: 'coordinator',
            createdAt: new Date().toISOString(),
          };
        },
        callModel: async () => ({
          text: `\`\`\`council-visual\n${diagramJson}\n\`\`\``,
          usedModel: 'mock-model',
          durationMs: 18,
          truncated: false,
        }),
      },
    });

    assert.equal(meta.intent, 'report_edit');
    assert.equal(meta.updatedReport, true);
    assert.equal(meta.subAgentsUsed, 0);
    assert.equal(snapshotSaved, true);
    assert.equal(session.report.revision, 3);
    assert.ok(session.report.markdown.includes('```council-visual'));
    assert.ok(session.report.markdown.includes('"kind": "reactflow"'));
    assert.ok(
      session.report.markdown.includes(
        'Data center electricity demand is rising rapidly across North America and Europe [ev-1].',
      ),
    );
    assert.ok(
      session.report.markdown.includes('Brownfield restarts bridge supply ahead of commercial SMRs [ev-2].'),
    );
    assert.equal(assistantMsg.stage, 'done');
    assert.equal(assistantMsg.reportUpdated, true);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('validateAndNormalizeVisualBlock validates echarts, council-figure, markdown image, and table blocks', () => {
  const chart = validateAndNormalizeVisualBlock(
    JSON.stringify({
      kind: 'echarts',
      title: 'Demand Growth',
      option: { xAxis: { type: 'category', data: ['2026'] }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: [610] }] },
    }),
    'chart',
    ['ev-1'],
  );
  assert.equal(chart.valid, true);
  assert.equal(chart.visualKind, 'echarts');
  assert.ok(chart.block.startsWith('```council-visual'));

  const img = validateAndNormalizeVisualBlock(
    '![Grid Substation](https://example.org/substation.png)',
    'image',
    ['ev-1'],
  );
  assert.equal(img.valid, true);
  assert.equal(img.visualKind, 'image');

  const tbl = validateAndNormalizeVisualBlock(
    '| Region | Queue (yr) |\n| --- | --- |\n| PJM | 4.5 |',
    'table',
    ['ev-1'],
  );
  assert.equal(tbl.valid, true);
  assert.equal(tbl.visualKind, 'table');
});

test('applySurgicalSectionUpdate replaces only target section without altering siblings', () => {
  const res = applySurgicalSectionUpdate(
    SAMPLE_REPORT,
    'section 2',
    '## 02. Transmission Bottlenecks\nUpdated concise summary: PJM queues average 4.5 years [ev-1].',
    'replace_section',
  );
  assert.equal(res.matchedExistingSection, true);
  assert.ok(res.markdown.includes('Updated concise summary: PJM queues average 4.5 years [ev-1].'));
  assert.ok(
    res.markdown.includes(
      'Data center electricity demand is rising rapidly across North America and Europe [ev-1].',
    ),
  );
  assert.ok(res.markdown.includes('Brownfield restarts bridge supply ahead of commercial SMRs [ev-2].'));
});

test('handleTargetedResearchAppend runs focused sub-agents and merges new section without wiping prior sections', async () => {
  const session = createFixtureSession();
  try {
    const assistantMsg: ChatMessageWithRoutingMeta = {
      id: 'msg-target-1',
      role: 'assistant',
      text: 'Researching...',
      timestamp: new Date().toISOString(),
      stage: 'planning',
    };
    session.chat.push(assistantMsg);

    const classification = classifyChatIntent({
      prompt: 'Research geothermal baseload economics and add it to the report',
      hasExistingReport: true,
    });
    assert.equal(classification.intent, 'targeted_research_append');

    const scoutCalls: string[] = [];
    const meta = await handleTargetedResearchAppend({
      session,
      prompt: 'Research geothermal baseload economics and add it to the report',
      assistantMsgId: assistantMsg.id,
      model: 'mock-model',
      thinkingLevel: 'LOW',
      classification,
      signal: new AbortController().signal,
      deps: {
        broadcastSession: () => {},
        saveRevisionSnapshot: () => ({
          id: 'rev-2',
          councilId: session.id,
          revision: 3,
          markdown: session.report.markdown,
          wordCount: 60,
          label: 'targeted',
          author: 'coordinator',
          createdAt: new Date().toISOString(),
        }),
        getModelCatalog: () => [
          {
            id: 'mock-model',
            label: 'Mock Model',
            shortLabel: 'Mock',
            provider: 'gemini',
            tier: 'default',
            available: true,
            supportedThinkingLevels: ['LOW'],
            defaultThinkingLevel: 'LOW',
            quotaRemaining: 100,
            quotaResets: 'daily',
          },
        ],
        runScoutSearch: async ({ query, agent }) => {
          scoutCalls.push(`${agent.name}:${query}`);
          return [
            {
              title: `Geothermal Study by ${agent.name}`,
              url: `https://example.org/geothermal-${agent.index}`,
              snippet: 'Enhanced geothermal systems reach $65/MWh LCOE in 2026.',
              provider: 'brave',
            },
          ];
        },
        callModel: async () => ({
          text: '## 04. Geothermal Baseload Economics\nEnhanced geothermal systems reach $65/MWh LCOE in 2026 [ev-3].',
          usedModel: 'mock-model',
          durationMs: 22,
          truncated: false,
        }),
      },
    });

    assert.equal(meta.intent, 'targeted_research_append');
    assert.equal(meta.updatedReport, true);
    assert.ok(meta.subAgentsUsed >= 3);
    assert.ok(scoutCalls.length >= 3);
    assert.ok(session.evidence.some((e) => e.id === 'ev-3'));
    assert.ok(session.report.markdown.includes('## 01. Executive Summary'));
    assert.ok(session.report.markdown.includes('## 02. Transmission Bottlenecks'));
    assert.ok(session.report.markdown.includes('## 03. Nuclear & Baseload Outlook'));
    assert.ok(session.report.markdown.includes('## 04. Geothermal Baseload Economics'));
    assert.equal(session.report.revision, 3);
    assert.equal(assistantMsg.stage, 'done');
    assert.equal(assistantMsg.reportUpdated, true);
  } finally {
    removeCouncilSession(session.id);
  }
});
