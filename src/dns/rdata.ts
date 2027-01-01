import { RR_TYPE, RR_TYPE_BY_NAME, type RRTypeName } from './constants.ts';
import { DnsError } from './errors.ts';
import type { Writer } from './writer.ts';

/** Typed RDATA for every record type this server understands. */
export type RRData =
  | { kind: 'A'; address: string }
  | { kind: 'AAAA'; address: string }
  | { kind: 'CNAME'; target: string }
  | { kind: 'NS'; target: string }
  | { kind: 'MX'; preference: number; exchange: string }
  | { kind: 'TXT'; strings: (string | Buffer)[] }
  | {
      kind: 'SOA';
      mname: string;
      rname: string;
      serial: number;
      refresh: number;
      retry: number;
      expire: number;
      minimum: number;
    }
  | { kind: 'SRV'; priority: number; weight: number; port: number; target: string };

export type RRKind = RRData['kind'];

export function rrTypeOf(data: RRData): number {
  return RR_TYPE_BY_NAME[data.kind as RRTypeName];
}

export function rrTypeName(type: number): string {
  for (const [name, value] of Object.entries(RR_TYPE)) {
    if (value === type) return name;
  }
  return `TYPE${type}`;
}

// ---------------------------------------------------------------------------
// Address parsing (hand-written; node:net is not used for wire encoding)
// ---------------------------------------------------------------------------

export function parseIPv4(input: string): Buffer {
  const parts = input.split('.');
  if (parts.length !== 4) throw new DnsError(`invalid IPv4 address ${input}`);
  const out = Buffer.alloc(4);
  parts.forEach((part, index) => {
    if (!/^\d{1,3}$/.test(part)) throw new DnsError(`invalid IPv4 address ${input}`);
    const value = Number(part);
    if (value > 255) throw new DnsError(`invalid IPv4 address ${input}`);
    out[index] = value;
  });
  return out;
}

export function formatIPv4(buf: Buffer): string {
  if (buf.length !== 4) throw new DnsError('invalid IPv4 wire data');
  return `${buf[0]}.${buf[1]}.${buf[2]}.${buf[3]}`;
}

export function parseIPv6(input: string): Buffer {
  let value = input;
  if (value.includes('%')) throw new DnsError(`invalid IPv6 address ${input}`);

  // An embedded IPv4 tail is expanded into two hextets first.
  const v4 = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (v4) {
    const bytes = parseIPv4(v4[2]);
    value = `${v4[1]}${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) throw new DnsError(`invalid IPv6 address ${input}`);

  const parseGroups = (part: string): number[] =>
    part === ''
      ? []
      : part.split(':').map((group) => {
          if (!/^[0-9a-fA-F]{1,4}$/.test(group)) throw new DnsError(`invalid IPv6 address ${input}`);
          return parseInt(group, 16);
        });

  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : [];

  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) throw new DnsError(`invalid IPv6 address ${input}`);
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    groups = left;
    if (groups.length !== 8) throw new DnsError(`invalid IPv6 address ${input}`);
  }

  const out = Buffer.alloc(16);
  groups.forEach((group, index) => out.writeUInt16BE(group, index * 2));
  return out;
}

export function formatIPv6(buf: Buffer): string {
  if (buf.length !== 16) throw new DnsError('invalid IPv6 wire data');
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(buf.readUInt16BE(i));

  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] === 0) {
      let j = i;
      while (j < 8 && groups[j] === 0) j++;
      if (j - i > bestLen) {
        bestLen = j - i;
        bestStart = i;
      }
      i = j;
    } else {
      i++;
    }
  }

  const hex = groups.map((group) => group.toString(16));
  if (bestLen < 2) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

// ---------------------------------------------------------------------------
// RDATA encoding
// ---------------------------------------------------------------------------

function writeCharacterStrings(w: Writer, strings: (string | Buffer)[]): void {
  const values = strings.length === 0 ? [''] : strings;
  for (const value of values) {
    const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
    if (bytes.length === 0) {
      w.u8(0);
      continue;
    }
    for (let offset = 0; offset < bytes.length;) {
      let end = Math.min(offset + 255, bytes.length);
      // A continuation byte belongs to the character that began before end.
      if (typeof value === 'string') {
        while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
      }
      const chunk = bytes.subarray(offset, end);
      w.u8(chunk.length);
      w.bytes(chunk);
      offset = end;
    }
  }
}

/**
 * Encode RDATA. Name compression is only used for the classic RR types where
 * RFC 1035 allows it; SRV targets must stay uncompressed (RFC 2782).
 */
export function writeRdata(w: Writer, data: RRData): void {
  switch (data.kind) {
    case 'A':
      w.bytes(parseIPv4(data.address));
      return;
    case 'AAAA':
      w.bytes(parseIPv6(data.address));
      return;
    case 'CNAME':
    case 'NS':
      w.writeName(data.target, true);
      return;
    case 'MX':
      w.u16(data.preference);
      w.writeName(data.exchange, true);
      return;
    case 'TXT':
      writeCharacterStrings(w, data.strings);
      return;
    case 'SOA':
      w.writeName(data.mname, true);
      w.writeName(data.rname, true);
      w.u32(data.serial);
      w.u32(data.refresh);
      w.u32(data.retry);
      w.u32(data.expire);
      w.u32(data.minimum);
      return;
    case 'SRV':
      w.u16(data.priority);
      w.u16(data.weight);
      w.u16(data.port);
      w.writeName(data.target, false);
      return;
  }
}

/** Human-readable RDATA, used by logs and the README examples. */
export function formatRdata(data: RRData): string {
  switch (data.kind) {
    case 'A':
    case 'AAAA':
      return data.address;
    case 'CNAME':
    case 'NS':
      return data.target;
    case 'MX':
      return `${data.preference} ${data.exchange}`;
    case 'TXT':
      return data.strings.map((value) => JSON.stringify(value.toString())).join(' ');
    case 'SOA':
      return `${data.mname} ${data.rname} ${data.serial} ${data.refresh} ${data.retry} ${data.expire} ${data.minimum}`;
    case 'SRV':
      return `${data.priority} ${data.weight} ${data.port} ${data.target}`;
  }
}
