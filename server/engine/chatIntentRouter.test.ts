import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyChatIntent,
  normalizeChatRoutingMode,
} from './chatIntentRouter';

test('normalizeChatRoutingMode normalizes valid modes and defaults unknown to auto', () => {
  assert.equal(normalizeChatRoutingMode('chat'), 'chat');
  assert.equal(normalizeChatRoutingMode('edit_report'), 'edit_report');
  assert.equal(normalizeChatRoutingMode('edit'), 'edit_report');
  assert.equal(normalizeChatRoutingMode('research'), 'research');
  assert.equal(normalizeChatRoutingMode('auto'), 'auto');
  assert.equal(normalizeChatRoutingMode(undefined), 'auto');
  assert.equal(normalizeChatRoutingMode('unknown'), 'auto');
});

test('classifyChatIntent respects explicit user overrides for chat, edit_report, and research', () => {
  const forcedChat = classifyChatIntent({
    prompt: 'Research 6 topics using 50 sub-agents and write a comprehensive report',
    hasExistingReport: true,
    explicitMode: 'chat',
  });
  assert.equal(forcedChat.intent, 'chat_qa');
  assert.equal(forcedChat.explicitOverride, true);

  const forcedEdit = classifyChatIntent({
    prompt: 'by the way, what is the main conclusion?',
    hasExistingReport: true,
    explicitMode: 'edit_report',
  });
  assert.equal(forcedEdit.intent, 'report_edit');
  assert.equal(forcedEdit.explicitOverride, true);

  const forcedResearchNew = classifyChatIntent({
    prompt: 'hello there',
    hasExistingReport: false,
    explicitMode: 'research',
  });
  assert.equal(forcedResearchNew.intent, 'full_deep_research');
  assert.equal(forcedResearchNew.explicitOverride, true);

  const forcedResearchTargeted = classifyChatIntent({
    prompt: 'recheck section 3 with new sources',
    hasExistingReport: true,
    explicitMode: 'research',
  });
  assert.equal(forcedResearchTargeted.intent, 'targeted_research_append');
  assert.equal(forcedResearchTargeted.explicitOverride, true);
});

test('classifyChatIntent routes casual follow-ups and Q&A on existing report to chat_qa', () => {
  const prompts = [
    'by the way, why did section 2 estimate $0.42/mile?',
    'Can you summarize the key takeaways in 3 bullets?',
    'Explain the difference between LFP and solid-state mentioned above.',
    'What sources support the 2028 timeline?',
    'Thanks!',
    'By the way what is your confidence in the Europe numbers?',
  ];
  for (const prompt of prompts) {
    const res = classifyChatIntent({
      prompt,
      hasExistingReport: true,
      explicitMode: 'auto',
    });
    assert.equal(res.intent, 'chat_qa', `Expected chat_qa for: ${prompt}`);
  }
});

test('classifyChatIntent routes diagram, chart, mindmap, image, table, and section edits to report_edit', () => {
  const diagram = classifyChatIntent({
    prompt: 'Add a flowchart diagram showing the power grid interconnection workflow in section 2',
    hasExistingReport: true,
  });
  assert.equal(diagram.intent, 'report_edit');
  assert.equal(diagram.editSubKind, 'diagram');
  assert.equal(diagram.targetSectionHint, 'section 2');

  const chart = classifyChatIntent({
    prompt: 'Insert a bar chart comparing 2026 vs 2030 TWh demand',
    hasExistingReport: true,
  });
  assert.equal(chart.intent, 'report_edit');
  assert.equal(chart.editSubKind, 'chart');

  const mindmap = classifyChatIntent({
    prompt: 'Add a mindmap of the regulatory taxonomy',
    hasExistingReport: true,
  });
  assert.equal(mindmap.intent, 'report_edit');
  assert.equal(mindmap.editSubKind, 'mindmap');

  const image = classifyChatIntent({
    prompt: 'Add an image of the substation architecture to section 1',
    hasExistingReport: true,
  });
  assert.equal(image.intent, 'report_edit');
  assert.equal(image.editSubKind, 'image');
  assert.equal(image.targetSectionHint, 'section 1');

  const table = classifyChatIntent({
    prompt: 'Insert a comparison table summarizing vendor pricing',
    hasExistingReport: true,
  });
  assert.equal(table.intent, 'report_edit');
  assert.equal(table.editSubKind, 'table');

  const sectionUpdate = classifyChatIntent({
    prompt: 'Tighten and rewrite section 2 to be more concise',
    hasExistingReport: true,
  });
  assert.equal(sectionUpdate.intent, 'report_edit');
  assert.equal(sectionUpdate.targetSectionHint, 'section 2');
});

test('classifyChatIntent routes topic-append and section recheck/verify prompts to targeted_research_append', () => {
  const appendTopic = classifyChatIntent({
    prompt: 'Research geothermal baseload economics and add it to the report',
    hasExistingReport: true,
  });
  assert.equal(appendTopic.intent, 'targeted_research_append');
  assert.equal(appendTopic.targetedKind, 'append_topic');

  const recheckSection = classifyChatIntent({
    prompt: 'Recheck section 3 with fresh sources',
    hasExistingReport: true,
  });
  assert.equal(recheckSection.intent, 'targeted_research_append');
  assert.equal(recheckSection.targetedKind, 'recheck_verify');
  assert.equal(recheckSection.targetSectionHint, 'section 3');

  const verifyNumbers = classifyChatIntent({
    prompt: 'Verify these numbers in section 2 with new sources',
    hasExistingReport: true,
  });
  assert.equal(verifyNumbers.intent, 'targeted_research_append');
  assert.equal(verifyNumbers.targetedKind, 'recheck_verify');
});

test('classifyChatIntent routes multi-topic and explicit N-agent prompts to full_deep_research', () => {
  const multiTopic = classifyChatIntent({
    prompt:
      'Conduct an exhaustive deep research report covering: 1. AI grid demand; 2. Nuclear SMR timelines; 3. Transmission bottlenecks; 4. Cooling water economics.',
    hasExistingReport: false,
  });
  assert.equal(multiTopic.intent, 'full_deep_research');
  assert.equal(multiTopic.isMultiTopicPrompt, true);

  const explicitSwarm = classifyChatIntent({
    prompt: 'Spawn 100 sub-agents using only gpt-4o to analyze global battery supply chains from scratch',
    hasExistingReport: true,
  });
  assert.equal(explicitSwarm.intent, 'full_deep_research');
  assert.equal(explicitSwarm.requestedSubAgentCount, 100);
  assert.equal(explicitSwarm.requestedPinnedModel, 'gpt-4o');
});
