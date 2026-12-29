import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { LIMITS, RR_TYPE } from '../dns/constants.ts';
import { readHeader, readQuestion, readRecord } from '../dns/message.ts';
import { Reader } from '../dns/reader.ts';
import type { DnsHandler, Transport } from './handler.ts';

const bounds = [0.0001, 0.001, 0.01, 0.1, 1, 5, Infinity];

function responseRcode(response: Buffer): number {
  const low = response[3] & 0xf;
  if (response.length < LIMITS.HEADER || response.readUInt16BE(10) === 0) return low;

  // OPT carries the high eight bits. A malformed upstream reply must not break metrics.
  try {
    const reader = new Reader(response);
    const header = readHeader(reader);
    for (let i = 0; i < header.qdcount; i++) readQuestion(reader);
    for (let i = 0; i < header.ancount + header.nscount; i++) readRecord(reader);
    for (let i = 0; i < header.arcount; i++) {
      const record = readRecord(reader);
      if (record.type === RR_TYPE.OPT && !record.name) return low | ((record.ttl >>> 24) << 4);
    }
  } catch {
    return low;
  }
  return low;
}

export class Metrics {
  udpRejected = 0;
  private counts = { udp: 0, tcp: 0 };
  private rcodes = new Map<string, number>();
  private buckets = bounds.map(() => 0);
  private seconds = 0;

  observe(transport: Transport, response: Buffer | null, seconds: number): void {
    this.counts[transport]++;
    const code = response ? String(responseRcode(response)) : 'dropped';
    this.rcodes.set(code, (this.rcodes.get(code) ?? 0) + 1);
    this.seconds += seconds;
    bounds.forEach((bound, i) => {
      if (seconds <= bound) this.buckets[i]++;
    });
  }

  render(handler: DnsHandler): string {
    const cache = handler.forwarder?.cache;
    const latency = 'dns_handler_duration_seconds';
    const lines = [
      '# TYPE dns_queries_total counter',
      ...Object.entries(this.counts).map(([transport, n]) => `dns_queries_total{transport="${transport}"} ${n}`),
      '# TYPE dns_responses_total counter',
      ...Array.from(this.rcodes, ([code, n]) => `dns_responses_total{rcode="${code}"} ${n}`),
      '# TYPE dns_udp_rejected_total counter',
      `dns_udp_rejected_total ${this.udpRejected}`,
      '# TYPE dns_cache_hits_total counter',
      `dns_cache_hits_total ${cache?.hits ?? 0}`,
      '# TYPE dns_cache_misses_total counter',
      `dns_cache_misses_total ${cache?.misses ?? 0}`,
      '# TYPE dns_cache_entries gauge',
      `dns_cache_entries ${cache?.size ?? 0}`,
      '# TYPE process_resident_memory_bytes gauge',
      `process_resident_memory_bytes ${process.memoryUsage.rss()}`,
      `# TYPE ${latency} histogram`,
      ...bounds.map((b, i) => `${latency}_bucket{le="${b === Infinity ? '+Inf' : b}"} ${this.buckets[i]}`),
      `${latency}_sum ${this.seconds}`,
      `${latency}_count ${this.counts.udp + this.counts.tcp}`,
    ];
    return lines.join('\n') + '\n';
  }
}

export async function startMetricsServer(handler: DnsHandler, address: string, port: number): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url !== '/metrics' || req.method !== 'GET') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
    res.end(handler.metrics.render(handler));
  });
  server.listen(port, address);
  await once(server, 'listening');
  return server;
}
