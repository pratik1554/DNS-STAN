import { randomBytes, randomInt } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { LIMITS, RR_TYPE, RR_TYPE_BY_NAME } from '../dns/constants.ts';
import { DnsError } from '../dns/errors.ts';
import { encodeQuery, readHeader, readQuestion } from '../dns/message.ts';
import { readName } from '../dns/name.ts';
import { Reader } from '../dns/reader.ts';
import { formatIPv4, formatIPv6, rrTypeName } from '../dns/rdata.ts';
import { HTML } from './page.ts';
import { exchangeDatagram } from '../server/datagram.ts';
import type { DnsHandler } from '../server/handler.ts';
import type { Logger } from '../util/log.ts';

export interface UiOptions {
  handler: DnsHandler;
  address: string;
  port: number;
  dnsAddress: string;
  dnsPort: number;
  logger: Logger;
  /** Extra Host header names accepted when this UI is reached over a LAN. */
  allowedHosts?: string[];
}

interface HistoryEntry {
  time: string;
  name: string;
  type: string;
  transport: string;
  rcode: string;
  answers: number;
}

const RCODE_NAMES: Record<number, string> = {
  0: 'NOERROR',
  1: 'FORMERR',
  2: 'SERVFAIL',
  3: 'NXDOMAIN',
  4: 'NOTIMP',
  5: 'REFUSED',
  16: 'BADVERS',
};

const TYPE_BY_NAME: Record<string, number> = {
  ...RR_TYPE_BY_NAME,
  ANY: RR_TYPE.ANY,
};

// ---------------------------------------------------------------------------
// Response decoding (for display in the UI; handles compression correctly)
// ---------------------------------------------------------------------------

function decodeRdataText(
  message: Buffer,
  type: number,
  cls: number,
  ttl: number,
  start: number,
  length: number,
): string {
  const end = start + length;
  const sub = new Reader(message, start, end, LIMITS.HEADER);
  try {
    switch (type) {
      case RR_TYPE.A:
        return formatIPv4(sub.bytes(4));
      case RR_TYPE.AAAA:
        return formatIPv6(sub.bytes(16));
      case RR_TYPE.CNAME:
      case RR_TYPE.NS:
        return readName(sub);
      case RR_TYPE.MX:
        return sub.u16() + ' ' + readName(sub);
      case RR_TYPE.TXT: {
        const parts: string[] = [];
        while (sub.pos < end) {
          const len = sub.u8();
          parts.push(sub.bytes(len).toString('utf8'));
        }
        return parts.map((part) => JSON.stringify(part)).join(' ');
      }
      case RR_TYPE.SOA: {
        const mname = readName(sub);
        const rname = readName(sub);
        return [mname, rname, sub.u32(), sub.u32(), sub.u32(), sub.u32(), sub.u32()].join(' ');
      }
      case RR_TYPE.SRV:
        return [sub.u16(), sub.u16(), sub.u16(), readName(sub)].join(' ');
      case RR_TYPE.OPT:
        return 'EDNS(' + ((ttl >>> 16) & 0xff) + ') · payload ' + cls + ' bytes';
      default:
        return message.subarray(start, end).toString('hex');
    }
  } catch {
    return message.subarray(start, end).toString('hex');
  }
}

export function parseDnsResponse(message: Buffer) {
  const r = new Reader(message);
  const header = readHeader(r);
  const questions = [];
  for (let i = 0; i < header.qdcount; i++) {
    const question = readQuestion(r);
    questions.push({
      name: question.name,
      type: rrTypeName(question.type),
      class: question.cls,
    });
  }

  let rcode = header.rcode;
  const readSection = (count: number, additional = false) => {
    const records = [];
    for (let i = 0; i < count; i++) {
      const name = readName(r);
      const type = r.u16();
      const cls = r.u16();
      const ttl = r.u32();
      if (additional && type === RR_TYPE.OPT && name === '') {
        rcode = header.rcode | ((ttl >>> 24) << 4);
      }
      const length = r.u16();
      const start = r.pos;
      const text = decodeRdataText(message, type, cls, ttl, start, length);
      r.skip(length);
      records.push({ name, type: rrTypeName(type), ttl, data: text });
    }
    return records;
  };

  const answers = readSection(header.ancount);
  const authorities = readSection(header.nscount);
  const additionals = readSection(header.arcount, true);
  return {
    id: header.id,
    rcode: RCODE_NAMES[rcode] ?? String(rcode),
    flags: {
      qr: header.qr,
      aa: header.aa,
      tc: header.tc,
      rd: header.rd,
      ra: header.ra,
      opcode: header.opcode,
    },
    questions,
    answers,
    authorities,
    additionals,
    size: message.length,
  };
}

