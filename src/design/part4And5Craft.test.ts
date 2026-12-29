import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOptimisticUpdate,
  dismissPersistentBannerKey,
  resolveToastTone,
  shouldShowPersistentBanner,
  validateBudgetCapField,
  validateIdentifiersField,
  validateRequiredTextField,
  validateSkillSlugField,
  validateZoteroUserIdField,
} from './statusAndOptimisticHelpers';

test('resolveToastTone classifies semantic feedback tones accurately', () => {
  assert.equal(resolveToastTone('Saved budget cap'), 'success');
  assert.equal(resolveToastTone('Document uploaded to Knowledge Library'), 'success');
  assert.equal(resolveToastTone('Failed to update folder assignment'), 'error');
  assert.equal(resolveToastTone('API key is invalid or unauthorized'), 'error');
  assert.equal(resolveToastTone('Budget cap reached for this run'), 'warn');
  assert.equal(resolveToastTone('Air-Gap mode blocks external indexing'), 'warn');
  assert.equal(resolveToastTone('Closed tab “Untitled”'), 'neutral');
  assert.equal(resolveToastTone('Closed tab “Untitled”', 'warn'), 'warn');
});

test('validateBudgetCapField accepts blank and non-negative USD values and rejects invalid inputs', () => {
  assert.deepEqual(validateBudgetCapField(''), { valid: true, error: null });
  assert.deepEqual(validateBudgetCapField('   '), { valid: true, error: null });
  assert.deepEqual(validateBudgetCapField('0'), { valid: true, error: null });
  assert.deepEqual(validateBudgetCapField('2.50'), { valid: true, error: null });
  assert.deepEqual(validateBudgetCapField('10000'), { valid: true, error: null });

  const neg = validateBudgetCapField('-5');
  assert.equal(neg.valid, false);
  assert.match(neg.error ?? '', /cannot be negative/i);

  const nan = validateBudgetCapField('abc');
  assert.equal(nan.valid, false);
  assert.match(nan.error ?? '', /valid dollar amount/i);

  const huge = validateBudgetCapField('25000');
  assert.equal(huge.valid, false);
  assert.match(huge.error ?? '', /\$10,000/);
});

test('validateRequiredTextField enforces required, minLength, and maxLength rules', () => {
  assert.equal(validateRequiredTextField('   ', 'Title').valid, false);
  assert.match(validateRequiredTextField('', 'Title').error ?? '', /Title is required/);

  const tooShort = validateRequiredTextField('A', 'Title', { minLength: 3 });
  assert.equal(tooShort.valid, false);
  assert.match(tooShort.error ?? '', /at least 3 characters/);

  const tooLong = validateRequiredTextField('123456', 'Slug', { maxLength: 5 });
  assert.equal(tooLong.valid, false);
  assert.match(tooLong.error ?? '', /5 characters or fewer/);

  assert.deepEqual(validateRequiredTextField('  Systematic Review  ', 'Title', { minLength: 3, maxLength: 40 }), {
    valid: true,
    error: null,
  });
});

test('validateSkillSlugField accepts empty or lowercase hyphenated slugs and rejects spaces/uppercase', () => {
  assert.deepEqual(validateSkillSlugField(''), { valid: true, error: null });
  assert.deepEqual(validateSkillSlugField('prisma-2020'), { valid: true, error: null });
  assert.deepEqual(validateSkillSlugField('grant-critique'), { valid: true, error: null });

  assert.equal(validateSkillSlugField('/prisma-2020').valid, false);
  assert.equal(validateSkillSlugField('My Skill').valid, false);
  assert.equal(validateSkillSlugField('UPPERCASE').valid, false);
  assert.equal(validateSkillSlugField('a'.repeat(49)).valid, false);
});

test('validateIdentifiersField validates DOIs, arXiv IDs, PMIDs, and URLs per line', () => {
  assert.equal(validateIdentifiersField('  ').valid, false);
  assert.deepEqual(
    validateIdentifiersField('10.1038/s41586-021-03819-2\narXiv:2303.08774\nPMID:34265844\nhttps://arxiv.org/abs/1706.03762'),
    { valid: true, error: null },
  );

  const bad = validateIdentifiersField('10.1038/s41586-021-03819-2\nnot-a-valid-paper-id');
  assert.equal(bad.valid, false);
  assert.match(bad.error ?? '', /Unrecognized identifier/i);
});

test('validateZoteroUserIdField requires numeric user IDs', () => {
  assert.equal(validateZoteroUserIdField('').valid, false);
  assert.equal(validateZoteroUserIdField('abc123').valid, false);
  assert.deepEqual(validateZoteroUserIdField('1234567'), { valid: true, error: null });
});

test('persistent banner dismissal helpers stay visible until explicitly dismissed for that key', () => {
  const emptyDismissed = new Set<string>();
  assert.equal(shouldShowPersistentBanner(null, emptyDismissed), false);
  assert.equal(shouldShowPersistentBanner('air-gap:env', emptyDismissed), true);

  const afterDismiss = dismissPersistentBannerKey(emptyDismissed, 'air-gap:env');
  assert.equal(shouldShowPersistentBanner('air-gap:env', afterDismiss), false);
  // New issue key surfaces again until explicitly dismissed
  assert.equal(shouldShowPersistentBanner('air-gap:config', afterDismiss), true);
});

test('applyOptimisticUpdate applies immediately and preserves new state on commit success', async () => {
  let state = ['alpha'];
  const events: string[] = [];

  const result = await applyOptimisticUpdate({
    captureSnapshot: () => [...state],
    applyOptimistic: () => {
      state = [...state, 'beta'];
      events.push('applied');
    },
    rollback: (snap) => {
      state = snap;
      events.push('rolled-back');
    },
    commit: async () => {
      assert.deepEqual(state, ['alpha', 'beta']);
      events.push('committed');
      return { ok: true };
    },
    onSuccess: (res) => {
      assert.deepEqual(res, { ok: true });
      events.push('succeeded');
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.rolledBack, false);
  assert.deepEqual(state, ['alpha', 'beta']);
  assert.deepEqual(events, ['applied', 'committed', 'succeeded']);
});

test('applyOptimisticUpdate rolls back exact snapshot and reports error when commit rejects', async () => {
  let state = { tags: ['ml', 'causal'] };
  let reportedError: unknown = null;

  const result = await applyOptimisticUpdate({
    captureSnapshot: () => ({ tags: [...state.tags] }),
    applyOptimistic: () => {
      state = { tags: [...state.tags, 'new-tag'] };
    },
    rollback: (snap) => {
      state = snap;
    },
    commit: async () => {
      assert.deepEqual(state.tags, ['ml', 'causal', 'new-tag']);
      throw new Error('SQLite write locked');
    },
    onError: (err) => {
      reportedError = err;
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.rolledBack, true);
  assert.deepEqual(state.tags, ['ml', 'causal']);
  assert.ok(reportedError instanceof Error);
  assert.equal((reportedError as Error).message, 'SQLite write locked');
});
