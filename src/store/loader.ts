import { readFileSync } from 'node:fs';
import { Zone } from './zone.ts';
import { parseZoneFile } from './zonefile.ts';

/** Load and validate one zone file into an immutable Zone. */
export function loadZone(origin: string, file: string): Zone {
  try {
    const text = readFileSync(file, 'utf8');
    const parsed = parseZoneFile(text, origin);
    return new Zone({ origin: parsed.origin, records: parsed.records });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error('Cannot load zone ' + origin + ' from ' + file + ': ' + detail, { cause: error });
  }
}
