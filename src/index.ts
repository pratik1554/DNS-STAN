import { lookup } from 'node:dns/promises';
import type { Server as HttpServer } from 'node:http';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { loadConfig } from './config.ts';
import { Forwarder } from './resolver/forwarder.ts';
import { DnsHandler } from './server/handler.ts';
import { startMetricsServer } from './server/metrics.ts';
import { startTcpServer } from './server/tcp.ts';
import { startUdpServer } from './server/udp.ts';
import { watchZone } from './server/zone-watch.ts';
import { loadZone } from './store/loader.ts';
import { startUiServer } from './ui/server.ts';
import { createLogger } from './util/log.ts';

const SHUTDOWN_TIMEOUT_MS = 5000;

function closeHttp(server: HttpServer | null): Promise<void> {
  return new Promise((done) => {
    if (server) server.close(() => done());
    else done();
  });
}

async function start(): Promise<void> {
  const configArgument = process.argv[2];
  const config = loadConfig(resolve(configArgument ?? 'dns.config.json'), configArgument === undefined);
  const logger = createLogger(config.logLevel);
  const listen = { ...config.listen };
  // Both DNS transports and the UI must use the same family for a bind hostname.
  if (!isIP(listen.address)) listen.address = (await lookup(listen.address)).address;
  const zones = config.zones.map((zone) => loadZone(zone.origin, zone.file));
  const forwarder = config.upstreams.length > 0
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
  logger.info('dns server listening', { ...listen, protocols: ['udp', 'tcp'] });

  const uiServer = config.ui.enabled
    ? await startUiServer({
        handler,
        address: config.ui.address,
        port: config.ui.port,
        dnsAddress: listen.address,
        dnsPort: listen.port,
        logger,
        allowedHosts: config.ui.allowedHosts,
      })
    : null;
  if (uiServer) {
    const { address, port } = config.ui;
    const host = isIP(address) === 6 ? '[' + address + ']' : address;
    logger.info('dns ui listening', { address, port, url: 'http://' + host + ':' + port });
  }

  const metricsServer = config.metrics.enabled
    ? await startMetricsServer(handler, config.metrics.address, config.metrics.port)
    : null;
  if (metricsServer) logger.info('metrics listening', { address: metricsServer.address() });

  const stopWatching = config.zones.map((zone, index) => watchZone(zone.file, zone.origin, (reloaded) => {
    handler.zones[index] = reloaded;
  }, logger));

  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down');
    for (const stop of stopWatching) stop();
    const deadline = setTimeout(() => {
      logger.warn('shutdown deadline reached');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    void Promise.all([
      udpServer.drainAndClose(),
      tcpServer.drainAndClose(),
      closeHttp(uiServer),
      closeHttp(metricsServer),
    ]).then(() => {
      clearTimeout(deadline);
    }, (error: unknown) => {
      logger.error('shutdown failed', { error: error instanceof Error ? error.message : String(error) });
      process.exit(1);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

try {
  await start();
} catch (error) {
  console.error('DNS-STAN startup failed: ' + (error instanceof Error ? error.message : String(error)));
  // One listener can already be open if a later startup step failed.
  process.exit(1);
}
