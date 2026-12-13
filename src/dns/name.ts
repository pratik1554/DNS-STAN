import { LIMITS } from './constants.ts';
import { DnsError } from './errors.ts';
import { Reader } from './reader.ts';

/** Split a presentation name into labels, preserving case. */
export function splitName(name: string): string[] {
  let value = name.trim();
  if (value === '' || value === '.') return [];
  if (value.endsWith('.')) value = value.slice(0, -1);
  if (value === '') return [];
  return value.split('.');
}

/** Canonical form used for matching: lowercase, no trailing dot. */
export function normalizeName(name: string): string {
  return splitName(name).join('.').toLowerCase();
}

/** True when `name` equals `origin` or lives below it. */
export function isSubdomain(name: string, origin: string): boolean {
  const child = normalizeName(name);
  const parent = normalizeName(origin);
  if (parent === '') return true;
  return child === parent || child.endsWith(`.${parent}`);
}

/** Drop the leftmost label. `www.example.test` -> `example.test`; root -> ''. */
export function parentName(name: string): string {
  const normalized = normalizeName(name);
  const dot = normalized.indexOf('.');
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
  return labels.join('.');
}
