import { cpus, platform, arch } from 'node:os';
import { encodeQuery } from '../src/dns/message.ts';
import { RR_TYPE, RCODE } from '../src/dns/constants.ts';
import { DnsHandler } from '../src/server/handler.ts';
import { createLogger } from '../src/util/log.ts';
import { loadZone } from '../src/store/loader.ts';
import { Forwarder } from '../src/resolver/forwarder.ts';
import { startUdpServer } from '../src/server/udp.ts';

const iterations = Number(process.argv[2] ?? 20000);
if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000000) {
  throw new Error('Use 1 to 1000000 iterations');
}
const logger = createLogger('error');
const address = '127.0.0.1';
const local = new DnsHandler({ logger, zones: [loadZone('example.test', 'zones/example.test.zone')] });
const results = [];

async function measure(handler: DnsHandler, name: string, expected: number) {
  const query = encodeQuery(name, RR_TYPE.A);
  const samples = new Float64Array(iterations);
  const run = async (i: number) => {
    query.writeUInt16BE(i & 65535);
    const reply = await handler.handle(query, 'udp', address);
    if (!reply || (reply[3] & 15) !== expected || reply.readUInt16BE() !== (i & 65535) ||
        (expected === RCODE.NOERROR && !reply.readUInt16BE(6))) throw new Error('Unexpected reply');
  };
  for (let i = 0; i < 2000; i++) await run(i);
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    await run(i);
    samples[i] = (performance.now() - t) * 1000;
  }
  const elapsed = performance.now() - start;
  samples.sort();
  const us = (p: number) => Number(samples[Math.ceil(iterations * p) - 1].toFixed(2));
  return { name, path: handler === local ? 'local' : 'cached', qps: Math.round(iterations * 1000 / elapsed),
    p50_us: us(.5), p95_us: us(.95), p99_us: us(.99), rss_MiB: +(process.memoryUsage.rss() / 1048576).toFixed(1) };
}

for (const name of ['www', 'alias', 'missing']) {
  results.push(await measure(local, name + '.example.test', name === 'missing' ? RCODE.NXDOMAIN : RCODE.NOERROR));
}
const upstream = await startUdpServer(local, { address, port: 0 }, logger);
try {
  const forwarder = new Forwarder({ logger, upstreams: [{ address, port: upstream.address().port }] });
  const client = new DnsHandler({ logger, zones: [], forwarder });
  results.push(await measure(client, 'www.example.test', RCODE.NOERROR));
  if (forwarder.cache.hits < iterations) throw new Error('Cache did not stay warm');
} finally {
  upstream.close();
}
console.log(JSON.stringify({ node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
  iterations, warmup: 2000, results }, null, 2));
