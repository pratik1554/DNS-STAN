import { RCODE } from './constants.ts';

/**
 * A recoverable protocol error. The rcode decides what the server answers
 * (FORMERR by default, but NOTIMP/REFUSED/BADVERS are also possible).
 */
export class DnsError extends Error {
  rcode: number;

  constructor(message: string, rcode: number = RCODE.FORMERR) {
    super(message);
    this.name = 'DnsError';
    this.rcode = rcode;
  }
}

export class MessageTooLargeError extends DnsError {
  constructor() {
    super('message exceeds maximum DNS size');
    this.name = 'MessageTooLargeError';
  }
}

/**
 * The datagram is a DNS response (QR=1), not a query. Silently drop it:
 * answering could create a response loop between two servers.
 */
export class DropQuery extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DropQuery';
  }
}
