import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_COPY_FEEDBACK_MS, writeTextToClipboard } from './useCopyFeedback';

test('useCopyFeedback defaults to 1600ms reset duration', () => {
  assert.equal(DEFAULT_COPY_FEEDBACK_MS, 1600);
});

test('writeTextToClipboard returns false for empty text and writes when clipboard API exists', async () => {
  assert.equal(await writeTextToClipboard(''), false);

  let written = '';
  const origNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (txt: string) => {
          written = txt;
        },
      },
    },
  });
  try {
    const ok = await writeTextToClipboard('Smith et al. (2025)');
    assert.equal(ok, true);
    assert.equal(written, 'Smith et al. (2025)');
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: origNavigator,
    });
  }
});
