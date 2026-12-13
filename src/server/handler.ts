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
}

export type Transport = 'udp' | 'tcp';

export class DnsHandler {
  zones: Zone[];
  logger: Logger;
  forwarder: Forwarder | null;
  recursionAvailable: boolean;

  constructor(options: HandlerOptions) {
    this.zones = options.zones;
    this.logger = options.logger;
    this.forwarder = options.forwarder ?? null;
    this.recursionAvailable = options.recursionAvailable ?? this.forwarder !== null;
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

  async handle(query: Buffer, transport: Transport): Promise<Buffer | null> {
    const started = Date.now();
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

    const respond = (
      rcode: number,
      aa: boolean,
      answers: ZoneRecord[] = [],
      authorities: ZoneRecord[] = [],
      additional: ZoneRecord[] = [],
    ): Buffer =>
      encodeWithLimit(
        {
          id: header.id,
          opcode: header.opcode,
          aa,
          tc: false,
          rd: header.rd,
          ra: this.recursionAvailable,
          rcode,
          question,
          answers,
          authorities,
          additionals: additional,
          opt: opt
            ? { payloadSize: LIMITS.OUR_UDP, version: 0, doFlag: false, options: Buffer.alloc(0) }
            : null,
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
        if (!this.forwarder) return respond(RCODE.REFUSED, false);
        const forwarded = await this.forwarder.forward(query);
        return forwarded ?? respond(RCODE.SERVFAIL, false);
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
          ra: this.recursionAvailable,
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