// ---------------------------------------------------------------------------
// DNS client used by the UI query tester (UDP + TCP, strict timeouts)
// ---------------------------------------------------------------------------

function queryTcp(address: string, port: number, message: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, address);
    let done = false;
    let buffer = Buffer.alloc(0);
    const finish = (error: Error | null, value?: Buffer): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve(value as Buffer);
    };
    const timer = setTimeout(() => finish(new Error('DNS query timed out after 2s')), 2000);
    socket.on('connect', () => {
      const framed = Buffer.alloc(2 + message.length);
      framed.writeUInt16BE(message.length, 0);
      message.copy(framed, 2);
      socket.write(framed);
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length >= 2 && buffer.length >= 2 + buffer.readUInt16BE(0)) {
        finish(null, buffer.subarray(2, 2 + buffer.readUInt16BE(0)));
      }
    });
    socket.on('error', (error) => finish(error));
  });
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const BODY_LIMIT = 16384;

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
};

class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/**
 * Parse a Host header into a bare lowercase hostname. Returns null for
 * anything that is not a plain `host[:port]` (paths, credentials, etc.).
 */
function normalizeHostHeader(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL('http://' + value);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    let host = url.hostname.toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    return host || null;
  } catch {
    return null;
  }
}

function sendJson(res: http.ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return; // stop buffering; the request is already rejected
      bytes += chunk.length;
      if (bytes > BODY_LIMIT) {
        tooLarge = true;
        chunks.length = 0;
        reject(new HttpError(413, 'request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks, bytes).toString('utf8'));
    });
    req.on('error', reject);
  });
}

async function readQueryBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBody(req);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Send a JSON object.');
  }
  return value as Record<string, unknown>;
}

/**
 * Query a wildcard DNS listener through the matching loopback address.
 */
export function localQueryAddress(address: string): string {
  if (address === '::') return '::1';
  return address === '0.0.0.0' || address === '' ? '127.0.0.1' : address;
}

