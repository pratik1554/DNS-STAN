import net from 'node:net';
import type { DnsHandler } from './handler.ts';
import type { Logger } from '../util/log.ts';
import type { ListenOptions } from './udp.ts';

const IDLE_TIMEOUT_MS = 10_000;
const MAX_CONNECTION_LIFETIME_MS = 30_000;
const MAX_CONNECTIONS = 64;
/** One DNS message can be 65535 bytes; allow a little pipelining headroom. */
const MAX_BUFFER = 128 * 1024;

/**
 * DNS over TCP: each message is prefixed with a two-byte length. Connections
 * may carry several queries; framing is handled with a growing buffer.
 */
export function startTcpServer(
  handler: DnsHandler,
  options: ListenOptions,
  logger: Logger,
): Promise<net.Server> {
  let connections = 0;

  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      if (connections >= MAX_CONNECTIONS) {
        socket.destroy();
        return;
      }
      connections += 1;
      socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());
      // An absolute lifetime bounds slowloris connections that trickle a byte
      // just often enough to keep the idle timer alive.
      const lifetime = setTimeout(() => socket.destroy(), MAX_CONNECTION_LIFETIME_MS);
      lifetime.unref();

      let buffer = Buffer.alloc(0);
      let processing = false;
      let waitingForDrain = false;

      const hasCompleteMessage = (): boolean =>
        buffer.length >= 2 &&
        buffer.readUInt16BE(0) > 0 &&
        buffer.length >= 2 + buffer.readUInt16BE(0);

      const drain = async (): Promise<void> => {
        if (processing || waitingForDrain || socket.destroyed) return;
        processing = true;
        try {
          while (!waitingForDrain && !socket.destroyed && hasCompleteMessage()) {
            const length = buffer.readUInt16BE(0);
            const message = buffer.subarray(2, 2 + length);
            buffer = buffer.subarray(2 + length);
            const response = await handler.handle(message, 'tcp', socket.remoteAddress);
            if (response && !socket.destroyed) {
              const framed = Buffer.alloc(2 + response.length);
              framed.writeUInt16BE(response.length, 0);
              response.copy(framed, 2);
              if (!socket.write(framed)) {
                waitingForDrain = true;
                socket.pause();
              }
            }
          }
          if (buffer.length >= 2 && buffer.readUInt16BE(0) === 0) {
            socket.destroy();
          }
        } catch (error) {
          logger.error('tcp handler failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          socket.destroy();
        } finally {
          processing = false;
          // Only re-enter when a *complete* message is already buffered.
          // Re-draining an incomplete fragment here recursed without bound.
          if (!waitingForDrain && hasCompleteMessage() && !socket.destroyed) void drain();
        }
      };

      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > MAX_BUFFER) {
          logger.warn('tcp buffer limit exceeded, closing connection');
          socket.destroy();
          return;
        }
        void drain();
      });
      socket.on('drain', () => {
        if (!waitingForDrain || socket.destroyed) return;
        waitingForDrain = false;
        socket.resume();
        void drain();
      });
      socket.on('error', () => socket.destroy());
      socket.on('close', () => {
        clearTimeout(lifetime);
        connections -= 1;
      });
    });

    server.on('error', (error) => {
      logger.error('tcp server error', { error: error.message });
      reject(error);
    });

    server.listen(options.port, options.address, () => resolve(server));
  });
}
