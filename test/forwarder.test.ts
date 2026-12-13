import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { DnsHandler } from '../src/server/handler.ts';
import { startUdpServer } from '../src/server/udp.ts';
import { loadZone } from '../src/store/loader.ts';
import { Forwarder } from '../src/resolver/forwarder.ts';
import { encodeQuery, readHeader, readQuestion, readRecord } from '../src/dns/message.ts';
import { Reader } from '../src/dns/reader.ts';
import { createLogger } from '../src/util/log.ts';
import { RCODE, RR_TYPE } from '../src/dns/constants.ts';

const logger = createLogger('error');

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
  const response = await client.handle(encodeQuery('www.example.test', RR_TYPE.A, { id: 0x4242 }), 'udp');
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

test('forwarded NXDOMAIN keeps the rcode and authority', async () => {
  const response = await client.handle(encodeQuery('missing.example.test', RR_TYPE.A), 'udp');
  assert.ok(response);
  const header = readHeader(new Reader(response));
  assert.equal(header.rcode, RCODE.NXDOMAIN);
  assert.equal(header.nscount, 1);
});

test('forwarded EDNS responses keep OPT when the client sent OPT', async () => {
  const response = await client.handle(
    encodeQuery('www.example.test', RR_TYPE.A, { opt: { payloadSize: 1232 } }),
    'udp',
  );
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).arcount, 1);
});

test('no answer from upstream becomes SERVFAIL', async () => {
  const deadForwarder = new Forwarder({
    upstreams: [{ address: '127.0.0.1', port: 1 }], // nothing listens here
    logger,
    timeoutMs: 200,
  });
  const deadClient = new DnsHandler({ zones: [], logger, forwarder: deadForwarder });
  const response = await deadClient.handle(encodeQuery('www.example.test', RR_TYPE.A), 'udp');
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).rcode, RCODE.SERVFAIL);
});
