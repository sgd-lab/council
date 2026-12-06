import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getReportProseClass,
  REPORT_CALLOUT_TITLES,
  REPORT_MEASURE_CLASSES,
} from './reportTypography';

test('getReportProseClass combines serif/sans family with text scale', () => {
  assert.match(getReportProseClass('serif', 'standard'), /font-editorial/);
  assert.match(getReportProseClass('sans', 'large'), /prose-sans/);
  assert.equal(REPORT_MEASURE_CLASSES.focused, 'max-w-[72ch]');
  assert.equal(REPORT_CALLOUT_TITLES.important, 'Important');
  assert.equal(REPORT_CALLOUT_TITLES['key-finding'], 'Key Finding');
});
