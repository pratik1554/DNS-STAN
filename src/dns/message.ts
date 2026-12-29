import { LIMITS, QCLASS, RCODE, RR_TYPE } from './constants.ts';
import { DnsError, DropQuery, MessageTooLargeError } from './errors.ts';
import { readName } from './name.ts';
import { Reader } from './reader.ts';
import { rrTypeOf, writeRdata, type RRData } from './rdata.ts';
import { Writer } from './writer.ts';

export interface DnsHeader {
  id: number;
  qr: boolean;
  opcode: number;
  aa: boolean;
  tc: boolean;
  rd: boolean;
  ra: boolean;
  z: number;
  rcode: number;
  qdcount: number;
  ancount: number;
  nscount: number;
  arcount: number;
}

export interface Question {
  name: string;
  type: number;
  cls: number;
}

export interface ResourceRecord {
  name: string;
  ttl: number;
  data: RRData;
}

export interface OptRecord {
  payloadSize: number;
  extRcode: number;
  version: number;
  doFlag: boolean;
  z: number;
  options: Buffer;
}

export interface ParsedQuery {
  header: DnsHeader;
  question: Question;
  opt: OptRecord | null;
}

export interface RawRecord {
  name: string;
  type: number;
  cls: number;
  ttl: number;
  rdata: Buffer;
}

export function readHeader(r: Reader): DnsHeader {
  const id = r.u16();
  const flags = r.u16();
  const header = {
    id,
    qr: ((flags >> 15) & 1) === 1,
    opcode: (flags >> 11) & 0xf,
    aa: ((flags >> 10) & 1) === 1,
    tc: ((flags >> 9) & 1) === 1,
    rd: ((flags >> 8) & 1) === 1,
    ra: ((flags >> 7) & 1) === 1,
    z: (flags >> 4) & 0x7,
    rcode: flags & 0xf,
    qdcount: r.u16(),
    ancount: r.u16(),
    nscount: r.u16(),
    arcount: r.u16(),
  };
  r.minNameOffset = r.pos;
  return header;
}

export function readQuestion(r: Reader): Question {
  const name = readName(r);
  const type = r.u16();
  const cls = r.u16();
  return { name, type, cls };
}

export function readRecord(r: Reader): RawRecord {
  const name = readName(r);
  const type = r.u16();
  const cls = r.u16();
  const ttl = r.u32();
  const length = r.u16();
  const rdata = r.bytes(length);
  return { name, type, cls, ttl, rdata };
}

/**
 * Parse a client query.
 *
 * - a response (QR=1) is dropped
 * - exactly one question is required
 * - answer/authority sections are skipped, only OPT in the additional
 *   section is interpreted (unknown additional records are ignored)
 * - anything malformed raises a DnsError
 */
export function parseQuery(buf: Buffer): ParsedQuery {
  const r = new Reader(buf);
  const header = readHeader(r);
  if (header.qr) throw new DropQuery('received a DNS response');
  if (header.qdcount !== 1) throw new DnsError('expected exactly one question');

  const question = readQuestion(r);

  for (let i = 0; i < header.ancount + header.nscount; i++) {
    const record = readRecord(r);
    if (record.type === RR_TYPE.OPT) throw new DnsError('OPT record outside additional section');
  }

  let opt: OptRecord | null = null;
  for (let i = 0; i < header.arcount; i++) {
    const record = readRecord(r);
    if (record.type !== RR_TYPE.OPT) continue; // tolerate unknown additional records
    if (opt) throw new DnsError('multiple OPT records');
    if (record.name !== '') throw new DnsError('OPT owner name must be root');
    opt = {
      payloadSize: record.cls,
      extRcode: (record.ttl >>> 24) & 0xff,
      version: (record.ttl >>> 16) & 0xff,
      doFlag: ((record.ttl >>> 15) & 1) === 1,
      z: record.ttl & 0x7fff,
      options: record.rdata,
    };
  }

  return { header, question, opt };
}

// ---------------------------------------------------------------------------
// Response encoding
// ---------------------------------------------------------------------------

