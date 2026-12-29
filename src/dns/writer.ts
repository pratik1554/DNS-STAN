import { LIMITS } from './constants.ts';
import { MessageTooLargeError } from './errors.ts';
import { formatName, splitName } from './name.ts';

/**
 * Growable DNS message writer with name compression.
 *
 * Compression is only ever emitted here, never inside the decoder. Offsets are
 * recorded for every suffix written, so later names can point at the question
 * name (or any earlier owner name) with a 14-bit pointer.
 */
export class Writer {
  buf: Buffer;
  len: number;
  nameOffsets: Map<string, number>;
  private readonly limit: number;

  constructor(limit: number = LIMITS.MAX_MESSAGE) {
    this.limit = Math.min(limit, LIMITS.MAX_MESSAGE);
    this.buf = Buffer.alloc(Math.min(512, this.limit));
    this.len = 0;
    this.nameOffsets = new Map();
  }

  private ensure(n: number): void {
    const required = this.len + n;
    if (required > this.limit) throw new MessageTooLargeError();
    if (required <= this.buf.length) return;
    const grown = Buffer.alloc(Math.min(this.limit, Math.max(required, this.buf.length * 2)));
    this.buf.copy(grown, 0, 0, this.len);
    this.buf = grown;
  }

  u8(value: number): void {
    this.ensure(1);
    this.buf[this.len] = value & 0xff;
    this.len += 1;
  }

  u16(value: number): void {
    this.ensure(2);
    this.buf.writeUInt16BE(value & 0xffff, this.len);
    this.len += 2;
  }

  u32(value: number): void {
    this.ensure(4);
    this.buf.writeUInt32BE(value >>> 0, this.len);
    this.len += 4;
  }

  bytes(value: Buffer): void {
    this.ensure(value.length);
    value.copy(this.buf, this.len);
    this.len += value.length;
  }

  patchU16(offset: number, value: number): void {
    this.buf.writeUInt16BE(value & 0xffff, offset);
  }

  /**
   * Write a domain name. When `compress` is true, a suffix already present in
   * the message is replaced by a pointer. Offsets are recorded regardless so
   * the question name (written uncompressed) can be used as a pointer target.
   */
  writeName(name: string, compress = true): void {
    const labels = splitName(name);

    if (labels.length === 0) {
      this.u8(0);
      return;
    }

    for (let i = 0; i < labels.length; i++) {
      const suffix = formatName(labels.slice(i));
      if (compress) {
        const offset = this.nameOffsets.get(suffix);
        if (offset !== undefined && offset < 0x4000) {
          this.u16(0xc000 | offset);
          return;
        }
      }
      if (this.len < 0x4000) this.nameOffsets.set(suffix, this.len);
      const label = Buffer.from(labels[i], 'latin1');
      this.u8(label.length);
      this.bytes(label);
    }
    this.u8(0);
  }

  toBuffer(): Buffer {
    return Buffer.from(this.buf.subarray(0, this.len));
  }
}
