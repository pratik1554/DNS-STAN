import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeQuery, encodeResponse, parseQuery, readHeader, readQuestion } from '../src/dns/message.ts';
import { Reader } from '../src/dns/reader.ts';
import { readName } from '../src/dns/name.ts';
import { DnsError, DropQuery } from '../src/dns/errors.ts';
import { RR_TYPE } from '../src/dns/constants.ts';

test('golden query bytes for www.example.test A', () => {
  const query = encodeQuery('www.example.test', RR_TYPE.A, { id: 0x1234 });
  assert.equal(
    query.toString('hex'),
    '12340100000100000000000003777777076578616d706c6504746573740000010001',
  );
});

test('parseQuery round-trips a query', () => {
  const parsed = parseQuery(encodeQuery('example.test', RR_TYPE.AAAA, { id: 7 }));
  assert.equal(parsed.header.id, 7);
  assert.equal(parsed.header.qdcount, 1);
  assert.equal(parsed.question.name, 'example.test');
  assert.equal(parsed.question.type, RR_TYPE.AAAA);
  assert.equal(parsed.opt, null);
});

test('OPT in additional is parsed and tolerated', () => {
  const parsed = parseQuery(
    encodeQuery('example.test', RR_TYPE.A, { opt: { payloadSize: 4096, doFlag: true } }),
  );
  assert.ok(parsed.opt);
  assert.equal(parsed.opt?.payloadSize, 4096);
  assert.equal(parsed.opt?.version, 0);
  assert.equal(parsed.opt?.doFlag, true);
});

test('a response is dropped, not answered', () => {
  const response = encodeResponse({
    id: 1,
    aa: true,
    rd: false,
    question: { name: 'example.test', type: RR_TYPE.A, cls: 1 },
    answers: [{ name: 'example.test', ttl: 60, data: { kind: 'A', address: '192.0.2.1' } }],
  });
  assert.throws(() => parseQuery(response), DropQuery);
});

test('QDCOUNT other than one is a FORMERR', () => {
  const query = encodeQuery('example.test', RR_TYPE.A);
  query.writeUInt16BE(2, 4); // QDCOUNT
  assert.throws(() => parseQuery(query), DnsError);
});

test('a truncated packet is a FORMERR', () => {
  const query = encodeQuery('example.test', RR_TYPE.A);
  assert.throws(() => parseQuery(query.subarray(0, query.length - 3)), DnsError);
});

test('garbage after the question is ignored (lenient additional section)', () => {
  const query = encodeQuery('example.test', RR_TYPE.A);
  // claim one additional record but append a non-OPT, well-formed RR
  query.writeUInt16BE(1, 10);
  const extra = Buffer.from('00'.repeat(0), 'hex');
  const rr = Buffer.concat([
    Buffer.from([0]), // root name
    Buffer.from([0x00, 0x10]), // TXT
    Buffer.from([0x00, 0x01]), // class IN
    Buffer.from([0, 0, 0, 0]), // ttl
    Buffer.from([0x00, 0x01]), // rdlength
    Buffer.from([0x00]), // empty txt
  ]);
  const parsed = parseQuery(Buffer.concat([query, extra, rr]));
  assert.equal(parsed.opt, null);
});

test('responses compress answer owner names against the question', () => {
  const response = encodeResponse({
    id: 9,
    aa: true,
    rd: true,
    question: { name: 'www.example.test', type: RR_TYPE.A, cls: 1 },
    answers: [{ name: 'www.example.test', ttl: 300, data: { kind: 'A', address: '127.0.0.1' } }],
  });
  const r = new Reader(response);
  const header = readHeader(r);
  assert.equal(header.ancount, 1);
  readQuestion(r);
  // 2-byte pointer + type + class + ttl + rdlength + 4 bytes
  assert.equal(r.buf[r.pos], 0xc0);
  assert.equal(r.buf[r.pos + 1], 0x0c); // offset of the question name
  const name = readName(r);
  assert.equal(name, 'www.example.test');
});

test('BADVERS sets the extended rcode in OPT', () => {
  const response = encodeResponse({
    id: 5,
    aa: false,
    rd: true,
    rcode: 16,
    question: { name: 'example.test', type: RR_TYPE.A, cls: 1 },
    opt: { payloadSize: 1232 },
  });
  const r = new Reader(response);
  const header = readHeader(r);
  assert.equal(header.rcode, 0); // low four bits
  readQuestion(r);
  const opt = r.buf.subarray(r.pos);
  // root name (1 byte), type OPT at +1, class payload at +3, ttl at +5
  assert.equal(opt[0], 0);
  assert.equal(opt.readUInt16BE(1), 41);
  assert.equal(opt.readUInt16BE(3), 1232);
  assert.equal(opt[5], 1); // extended rcode 16 >> 4
});
