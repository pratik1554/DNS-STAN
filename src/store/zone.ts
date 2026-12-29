import { LIMITS } from '../dns/constants.ts';
import { isSubdomain, normalizeName, parentName, splitName } from '../dns/name.ts';
import type { RRData } from '../dns/rdata.ts';

export interface ZoneRecord {
  name: string;
  ttl: number;
  data: RRData;
}

export interface ZoneOptions {
  origin: string;
  records: ZoneRecord[];
  /** Default TTL used for a synthesized SOA. */
  defaultTtl?: number;
}

function validateTtl(ttl: number, field: string): void {
  if (!Number.isInteger(ttl) || ttl < 0 || ttl > LIMITS.MAX_TTL) {
    throw new Error(field + ' out of range');
  }
}

function validateRdata(data: RRData): void {
  switch (data.kind) {
    case 'CNAME':
    case 'NS':
    case 'SRV':
      splitName(data.target);
      break;
    case 'MX':
      splitName(data.exchange);
      break;
    case 'SOA':
      splitName(data.mname);
      splitName(data.rname);
      validateTtl(data.minimum, 'SOA minimum');
      break;
  }
}

/**
 * Immutable-ish authoritative zone.
 *
 * The zone is built once from a record list, validated, and then only read.
 * Reloading constructs a brand-new Zone and swaps it in, so an in-flight query
 * never sees a half-updated zone.
 */
export class Zone {
  origin: string;
  soa: ZoneRecord;
  records: Map<string, ZoneRecord[]>;
  emptyNonTerminals: Set<string>;
  delegations: Set<string>;

  constructor(options: ZoneOptions) {
    this.origin = normalizeName(options.origin);
    if (this.origin === '') throw new Error('zone origin must not be the root');
    this.records = new Map();
    this.emptyNonTerminals = new Set();
    this.delegations = new Set();

    for (const record of options.records) {
      const name = normalizeName(record.name);
      if (!isSubdomain(name, this.origin)) {
        throw new Error(`record ${name} is outside zone ${this.origin}`);
      }
      validateTtl(record.ttl, 'record TTL');
      validateRdata(record.data);
      if (record.data.kind === 'SOA' && name !== this.origin) {
        throw new Error('SOA record must be at the zone apex');
      }
      const list = this.records.get(name) ?? [];
      list.push({ ...record, name });
      this.records.set(name, list);
    }

    // Every zone needs an SOA at its apex. If the file omits one we synthesize
    // a valid default instead of refusing to serve the zone.
    const apex = this.records.get(this.origin) ?? [];
    const soaRecords = apex.filter((record) => record.data.kind === 'SOA');
    if (soaRecords.length > 1) throw new Error('multiple SOA records at the zone apex');
    let soa = soaRecords[0];
    if (!soa) {
      const ttl = options.defaultTtl ?? 300;
      validateTtl(ttl, 'default TTL');
      soa = {
        name: this.origin,
        ttl,
        data: {
          kind: 'SOA',
          mname: `ns1.${this.origin}`,
          rname: `hostmaster.${this.origin}`,
          serial: 1,
          refresh: 3600,
          retry: 600,
          expire: 86400,
          minimum: ttl,
        },
      };
      validateRdata(soa.data);
      apex.push(soa);
      this.records.set(this.origin, apex);
    }
    this.soa = soa;

    // Empty non-terminals: ancestors of real names that hold no records but
    // still exist, and therefore answer NODATA rather than NXDOMAIN.
    for (const name of [...this.records.keys()]) {
      let parent = parentName(name);
      while (parent !== '' && parent !== this.origin && isSubdomain(parent, this.origin)) {
        this.emptyNonTerminals.add(parent);
        parent = parentName(parent);
      }
    }
    for (const name of this.emptyNonTerminals) {
      if (this.records.has(name)) this.emptyNonTerminals.delete(name);
    }

    // Delegation points: NS records below the apex cut the zone.
    for (const [name, list] of this.records) {
      if (name !== this.origin && list.some((record) => record.data.kind === 'NS')) {
        this.delegations.add(name);
      }
    }

    // A CNAME may not coexist with any other data at the same owner.
    for (const [name, list] of this.records) {
      if (list.some((record) => record.data.kind === 'CNAME') && list.length > 1) {
        throw new Error(`CNAME at ${name} cannot coexist with other records`);
      }
    }
  }

  hasName(name: string): boolean {
    const normalized = normalizeName(name);
    return this.records.has(normalized) || this.emptyNonTerminals.has(normalized);
  }

  get(name: string): ZoneRecord[] {
    return this.records.get(normalizeName(name)) ?? [];
  }

  /** Closest delegation at or above `name`, or null. */
  findDelegation(name: string): string | null {
    let current = normalizeName(name);
    while (current !== '' && current !== this.origin) {
      if (this.delegations.has(current)) return current;
      current = parentName(current);
    }
    return null;
  }
}
