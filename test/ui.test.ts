import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type dgram from 'node:dgram';
import http from 'node:http';
import net from 'node:net';
import { DnsHandler } from '../src/server/handler.ts';
import { startUdpServer } from '../src/server/udp.ts';
import { startUiServer, localQueryAddress, parseDnsResponse } from '../src/ui/server.ts';
import { RCODE } from '../src/dns/constants.ts';
import { encodeResponse } from '../src/dns/message.ts';
import { loadZone } from '../src/store/loader.ts';
import { createLogger } from '../src/util/log.ts';

const logger = createLogger('error');
let dnsServer: dgram.Socket;
let uiServer: http.Server;
let uiPort: number;

before(async () => {
  const handler = new DnsHandler({
    zones: [loadZone('example.test', 'zones/example.test.zone')],
    logger,
  });
  dnsServer = await startUdpServer(handler, { address: '127.0.0.1', port: 0 }, logger);
  const dnsPort = (dnsServer.address() as { port: number }).port;

  uiServer = await startUiServer({
    handler,
    address: '127.0.0.1',
    port: 0,
    dnsAddress: '127.0.0.1',
    dnsPort,
    logger,
  });
  uiPort = (uiServer.address() as { port: number }).port;
});

after(() => {
  dnsServer.close();
  uiServer.closeAllConnections?.();
  uiServer.close();
});

function rawRequest(
  host: string,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: uiPort,
        path,
        method: init.method ?? 'GET',
        headers: { host, ...init.headers },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end(init.body);
  });
}

test('wildcard bind addresses are queried via loopback', () => {
  assert.equal(localQueryAddress('0.0.0.0'), '127.0.0.1');
  assert.equal(localQueryAddress('::'), '::1');
  assert.equal(localQueryAddress(''), '127.0.0.1');
  assert.equal(localQueryAddress('127.0.0.1'), '127.0.0.1');
  assert.equal(localQueryAddress('192.0.2.10'), '192.0.2.10');
});

test('the UI decodes the extended response code and intact UTF-8 TXT strings', () => {
  const badvers = encodeResponse({
    id: 1, aa: false, rd: false, rcode: RCODE.BADVERS, opt: { payloadSize: 1232 },
  });
  assert.equal(parseDnsResponse(badvers).rcode, 'BADVERS');
  assert.equal(parseDnsResponse(badvers).additionals[0].ttl, null);

  const message = 'é'.repeat(200);
  const txt = encodeResponse({
    id: 2, aa: true, rd: false,
    answers: [{ name: 'txt.example.test', ttl: 60, data: { kind: 'TXT', strings: [message] } }],
  });
  const decoded = parseDnsResponse(txt);
  assert.equal(decoded.answers[0].data, JSON.stringify('é'.repeat(127)) + ' ' + JSON.stringify('é'.repeat(73)));
});

test('foreign Host headers are rejected (DNS-rebinding defence)', async () => {
  const evil = await rawRequest(`evil.example:${uiPort}`, '/api/status');
  assert.equal(evil.status, 403);

  const evilPost = await rawRequest(`evil.example:${uiPort}`, '/api/query', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: `http://evil.example:${uiPort}`,
    },
    body: JSON.stringify({ name: 'www.example.test', type: 'A' }),
  });
  assert.equal(evilPost.status, 403);
});

test('loopback Host names are accepted', async () => {
  const localhost = await rawRequest(`localhost:${uiPort}`, '/api/status');
  assert.equal(localhost.status, 200);
  const ipv6 = await rawRequest(`[::1]:${uiPort}`, '/api/status');
  assert.equal(ipv6.status, 200);
});

test('duplicate Host headers are rejected', async () => {
  const status = await new Promise<number>((resolve, reject) => {
    const socket = net.connect(uiPort, '127.0.0.1', () => {
      socket.write(
        [
          'GET /api/status HTTP/1.1',
          `Host: 127.0.0.1:${uiPort}`,
          'Host: evil.example',
          'Connection: close',
          '',
          '',
        ].join('\r\n'),
      );
    });
    let head = '';
    socket.on('data', (chunk) => (head += chunk.toString('latin1')));
    socket.on('end', () => resolve(Number((/^HTTP\/1\.1 (\d{3})/.exec(head) ?? [])[1] ?? 0)));
    socket.on('error', reject);
  });
  assert.equal(status, 400);
});

test('UI serves the control panel page with security headers', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /DNS Playground/);
  assert.match(html, /Ask a name/);
  assert.match(html, /Records in this zone/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
  assert.ok(nonce);
  assert.ok(html.includes('<script nonce="' + nonce + '">'));
  assert.ok(!html.includes('__CSP_NONCE__'));
});

test('status API reports zones and record count', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/status`);
  const data = await res.json();
  assert.equal(data.status, 'running');
  assert.deepEqual(data.zones, ['example.test']);
  assert.ok(data.recordCount > 0);
});

test('zones API lists records', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/zones`);
  const zones = await res.json();
  assert.equal(zones.length, 1);
  assert.equal(zones[0].origin, 'example.test');
  assert.ok(zones[0].records.some((record: { name: string }) => record.name === 'www.example.test'));
});

test('query API returns a decoded answer', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'www.example.test', type: 'A', transport: 'udp', edns: true }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.rcode, 'NOERROR');
  assert.equal(data.flags.aa, true);
  assert.equal(data.answers.length, 1);
  assert.equal(data.answers[0].data, '127.0.0.1');
  assert.ok(data.additionals.some((record: { type: string }) => record.type === 'OPT'));
});

test('query API reports NXDOMAIN as data, not an error', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'nope.example.test', type: 'A', transport: 'udp', edns: false }),
  });
  const data = await res.json();
  assert.equal(data.rcode, 'NXDOMAIN');
  assert.equal(data.answers.length, 0);
  assert.equal(data.authorities[0].type, 'SOA');
});

test('query API rejects bad input', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '', type: 'NOPE', transport: 'udp' }),
  });
  assert.equal(res.status, 400);
});

test('query API gives clear errors for invalid JSON and non-object bodies', async () => {
  for (const [body, error] of [['{', 'Invalid JSON.'], ['null', 'Send a JSON object.']]) {
    const response = await rawRequest('localhost:' + uiPort, '/api/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(response.body), { error });
  }
});

test('query API rejects non-JSON content types (CSRF mitigation)', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/query`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ name: 'www.example.test', type: 'A' }),
  });
  assert.equal(res.status, 415);
});

test('query API rejects cross-origin requests', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ name: 'www.example.test', type: 'A' }),
  });
  assert.equal(res.status, 403);
});

test('query API rejects oversized bodies with 413', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'x'.repeat(64 * 1024),
  });
  assert.equal(res.status, 413);
});

test('JSON responses also carry security headers', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/status`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('history records UI queries', async () => {
  const res = await fetch(`http://127.0.0.1:${uiPort}/api/history`);
  const history = await res.json();
  assert.ok(history.some((entry: { rcode: string }) => entry.rcode === 'NXDOMAIN'));
  assert.ok(history.some((entry: { name: string }) => entry.name === 'www.example.test'));
});
