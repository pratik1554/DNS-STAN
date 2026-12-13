import { readFileSync } from 'node:fs';
import { Zone } from './zone.ts';
import { parseZoneFile } from './zonefile.ts';

/** Load and validate one zone file into an immutable Zone. */
export function loadZone(origin: string, file: string): Zone {
  const text = readFileSync(file, 'utf8');
  const parsed = parseZoneFile(text, origin);
  return new Zone({ origin: parsed.origin === '' ? origin : parsed.origin, records: parsed.records });
}
