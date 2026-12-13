import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeQuery, parseQuery } from '../src/dns/message.ts';
import { DnsError, DropQuery } from '../src/dns/errors.ts';
import { RR_TYPE } from '../src/dns/constants.ts';

/** Deterministic LCG so failures reproduce. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
}

test('random buffers never crash the parser', () => {
  const rand = prng(0xdecaf);
  for (let i = 0; i < 20_000; i++) {
    const length = rand() % 200;
    const buf = Buffer.alloc(length);
    for (let j = 0; j < length; j++) buf[j] = rand() & 0xff;
    try {
      parseQuery(buf);
    } catch (error) {
      assert.ok(
        error instanceof DnsError || error instanceof DropQuery,
        `unexpected error ${(error as Error).name}: ${(error as Error).message}`,
      );
    }
  }
});

test('mutated valid queries never crash the parser', () => {
  const rand = prng(0xbadf00d);
  const base = encodeQuery('www.example.test', RR_TYPE.A, {
    opt: { payloadSize: 1232 },
  });
  for (let i = 0; i < 20_000; i++) {
    const buf = Buffer.from(base);
    const flips = 1 + (rand() % 4);
    for (let j = 0; j < flips; j++) {
      buf[rand() % buf.length] = rand() & 0xff;
    }
    try {
      parseQuery(buf);
    } catch (error) {
      assert.ok(
        error instanceof DnsError || error instanceof DropQuery,
        `unexpected error ${(error as Error).name}: ${(error as Error).message}`,
      );
    }
  }
});
