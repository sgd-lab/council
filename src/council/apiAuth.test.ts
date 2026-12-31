import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendAuthTokenToUrl,
  buildAuthHeaders,
  setCouncilApiToken,
} from './apiAuth';
import { CouncilClient } from './client';
import { buildStreamUrl } from '../components/app/useSessionSubscription';

test('apiAuth attaches Bearer header and stream query token only when token is configured', async () => {
  setCouncilApiToken(null);
  try {
    // Unauthenticated default: headers & URLs remain untouched
    assert.deepEqual(buildAuthHeaders({ 'Content-Type': 'application/json' }), {
      'Content-Type': 'application/json',
    });
    assert.equal(
      buildStreamUrl('c-1', 42),
      '/api/councils/c-1/stream?lastEventId=42',
    );
    assert.equal(
      appendAuthTokenToUrl('/api/draft-audit/a1/stream'),
      '/api/draft-audit/a1/stream',
    );

    // Explicit CouncilClient token attaches Authorization header
    let capturedHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const authedClient = new CouncilClient({
      apiToken: 'secret-tok-123',
      fetchImpl: mockFetch,
    });
    await authedClient.getDataInventory();
    assert.equal(capturedHeaders.Authorization, 'Bearer secret-tok-123');

    // Global token attaches to buildStreamUrl and appendAuthTokenToUrl without duplicating
    setCouncilApiToken('global-tok+1/2');
    assert.equal(
      buildStreamUrl('c-1', 42),
      '/api/councils/c-1/stream?lastEventId=42&token=global-tok%2B1%2F2',
    );
    assert.equal(
      appendAuthTokenToUrl('/api/draft-audit/a1/stream'),
      '/api/draft-audit/a1/stream?token=global-tok%2B1%2F2',
    );
    assert.equal(
      appendAuthTokenToUrl('/api/draft-audit/a1/stream?token=already'),
      '/api/draft-audit/a1/stream?token=already',
    );
  } finally {
    setCouncilApiToken(null);
  }
});
