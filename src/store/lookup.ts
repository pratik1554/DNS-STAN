import { LIMITS, RCODE, RR_TYPE } from '../dns/constants.ts';
import { isSubdomain, normalizeName, parentName } from '../dns/name.ts';
import { rrTypeOf } from '../dns/rdata.ts';
import type { Zone, ZoneRecord } from './zone.ts';

export interface LookupResult {
  rcode: number;
  aa: boolean;
  answers: ZoneRecord[];
  authority: ZoneRecord[];
  additional: ZoneRecord[];
}

function negative(zone: Zone, rcode: number): LookupResult {
  return { rcode, aa: true, answers: [], authority: [zone.soa], additional: [] };
}

function referral(zone: Zone, delegation: string): LookupResult {
  const ns = zone.get(delegation).filter((record) => record.data.kind === 'NS');
  const additional: ZoneRecord[] = [];
  for (const record of ns) {
    if (record.data.kind !== 'NS') continue;
    const target = normalizeName(record.data.target);
    if (!isSubdomain(target, zone.origin)) continue;
    for (const glue of zone.get(target)) {
      if (glue.data.kind === 'A' || glue.data.kind === 'AAAA') additional.push(glue);
    }
  }
  return { rcode: RCODE.NOERROR, aa: false, answers: [], authority: ns, additional };
}

/**
 * Resolve a node, including wildcard synthesis.
 * Returns records, the marker 'ENT' for an empty non-terminal, or null.
 */
function resolveNode(zone: Zone, name: string): ZoneRecord[] | 'ENT' | null {
  const direct = zone.get(name);
  if (direct.length > 0) return direct;
  if (zone.emptyNonTerminals.has(normalizeName(name))) return 'ENT';

  // Wildcard synthesis: closest encloser, then *.<encloser>.
  let encloser = parentName(name);
  while (encloser && encloser !== zone.origin && !zone.hasName(encloser)) {
    encloser = parentName(encloser);
  }
  if (!encloser) return null;
  const wildcard = zone.get(`*.${encloser}`);
  if (wildcard.length > 0) return wildcard.map((record) => ({ ...record, name: normalizeName(name) }));
  return null;
}

/**
 * Authoritative lookup. Implements the rcode matrix:
 * NXDOMAIN, NODATA, CNAME chasing, wildcard, referral.
 *
 * A direct caller can also ask this zone about a name it does not serve.
 */
export function lookup(zone: Zone, qnameRaw: string, qtype: number): LookupResult {
  const qname = normalizeName(qnameRaw);
  if (!isSubdomain(qname, zone.origin)) {
    return { rcode: RCODE.REFUSED, aa: false, answers: [], authority: [], additional: [] };
  }

  const delegation = zone.findDelegation(qname);
  if (delegation) return referral(zone, delegation);

  const first = resolveNode(zone, qname);
  if (first === null) return negative(zone, RCODE.NXDOMAIN);
  if (first === 'ENT') return negative(zone, RCODE.NOERROR);

  const answers: ZoneRecord[] = [];
  let records = first;
  let owner = qname;
  let depth = 0;
  const seen = new Set<string>([qname]);

  for (;;) {
    const cname = records.find((record) => record.data.kind === 'CNAME');

    if (cname && qtype !== RR_TYPE.CNAME && qtype !== RR_TYPE.ANY) {
      if (depth >= LIMITS.MAX_CNAME_DEPTH) {
        return { rcode: RCODE.SERVFAIL, aa: true, answers, authority: [], additional: [] };
      }
      answers.push({ ...cname, name: owner });
      const target = normalizeName(cname.data.kind === 'CNAME' ? cname.data.target : '');
      if (seen.has(target)) {
        return { rcode: RCODE.SERVFAIL, aa: true, answers, authority: [], additional: [] };
      }
      seen.add(target);
      depth += 1;

      if (!isSubdomain(target, zone.origin)) {
        // Without a forwarder an authoritative-only server cannot finish the chain.
        return { rcode: RCODE.SERVFAIL, aa: true, answers, authority: [], additional: [] };
      }

      const targetDelegation = zone.findDelegation(target);
      if (targetDelegation) {
        const ref = referral(zone, targetDelegation);
        return { rcode: RCODE.NOERROR, aa: false, answers, authority: ref.authority, additional: ref.additional };
      }

      const next = resolveNode(zone, target);
      if (next === null) {
        return { rcode: RCODE.NXDOMAIN, aa: true, answers, authority: [zone.soa], additional: [] };
      }
      if (next === 'ENT') {
        return { rcode: RCODE.NOERROR, aa: true, answers, authority: [zone.soa], additional: [] };
      }
      records = next;
      owner = target;
      continue;
    }

    if (qtype === RR_TYPE.ANY) {
      return { rcode: RCODE.NOERROR, aa: true, answers: [...answers, ...records], authority: [], additional: [] };
    }

    const matching = records.filter((record) => rrTypeOf(record.data) === qtype);
    if (matching.length > 0) {
      return { rcode: RCODE.NOERROR, aa: true, answers: [...answers, ...matching], authority: [], additional: [] };
    }

    // NODATA: the name exists, the type does not.
    return { rcode: RCODE.NOERROR, aa: true, answers, authority: [zone.soa], additional: [] };
  }
}
