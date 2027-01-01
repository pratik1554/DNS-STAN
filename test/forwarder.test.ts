import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { DnsHandler } from '../src/server/handler.ts';
import { startUdpServer } from '../src/server/udp.ts';
import { loadZone } from '../src/store/loader.ts';
import { Forwarder } from '../src/resolver/forwarder.ts';
import { encodeQuery, encodeResponse, readHeader, readQuestion, readRecord } from '../src/dns/message.ts';
import { Reader } from '../src/dns/reader.ts';
import { createLogger } from '../src/util/log.ts';
import { LIMITS, QCLASS, RCODE, RR_TYPE } from '../src/dns/constants.ts';

const logger = createLogger('error');
const loopback = '127.0.0.1';

let upstream: dgram.Socket;
let upstreamPort: number;
let client: DnsHandler;

before(async () => {
  // The upstream is this same server serving example.test: a loopback test
  // that needs no network access.
  const upstreamHandler = new DnsHandler({
    zones: [loadZone('example.test', 'zones/example.test.zone')],
    logger,
  });
  upstream = await startUdpServer(upstreamHandler, { address: '127.0.0.1', port: 0 }, logger);
  upstreamPort = (upstream.address() as { port: number }).port;

  const forwarder = new Forwarder({
    upstreams: [{ address: '127.0.0.1', port: upstreamPort }],
    logger,
    timeoutMs: 1000,
  });
  client = new DnsHandler({ zones: [], logger, forwarder });
});

after(() => {
  upstream.close();
});

test('out-of-zone names are forwarded and the client ID is restored', async () => {
  const query = encodeQuery('www.example.test', RR_TYPE.A, { id: 0x4242 });
  const response = await client.handle(query, 'udp', loopback);
  assert.ok(response);
  const r = new Reader(response);
  const header = readHeader(r);
  assert.equal(header.id, 0x4242);
  assert.equal(header.rcode, RCODE.NOERROR);
  assert.equal(header.ra, true);
  assert.equal(header.ancount, 1);
  readQuestion(r);
  const answer = readRecord(r);
  assert.equal(answer.rdata.toString('hex'), '7f000001');
});

test('out-of-zone queries without RD are refused even when forwarding is available', async () => {
  const query = encodeQuery('www.example.test', RR_TYPE.A, { rd: false });

  for (const transport of ['udp', 'tcp'] as const) {
    const response = await client.handle(query, transport, loopback);
    assert.ok(response);
    const header = readHeader(new Reader(response));
    assert.equal(header.rcode, RCODE.REFUSED);
    assert.equal(header.rd, false);
    assert.equal(header.ra, true);
    assert.equal(header.ancount, 0);
  }
});

test('in-zone queries without RD still receive authoritative answers', async () => {
  assert.ok(client.forwarder);
  const authoritativeClient = new DnsHandler({
    zones: [loadZone('example.test', 'zones/example.test.zone')],
    logger,
    forwarder: client.forwarder,
  });

  const query = encodeQuery('www.example.test', RR_TYPE.A, { rd: false });
  const response = await authoritativeClient.handle(query, 'udp');
  assert.ok(response);
  const header = readHeader(new Reader(response));
  assert.equal(header.rcode, RCODE.NOERROR);
  assert.equal(header.aa, true);
  assert.equal(header.rd, false);
  assert.equal(header.ancount, 1);
});

test('recursion is refused for unknown clients and available to explicitly trusted clients', async () => {
  const query = encodeQuery('www.example.test', RR_TYPE.A);
  const trustedAddress = '192.0.2.42';
  assert.ok(client.forwarder);
  const server = new DnsHandler({
    zones: [],
    logger,
    forwarder: client.forwarder,
    recursionAllowedClients: [trustedAddress],
  });

  for (const transport of ['udp', 'tcp'] as const) {
    for (const address of [undefined, '192.0.2.43']) {
      const response = await server.handle(query, transport, address);
      assert.ok(response);
      const header = readHeader(new Reader(response));
      assert.equal(header.rcode, RCODE.REFUSED);
      assert.equal(header.ra, false);
    }

    const response = await server.handle(query, transport, trustedAddress);
    assert.ok(response);
    const header = readHeader(new Reader(response));
    assert.equal(header.rcode, RCODE.NOERROR);
    assert.equal(header.ra, true);
  }
});

