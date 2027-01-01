import test from 'node:test';
import assert from 'node:assert/strict';
import { ResponseCache } from '../src/resolver/cache.ts';
import { Reader } from '../src/dns/reader.ts';
import { encodeResponse, readHeader, readQuestion, readRecord, type ResponseSpec } from '../src/dns/message.ts';
import { RR_TYPE, RCODE } from '../src/dns/constants.ts';

const name = 'www.example.test';
const spec: ResponseSpec = {
  id: 1, aa: true, rd: true, question: { name, type: RR_TYPE.A, cls: 1 },
  answers: [{ name, ttl: 30, data: { kind: 'A', address: '127.0.0.1' } }],
  additionals: [{ name, ttl: 10, data: { kind: 'AAAA', address: '::1' } }],
  opt: { payloadSize: 1232, doFlag: true },
};
const wire = encodeResponse(spec);

test('cache ages every regular TTL, preserves OPT, and expires at the shortest TTL', () => {
  const cache = new ResponseCache();
  cache.put('a', wire, 0);
  const reply = cache.get('a', 42, 3200)!;
  const reader = new Reader(reply);
  const header = readHeader(reader);
  assert.equal(header.id, 42);
  assert.equal(header.aa, false);
  readQuestion(reader);
  assert.equal(readRecord(reader).ttl, 27);
  assert.equal(readRecord(reader).ttl, 7);
  assert.equal(readRecord(reader).ttl, 32768);
  reply.fill(0);
  assert.deepEqual(cache.get('a', 1, 3200), encodeResponse({
    ...spec, aa: false, answers: [{ ...spec.answers![0], ttl: 27 }], additionals: [{ ...spec.additionals![0], ttl: 7 }],
  }));
  assert.equal(cache.get('a', 2, 10000), null);
  assert.equal(cache.size, 0);
});

test('LRU refreshes on reads and capacity zero disables storage', () => {
  const cache = new ResponseCache(2);
  for (const key of ['a', 'b']) cache.put(key, wire);
  assert.ok(cache.get('a', 1));
  cache.put('c', wire);
  assert.equal(cache.get('b', 2), null);
  assert.equal(cache.size, 2);
  const off = new ResponseCache(0);
  off.put('a', wire);
  assert.equal(off.size, 0);
  assert.throws(() => new ResponseCache(-1), RangeError);
});

test('skip failures, truncation, incomplete records, zero TTL, EDNS options and unproven negatives', () => {
  const cache = new ResponseCache();
  cache.put('a', wire.subarray(0, -1));
  for (const change of [
    { tc: true }, { rcode: RCODE.SERVFAIL }, { answers: [] }, { rcode: RCODE.NXDOMAIN },
    { answers: [{ ...spec.answers![0], ttl: 0 }] }, { opt: { payloadSize: 1232, options: Buffer.alloc(4) } },
  ]) cache.put('a', encodeResponse({ ...spec, ...change }));
  assert.equal(cache.size, 0);
});

for (const rcode of [RCODE.NOERROR, RCODE.NXDOMAIN]) {
  test('negative cache uses SOA minimum for rcode ' + rcode, () => {
    const cache = new ResponseCache();
    cache.put('a', encodeResponse({
      ...spec, rcode, answers: [], additionals: [],
      authorities: [{ name: 'example.test', ttl: 90, data: {
        kind: 'SOA', mname: name, rname: name, serial: 1, refresh: 60, retry: 5, expire: 120, minimum: 15,
      } }],
    }), 0);
    const r = new Reader(cache.get('a', 2, 3000)!);
    readHeader(r);
    readQuestion(r);
    assert.equal(readRecord(r).ttl, 12);
    assert.equal(cache.get('a', 3, 15000), null);
  });
}
