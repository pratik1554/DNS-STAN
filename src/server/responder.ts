import { encodeResponse, type ResourceRecord, type ResponseSpec } from '../dns/message.ts';
import { rrTypeOf } from '../dns/rdata.ts';

/** Group consecutive records that belong to the same RRset. */
function groupRRsets(records: ResourceRecord[]): ResourceRecord[][] {
  const groups: ResourceRecord[][] = [];
  for (const record of records) {
    const last = groups[groups.length - 1];
    if (
      last &&
      last[0].name.toLowerCase() === record.name.toLowerCase() &&
      rrTypeOf(last[0].data) === rrTypeOf(record.data)
    ) {
      last.push(record);
    } else {
      groups.push([record]);
    }
  }
  return groups;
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
  const full = encodeResponse({ ...spec, tc: false });
  if (full.length <= limit) return full;

  const withoutAdditionals = encodeResponse({ ...spec, tc: false, additionals: [] });
  if (withoutAdditionals.length <= limit) return withoutAdditionals;

  const groups = groupRRsets(spec.answers ?? []);
  for (let keep = groups.length; keep >= 0; keep--) {
    const answers = groups.slice(0, keep).flat();
    const withAuthority = encodeResponse({ ...spec, tc: true, answers, additionals: [] });
    if (withAuthority.length <= limit) return withAuthority;

    const withoutAuthority = encodeResponse({
      ...spec,
      tc: true,
      answers,
      authorities: [],
      additionals: [],
    });
    if (withoutAuthority.length <= limit) return withoutAuthority;
  }

  return encodeResponse({ ...spec, tc: true, answers: [], authorities: [], additionals: [] });
}
