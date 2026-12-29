import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import dns from 'node:dns';
import { DnsHandler } from '../src/server/handler.ts';
import { startUdpServer } from '../src/server/udp.ts';
import { startTcpServer } from '../src/server/tcp.ts';
import { loadZone } from '../src/store/loader.ts';
import { lookup } from '../src/store/lookup.ts';
import { parseZoneFile } from '../src/store/zonefile.ts';
import { Zone } from '../src/store/zone.ts';
import { encodeQuery, readHeader, readQuestion, readRecord } from '../src/dns/message.ts';
import { Reader } from '../src/dns/reader.ts';
import { createLogger } from '../src/util/log.ts';
import { RCODE, RR_TYPE } from '../src/dns/constants.ts';

const logger = createLogger('error');
const handler = new DnsHandler({ zones: [loadZone('example.test', 'zones/example.test.zone')], logger });

let udp: dgram.Socket;
let tcp: net.Server;
let port: number;

before(async () => {
  udp = await startUdpServer(handler, { address: '127.0.0.1', port: 0 }, logger);
  port = (udp.address() as { port: number }).port;
  tcp = await startTcpServer(handler, { address: '127.0.0.1', port }, logger);
});

after(() => {
  udp.close();
  tcp.close();
});

function udpQuery(message: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('udp timeout'));
    }, 2000);
    socket.once('message', (response) => {
      clearTimeout(timer);
      socket.close();
      resolve(response);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      socket.close();
      reject(error);
    });
    socket.send(message, port, '127.0.0.1');
  });
}

function tcpQuery(message: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const framed = Buffer.alloc(2 + message.length);
      framed.writeUInt16BE(message.length, 0);
      message.copy(framed, 2);
      socket.write(framed);
    });
    let data = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (data.length >= 2) {
        const length = data.readUInt16BE(0);
        if (data.length >= 2 + length) {
          socket.end();
          resolve(data.subarray(2, 2 + length));
        }
      }
    });
    socket.on('error', reject);
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error('tcp timeout'));
    });
  });
}

test('UDP answers an A record', async () => {
  const response = await udpQuery(encodeQuery('www.example.test', RR_TYPE.A, { id: 11 }));
  const r = new Reader(response);
  const header = readHeader(r);
  assert.equal(header.id, 11);
  assert.equal(header.rcode, RCODE.NOERROR);
  assert.equal(header.aa, true);
  assert.equal(header.ancount, 1);
  readQuestion(r);
  const answer = readRecord(r);
  assert.equal(answer.name, 'www.example.test');
  assert.equal(answer.type, RR_TYPE.A);
  assert.equal(answer.rdata.toString('hex'), '7f000001');
});

test('authoritative lookup refuses a name outside the supplied zone', () => {
  const response = lookup(handler.zones[0], 'elsewhere.test', RR_TYPE.A);
  assert.equal(response.rcode, RCODE.REFUSED);
  assert.equal(response.aa, false);
  assert.deepEqual(response.answers, []);
});

test('an EDNS response echoes the client DO bit', async () => {
  const query = encodeQuery('www.example.test', RR_TYPE.A, { opt: { payloadSize: 1232, doFlag: true } });
  const reader = new Reader(await udpQuery(query));
  const header = readHeader(reader);
  assert.equal(header.ancount, 1);
  assert.equal(header.arcount, 1);
  readQuestion(reader);
  readRecord(reader);
  const opt = readRecord(reader);
  assert.equal(opt.type, RR_TYPE.OPT);
  assert.equal((opt.ttl & 0x8000) !== 0, true);
});

test('UDP returns NXDOMAIN with SOA authority', async () => {
  const response = await udpQuery(encodeQuery('nope.example.test', RR_TYPE.A));
  const r = new Reader(response);
  const header = readHeader(r);
  assert.equal(header.rcode, RCODE.NXDOMAIN);
  assert.equal(header.ancount, 0);
  assert.equal(header.nscount, 1);
  readQuestion(r);
  const soa = readRecord(r);
  assert.equal(soa.type, RR_TYPE.SOA);
});

test('UDP returns REFUSED outside every zone', async () => {
  const response = await udpQuery(encodeQuery('example.org', RR_TYPE.A));
  const header = readHeader(new Reader(response));
  assert.equal(header.rcode, RCODE.REFUSED);
  assert.equal(header.aa, false);
});

test('EDNS query gets an OPT record back', async () => {
  const response = await udpQuery(
    encodeQuery('www.example.test', RR_TYPE.A, { opt: { payloadSize: 1232 } }),
  );
  const header = readHeader(new Reader(response));
  assert.equal(header.arcount, 1);
});

test('TCP carries the same query', async () => {
  const response = await tcpQuery(encodeQuery('alias.example.test', RR_TYPE.A, { id: 77 }));
  const r = new Reader(response);
  const header = readHeader(r);
  assert.equal(header.id, 77);
  assert.equal(header.ancount, 2); // CNAME + A
});

