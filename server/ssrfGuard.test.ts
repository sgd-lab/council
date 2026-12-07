import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeResolvedUrl,
  detectImageMagicBytes,
  safeFetchWithManualRedirects,
  type DnsLookupAllFn,
} from './ssrfGuard';

test('assertSafeResolvedUrl blocks DNS rebinding to loopback, CGNAT, and IPv6 ULA/mapped addresses', async () => {
  const privateCases = ['127.0.0.1', '10.0.0.5', '100.64.12.34', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1'];
  for (const addr of privateCases) {
    const mockLookup: DnsLookupAllFn = async () => [{ address: addr, family: addr.includes(':') ? 6 : 4 }];
    await assert.rejects(
      () => assertSafeResolvedUrl('https://rebind.example.com/data', { lookupImpl: mockLookup }),
      /Blocked DNS resolution to private\/reserved IP/,
    );
  }

  const publicLookup: DnsLookupAllFn = async () => [{ address: '93.184.216.34', family: 4 }];
  const ok = await assertSafeResolvedUrl('https://example.org/paper', {
    requirePublicDomain: true,
    lookupImpl: publicLookup,
  });
  assert.equal(ok.hostname, 'example.org');
});

test('safeFetchWithManualRedirects validates every redirect hop and enforces max hop cap', async () => {
  const dnsMap: Record<string, string> = {
    'public.example.org': '93.184.216.34',
    'cdn.example.org': '93.184.216.35',
    'internal-hop.example.org': '127.0.0.1',
  };
  const mockLookup: DnsLookupAllFn = async (host) => {
    const ip = dnsMap[host];
    if (!ip) throw new Error('ENOTFOUND');
    return [{ address: ip, family: 4 }];
  };

  // Blocks redirect to a host resolving to loopback
  const maliciousFetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('public.example.org')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://internal-hop.example.org/secret' },
      });
    }
    throw new Error('Should never fetch internal hop');
  }) as typeof fetch;

  await assert.rejects(
    () =>
      safeFetchWithManualRedirects('https://public.example.org/start', {
        maxRedirects: 3,
        fetchImpl: maliciousFetch,
        lookupImpl: mockLookup,
      }),
    /Blocked DNS resolution to private\/reserved IP/,
  );

  // Allows valid 1-hop public redirect
  const cleanFetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('public.example.org')) {
      return new Response(null, {
        status: 301,
        headers: { location: 'https://cdn.example.org/img.png' },
      });
    }
    return new Response('ok', { status: 200 });
  }) as typeof fetch;

  const result = await safeFetchWithManualRedirects('https://public.example.org/img', {
    maxRedirects: 3,
    fetchImpl: cleanFetch,
    lookupImpl: mockLookup,
  });
  assert.equal(result.finalUrl, 'https://cdn.example.org/img.png');
  assert.equal(result.hops, 1);

  // Enforces max redirect hops (3)
  const loopFetch = (async () =>
    new Response(null, {
      status: 302,
      headers: { location: 'https://public.example.org/loop' },
    })) as typeof fetch;

  await assert.rejects(
    () =>
      safeFetchWithManualRedirects('https://public.example.org/loop', {
        maxRedirects: 3,
        fetchImpl: loopFetch,
        lookupImpl: mockLookup,
      }),
    /Exceeded maximum redirect hops/,
  );
});

test('detectImageMagicBytes validates real image headers and rejects spoofed HTML/SVG payloads', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const gif = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
  const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'binary');
  const avif = Buffer.from('\x00\x00\x00\x1cftypavif\x00\x00', 'binary');
  const ico = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
  const htmlSpoof = Buffer.from('<!doctype html><html><script>alert(1)</script></html>', 'utf8');
  const svgSpoof = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');

  assert.equal(detectImageMagicBytes(png), 'image/png');
  assert.equal(detectImageMagicBytes(jpg), 'image/jpeg');
  assert.equal(detectImageMagicBytes(gif), 'image/gif');
  assert.equal(detectImageMagicBytes(webp), 'image/webp');
  assert.equal(detectImageMagicBytes(avif), 'image/avif');
  assert.equal(detectImageMagicBytes(ico, { allowIco: false }), null);
  assert.equal(detectImageMagicBytes(ico, { allowIco: true }), 'image/x-icon');
  assert.equal(detectImageMagicBytes(htmlSpoof), null);
  assert.equal(detectImageMagicBytes(svgSpoof), null);
});