export function startUiServer(options: UiOptions): Promise<http.Server> {
  const startedAt = Date.now();
  const history: HistoryEntry[] = [];

  // DNS-rebinding defence: a page on evil.example can rebind that name to
  // 127.0.0.1, making Origin and Host agree. Only accept Host names this
  // server is actually meant to be reached by.
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  const bindHost = normalizeHostHeader(net.isIP(options.address) === 6 ? '[' + options.address + ']' : options.address);
  if (bindHost && bindHost !== '0.0.0.0' && bindHost !== '::') allowedHosts.add(bindHost);
  for (const host of options.allowedHosts ?? []) {
    const normalized = normalizeHostHeader(net.isIP(host) === 6 ? '[' + host + ']' : host);
    if (normalized) allowedHosts.add(normalized);
  }
  const wildcardBind =
    options.address === '0.0.0.0' || options.address === '::' || options.address === '';
  if (wildcardBind && allowedHosts.size === 3) {
    options.logger.warn('UI is bound to all interfaces; until ui.allowedHosts is set only loopback Host names are accepted');
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const path = url.pathname;
        const method = req.method ?? 'GET';

        const requestHost = normalizeHostHeader(req.headers.host);
        const hostHeaderCount = req.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === 'host').length;
        if (hostHeaderCount > 1) {
          sendJson(res, 400, { error: 'Send exactly one Host header.' });
          return;
        }
        if (!requestHost || !allowedHosts.has(requestHost)) {
          sendJson(res, 403, {
            error: 'This Host name is not allowed. Open the UI via 127.0.0.1 or localhost, or add the name to ui.allowedHosts.',
          });
          return;
        }

        if (method === 'GET' && (path === '/' || path === '/index.html')) {
          const nonce = randomBytes(16).toString('base64');
          const csp = [
            "default-src 'none'",
            `script-src 'nonce-${nonce}'`,
            "style-src 'self' 'unsafe-inline'",
            "connect-src 'self'",
            "img-src 'self' data:",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-ancestors 'none'",
          ].join('; ');
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'content-security-policy': csp,
          });
          res.end(HTML.replaceAll('__CSP_NONCE__', nonce));
          return;
        }

        if (method === 'GET' && path === '/api/status') {
          const recordCount = options.handler.zones.reduce(
            (sum, zone) => sum + [...zone.records.values()].reduce((n, list) => n + list.length, 0),
            0,
          );
          sendJson(res, 200, {
            status: 'running',
            dnsAddress: options.dnsAddress,
            dnsPort: options.dnsPort,
            uiPort: options.port,
            zones: options.handler.zones.map((zone) => zone.origin),
            zoneCount: options.handler.zones.length,
            recordCount,
            uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          });
          return;
        }

        if (method === 'GET' && path === '/api/zones') {
          sendJson(res, 200, options.handler.zones.map((zone) => ({
            origin: zone.origin,
            records: [...zone.records.values()].flat().map((record) => ({
              name: record.name,
              ttl: record.ttl,
              type: record.data.kind,
              data: record.data,
            })),
          })));
          return;
        }

        if (method === 'GET' && path === '/api/history') {
          sendJson(res, 200, history);
          return;
        }

        if (method === 'POST' && path === '/api/query') {
          const contentType = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
          if (contentType !== 'application/json') {
            sendJson(res, 415, { error: 'Send JSON with content-type: application/json.' });
            return;
          }

          // Reject cross-origin requests even if a client ignores the
          // content-type requirement (CSRF / DNS-rebinding defence).
          const origin = req.headers.origin;
          if (origin) {
            try {
              const originUrl = new URL(origin);
              if (originUrl.host !== req.headers.host) {
                sendJson(res, 403, { error: 'Cross-origin requests are not allowed.' });
                return;
              }
            } catch {
              sendJson(res, 403, { error: 'Invalid Origin header.' });
              return;
            }
          }

          const body = await readQueryBody(req);
          const name = typeof body.name === 'string' ? body.name.trim() : '';
          const typeName = typeof body.type === 'string' ? body.type.toUpperCase() : 'A';
          const transport = body.transport === 'tcp' ? 'tcp' : 'udp';
          const edns = body.edns === true;
          const qtype = TYPE_BY_NAME[typeName];
          if (name === '') {
            sendJson(res, 400, { error: 'Enter a valid domain name.' });
            return;
          }
          if (qtype === undefined) {
            sendJson(res, 400, { error: 'Unsupported record type: ' + typeName });
            return;
          }
          let query: Buffer;
          try {
            query = encodeQuery(name, qtype, {
              id: randomInt(0, 0x10000),
              rd: body.rd !== false,
              opt: edns ? { payloadSize: LIMITS.OUR_UDP } : undefined,
            });
          } catch (error) {
            if (!(error instanceof DnsError)) throw error;
            throw new HttpError(400, 'Enter a valid domain name.');
          }
          const target = localQueryAddress(options.dnsAddress);
          const responseBuffer =
            transport === 'tcp'
              ? await queryTcp(target, options.dnsPort, query)
              : await exchangeDatagram(target, options.dnsPort, query, 2000);
          const parsed = parseDnsResponse(responseBuffer);
          history.unshift({
            time: new Date().toISOString(),
            name,
            type: typeName,
            transport: transport.toUpperCase(),
            rcode: parsed.rcode,
            answers: parsed.answers.length,
          });
          if (history.length > 50) history.length = 50;
          sendJson(res, 200, parsed);
          return;
        }

        sendJson(res, 404, { error: 'Not found: ' + path });
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        options.logger.warn('ui request failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        if (!res.headersSent) {
          sendJson(res, status, { error: error instanceof HttpError ? error.message : 'Request failed.' });
        }
      }
    })();
  });

  return new Promise((resolve, reject) => {
    server.on('error', (error) => {
      options.logger.error('ui server error', { error: error.message });
      reject(error);
    });
    server.listen(options.port, options.address, () => resolve(server));
  });
}