test('c-ares (node:dns) resolves against the server', async () => {
  const resolver = new dns.promises.Resolver();
  resolver.setServers([`127.0.0.1:${port}`]);
  assert.deepEqual(await resolver.resolve4('www.example.test'), ['127.0.0.1']);
  assert.deepEqual(await resolver.resolve4('alias.example.test'), ['127.0.0.1']); // follows CNAME
});

test('c-ares maps rcodes to error codes', async () => {
  const resolver = new dns.promises.Resolver();
  resolver.setServers([`127.0.0.1:${port}`]);
  await assert.rejects(resolver.resolve4('missing.example.test'), { code: 'ENOTFOUND' });
  await assert.rejects(resolver.resolve4('outside.example.org'), { code: 'EREFUSED' });
  await assert.rejects(resolver.resolveMx('www.example.test'), { code: 'ENODATA' });
});

test('UDP truncates oversized answers, TCP does not', async () => {
  const bigZone = new Zone({
    origin: 'big.test',
    records: Array.from({ length: 20 }, (_, index) => ({
      name: 'big.test',
      ttl: 300,
      data: { kind: 'TXT' as const, strings: [`${'x'.repeat(200)}${index}`] },
    })),
  });
  const bigHandler = new DnsHandler({ zones: [bigZone], logger });
  const query = encodeQuery('big.test', RR_TYPE.TXT, { id: 1 });

  const udpResponse = await bigHandler.handle(query, 'udp');
  assert.ok(udpResponse);
  const udpHeader = readHeader(new Reader(udpResponse));
  assert.equal(udpHeader.tc, true);
  assert.ok(udpResponse.length <= 512);

  const tcpResponse = await bigHandler.handle(query, 'tcp');
  assert.ok(tcpResponse);
  const tcpHeader = readHeader(new Reader(tcpResponse));
  assert.equal(tcpHeader.tc, false);
  assert.equal(tcpHeader.ancount, 20);
});

test('malformed query gets FORMERR', async () => {
  const query = encodeQuery('www.example.test', RR_TYPE.A);
  query.writeUInt16BE(0, 4); // QDCOUNT = 0
  const response = await handler.handle(query, 'udp');
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).rcode, RCODE.FORMERR);
});

test('escaped labels from a zone round-trip through authoritative questions and answers', async () => {
  const parsed = parseZoneFile('a\\.b\\\\c IN A 192.0.2.40', 'example.test');
  const zone = new Zone(parsed);
  const escaped = new DnsHandler({ zones: [zone], logger });
  const name = 'A\\.B\\\\C.Example.Test';
  const query = encodeQuery(name, RR_TYPE.A);
  const response = await escaped.handle(query, 'udp');
  assert.ok(response);
  const reader = new Reader(response);
  const header = readHeader(reader);
  assert.equal(header.rcode, RCODE.NOERROR);
  assert.equal(header.ancount, 1);
  assert.equal(readQuestion(reader).name, name);
  assert.deepEqual(response.subarray(12, reader.pos), query.subarray(12));
  assert.equal(readRecord(reader).name, 'a\\.b\\\\c.example.test');
  const differentName = await escaped.handle(encodeQuery('a.b\\\\c.example.test', RR_TYPE.A), 'udp');
  assert.ok(differentName);
  assert.equal(readHeader(new Reader(differentName)).rcode, RCODE.NXDOMAIN);
});

test('an RRset beyond the DNS message limit returns a complete truncated response', async () => {
  const name = 'large.example.test';
  const records = Array.from({ length: 260 }, (_, i) => ({
    name,
    ttl: 300,
    data: { kind: 'TXT' as const, strings: [String(i).padStart(3, '0') + 'x'.repeat(252)] },
  }));
  const zone = new Zone({ origin: 'example.test', records });
  const large = new DnsHandler({ zones: [zone], logger });
  for (const transport of ['udp', 'tcp'] as const) {
    const query = encodeQuery(name, RR_TYPE.TXT, { opt: { payloadSize: 1232 } });
    const response = await large.handle(query, transport);
    assert.ok(response && response.length <= 1232);
    const reader = new Reader(response);
    const header = readHeader(reader);
    assert.equal(header.rcode, RCODE.NOERROR);
    assert.equal(header.tc, true);
    assert.equal(header.ancount, 0);
    assert.equal(header.arcount, 1);
    assert.equal(readQuestion(reader).name, name);
  }
});

test('non-query opcode gets NOTIMP', async () => {
  const query = encodeQuery('www.example.test', RR_TYPE.A);
  query.writeUInt16BE((2 << 11) | (1 << 8), 2); // opcode STATUS
  const response = await handler.handle(query, 'udp');
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).rcode, RCODE.NOTIMP);
});

test('CHAOS class gets REFUSED', async () => {
  const response = await handler.handle(
    encodeQuery('version.bind', RR_TYPE.TXT, { cls: 3 }),
    'udp',
  );
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).rcode, RCODE.REFUSED);
});

test('AXFR is refused', async () => {
  const response = await handler.handle(encodeQuery('example.test', RR_TYPE.AXFR), 'tcp');
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).rcode, RCODE.REFUSED);
});
