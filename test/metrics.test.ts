import test from 'node:test';
import assert from 'node:assert/strict';
import { startMetricsServer } from '../src/server/metrics.ts';
import { DnsHandler } from '../src/server/handler.ts';
import { createLogger } from '../src/util/log.ts';
import { encodeQuery, encodeResponse } from '../src/dns/message.ts';
import { RCODE } from '../src/dns/constants.ts';

test('Prometheus scrape reports bounded labels, outcomes and cumulative latency', async (t) => {
  const handler = new DnsHandler({ logger: createLogger('error'), zones: [] });
  const server = await startMetricsServer(handler, '127.0.0.1', 0);
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  await handler.handle(encodeQuery('private.test', 1), 'udp');
  await handler.handle(Buffer.alloc(1), 'tcp');
  handler.metrics.observe('udp', encodeResponse({
    id: 1, aa: false, rd: false, rcode: RCODE.BADVERS, opt: { payloadSize: 1232 },
  }), 0.001);
  const response = await fetch(url + '/metrics');
  assert.equal(response.status, 200);
  const body = await response.text();
  for (const line of ['dns_queries_total{transport="udp"} 2', 'dns_queries_total{transport="tcp"} 1',
    'dns_responses_total{rcode="5"} 1', 'dns_responses_total{rcode="dropped"} 1',
    'dns_responses_total{rcode="16"} 1',
    'dns_handler_duration_seconds_bucket{le="+Inf"} 3', 'dns_handler_duration_seconds_count 3']) {
    assert.ok(body.split('\n').includes(line), line);
  }
  assert.ok(!body.includes('private.test'));
  assert.equal((await fetch(url + '/')).status, 404);
});
