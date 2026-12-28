import { ResponseCache } from './cache.ts';
import { randomInt } from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';
import { LIMITS, RR_TYPE } from '../dns/constants.ts';
import { encodeQuery, parseQuery, readHeader, readQuestion, readRecord } from '../dns/message.ts';
import { normalizeName } from '../dns/name.ts';
import { Reader } from '../dns/reader.ts';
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
    if (hit) return parsed.opt ? hit : stripOpt(hit);

    const id = randomInt(0, 0x10000);
    const upstreamQuery = encodeQuery(parsed.question.name, parsed.question.type, {
      id,
      rd: true,
      cls: parsed.question.cls,
      opt: { payloadSize: udpLimit ?? LIMITS.OUR_UDP },
    });

    for (const upstream of this.upstreams) {
      const port = upstream.port ?? 53;
      let response = await this.queryUdp(upstream.address, port, upstreamQuery);
      if (!response || !this.matches(response, id, parsed.question.name, parsed.question.type, parsed.question.cls)) {
        continue;
      }

      // Pass truncation on to a UDP client. A TCP client can accept the full answer.
      if (udpLimit === undefined && readHeader(new Reader(response)).tc) {
        const tcpResponse = await this.queryTcp(upstream.address, port, upstreamQuery);
        if (
          tcpResponse &&
          this.matches(tcpResponse, id, parsed.question.name, parsed.question.type, parsed.question.cls)
        ) {
          response = tcpResponse;
        }
      }

      const out = Buffer.from(response);
      out.writeUInt16BE(parsed.header.id, 0);
      // Advertise recursion from the client's perspective: we did the work by
      // forwarding, and RD must echo what the client actually asked for.
      let flags = out.readUInt16BE(2);
      flags = (flags & ~0x0100) | (parsed.header.rd ? 0x0100 : 0) | 0x0080;
      out.writeUInt16BE(flags, 2);

      if (key && out.length <= (udpLimit ?? LIMITS.MAX_MESSAGE)) this.cache.put(key, out);
      return parsed.opt ? out : stripOpt(out);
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

  private queryUdp(address: string, port: number, message: Buffer): Promise<Buffer | null> {
    return new Promise((resolve) => {
      const socket = dgram.createSocket('udp4');
      let done = false;
      const finish = (value: Buffer | null): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          // already closed
        }
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), this.timeoutMs);
      socket.once('message', (response) => finish(response));
      socket.once('error', () => finish(null));
      // A connected UDP socket makes the OS drop datagrams from any address
      // other than the upstream, preventing off-path response injection.
      socket.connect(port, address, () => {
        socket.send(message, (error) => {
          if (error) finish(null);
        });
      });
    });
  }

  private queryTcp(address: string, port: number, message: Buffer): Promise<Buffer | null> {
    return new Promise((resolve) => {
      const socket = net.connect(port, address);
      let done = false;
      let buffer = Buffer.alloc(0);
      const finish = (value: Buffer | null): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), this.timeoutMs);
      socket.on('connect', () => {
        const framed = Buffer.alloc(2 + message.length);
        framed.writeUInt16BE(message.length, 0);
        message.copy(framed, 2);
        socket.write(framed);
      });
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length < 2) return;
        const length = buffer.readUInt16BE(0);
        if (buffer.length >= 2 + length) finish(buffer.subarray(2, 2 + length));
      });
      socket.on('error', () => finish(null));
    });
  }
}

/**
 * Remove a trailing OPT pseudo-record from a forwarded response when the
 * original client did not use EDNS (we always add OPT upstream).
 */
function stripOpt(message: Buffer): Buffer {
  try {
    const r = new Reader(message);
    const header = readHeader(r);
    if (header.qdcount !== 1) return message;
    readQuestion(r);
    for (let i = 0; i < header.ancount + header.nscount; i++) readRecord(r);
    let optStart = -1;
    for (let i = 0; i < header.arcount; i++) {
      const start = r.pos;
      const record = readRecord(r);
      if (record.type === RR_TYPE.OPT) {
        if (i !== header.arcount - 1) return message;
        optStart = start;
      }
    }
    if (optStart === -1 || r.pos !== message.length) return message;
    const out = Buffer.from(message.subarray(0, optStart));
    out.writeUInt16BE(header.arcount - 1, 10);
    return out;
  } catch {
    return message;
  }
}
