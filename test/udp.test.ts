import test from 'node:test';
import assert from 'node:assert/strict';
import { UdpRateLimiter } from '../src/server/udp.ts';

test('UDP limits each address independently and restores its tokens over time', () => {
  const limiter = new UdpRateLimiter();
  for (let i = 0; i < 200; i++) assert.equal(limiter.allow('192.0.2.1', 0), true);
  assert.equal(limiter.allow('192.0.2.1', 0), false);
  assert.equal(limiter.allow('192.0.2.2', 0), true);
  assert.equal(limiter.allow('192.0.2.1', 10), true);
  assert.equal(limiter.allow('192.0.2.1', 10), false);
});

test('UDP also limits aggregate traffic across multiple addresses', () => {
  const limiter = new UdpRateLimiter();
  for (let client = 1; client <= 10; client++) {
    for (let i = 0; i < 200; i++) assert.equal(limiter.allow(`192.0.2.${client}`, 0), true);
  }
  assert.equal(limiter.allow('192.0.2.11', 0), false);
  assert.equal(limiter.allow('192.0.2.11', 1), true);
  assert.equal(limiter.allow('192.0.2.12', 1), false);
});
