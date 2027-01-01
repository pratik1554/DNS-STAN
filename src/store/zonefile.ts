import { LIMITS } from '../dns/constants.ts';
import { isAbsoluteName, normalizeName } from '../dns/name.ts';
import { parseIPv4, parseIPv6, type RRData } from '../dns/rdata.ts';
import type { ZoneRecord } from './zone.ts';

export interface ParsedZone {
  origin: string;
  records: ZoneRecord[];
}

/**
 * Parse the RFC 1035 master-file subset supported by this server:
 * $ORIGIN, $TTL, comments, parentheses, quoted TXT, @, owner inheritance,
 * relative names, and the record types A AAAA CNAME NS MX TXT SOA SRV.
 */
export function parseZoneFile(text: string, defaultOrigin = ''): ParsedZone {
  let origin = normalizeName(defaultOrigin);
  let zoneOrigin = origin;
  let defaultTtl = 300;
  let lastOwner: string | undefined;
  const records: ZoneRecord[] = [];

  for (const rawLine of logicalLines(text)) {
    const { tokens, leadingWhitespace } = tokenize(rawLine);
    if (tokens.length === 0) continue;

    if (tokens[0].startsWith('$')) {
      const directive = tokens[0].toUpperCase();
      if (directive === '$ORIGIN') {
        if (!tokens[1]) throw new Error('$ORIGIN requires a value');
        origin = absolutize(tokens[1], origin);
        if (zoneOrigin === '' && records.length === 0) zoneOrigin = origin;
      } else if (directive === '$TTL') {
        defaultTtl = parseTtl(tokens[1]);
      } else if (directive === '$INCLUDE') {
        throw new Error('$INCLUDE is not supported');
      } else {
        throw new Error(`unknown directive ${tokens[0]}`);
      }
      continue;
    }

    let index = 0;
    let owner: string;
    if (leadingWhitespace) {
      owner = lastOwner ?? origin;
    } else {
      owner = absolutize(tokens[index++], origin);
      lastOwner = owner;
    }

    let ttl = defaultTtl;
    while (index < tokens.length) {
      const token = tokens[index];
      const upper = token.toUpperCase();
      if (upper === 'IN') {
        index += 1;
        continue;
      }
      if (upper === 'CH' || upper === 'HS' || upper === 'CS') {
        throw new Error(`unsupported class ${token} for ${owner}`);
      }
      if (/^\d+$/.test(token) || /^\d+[smhdw]$/i.test(token)) {
        ttl = parseTtl(token);
        index += 1;
        continue;
      }
      break;
    }

    const type = tokens[index];
    if (!type) throw new Error(`missing record type for ${owner}`);
    index += 1;
    const data = parseRdata(type.toUpperCase(), tokens.slice(index), origin);
    records.push({ name: owner, ttl, data });
  }

  return { origin: zoneOrigin, records };
}

function absolutize(name: string, origin: string): string {
  if (name === '@') return origin;
  if (isAbsoluteName(name) || origin === '') return normalizeName(name);
  return normalizeName(normalizeName(name) + '.' + origin);
}

const TTL_UNITS: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

function parseTtl(token: string | undefined): number {
  const match = token === undefined ? null : /^(\d+)([smhdw]?)$/i.exec(token);
  if (!match) throw new Error(`invalid TTL ${token}`);
  const ttl = Number(match[1]) * TTL_UNITS[match[2].toLowerCase()];
  if (ttl > LIMITS.MAX_TTL) throw new Error(`TTL out of range: ${token}`);
  return ttl;
}

function parseU32(token: string | undefined, field: string, maximum = 0xffffffff): number {
  if (token === undefined || !/^\d+$/.test(token)) throw new Error(`invalid ${field}`);
  const value = Number(token);
  if (value > maximum) throw new Error(`${field} out of range`);
  return value;
}

function parseU16(token: string | undefined, field: string): number {
  const value = parseU32(token, field);
  if (value > 0xffff) throw new Error(`${field} out of range`);
  return value;
}

function requireToken(tokens: string[], index: number, field: string): string {
  const token = tokens[index];
  if (token === undefined) throw new Error(`missing ${field}`);
  return token;
}

const RDATA_FIELDS: Record<string, number> = { A: 1, AAAA: 1, CNAME: 1, NS: 1, MX: 2, SOA: 7, SRV: 4 };

function parseTxt(token: string): string | Buffer {
  let text = '';
  const octets: Buffer[] = [];
  for (let i = 0; i < token.length; i++) {
    if (token[i] !== '\\') {
      text += token[i];
      continue;
    }
    i += 1;
    if (i === token.length) throw new Error('incomplete TXT escape');
    if (!/\d/.test(token[i])) {
      text += token[i];
      continue;
    }
    const digits = token.slice(i, i + 3);
    const octet = Number(digits);
    if (!/^\d{3}$/.test(digits) || octet > 255) throw new Error('invalid numeric TXT escape');
    if (text) octets.push(Buffer.from(text, 'utf8'));
    text = '';
    octets.push(Buffer.from([octet]));
    i += 2;
  }
  if (octets.length === 0) return text;
  if (text) octets.push(Buffer.from(text, 'utf8'));
  return Buffer.concat(octets);
}

