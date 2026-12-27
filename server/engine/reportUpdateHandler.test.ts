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
      sourceIds: ['ev-1'],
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

test('handleReportEdit honors subq:subq-savant-latest, never calls subq-snap-1.3, and strips tool-call leaks', async () => {
  const session = createFixtureSession();
  try {
    session.defaultModel = 'subq:subq-savant-latest';
    const assistantMsg: ChatMessageWithRoutingMeta = {
      id: 'msg-subq-edit',
      role: 'assistant',
      text: 'Updating...',
      timestamp: new Date().toISOString(),
      stage: 'planning',
    };
    session.chat.push(assistantMsg);

    const calledModels: string[] = [];
    const classification = classifyChatIntent({
      prompt: 'Update section 2 with 2026 queue numbers',
      hasExistingReport: true,
    });

    const meta = await handleReportEdit({
      session,
      prompt: 'Update section 2 with 2026 queue numbers',
      assistantMsgId: assistantMsg.id,
      model: 'subq:subq-snap-1.3',
      thinkingLevel: 'HIGH',
      classification,
      signal: new AbortController().signal,
      deps: {
        broadcastSession: () => {},
        saveRevisionSnapshot: () => ({
          id: 'rev-subq',
          councilId: session.id,
          revision: 3,
          markdown: session.report.markdown,
          wordCount: 50,
          label: 'subq-edit',
          author: 'coordinator',
          createdAt: new Date().toISOString(),
        }),
        callModel: async (p) => {
          calledModels.push(p.model);
          return {
            text: '<think>checking numbers</think><tool_call>{"tool":"search","arguments":{"q":"pjm"}}</tool_call>\n## 02. Transmission Bottlenecks\nPJM interconnection queues reached 4.8 years in 2026 [ev-1].',
            usedModel: p.model,
            durationMs: 15,
            truncated: false,
          };
        },
      },
    });

    assert.deepEqual(calledModels, ['subq:subq-savant-latest']);
    assert.equal(meta.updatedReport, true);
    assert.equal(assistantMsg.stage, 'done');
    assert.equal(assistantMsg.model, 'subq:subq-savant-latest');
    assert.ok(session.report.markdown.includes('PJM interconnection queues reached 4.8 years in 2026 [ev-1].'));
    assert.equal(session.report.markdown.includes('<tool_call>'), false);
    assert.equal(session.report.markdown.includes('<think>'), false);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('handleReportEdit deterministically repairs leaked bare council-visual blocks without calling LLM', async () => {
  const session = createFixtureSession();
  try {
    session.defaultModel = 'subq:subq-savant-latest';
    session.report.markdown = [
      '# Battery Economics',
      '',
      '## 01. Pack Cost Trajectory',
      'Pack costs continue to decline [ev-1].',
      '',
      'council-visual {"kind":"echarts","title":"Pack $/kWh","option":{"xAxis":{"type":"category","data":["2025","2026"]},"yAxis":{"type":"value"},"series":[{"type":"line","data":[115,98]}]}}',
      '',
      '## 02. Outlook',
      'Commercial scaling accelerates [ev-2].',
    ].join('\n');

    const assistantMsg: ChatMessageWithRoutingMeta = {
      id: 'msg-visual-repair',
      role: 'assistant',
      text: 'Updating...',
      timestamp: new Date().toISOString(),
      stage: 'planning',
    };
    session.chat.push(assistantMsg);

    let llmCalls = 0;
    const meta = await handleReportEdit({
      session,
      prompt: 'Fix this broken council-visual block in the report so it renders as a chart',
      assistantMsgId: assistantMsg.id,
      model: 'subq:subq-savant-latest',
      thinkingLevel: 'HIGH',
      classification: {
        intent: 'report_edit',
        editSubKind: 'chart',
        confidence: 'high',
        reason: 'visual repair test',
        explicitOverride: false,
        isMultiTopicPrompt: false,
      },
      signal: new AbortController().signal,
      deps: {
        broadcastSession: () => {},
        saveRevisionSnapshot: () => ({
          id: 'rev-repair',
          councilId: session.id,
          revision: 3,
          markdown: session.report.markdown,
          wordCount: 40,
          label: 'repair',
          author: 'coordinator',
          createdAt: new Date().toISOString(),
        }),
        callModel: async () => {
          llmCalls += 1;
          throw new Error('Should not invoke LLM for deterministic repair');
        },
      },
    });

    assert.equal(llmCalls, 0);
    assert.equal(meta.updatedReport, true);
    assert.equal(assistantMsg.stage, 'done');
    assert.equal(assistantMsg.reportUpdated, true);
    assert.ok(session.report.markdown.includes('```council-visual\n'));
    assert.ok(session.report.markdown.includes('"kind": "echarts"') || session.report.markdown.includes('"kind":"echarts"'));
  } finally {
    removeCouncilSession(session.id);
  }
});

test('handleReportEdit marks stage=error and updatedReport=false on unrecoverable error and handleChatQa strips tool-call leaks', async () => {
  const session = createFixtureSession();
  try {
    const editMsg: ChatMessageWithRoutingMeta = {
      id: 'msg-edit-fail',
      role: 'assistant',
      text: 'Updating...',
      timestamp: new Date().toISOString(),
      stage: 'planning',
    };
    session.chat.push(editMsg);

    const failMeta = await handleReportEdit({
      session,
      prompt: 'Rewrite section 2',
      assistantMsgId: editMsg.id,
      model: 'subq:subq-savant-latest',
      thinkingLevel: 'HIGH',
      classification: {
        intent: 'report_edit',
        editSubKind: 'section_edit',
        targetSectionHint: 'section 2',
        confidence: 'high',
        reason: 'error path test',
        explicitOverride: false,
        isMultiTopicPrompt: false,
      },
      signal: new AbortController().signal,
      deps: {
        broadcastSession: () => {},
        callModel: async () => {
          throw new Error('Upstream provider unavailable');
        },
      },
    });

    assert.equal(failMeta.intent, 'report_edit');
    assert.equal(failMeta.updatedReport, false);
    assert.equal(editMsg.stage, 'error');
    assert.equal(editMsg.reportUpdated, false);
    assert.equal(editMsg.routingMeta?.updatedReport, false);

    const qaMsg: ChatMessageWithRoutingMeta = {
      id: 'msg-qa-leak',
      role: 'assistant',
      text: 'Replying...',
      timestamp: new Date().toISOString(),
      stage: 'planning',
    };
    session.chat.push(qaMsg);

    await handleChatQa({
      session,
      prompt: 'Summarize section 1',
      assistantMsgId: qaMsg.id,
      model: 'subq:subq-savant-latest',
      thinkingLevel: 'LOW',
      classification: {
        intent: 'chat_qa',
        confidence: 'high',
        reason: 'qa leak test',
        explicitOverride: false,
        isMultiTopicPrompt: false,
      },
      signal: new AbortController().signal,
      deps: {
        broadcastSession: () => {},
        callModel: async () => ({
          text: '<think>internal reasoning</think>\n<tool_call>{"tool":"fetch","arguments":{}}</tool_call>\nData center demand is growing rapidly [ev-1].',
          usedModel: 'subq:subq-savant-latest',
          durationMs: 9,
          truncated: false,
        }),
      },
    });

    assert.equal(qaMsg.stage, 'done');
    assert.equal(qaMsg.text, 'Data center demand is growing rapidly [ev-1].');
    assert.equal(qaMsg.text.includes('<tool_call>'), false);
    assert.equal(qaMsg.text.includes('<think>'), false);
  } finally {
    removeCouncilSession(session.id);
  }
});

