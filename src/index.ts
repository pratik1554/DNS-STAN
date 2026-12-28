import { startMetricsServer } from './server/metrics.ts';
import { existsSync, readFileSync, watch } from 'node:fs';
import { resolve } from 'node:path';
import { Forwarder, type Upstream } from './resolver/forwarder.ts';
import { DnsHandler } from './server/handler.ts';
import { startTcpServer } from './server/tcp.ts';
import { startUdpServer } from './server/udp.ts';
import { startUiServer } from './ui/server.ts';
import { loadZone } from './store/loader.ts';
import type { Zone } from './store/zone.ts';
import { createLogger, type LogLevel } from './util/log.ts';

interface ConfigZone {
  origin: string;
  file: string;
}

interface Config {
  listen?: { address?: string; port?: number };
  ui?: { address?: string; port?: number; enabled?: boolean; allowedHosts?: string[] };
  zones?: ConfigZone[];
  upstreams?: Upstream[];
  cacheEntries?: number;
  metrics?: { address?: string; port?: number; enabled?: boolean };
  recursionAllowedClients?: string[];
  logLevel?: LogLevel;
}

const configPath = resolve(process.argv[2] ?? 'dns.config.json');
const config: Config = existsSync(configPath)
  ? (JSON.parse(readFileSync(configPath, 'utf8')) as Config)
  : {};

const listen = {
  address: config.listen?.address ?? '127.0.0.1',
  port: config.listen?.port ?? 1053,
};
const zoneConfigs: ConfigZone[] = config.zones ?? [
  { origin: 'example.test', file: 'zones/example.test.zone' },
];
const logger = createLogger(config.logLevel ?? 'info');

let zones: Zone[] = zoneConfigs.map((zone) => loadZone(zone.origin, zone.file));
const forwarder =
  config.upstreams && config.upstreams.length > 0
    ? new Forwarder({ upstreams: config.upstreams, cacheEntries: config.cacheEntries, logger })
    : undefined;
const handler = new DnsHandler({
  zones,
  logger,
  forwarder,
  recursionAllowedClients: config.recursionAllowedClients,
});

const udpServer = await startUdpServer(handler, listen, logger);
const tcpServer = await startTcpServer(handler, listen, logger);
logger.info('dns server listening', { address: listen.address, port: listen.port, protocols: ['udp', 'tcp'] });

const ui = {
  address: config.ui?.address ?? '127.0.0.1',
  port: config.ui?.port ?? 1054,
  enabled: config.ui?.enabled ?? true,
};
const uiServer = ui.enabled
  ? await startUiServer({
      handler,
      address: ui.address,
      port: ui.port,
      dnsAddress: listen.address,
      dnsPort: listen.port,
      logger,
      allowedHosts: config.ui?.allowedHosts,
    })
  : null;
if (uiServer) {
  logger.info('dns ui listening', { address: ui.address, port: ui.port, url: `http://${ui.address}:${ui.port}` });
}

const metricsServer = config.metrics?.enabled
  ? await startMetricsServer(handler, config.metrics.address ?? '127.0.0.1', config.metrics.port ?? 9100)
  : null;
if (metricsServer) logger.info('metrics listening', { address: metricsServer.address() });

// Hot reload: parse and validate the new zone first, swap only on success.
for (const zoneConfig of zoneConfigs) {
  let timer: NodeJS.Timeout | null = null;
  watch(zoneConfig.file, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const reloaded = loadZone(zoneConfig.origin, zoneConfig.file);
        zones = zones.map((zone) => (zone.origin === zoneConfig.origin ? reloaded : zone));
        handler.zones = zones;
        logger.info('zone reloaded', { origin: zoneConfig.origin });
      } catch (error) {
        logger.error('zone reload failed, keeping previous zone', {
          origin: zoneConfig.origin,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }, 250);
  });
}

const shutdown = (): void => {
  logger.info('shutting down');
  udpServer.close();
  tcpServer.close();
  uiServer?.close();
  metricsServer?.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
