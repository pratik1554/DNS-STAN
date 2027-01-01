import { LIMITS, RCODE, RR_TYPE } from '../dns/constants.ts';
import { readHeader, readQuestion, readRecord } from '../dns/message.ts';
import { readName } from '../dns/name.ts';
import { Reader } from '../dns/reader.ts';

export const DEFAULT_CACHE_ENTRIES = 512;

export function validateCacheEntries(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 4096) {
    throw new RangeError('cacheEntries must be an integer from 0 to 4096');
  }
  return value;
}

interface Entry {
  wire: Buffer;
  inserted: number;
  lifetime: number;
  offsets: number[];
}

// Preserve compressed names and opaque record types by patching only TTLs and ID.
function inspect(wire: Buffer, inserted: number): Entry | null {
  const r = new Reader(wire);
  const h = readHeader(r);
  if (!h.qr || h.tc || h.opcode || h.qdcount !== 1 ||
      (h.rcode !== RCODE.NOERROR && h.rcode !== RCODE.NXDOMAIN)) return null;
  const q = readQuestion(r);
  const offsets: number[] = [];
  let lifetime = 0x7fffffff;
  let hasAnswer = false;
  let hasSoa = false;
  const additional = h.ancount + h.nscount;
  for (let i = 0; i < additional + h.arcount; i++) {
    const rr = readRecord(r);
    if (rr.type === RR_TYPE.OPT) {
      // Never share per-client EDNS options or age OPT flags as a TTL.
      if (i < additional || i !== additional + h.arcount - 1 ||
          rr.name || rr.rdata.length || rr.ttl >>> 16) return null;
      continue;
    }
    if (!rr.ttl || rr.ttl > 0x7fffffff || rr.type === RR_TYPE.TSIG ||
        rr.type === RR_TYPE.TKEY || rr.cls !== q.cls) return null;
    const start = r.pos - rr.rdata.length;
    const offset = start - 6; // TTL followed by RDLENGTH
    offsets.push(offset);
    if (i < h.ancount && (rr.type === q.type || q.type === RR_TYPE.ANY)) hasAnswer = true;
    if (i >= h.ancount && i < additional && rr.type === RR_TYPE.SOA) {
      const soa = new Reader(wire, start, r.pos, LIMITS.HEADER);
      readName(soa);
      readName(soa);
      if (soa.remaining !== 20) return null;
      const minimum = wire.readUInt32BE(r.pos - 4);
      wire.writeUInt32BE(Math.min(minimum, rr.ttl), offset);
      hasSoa = true;
    }
    lifetime = Math.min(lifetime, wire.readUInt32BE(offset));
  }
  if (r.remaining || !lifetime || ((!hasAnswer || h.rcode === RCODE.NXDOMAIN) && !hasSoa)) return null;
  return { wire, inserted, lifetime, offsets };
}

export class ResponseCache {
  private readonly entries = new Map<string, Entry>();
  private readonly capacity: number;
  hits = 0;
  misses = 0;

  constructor(capacity = DEFAULT_CACHE_ENTRIES) {
    this.capacity = validateCacheEntries(capacity);
  }

  get size(): number { return this.entries.size; }

  get(key: string, id: number, now = performance.now()): Buffer | null {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      const age = Math.floor((now - entry.inserted) / 1000);
      if (age < entry.lifetime) {
        this.entries.set(key, entry);
        this.hits++;
        const out = Buffer.from(entry.wire);
        out.writeUInt16BE(id, 0);
        out.writeUInt16BE(out.readUInt16BE(2) & ~0x0400, 2); // Cached data is non-authoritative.
        for (const offset of entry.offsets) out.writeUInt32BE(out.readUInt32BE(offset) - age, offset);
        return out;
      }
    }
    this.misses++;
    return null;
  }

  put(key: string, response: Buffer, now = performance.now()): void {
    if (!this.capacity || response.length > 4096) return;
    let entry;
    try {
      entry = inspect(Buffer.from(response), now);
    } catch {
      return; // Incomplete packet, leave the cache untouched.
    }
    if (!entry) return;
    this.entries.delete(key);
    if (this.entries.size >= this.capacity) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, entry);
  }
}
