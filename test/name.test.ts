import test from 'node:test';
import assert from 'node:assert/strict';
import { isSubdomain, normalizeName, parentName, readName } from '../src/dns/name.ts';
import { Reader } from '../src/dns/reader.ts';
import { Writer } from '../src/dns/writer.ts';
import { DnsError } from '../src/dns/errors.ts';

test('normalizeName lowercases and strips the root dot', () => {
  assert.equal(normalizeName('WWW.Example.TEST.'), 'www.example.test');
  assert.equal(normalizeName('.'), '');
  assert.equal(normalizeName(''), '');
});

test('isSubdomain respects label boundaries', () => {
  assert.equal(isSubdomain('www.example.test', 'example.test'), true);
  assert.equal(isSubdomain('example.test', 'example.test'), true);
  assert.equal(isSubdomain('notexample.test', 'example.test'), false);
});

test('parentName drops the leftmost label', () => {
  assert.equal(parentName('a.b.example.test'), 'b.example.test');
  assert.equal(parentName('example.test'), 'test');
  assert.equal(parentName('test'), '');
});

test('escaped label separators remain distinct during lookup and compression', () => {
  assert.equal(normalizeName('A\\046B.Example.Test.'), 'a\\.b.example.test');
  assert.equal(isSubdomain('x\\.example.test', 'example.test'), false);
  assert.equal(parentName('x\\.y.example.test'), 'example.test');
  const writer = new Writer();
  writer.writeName('x.y.example.test');
  const offset = writer.len;
  writer.writeName('x\\.y.example.test');
  assert.equal(readName(new Reader(writer.toBuffer(), offset)), 'x\\.y.example.test');
});

test('names round-trip through the writer and reader', () => {
  const w = new Writer();
  w.writeName('www.Example.Test', false);
  const r = new Reader(w.toBuffer());
  assert.equal(readName(r), 'www.Example.Test');
});

test('a repeated suffix is compressed to a pointer', () => {
  const w = new Writer();
  w.writeName('www.example.test', false);
  const before = w.len;
  w.writeName('mail.example.test', true);
  const buf = w.toBuffer();
  // www (4 bytes: 3 + 'www'), example (8), test (5), root (1) = offset 18
  assert.equal(before, 18);
  // mail(5 bytes) then pointer back to 'example.test' at offset 4? The suffix
  // 'example.test' was recorded at offset 4 (after the 'www' label).
  assert.equal(buf[before], 4);
  assert.equal(buf[before + 1], 0x6d); // 'm' of mail
  assert.deepEqual([...buf.subarray(before + 5, before + 7)], [0xc0, 0x04]);
  const r = new Reader(buf, before);
  assert.equal(readName(r), 'mail.example.test');
});

test('readName rejects a compression pointer loop', () => {
  // label 'a', then a pointer back to offset 0 -> loops forever without a guard
  const buf = Buffer.from([1, 0x61, 0xc0, 0x00]);
  assert.throws(() => readName(new Reader(buf)), DnsError);
});

test('readName rejects a forward pointer', () => {
  const buf = Buffer.from([0xc0, 0x02, 0x00]);
  assert.throws(() => readName(new Reader(buf)), DnsError);
});

test('readName rejects a truncated label', () => {
  const buf = Buffer.from([3, 0x61, 0x62]);
  assert.throws(() => readName(new Reader(buf)), DnsError);
});

test('readName rejects an oversized label', () => {
  const buf = Buffer.alloc(65);
  buf[0] = 64;
  assert.throws(() => readName(new Reader(buf)), DnsError);
});
