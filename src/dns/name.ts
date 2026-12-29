import { LIMITS } from './constants.ts';
import { DnsError } from './errors.ts';
import { Reader } from './reader.ts';

function isEscaped(name: string, position: number): boolean {
  let slashes = 0;
  while (position > 0 && name[--position] === '\\') slashes += 1;
  return slashes % 2 !== 0;
}

export function isAbsoluteName(name: string): boolean {
  return name.endsWith('.') && !isEscaped(name, name.length - 1);
}

/** Parse DNS presentation syntax into the original label octets. */
export function splitName(name: string): string[] {
  if (name === '' || name === '.') return [];
  const labels: string[] = [];
  let label = '';
  for (let i = 0; i < name.length; i++) {
    const char = name[i];
    if (char === '.') {
      labels.push(label);
      label = '';
      continue;
    }
    let byte = name.charCodeAt(i);
    if (char === '\\') {
      i += 1;
      if (i === name.length) throw new DnsError('incomplete name escape');
      const escaped = name[i];
      if (/\d/.test(escaped)) {
        const digits = name.slice(i, i + 3);
        if (!/^\d{3}$/.test(digits)) throw new DnsError('invalid numeric name escape');
        byte = Number(digits);
        i += 2;
      } else {
        byte = name.charCodeAt(i);
      }
    }
    if (byte > 255) throw new DnsError('name contains a non-octet character; use an ASCII IDN label');
    label += String.fromCharCode(byte);
  }
  if (!isAbsoluteName(name)) labels.push(label);
  let wireLength = 1;
  for (const part of labels) {
    if (part.length === 0 || part.length > LIMITS.MAX_LABEL) throw new DnsError('invalid label length');
    wireLength += 1 + part.length;
  }
  if (wireLength > LIMITS.MAX_NAME) throw new DnsError('name too long');
  return labels;
}

/** Format labels without confusing an octet inside a label with a separator. */
export function formatName(labels: string[]): string {
  return labels.map((label) =>
    label.replace(/[.\\;()"@\x00-\x20\x7f-\xff]/g, (char) => {
      if (char === '.' || char === '\\') return '\\' + char;
      return '\\' + String(char.charCodeAt(0)).padStart(3, '0');
    }),
  ).join('.');
}

/** Canonical form used for matching: only ASCII letters are folded. */
export function normalizeName(name: string): string {
  const plain = name.endsWith('.') ? name.slice(0, -1) : name;
  if (plain.length <= LIMITS.MAX_NAME - 2 && /^[a-zA-Z0-9_*-]{1,63}(?:\.[a-zA-Z0-9_*-]{1,63})*$/.test(plain)) {
    return plain.toLowerCase();
  }
  return formatName(splitName(name).map((label) => label.replace(/[A-Z]/g, (char) => char.toLowerCase())));
}

/** True when `name` equals `origin` or lives below it. */
export function isSubdomain(name: string, origin: string): boolean {
  const child = normalizeName(name);
  const parent = normalizeName(origin);
  if (parent === '') return true;
  const separator = child.length - parent.length - 1;
  return child === parent ||
    (separator >= 0 && child[separator] === '.' && !isEscaped(child, separator) && child.slice(separator + 1) === parent);
}

/** Drop the leftmost label. `www.example.test` -> `example.test`; root -> ''. */
export function parentName(name: string): string {
  const normalized = normalizeName(name);
  let dot = normalized.indexOf('.');
  while (dot !== -1 && isEscaped(normalized, dot)) dot = normalized.indexOf('.', dot + 1);
  return dot === -1 ? '' : normalized.slice(dot + 1);
}

/**
 * Read a (possibly compressed) domain name.
 *
 * Compression pointers must point strictly backwards, and the number of jumps
 * plus the expanded length are both bounded. A pointer loop therefore fails as
 * FORMERR after at most LIMITS.MAX_POINTER_JUMPS jumps, never hangs.
 */
export function readName(r: Reader): string {
  const labels: string[] = [];
  let pos = r.pos;
  let consumed = -1;
  let jumps = 0;
  let expanded = 1; // trailing root label

  for (;;) {
    if (pos >= r.end) throw new DnsError('name runs past end of message');
    const length = r.buf[pos];

    if ((length & 0xc0) === 0xc0) {
      if (pos + 1 >= r.end) throw new DnsError('truncated compression pointer');
      const pointer = ((length & 0x3f) << 8) | r.buf[pos + 1];
      if (consumed === -1) consumed = pos + 2;
      if (pointer >= pos) throw new DnsError('forward compression pointer');
      if (pointer < r.minNameOffset) throw new DnsError('compression pointer before the DNS body');
      jumps += 1;
      if (jumps > LIMITS.MAX_POINTER_JUMPS) throw new DnsError('too many compression pointers');
      pos = pointer;
      continue;
    }

    if ((length & 0xc0) !== 0) throw new DnsError('unsupported label type');
    if (length === 0) {
      pos += 1;
      if (consumed === -1) consumed = pos;
      break;
    }
    if (length > LIMITS.MAX_LABEL) throw new DnsError('label too long');
    if (pos + 1 + length > r.end) throw new DnsError('label runs past end of message');
    expanded += length + 1;
    if (expanded > LIMITS.MAX_NAME) throw new DnsError('name too long');
    labels.push(r.buf.subarray(pos + 1, pos + 1 + length).toString('latin1'));
    pos += 1 + length;
  }

  r.pos = consumed;
  return formatName(labels);
}
