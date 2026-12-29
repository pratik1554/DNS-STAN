import { MessageTooLargeError } from '../dns/errors.ts';
import { encodeResponse, type ResourceRecord, type ResponseSpec } from '../dns/message.ts';
import { normalizeName } from '../dns/name.ts';
import { rrTypeOf } from '../dns/rdata.ts';

/** Keep all records of an RRset together even when the zone interleaves them. */
function groupRRsets(records: ResourceRecord[]): ResourceRecord[][] {
  const groups = new Map<string, ResourceRecord[]>();
  for (const record of records) {
    const key = rrTypeOf(record.data) + ':' + normalizeName(record.name);
    const group = groups.get(key);
    if (group) group.push(record);
    else groups.set(key, [record]);
  }
  return [...groups.values()];
}

function tryEncode(spec: ResponseSpec, limit: number): Buffer | undefined {
  try {
    return encodeResponse(spec, limit);
  } catch (error) {
    if (!(error instanceof MessageTooLargeError)) throw error;
    return undefined;
  }
}

/**
 * Encode a response under a size limit.
 *
 * Order of concessions (RFC 2181 §9 / RFC 6891):
 *  1. drop non-OPT additional records (no TC needed)
 *  2. set TC and drop answer RRsets from the end, then the authority section
 *
 * Truncation happens at RRset granularity so a client never receives half an
 * RRset without the TC bit telling it to retry over TCP.
 */
export function encodeWithLimit(spec: ResponseSpec, limit: number): Buffer {
  const full = tryEncode({ ...spec, tc: false }, limit);
  if (full) return full;
  if (spec.additionals?.length) {
    const withoutAdditionals = tryEncode({ ...spec, tc: false, additionals: [] }, limit);
    if (withoutAdditionals) return withoutAdditionals;
  }

  const groups = groupRRsets(spec.answers ?? []);
  const truncated = { ...spec, tc: true, additionals: [], authorities: [], answers: [] };
  let best = encodeResponse(truncated, limit);
  let kept = 0;
  let left = 1;
  let right = groups.length;
  // Without the authority section, larger prefixes only add bytes.
  while (left <= right) {
    const count = Math.floor((left + right) / 2);
    const candidate = tryEncode({ ...truncated, answers: groups.slice(0, count).flat() }, limit);
    if (candidate) {
      best = candidate;
      kept = count;
      left = count + 1;
    } else {
      right = count - 1;
    }
  }
  if (!spec.authorities?.length) return best;
  return tryEncode({
    ...truncated,
    answers: groups.slice(0, kept).flat(),
    authorities: spec.authorities,
  }, limit) ?? best;
}
