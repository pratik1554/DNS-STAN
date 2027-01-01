import net from 'node:net';
import { LIMITS } from '../dns/constants.ts';

/** Exchange one length-prefixed DNS message over TCP. */
export function exchangeTcp(address: string, port: number, message: Buffer, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, address);
    let buffer = Buffer.alloc(0);
    let done = false;

    function finish(error: Error | null, response?: Buffer): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (response) resolve(response);
      else reject(error);
    }

    function incomplete(): void {
      finish(new Error('DNS TCP peer closed before delivering a full response'));
    }

    const timer = setTimeout(() => finish(new Error('DNS TCP query timed out')), timeoutMs);
    socket.once('connect', () => {
      const framed = Buffer.alloc(2 + message.length);
      framed.writeUInt16BE(message.length, 0);
      message.copy(framed, 2);
      socket.write(framed);
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 2) return;
      const length = buffer.readUInt16BE(0);
      if (length < LIMITS.HEADER) {
        finish(new Error('Invalid DNS TCP response length'));
      } else if (buffer.length >= 2 + length) {
        finish(null, buffer.subarray(2, 2 + length));
      }
    });
    socket.on('error', (error) => finish(error));
    socket.once('end', incomplete);
    socket.once('close', incomplete);
  });
}
