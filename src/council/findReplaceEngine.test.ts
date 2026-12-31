import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileSafeFindRegex,
  findMatchesInText,
  replaceAllMatchesInText,
  replaceSingleMatchInText,
} from './findReplaceEngine';

test('findMatchesInText supports case-insensitive, case-sensitive, and whole-word matching', () => {
  const text = 'Alpha alpha alphabetical ALPHA.';

  const ci = findMatchesInText(text, 'alpha');
  assert.equal(ci.error, undefined);
  assert.equal(ci.matches.length, 4);

  const cs = findMatchesInText(text, 'Alpha', { caseSensitive: true });
  assert.equal(cs.matches.length, 1);
  assert.equal(cs.matches[0]?.start, 0);

  const ww = findMatchesInText(text, 'alpha', { wholeWord: true });
  assert.equal(ww.matches.length, 3);
  assert.deepEqual(
    ww.matches.map((m) => m.matchedText),
    ['Alpha', 'alpha', 'ALPHA'],
  );
});

test('compileSafeFindRegex blocks catastrophic backtracking ReDoS patterns and zero-length matches', () => {
  const redosPatterns = [
    '(a+)+b',
    '(a+)+?b',
    '(a{1,})+b',
    '(a+){2,}b',
    '((a+))+b',
    '(a|aa)+b',
    '(a?a)+b',
    '(a?a?)+b',
    '(a+)\\1',
    '(?<x>a+)\\k<x>',
  ];
  for (const pat of redosPatterns) {
    const res = compileSafeFindRegex(pat, { useRegex: true });
    assert.equal(res.regex, null, `Expected unsafe pattern to be blocked: ${pat}`);
    assert.ok(Boolean(res.error), `Expected error message for unsafe pattern: ${pat}`);
  }

  // Legitimate patterns must remain allowed.
  for (const safePat of ['Figure (\\d+)', 'a+?', '[+*]+', '(?:alpha|beta)', '\\d{4}-\\d{2}']) {
    const res = compileSafeFindRegex(safePat, { useRegex: true });
    assert.ok(res.regex instanceof RegExp, `Expected safe pattern to compile: ${safePat}`);
  }

  const empty = compileSafeFindRegex('.*', { useRegex: true });
  assert.equal(empty.regex, null);
  assert.ok(empty.error && empty.error.includes('at least one character'));

  const invalid = compileSafeFindRegex('[unclosed', { useRegex: true });
  assert.equal(invalid.regex, null);
  assert.ok(Boolean(invalid.error));
});

test('replaceSingleMatchInText and replaceAllMatchesInText handle literal $ tokens and regex groups safely', () => {
  const text = 'Cost was $50 in 2024 and $50 in 2025.';

  const single = replaceSingleMatchInText(text, '$50', '$75', 1);
  assert.equal(single.replacedCount, 1);
  assert.equal(single.nextText, 'Cost was $50 in 2024 and $75 in 2025.');

  const all = replaceAllMatchesInText(text, '$50', '$99');
  assert.equal(all.replacedCount, 2);
  assert.equal(all.nextText, 'Cost was $99 in 2024 and $99 in 2025.');

  const regexReplace = replaceAllMatchesInText(
    'Figure 1 and Figure 2',
    'Figure (\\d+)',
    'Fig. $1',
    { useRegex: true },
  );
  assert.equal(regexReplace.replacedCount, 2);
  assert.equal(regexReplace.nextText, 'Fig. 1 and Fig. 2');
});