function parseRdata(type: string, tokens: string[], origin: string): RRData {
  const fields = RDATA_FIELDS[type];
  if (fields !== undefined && tokens.length > fields) throw new Error('extra fields for ' + type + ' record');
  switch (type) {
    case 'A':
      return { kind: 'A', address: parseIpv4Text(requireToken(tokens, 0, 'address')) };
    case 'AAAA':
      return { kind: 'AAAA', address: parseIpv6Text(requireToken(tokens, 0, 'address')) };
    case 'CNAME':
      return { kind: 'CNAME', target: absolutize(requireToken(tokens, 0, 'target'), origin) };
    case 'NS':
      return { kind: 'NS', target: absolutize(requireToken(tokens, 0, 'target'), origin) };
    case 'MX':
      return {
        kind: 'MX',
        preference: parseU16(tokens[0], 'MX preference'),
        exchange: absolutize(requireToken(tokens, 1, 'MX exchange'), origin),
      };
    case 'TXT':
      return { kind: 'TXT', strings: tokens.length > 0 ? tokens.map(parseTxt) : [''] };
    case 'SOA':
      return {
        kind: 'SOA',
        mname: absolutize(requireToken(tokens, 0, 'SOA mname'), origin),
        rname: absolutize(requireToken(tokens, 1, 'SOA rname'), origin),
        serial: parseU32(tokens[2], 'SOA serial'),
        refresh: parseU32(tokens[3], 'SOA refresh'),
        retry: parseU32(tokens[4], 'SOA retry'),
        expire: parseU32(tokens[5], 'SOA expire'),
        minimum: parseU32(tokens[6], 'SOA minimum', LIMITS.MAX_TTL),
      };
    case 'SRV':
      return {
        kind: 'SRV',
        priority: parseU16(tokens[0], 'SRV priority'),
        weight: parseU16(tokens[1], 'SRV weight'),
        port: parseU16(tokens[2], 'SRV port'),
        target: absolutize(requireToken(tokens, 3, 'SRV target'), origin),
      };
    default:
      throw new Error(`unsupported record type ${type}`);
  }
}

function parseIpv4Text(text: string): string {
  parseIPv4(text);
  return text;
}

function parseIpv6Text(text: string): string {
  parseIPv6(text);
  return text;
}

/**
 * Join continuation lines (parentheses) and strip comments while respecting
 * quoted strings.
 */
function logicalLines(text: string): string[] {
  const lines: string[] = [];
  let current = '';
  let depth = 0;
  let inQuote = false;

  for (const line of text.split(/\r?\n/)) {
    let cleaned = '';
    const continuedQuote = inQuote;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '\\' && i + 1 < line.length) {
        cleaned += char + line[++i];
      } else if (inQuote) {
        cleaned += char;
        if (char === '"') inQuote = false;
      } else if (char === '"') {
        inQuote = true;
        cleaned += char;
      } else if (char === ';') {
        break;
      } else if (char === '(') {
        depth += 1;
        cleaned += ' ';
      } else if (char === ')') {
        if (depth === 0) throw new Error('unexpected closing parenthesis in zone file');
        depth -= 1;
        cleaned += ' ';
      } else {
        cleaned += char;
      }
    }
    current += (current === '' ? '' : continuedQuote ? '\n' : ' ') + cleaned;
    if (depth === 0) {
      if (inQuote) throw new Error('unterminated quoted string in zone file');
      if (current.trim() !== '') lines.push(current);
      current = '';
    }
  }
  if (inQuote) throw new Error('unterminated quoted string in zone file');
  if (depth !== 0) throw new Error('unterminated parenthesized record in zone file');
  return lines;
}

function tokenize(line: string): { tokens: string[]; leadingWhitespace: boolean } {
  const tokens: string[] = [];
  const leadingWhitespace = /^\s/.test(line);
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i += 1;
    if (i >= line.length) break;
    let token = '';
    if (line[i] === '"') {
      i += 1;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          token += line[i] + line[i + 1];
          i += 2;
        } else {
          token += line[i];
          i += 1;
        }
      }
      i += 1;
    } else {
      while (i < line.length && !/\s/.test(line[i])) {
        const char = line[i++];
        token += char;
        if (char === '\\' && i < line.length) token += line[i++];
      }
    }
    tokens.push(token);
  }
  return { tokens, leadingWhitespace };
}
