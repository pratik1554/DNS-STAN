/**
 * DNS constants and limits.
 *
 * Everything here is hand-written from the RFCs; no DNS library is involved.
 */

export const RR_TYPE = {
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  OPT: 41,
  TKEY: 249,
  TSIG: 250,
  IXFR: 251,
  AXFR: 252,
  ANY: 255,
} as const;

export type RRTypeName = 'A' | 'NS' | 'CNAME' | 'SOA' | 'MX' | 'TXT' | 'AAAA' | 'SRV';

export const RR_TYPE_BY_NAME: Record<RRTypeName, number> = {
  A: RR_TYPE.A,
  NS: RR_TYPE.NS,
  CNAME: RR_TYPE.CNAME,
  SOA: RR_TYPE.SOA,
  MX: RR_TYPE.MX,
  TXT: RR_TYPE.TXT,
  AAAA: RR_TYPE.AAAA,
  SRV: RR_TYPE.SRV,
};

export const RCODE = {
  NOERROR: 0,
  FORMERR: 1,
  SERVFAIL: 2,
  NXDOMAIN: 3,
  NOTIMP: 4,
  REFUSED: 5,
  BADVERS: 16,
} as const;

export const QCLASS = {
  IN: 1,
  CH: 3,
  ANY: 255,
} as const;

export const OPCODE = {
  QUERY: 0,
  IQUERY: 1,
  STATUS: 2,
  NOTIFY: 4,
  UPDATE: 5,
} as const;

export const LIMITS = {
  HEADER: 12,
  MAX_NAME: 255,
  MAX_LABEL: 63,
  MAX_POINTER_JUMPS: 128,
  MAX_CNAME_DEPTH: 8,
  DEFAULT_UDP: 512,
  OUR_UDP: 1232,
  MAX_MESSAGE: 65535,
  MAX_TTL: 0x7fffffff,
} as const;
