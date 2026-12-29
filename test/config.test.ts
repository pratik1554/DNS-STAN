import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.ts';

test('configuration normalizes zone origins and validates upstreams and clients', () => {
  const config = parseConfig({
    listen: { address: '::1' },
    zones: [{ origin: 'Example.Test.', file: 'zones/example.test.zone' }],
    upstreams: [{ address: '::1' }],
    recursionAllowedClients: ['127.0.0.1'],
  });
  assert.equal(config.listen.address, '::1');
  assert.equal(config.zones[0].origin, 'example.test');
  assert.deepEqual(config.upstreams, [{ address: '::1', port: 53 }]);
  assert.throws(() => parseConfig({ upstreams: [{ address: 'not-an-ip' }] }), /upstreams\[0\]\.address/);
  assert.throws(() => parseConfig({ upstreams: [{ address: '::1', port: 0 }] }), /upstreams\[0\]\.port/);
  assert.throws(() => parseConfig({ upstreams: [{ address: '::1', port: 70000 }] }), /upstreams\[0\]\.port/);
  assert.throws(() => parseConfig({ recursionAllowedClients: ['not-an-ip'] }), /recursionAllowedClients\[0\]/);
});

test('metrics and cache settings are validated even without upstreams', () => {
  const config = parseConfig({ cacheEntries: 0, metrics: { enabled: true } });
  assert.equal(config.cacheEntries, 0);
  assert.deepEqual(config.metrics, { address: '127.0.0.1', port: 9100, enabled: true });
  assert.throws(() => parseConfig({ cacheEntries: 99999 }), /cacheEntries/);
  assert.throws(() => parseConfig({ metrics: { port: 0 } }), /metrics\.port/);
});