test('forwarded answers use a bounded UDP reply and remain available over TCP', async (t) => {
  const name = 'txt.example.test';
  const full = encodeResponse({
    id: 0x1234,
    aa: false,
    rd: true,
    ra: true,
    question: { name, type: RR_TYPE.TXT, cls: QCLASS.IN },
    answers: [{ name, ttl: 60, data: { kind: 'TXT', strings: Array(6).fill('x'.repeat(240)) } }],
  });
  assert.ok(full.length > LIMITS.OUR_UDP);
  const upstream = new Forwarder({ upstreams: [], logger });
  const stub = t.mock.method(upstream, 'forward', async () => full);
  const server = new DnsHandler({ zones: [], logger, forwarder: upstream });

  for (const payloadSize of [undefined, 600, 4096]) {
    const query = encodeQuery(name, RR_TYPE.TXT, { opt: payloadSize ? { payloadSize } : undefined });
    const limit = Math.min(payloadSize ?? LIMITS.DEFAULT_UDP, LIMITS.OUR_UDP);
    const udp = await server.handle(query, 'udp', loopback);
    assert.ok(udp && udp.length <= limit);
    const header = readHeader(new Reader(udp));
    assert.equal(header.tc, true);
    assert.equal(header.ancount, 0);
    assert.equal(header.arcount, payloadSize ? 1 : 0);
    assert.equal(stub.mock.calls.at(-1)?.arguments[1], limit);
  }

  const tcp = await server.handle(encodeQuery(name, RR_TYPE.TXT), 'tcp', loopback);
  assert.deepEqual(tcp, full);
  assert.equal(stub.mock.calls.at(-1)?.arguments[1], undefined);
});

test('forwarded NXDOMAIN keeps the rcode and authority', async () => {
  const response = await client.handle(encodeQuery('missing.example.test', RR_TYPE.A), 'udp', loopback);
  assert.ok(response);
  const header = readHeader(new Reader(response));
  assert.equal(header.rcode, RCODE.NXDOMAIN);
  assert.equal(header.nscount, 1);
});

test('forwarded EDNS responses keep OPT when the client sent OPT', async () => {
  const response = await client.handle(
    encodeQuery('www.example.test', RR_TYPE.A, { opt: { payloadSize: 1232 } }),
    'udp',
    loopback,
  );
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).arcount, 1);
});

test('forwarded requests only use EDNS upstream when the client used it', async () => {
  const observed: number[] = [];
  const observe = (message: Buffer): void => {
    observed.push(readHeader(new Reader(message)).arcount);
  };
  upstream.on('message', observe);
  try {
    const forwarder = new Forwarder({ upstreams: [{ address: loopback, port: upstreamPort }], logger });
    for (const payloadSize of [undefined, 1232]) {
      const request = encodeQuery('www.example.test', RR_TYPE.A, {
        opt: payloadSize === undefined ? undefined : { payloadSize },
      });
      const response = await forwarder.forward(request, payloadSize ?? 512);
      assert.ok(response);
      assert.equal(readHeader(new Reader(response)).arcount, payloadSize === undefined ? 0 : 1);
    }
    assert.deepEqual(observed, [0, 1]);
  } finally {
    upstream.off('message', observe);
  }
});

test('no answer from upstream becomes SERVFAIL', async () => {
  const deadForwarder = new Forwarder({
    upstreams: [{ address: '127.0.0.1', port: 1 }], // nothing listens here
    logger,
    timeoutMs: 200,
  });
  const deadClient = new DnsHandler({ zones: [], logger, forwarder: deadForwarder });
  const response = await deadClient.handle(encodeQuery('www.example.test', RR_TYPE.A), 'udp', loopback);
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).rcode, RCODE.SERVFAIL);
});

test('warm cache restores IDs, isolates EDNS and transport, and respects recursion access', async () => {
  const forwarder = new Forwarder({ upstreams: [{ address: loopback, port: upstreamPort }], logger });
  const handler = new DnsHandler({ zones: [], logger, forwarder });
  const query = encodeQuery('www.example.test', RR_TYPE.A);
  await handler.handle(query, 'udp', loopback);
  query.writeUInt16BE(999);
  const hit = await handler.handle(query, 'udp', loopback);
  assert.ok(hit);
  assert.equal(hit.readUInt16BE(), 999);
  assert.equal(readHeader(new Reader(hit)).arcount, 0);
  const denied = await handler.handle(query, 'udp', '192.0.2.1');
  assert.equal(readHeader(new Reader(denied!)).rcode, RCODE.REFUSED);
  await handler.handle(query, 'tcp', loopback);
  const edns = encodeQuery('www.example.test', RR_TYPE.A, { opt: { payloadSize: 512 } });
  const response = await handler.handle(edns, 'udp', loopback);
  assert.equal(readHeader(new Reader(response!)).arcount, 1);
  assert.equal(forwarder.cache.misses, 3);
  assert.equal(forwarder.cache.hits, 1);
});
