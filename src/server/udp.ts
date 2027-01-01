import dgram from 'node:dgram';
import type { DnsHandler } from './handler.ts';
import type { Logger } from '../util/log.ts';
import { datagramType } from './datagram.ts';

const GLOBAL_RATE = 1000;
const GLOBAL_BURST = 2000;
const CLIENT_RATE = 100;
const CLIENT_BURST = 200;
const MAX_TRACKED_CLIENTS = 4096;
const MAX_IN_FLIGHT = 256;

interface Bucket {
  tokens: number;
  updatedAt: number;
}

function refill(bucket: Bucket, now: number, rate: number, capacity: number): void {
  bucket.tokens = Math.min(capacity, bucket.tokens + (now - bucket.updatedAt) * rate / 1000);
  bucket.updatedAt = now;
}

export class UdpRateLimiter {
  private readonly global: Bucket = { tokens: GLOBAL_BURST, updatedAt: 0 };
  private readonly clients = new Map<string, Bucket>();

  allow(address: string, now = performance.now()): boolean {
    refill(this.global, now, GLOBAL_RATE, GLOBAL_BURST);
    if (this.global.tokens < 1) return false;

    let client = this.clients.get(address);
    if (client) {
      refill(client, now, CLIENT_RATE, CLIENT_BURST);
      this.clients.delete(address);
    } else {
      // Keep the address table bounded even when source addresses change rapidly.
      if (this.clients.size >= MAX_TRACKED_CLIENTS) {
        const oldest = this.clients.keys().next();
        if (!oldest.done) this.clients.delete(oldest.value);
      }
      client = { tokens: CLIENT_BURST, updatedAt: now };
    }

    this.clients.set(address, client);
    if (client.tokens < 1) return false;
    client.tokens -= 1;
    this.global.tokens -= 1;
    return true;
  }
}

export interface ListenOptions {
  address: string;
  port: number;
}

export interface DnsUdpSocket extends dgram.Socket {
  drainAndClose(): Promise<void>;
}

export function startUdpServer(
  handler: DnsHandler,
  options: ListenOptions,
  logger: Logger,
): Promise<DnsUdpSocket> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(datagramType(options.address));
    const rateLimiter = new UdpRateLimiter();
    let inFlight = 0;
    let shutdown: Promise<void> | undefined;
    let closeWhenIdle: (() => void) | undefined;

    const finishQuery = (): void => {
      inFlight -= 1;
      if (inFlight === 0) closeWhenIdle?.();
    };
    const drainAndClose = (): Promise<void> => {
      shutdown ??= new Promise((done) => {
        closeWhenIdle = () => socket.close(done);
        if (inFlight === 0) closeWhenIdle();
      });
      return shutdown;
    };

    socket.on('error', (error) => {
      logger.error('udp server error', { error: error.message });
      reject(error);
    });

    socket.on('message', (message, remote) => {
      if (shutdown) return;
      if (inFlight >= MAX_IN_FLIGHT || !rateLimiter.allow(remote.address)) {
        handler.metrics.udpRejected++;
        return;
      }
      inFlight += 1;
      void handler
        .handle(message, 'udp', remote.address)
        .then((response) => {
          if (!response) {
            finishQuery();
            return;
          }
          socket.send(response, remote.port, remote.address, (error) => {
            if (error) logger.warn('udp send failed', { error: error.message });
            finishQuery();
          });
        })
        .catch((error: unknown) => {
          logger.error('udp handler failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          finishQuery();
        });
    });

    socket.bind(options.port, options.address, () => resolve(Object.assign(socket, { drainAndClose })));
  });
}
