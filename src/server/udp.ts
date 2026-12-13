import dgram from 'node:dgram';
import type { DnsHandler } from './handler.ts';
import type { Logger } from '../util/log.ts';

export interface ListenOptions {
  address: string;
  port: number;
}

export function startUdpServer(
  handler: DnsHandler,
  options: ListenOptions,
  logger: Logger,
): Promise<dgram.Socket> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');

    socket.on('error', (error) => {
      logger.error('udp server error', { error: error.message });
      reject(error);
    });

    socket.on('message', (message, remote) => {
      void handler
        .handle(message, 'udp')
        .then((response) => {
          if (!response) return;
          socket.send(response, remote.port, remote.address, (error) => {
            if (error) logger.warn('udp send failed', { error: error.message });
          });
        })
        .catch((error: unknown) => {
          logger.error('udp handler failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    });

    socket.bind(options.port, options.address, () => resolve(socket));
  });
}