export interface ResponseOpt {
  payloadSize: number;
  extRcode?: number;
  version?: number;
  doFlag?: boolean;
  z?: number;
  options?: Buffer;
}

export interface ResponseSpec {
  id: number;
  opcode?: number;
  aa: boolean;
  tc?: boolean;
  rd: boolean;
  ra?: boolean;
  rcode?: number;
  question?: Question | null;
  answers?: ResourceRecord[];
  authorities?: ResourceRecord[];
  additionals?: ResourceRecord[];
  opt?: ResponseOpt | null;
}

function writeRecord(w: Writer, rr: ResourceRecord): void {
  w.writeName(rr.name, true);
  w.u16(rrTypeOf(rr.data));
  w.u16(QCLASS.IN);
  w.u32(rr.ttl);
  const lengthOffset = w.len;
  w.u16(0);
  const rdataStart = w.len;
  writeRdata(w, rr.data);
  w.patchU16(lengthOffset, w.len - rdataStart);
}

function writeOpt(w: Writer, opt: ResponseOpt, extRcode: number): void {
  w.u8(0);
  w.u16(RR_TYPE.OPT);
  w.u16(opt.payloadSize);
  const ttl =
    (((opt.extRcode ?? extRcode) & 0xff) << 24) |
    (((opt.version ?? 0) & 0xff) << 16) |
    ((opt.doFlag ? 1 : 0) << 15) |
    ((opt.z ?? 0) & 0x7fff);
  w.u32(ttl);
  const options = opt.options ?? Buffer.alloc(0);
  w.u16(options.length);
  w.bytes(options);
}

export function encodeResponse(spec: ResponseSpec, limit: number = LIMITS.MAX_MESSAGE): Buffer {
  const answers = spec.answers ?? [];
  const authorities = spec.authorities ?? [];
  const additionals = spec.additionals ?? [];
  const question = spec.question ?? null;
  const opt = spec.opt ?? null;
  const rcode = spec.rcode ?? 0;
  const extRcode = (rcode >> 4) & 0xff;

  if (answers.length > 0xffff || authorities.length > 0xffff || additionals.length + Number(opt !== null) > 0xffff) {
    throw new MessageTooLargeError();
  }
  const w = new Writer(limit);
  w.u16(spec.id);
  let flags = 1 << 15; // QR
  flags |= ((spec.opcode ?? 0) & 0xf) << 11;
  if (spec.aa) flags |= 1 << 10;
  if (spec.tc) flags |= 1 << 9;
  if (spec.rd) flags |= 1 << 8;
  if (spec.ra) flags |= 1 << 7;
  flags |= rcode & 0xf;
  w.u16(flags);
  w.u16(question ? 1 : 0);
  w.u16(answers.length);
  w.u16(authorities.length);
  w.u16(additionals.length + (opt ? 1 : 0));

  if (question) {
    w.writeName(question.name, false);
    w.u16(question.type);
    w.u16(question.cls);
  }
  for (const rr of answers) writeRecord(w, rr);
  for (const rr of authorities) writeRecord(w, rr);
  for (const rr of additionals) writeRecord(w, rr);
  if (opt) writeOpt(w, opt, extRcode);

  return w.toBuffer();
}

export interface EncodeQueryOptions {
  id?: number;
  rd?: boolean;
  cls?: number;
  opt?: { payloadSize: number; doFlag?: boolean };
}

/** Test/CLI helper that builds a client query. */
export function encodeQuery(name: string, type: number, options: EncodeQueryOptions = {}): Buffer {
  const w = new Writer();
  w.u16(options.id ?? 0x1234);
  w.u16(options.rd === false ? 0 : 1 << 8);
  w.u16(1);
  w.u16(0);
  w.u16(0);
  w.u16(options.opt ? 1 : 0);
  w.writeName(name, false);
  w.u16(type);
  w.u16(options.cls ?? QCLASS.IN);
  if (options.opt) {
    w.u8(0);
    w.u16(RR_TYPE.OPT);
    w.u16(options.opt.payloadSize);
    w.u32(options.opt.doFlag ? 1 << 15 : 0);
    w.u16(0);
  }
  return w.toBuffer();
}

export { LIMITS, RCODE };
