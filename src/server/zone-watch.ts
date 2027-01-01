import { watch } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { loadZone } from '../store/loader.ts';
import type { Zone } from '../store/zone.ts';
import type { Logger } from '../util/log.ts';

export function watchZone(file: string, origin: string, replace: (zone: Zone) => void, logger: Logger): () => void {
  const path = resolve(file);
  const name = basename(path);
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(dirname(path), (_event, filename) => {
    // The directory survives an editor replacing the zone file with a new inode.
    if (filename !== null && (process.platform === 'win32'
      ? filename.toLowerCase() !== name.toLowerCase()
      : filename !== name)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        replace(loadZone(origin, path));
        logger.info('zone reloaded', { origin });
      } catch (error) {
        logger.error('zone reload failed, keeping previous zone', {
          origin,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }, 250);
  });
  watcher.on('error', (error) => logger.error('zone watcher failed', { file, error: error.message }));
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}
