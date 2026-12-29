import dgram, { type SocketType } from 'node:dgram';
import { isIP } from 'node:net';

export function datagramType(address: string): SocketType {
  return isIP(address) === 6 ? 'udp6' : 'udp4';
}

export function exchangeDatagram(
  address: string,
  port: number,
  message: Buffer,
  timeoutMs: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(datagramType(address));
    let done = false;
    const finish = (error: unknown, response?: Buffer): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // A synchronous connection failure can leave the socket closed already.
      }
      if (response) resolve(response);
      else reject(error);
    };
    const timer = setTimeout(() => finish(new Error('DNS query timed out')), timeoutMs);
    socket.once('message', (response) => finish(null, response));
    socket.on('error', (error) => finish(error));
    try {
      // Connecting filters replies to the configured peer at the socket layer.
      socket.connect(port, address, () => {
        if (done) return;
        try {
          socket.send(message, (error) => {
            if (error) finish(error);
          });
        } catch (error) {
          finish(error);
        }
      });
    } catch (error) {
      finish(error);
    }
  });
}
