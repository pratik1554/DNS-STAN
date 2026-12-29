import { DnsError } from './errors.ts';

/**
 * Bounds-checked big-endian reader. Every access goes through this class so a
 * hostile packet can only ever produce a DnsError, never an out-of-range read.
 */
export class Reader {
  buf: Buffer;
  pos: number;
  end: number;
  minNameOffset: number;

  constructor(buf: Buffer, offset = 0, end = buf.length, minNameOffset = 0) {
    this.buf = buf;
    this.pos = offset;
    this.end = end;
    this.minNameOffset = minNameOffset;
  }

  get offset(): number {
    return this.pos;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  private need(n: number): void {
    if (n < 0 || this.pos + n > this.end) {
      throw new DnsError('unexpected end of message');
    }
  }

  u8(): number {
    this.need(1);
    const value = this.buf[this.pos];
    this.pos += 1;
    return value;
  }

  u16(): number {
    this.need(2);
    const value = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    return value;
  }

  u32(): number {
    this.need(4);
    const value = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return value;
  }

  bytes(n: number): Buffer {
    this.need(n);
    const value = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return value;
  }

  skip(n: number): void {
    this.need(n);
    this.pos += n;
  }
}
