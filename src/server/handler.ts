import { Metrics } from './metrics.ts';
import { BlockList, isIP } from 'node:net';
import { LIMITS, QCLASS, RCODE, RR_TYPE } from '../dns/constants.ts';
import { DnsError, DropQuery } from '../dns/errors.ts';
import { encodeResponse, parseQuery, type ParsedQuery } from '../dns/message.ts';
import { isSubdomain, normalizeName } from '../dns/name.ts';
import { lookup } from '../store/lookup.ts';
import type { Zone, ZoneRecord } from '../store/zone.ts';
import type { Forwarder } from '../resolver/forwarder.ts';
import type { Logger } from '../util/log.ts';
import { encodeWithLimit } from './responder.ts';

export interface HandlerOptions {
  zones: Zone[];
  logger: Logger;
  forwarder?: Forwarder;
  recursionAvailable?: boolean;
  recursionAllowedClients?: string[];
}

export type Transport = 'udp' | 'tcp';

export class DnsHandler {
  zones: Zone[];
  logger: Logger;
  forwarder: Forwarder | null;
  recursionAvailable: boolean;
  readonly metrics = new Metrics();
  private readonly recursionClients = new BlockList();

  constructor(options: HandlerOptions) {
    this.zones = options.zones;
    this.logger = options.logger;
    this.forwarder = options.forwarder ?? null;
    this.recursionAvailable = options.recursionAvailable ?? this.forwarder !== null;
    this.recursionClients.addSubnet('127.0.0.0', 8);
    this.recursionClients.addAddress('::1', 'ipv6');
    for (const address of options.recursionAllowedClients ?? []) {
      const family = isIP(address);
      if (family === 0) throw new Error(`Invalid recursion client IP address: ${address}`);
      this.recursionClients.addAddress(address, family === 6 ? 'ipv6' : 'ipv4');
    }
  }

  /** Longest matching origin wins (supports nested zones). */
  findZone(name: string): Zone | null {
    let best: Zone | null = null;
    for (const zone of this.zones) {
      if (!isSubdomain(name, zone.origin)) continue;
      if (!best || zone.origin.length > best.origin.length) best = zone;
    }
    return best;
  }

  async handle(query: Buffer, transport: Transport, clientAddress?: string): Promise<Buffer | null> {
    const start = performance.now();
    const response = await this.resolveQuery(query, transport, clientAddress);
    this.metrics.observe(transport, response, (performance.now() - start) / 1000);
    return response;
  }

  private async resolveQuery(query: Buffer, transport: Transport, clientAddress?: string): Promise<Buffer | null> {
    const started = Date.now();
    const ra =
      this.recursionAvailable &&
      this.forwarder !== null &&
      clientAddress !== undefined &&
      this.recursionClients.check(clientAddress, isIP(clientAddress) === 6 ? 'ipv6' : 'ipv4');
    let parsed: ParsedQuery;

    try {
      parsed = parseQuery(query);
    } catch (error) {
      if (error instanceof DropQuery) return null;
      if (error instanceof DnsError) {
        if (query.length < LIMITS.HEADER) return null;
        const id = query.readUInt16BE(0);
        const flags = query.readUInt16BE(2);
        return encodeResponse({
          id,
          opcode: (flags >> 11) & 0xf,
          aa: false,
          rd: ((flags >> 8) & 1) === 1,
          ra,
          rcode: error.rcode,
          question: null,
        });
      }
      throw error;
    }

    const { header, question, opt } = parsed;
    const limit =
      transport === 'udp'
        ? Math.min(Math.max(opt?.payloadSize ?? LIMITS.DEFAULT_UDP, LIMITS.DEFAULT_UDP), LIMITS.OUR_UDP)
        : LIMITS.MAX_MESSAGE;
    const responseFields = {
      id: header.id,
      opcode: header.opcode,
      rd: header.rd,
      ra,
      question,
      opt: opt ? { payloadSize: LIMITS.OUR_UDP } : null,
    };

    const respond = (
      rcode: number,
      aa: boolean,
      answers: ZoneRecord[] = [],
      authorities: ZoneRecord[] = [],
      additional: ZoneRecord[] = [],
    ): Buffer =>
      encodeWithLimit(
        {
          ...responseFields,
          aa,
          rcode,
          answers,
          authorities,
          additionals: additional,
        },
        limit,
      );

    try {
      if (header.opcode !== 0) return respond(RCODE.NOTIMP, false);
      if (opt && opt.version > 0) return respond(RCODE.BADVERS, false);
      if (question.cls !== QCLASS.IN && question.cls !== QCLASS.ANY) return respond(RCODE.REFUSED, false);
      if (question.type === RR_TYPE.OPT) return respond(RCODE.FORMERR, false);
      if (question.type === RR_TYPE.AXFR || question.type === RR_TYPE.IXFR) {
        return respond(RCODE.REFUSED, false);
      }
      if (question.type === RR_TYPE.TKEY || question.type === RR_TYPE.TSIG) {
        return respond(RCODE.NOTIMP, false);
      }

      const qname = normalizeName(question.name);
      const zone = this.findZone(qname);

      if (!zone) {
        if (!header.rd || !ra || !this.forwarder) return respond(RCODE.REFUSED, false);
        const forwarded = await this.forwarder.forward(query, transport === 'udp' ? limit : undefined);
        if (!forwarded) return respond(RCODE.SERVFAIL, false);
        if (forwarded.length > limit) return encodeResponse({ ...responseFields, aa: false, tc: true });
        return forwarded;
      }

      const result = lookup(zone, qname, question.type);
      return respond(result.rcode, result.aa, result.answers, result.authority, result.additional);
    } catch (error) {
      this.logger.error('query failed', {
        error: error instanceof Error ? error.message : String(error),
        name: question.name,
        type: question.type,
      });
      // The failure may be in echoing this question (a label containing a
      // literal dot re-encodes to an empty label). Answer without it so the
      // client still gets a well-formed SERVFAIL instead of silence.
      try {
        return encodeResponse({
          id: header.id,
          opcode: header.opcode,
          aa: false,
          rd: header.rd,
          ra,
          rcode: RCODE.SERVFAIL,
          question: null,
        });
      } catch {
        return null;
      }
    } finally {
      this.logger.debug('query', {
        name: question.name,
        type: question.type,
        transport,
        ms: Date.now() - started,
      });
    }
  }
}
