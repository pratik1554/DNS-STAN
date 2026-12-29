import test from 'node:test';
import assert from 'node:assert/strict';
import { RCODE, RR_TYPE } from '../src/dns/constants.ts';
import { encodeQuery, readHeader } from '../src/dns/message.ts';
import { Reader } from '../src/dns/reader.ts';
import { Forwarder } from '../src/resolver/forwarder.ts';
import { DnsHandler } from '../src/server/handler.ts';
import { startUdpServer } from '../src/server/udp.ts';
import { loadZone } from '../src/store/loader.ts';
import { startUiServer } from '../src/ui/server.ts';
import { createLogger } from '../src/util/log.ts';

test('IPv6 loopback works for UDP listeners, forwarding, and the dashboard', async (t) => {
  const logger = createLogger('error');
  const handler = new DnsHandler({ zones: [loadZone('example.test', 'zones/example.test.zone')], logger });
  const dns = await startUdpServer(handler, { address: '::', port: 0 }, logger).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EAFNOSUPPORT' && error.code !== 'EADDRNOTAVAIL') throw error;
    t.skip('IPv6 networking is unavailable on this host');
    return null;
  });
  if (!dns) return;
  t.after(() => dns.close());
  const dnsPort = dns.address().port;
  const forwarder = new Forwarder({ upstreams: [{ address: '::1', port: dnsPort }], logger });
  const client = new DnsHandler({ zones: [], logger, forwarder });
  const response = await client.handle(encodeQuery('www.example.test', RR_TYPE.A), 'udp', '::1');
  assert.ok(response);
  assert.equal(readHeader(new Reader(response)).rcode, RCODE.NOERROR);

  const ui = await startUiServer({
    handler, address: '127.0.0.1', port: 0, dnsAddress: '::', dnsPort, logger,
  });
  t.after(() => {
    ui.closeAllConnections();
    ui.close();
  });
  const endpoint = ui.address();
  assert.ok(endpoint && typeof endpoint !== 'string');
  const result = await fetch('http://127.0.0.1:' + endpoint.port + '/api/query', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'www.example.test', type: 'A' }),
  });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).rcode, 'NOERROR');
});
