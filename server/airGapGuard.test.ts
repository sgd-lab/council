import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {
  AirGapViolationError,
  disableAirGapMode,
  enableAirGapMode,
  getAirGapStatus,
  installAirGapGuard,
  isAirGapEnabled,
  isLoopbackHost,
  parseAirGapConfig,
  resetAirGapGuardForTests,
} from './airGapGuard';

test('isLoopbackHost accurately distinguishes loopback from external hosts', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('127.0.1.42'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('LOCALHOST.'), true);
  assert.equal(isLoopbackHost('api.localhost'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('0:0:0:0:0:0:0:1'), true);
  assert.equal(isLoopbackHost('::ffff:127.0.0.1'), true);

  assert.equal(isLoopbackHost('0.0.0.0'), false);
  assert.equal(isLoopbackHost('::'), false);
  assert.equal(isLoopbackHost('example.com'), false);
  assert.equal(isLoopbackHost('8.8.8.8'), false);
  assert.equal(isLoopbackHost('192.168.1.1'), false);
  assert.equal(isLoopbackHost('10.0.0.5'), false);
  assert.equal(isLoopbackHost(''), false);
  assert.equal(isLoopbackHost(null), false);
  assert.equal(isLoopbackHost(undefined), false);
});

test('parseAirGapConfig detects --air-gap CLI flag and COUNCIL_AIR_GAP env var', () => {
  assert.deepEqual(parseAirGapConfig(['node', 'server.ts'], {}), {
    enabled: false,
    source: 'none',
  });
  assert.deepEqual(parseAirGapConfig(['node', 'server.ts', '--air-gap'], {}), {
    enabled: true,
    source: 'cli',
  });
  assert.deepEqual(parseAirGapConfig(['node', 'server.ts', '--air-gap=true'], {}), {
    enabled: true,
    source: 'cli',
  });
  assert.deepEqual(parseAirGapConfig(['node', 'server.ts'], { COUNCIL_AIR_GAP: '1' }), {
    enabled: true,
    source: 'env',
  });
  assert.deepEqual(parseAirGapConfig(['node', 'server.ts'], { COUNCIL_AIR_GAP: 'true' }), {
    enabled: true,
    source: 'env',
  });
});

test('air-gap guard blocks all external egress across fetch, http, https, net, and tls with telemetry', async () => {
  resetAirGapGuardForTests();
  try {
    installAirGapGuard({ enabled: true });
    assert.equal(isAirGapEnabled(), true);

    await assert.rejects(
      () => fetch('https://example.com/v1/research'),
      (err: unknown) => {
        assert.ok(err instanceof AirGapViolationError);
        assert.equal(err.code, 'ERR_AIR_GAP_VIOLATION');
        assert.equal(err.layer, 'fetch');
        assert.equal(err.host, 'example.com');
        return true;
      },
    );

    assert.throws(
      () => http.request('http://example.com/test'),
      (err: unknown) => {
        assert.ok(err instanceof AirGapViolationError);
        assert.equal(err.layer, 'http.request');
        assert.equal(err.host, 'example.com');
        return true;
      },
    );

    assert.throws(
      () => http.get({ host: '1.1.1.1', port: 80, path: '/' }),
      (err: unknown) => {
        assert.ok(err instanceof AirGapViolationError);
        assert.equal(err.layer, 'http.get');
        assert.equal(err.host, '1.1.1.1');
        return true;
      },
    );

    assert.throws(
      () => https.request('https://api.openai.com/v1/models'),
      (err: unknown) => {
        assert.ok(err instanceof AirGapViolationError);
        assert.equal(err.layer, 'https.request');
        assert.equal(err.host, 'api.openai.com');
        return true;
      },
    );

    assert.throws(
      () => https.get({ hostname: 'generativelanguage.googleapis.com', port: 443, path: '/' }),
      (err: unknown) => {
        assert.ok(err instanceof AirGapViolationError);
        assert.equal(err.layer, 'https.get');
        assert.equal(err.host, 'generativelanguage.googleapis.com');
        return true;
      },
    );

    assert.throws(
      () => net.connect({ host: '93.184.216.34', port: 80 }),
      (err: unknown) => {
        assert.ok(err instanceof AirGapViolationError);
        assert.equal(err.layer, 'net.connect');
        assert.equal(err.host, '93.184.216.34');
        return true;
      },
    );

    assert.throws(
      () => tls.connect({ host: 'example.com', port: 443 }),
      (err: unknown) => {
        assert.ok(err instanceof AirGapViolationError);
        assert.equal(err.layer, 'tls.connect');
        assert.equal(err.host, 'example.com');
        return true;
      },
    );

    const status = getAirGapStatus();
    assert.equal(status.enabled, true);
    assert.equal(status.installed, true);
    assert.equal(status.blockedCount, 7);
    assert.equal(status.recentBlocked.length, 7);
    assert.deepEqual(
      status.recentBlocked.map((item) => item.layer),
      ['fetch', 'http.request', 'http.get', 'https.request', 'https.get', 'net.connect', 'tls.connect'],
    );
  } finally {
    resetAirGapGuardForTests();
  }
});

test('air-gap guard allows loopback 127.0.0.1 requests across fetch, http, and net while active', async () => {
  resetAirGapGuardForTests();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('loopback-ok');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  try {
    installAirGapGuard({ enabled: true });

    const fetchRes = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(fetchRes.status, 200);
    assert.equal(await fetchRes.text(), 'loopback-ok');

    const httpBody = await new Promise<string>((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${port}/ping`, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += String(chunk);
        });
        res.on('end', () => resolve(data));
      });
      req.on('error', reject);
    });
    assert.equal(httpBody, 'loopback-ok');

    await new Promise<void>((resolve, reject) => {
      const socket = net.connect({ host: '127.0.0.1', port }, () => {
        socket.end();
        resolve();
      });
      socket.on('error', reject);
    });

    assert.equal(getAirGapStatus().blockedCount, 0);
  } finally {
    resetAirGapGuardForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('runtime enableAirGapMode and disableAirGapMode toggle enforcement cleanly', async () => {
  resetAirGapGuardForTests();
  try {
    installAirGapGuard({ enabled: false });
    assert.equal(isAirGapEnabled(), false);

    enableAirGapMode('runtime');
    assert.equal(isAirGapEnabled(), true);
    assert.equal(getAirGapStatus().source, 'runtime');
    await assert.rejects(() => fetch('https://example.org/test'), AirGapViolationError);
    assert.equal(getAirGapStatus().blockedCount, 1);

    disableAirGapMode();
    assert.equal(isAirGapEnabled(), false);
    assert.equal(getAirGapStatus().source, 'none');

    enableAirGapMode('cli');
    assert.equal(isAirGapEnabled(), true);
    assert.equal(getAirGapStatus().source, 'cli');
    assert.throws(() => net.connect({ host: '8.8.8.8', port: 53 }), AirGapViolationError);
    assert.equal(getAirGapStatus().blockedCount, 2);
  } finally {
    resetAirGapGuardForTests();
  }
});
