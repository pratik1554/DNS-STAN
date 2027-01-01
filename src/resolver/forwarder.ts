import { ResponseCache } from './cache.ts';
import { randomInt } from 'node:crypto';
import { LIMITS, RR_TYPE } from '../dns/constants.ts';
import { encodeQuery, parseQuery, readHeader, readQuestion, readRecord } from '../dns/message.ts';
import { normalizeName } from '../dns/name.ts';
import { Reader } from '../dns/reader.ts';
import { exchangeDatagram } from '../server/datagram.ts';
import { exchangeTcp } from '../server/tcp-client.ts';
import type { Logger } from '../util/log.ts';

export interface Upstream {
  address: string;
  port?: number;
}

export interface ForwarderOptions {
  upstreams: Upstream[];
  logger: Logger;
  timeoutMs?: number;
  cacheEntries?: number;
}

/**
 * Stub-resolver forwarder.
 *
 * Out-of-zone queries are re-encoded with a fresh random ID (and sent from a
 * fresh random source port, since each request opens its own socket), then the
 * upstream response is validated and the original ID restored.
 */
export class Forwarder {
  upstreams: Upstream[];
  logger: Logger;
  timeoutMs: number;
  readonly cache: ResponseCache;

  constructor(options: ForwarderOptions) {
    this.cache = new ResponseCache(options.cacheEntries);
    this.upstreams = options.upstreams;
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? 2000;
  }

  async forward(query: Buffer, udpLimit?: number): Promise<Buffer | null> {
    let parsed;
    try {
      parsed = parseQuery(query);
    } catch {
      return null;
    }

    // Include transport budget and all client bytes except the transaction ID.
    const key = query.length <= 512 && !parsed.opt?.options.length
      ? String(udpLimit ?? 'tcp') + '/' + query.toString('base64', 2)
      : null;
    const hit = key && this.cache.get(key, parsed.header.id);
    if (hit) return hit;

    const id = randomInt(0, 0x10000);
    const upstreamQuery = encodeQuery(parsed.question.name, parsed.question.type, {
      id,
      rd: true,
      cls: parsed.question.cls,
      opt: parsed.opt ? { payloadSize: udpLimit ?? LIMITS.OUR_UDP, doFlag: parsed.opt.doFlag } : undefined,
    });

    for (const upstream of this.upstreams) {
      const port = upstream.port ?? 53;
      let response = await exchangeDatagram(upstream.address, port, upstreamQuery, this.timeoutMs).catch(() => null);
      if (!response || !this.matches(response, id, parsed.question.name, parsed.question.type, parsed.question.cls)) {
        continue;
      }

      // Pass truncation on to a UDP client. A TCP client can accept the full answer.
      if (udpLimit === undefined && readHeader(new Reader(response)).tc) {
        const tcpResponse = await exchangeTcp(upstream.address, port, upstreamQuery, this.timeoutMs).catch(() => null);
        if (
          tcpResponse &&
          this.matches(tcpResponse, id, parsed.question.name, parsed.question.type, parsed.question.cls)
        ) {
          response = tcpResponse;
        }
      }

      if (!parsed.opt && !isLegacyResponse(response)) continue;
      const out = Buffer.from(response);
      out.writeUInt16BE(parsed.header.id, 0);
      // Advertise recursion from the client's perspective: we did the work by
      // forwarding, and RD must echo what the client actually asked for.
      let flags = out.readUInt16BE(2);
      flags = (flags & ~0x0100) | (parsed.header.rd ? 0x0100 : 0) | 0x0080;
      out.writeUInt16BE(flags, 2);

      if (key && out.length <= (udpLimit ?? LIMITS.MAX_MESSAGE)) this.cache.put(key, out);
      return out;
    }

    return null;
  }

  private matches(response: Buffer, id: number, name: string, type: number, cls: number): boolean {
    try {
      const r = new Reader(response);
      const header = readHeader(r);
      if (header.id !== id || !header.qr || header.qdcount !== 1) return false;
      const question = readQuestion(r);
      return (
        normalizeName(question.name) === normalizeName(name) &&
        question.type === type &&
        question.cls === cls
      );
    } catch {
      return false;
    }
  }
}

/**
 * A legacy query never asks the upstream for EDNS. If an upstream sends an
 * unsolicited OPT anyway, skip the reply rather than shift compression offsets.
 */
function isLegacyResponse(message: Buffer): boolean {
  try {
    if (message.readUInt16BE(10) === 0) return true;
    const r = new Reader(message);
    const header = readHeader(r);
    readQuestion(r);
    for (let i = 0; i < header.ancount + header.nscount + header.arcount; i++) {
      if (readRecord(r).type === RR_TYPE.OPT) return false;
    }
    return r.remaining === 0;
  } catch {
    return false;
  }
}
