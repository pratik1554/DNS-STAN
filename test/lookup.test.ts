import test from 'node:test';
import assert from 'node:assert/strict';
import { Zone, type ZoneRecord } from '../src/store/zone.ts';
import { lookup } from '../src/store/lookup.ts';
import { RCODE, RR_TYPE } from '../src/dns/constants.ts';

const soa: ZoneRecord = {
  name: 'example.test',
  ttl: 300,
  data: {
    kind: 'SOA',
    mname: 'ns1.example.test',
    rname: 'hostmaster.example.test',
    serial: 1,
    refresh: 3600,
    retry: 600,
    expire: 86400,
    minimum: 60,
  },
};

const zone = new Zone({
  origin: 'example.test',
  records: [
    soa,
    { name: 'example.test', ttl: 300, data: { kind: 'NS', target: 'ns1.example.test' } },
    { name: 'ns1.example.test', ttl: 300, data: { kind: 'A', address: '127.0.0.1' } },
    { name: 'www.example.test', ttl: 120, data: { kind: 'A', address: '127.0.0.1' } },
    { name: 'www.example.test', ttl: 120, data: { kind: 'AAAA', address: '2001:db8::1' } },
    { name: 'alias.example.test', ttl: 60, data: { kind: 'CNAME', target: 'www.example.test' } },
    { name: 'loop1.example.test', ttl: 60, data: { kind: 'CNAME', target: 'loop2.example.test' } },
    { name: 'loop2.example.test', ttl: 60, data: { kind: 'CNAME', target: 'loop1.example.test' } },
    { name: 'dangling.example.test', ttl: 60, data: { kind: 'CNAME', target: 'nowhere.example.test' } },
    { name: 'sub.example.test', ttl: 300, data: { kind: 'NS', target: 'ns1.sub.example.test' } },
    { name: 'ns1.sub.example.test', ttl: 300, data: { kind: 'A', address: '127.0.0.4' } },
    { name: 'deep.ent.example.test', ttl: 300, data: { kind: 'A', address: '127.0.0.9' } },
    { name: 'wild.example.test', ttl: 300, data: { kind: 'A', address: '127.0.0.5' } },
    { name: '*.wild.example.test', ttl: 300, data: { kind: 'A', address: '127.0.0.6' } },
  ],
});

test('A record is answered authoritatively', () => {
  const result = lookup(zone, 'www.example.test', RR_TYPE.A);
  assert.equal(result.rcode, RCODE.NOERROR);
  assert.equal(result.aa, true);
  assert.equal(result.answers.length, 1);
  assert.deepEqual(result.answers[0].data, { kind: 'A', address: '127.0.0.1' });
});

test('name is case-insensitive and tolerates a trailing dot', () => {
  const result = lookup(zone, 'WWW.Example.Test.', RR_TYPE.A);
  assert.equal(result.answers.length, 1);
});

test('unknown name is NXDOMAIN with SOA in authority', () => {
  const result = lookup(zone, 'nope.example.test', RR_TYPE.A);
  assert.equal(result.rcode, RCODE.NXDOMAIN);
  assert.equal(result.authority[0].data.kind, 'SOA');
});

test('existing name without the type is NODATA (NOERROR + SOA)', () => {
  const result = lookup(zone, 'www.example.test', RR_TYPE.MX);
  assert.equal(result.rcode, RCODE.NOERROR);
  assert.equal(result.answers.length, 0);
  assert.equal(result.authority[0].data.kind, 'SOA');
});

test('CNAME is chased and both records are returned', () => {
  const result = lookup(zone, 'alias.example.test', RR_TYPE.A);
  assert.equal(result.rcode, RCODE.NOERROR);
  assert.equal(result.answers.length, 2);
  assert.equal(result.answers[0].data.kind, 'CNAME');
  assert.equal(result.answers[1].data.kind, 'A');
});

test('CNAME query returns the CNAME itself', () => {
  const result = lookup(zone, 'alias.example.test', RR_TYPE.CNAME);
  assert.equal(result.answers.length, 1);
  assert.equal(result.answers[0].data.kind, 'CNAME');
});

test('CNAME loop is SERVFAIL', () => {
  const result = lookup(zone, 'loop1.example.test', RR_TYPE.A);
  assert.equal(result.rcode, RCODE.SERVFAIL);
});

test('CNAME to a missing target is NXDOMAIN with the chain kept', () => {
  const result = lookup(zone, 'dangling.example.test', RR_TYPE.A);
  assert.equal(result.rcode, RCODE.NXDOMAIN);
  assert.equal(result.answers.length, 1);
  assert.equal(result.answers[0].data.kind, 'CNAME');
});

test('delegation returns a referral with glue', () => {
  const result = lookup(zone, 'host.sub.example.test', RR_TYPE.A);
  assert.equal(result.rcode, RCODE.NOERROR);
  assert.equal(result.aa, false);
  assert.equal(result.answers.length, 0);
  assert.equal(result.authority[0].data.kind, 'NS');
  assert.equal(result.additional[0].data.kind, 'A');
});

test('empty non-terminal is NODATA, not NXDOMAIN', () => {
  const result = lookup(zone, 'ent.example.test', RR_TYPE.A);
  assert.equal(result.rcode, RCODE.NOERROR);
  assert.equal(result.answers.length, 0);
});

test('wildcard synthesizes the owner name', () => {
  const result = lookup(zone, 'foo.wild.example.test', RR_TYPE.A);
  assert.equal(result.answers.length, 1);
  assert.equal(result.answers[0].name, 'foo.wild.example.test');
  assert.deepEqual(result.answers[0].data, { kind: 'A', address: '127.0.0.6' });
});

test('wildcard does not override an existing name', () => {
  const result = lookup(zone, 'wild.example.test', RR_TYPE.A);
  assert.deepEqual(result.answers[0].data, { kind: 'A', address: '127.0.0.5' });
});

test('ANY returns every record at the node', () => {
  const result = lookup(zone, 'www.example.test', RR_TYPE.ANY);
  assert.equal(result.answers.length, 2);
});

test('CNAME cannot coexist with other records in a zone', () => {
  assert.throws(
    () =>
      new Zone({
        origin: 'example.test',
        records: [
          { name: 'x.example.test', ttl: 60, data: { kind: 'CNAME', target: 'y.example.test' } },
          { name: 'x.example.test', ttl: 60, data: { kind: 'A', address: '127.0.0.1' } },
        ],
      }),
    /CNAME/,
  );
});

test('records outside the origin are rejected', () => {
  assert.throws(
    () =>
      new Zone({
        origin: 'example.test',
        records: [{ name: 'x.example.org', ttl: 60, data: { kind: 'A', address: '127.0.0.1' } }],
      }),
    /outside zone/,
  );
});

test('negative TTL is capped for NXDOMAIN, NODATA and dangling aliases without changing the apex', () => {
  for (const name of ['missing', 'www', 'dangling']) {
    assert.equal(lookup(zone, name + '.example.test', RR_TYPE.MX).authority[0].ttl, 60);
  }
  assert.equal(lookup(zone, 'example.test', RR_TYPE.SOA).answers[0].ttl, 300);
  const short = new Zone({ origin: 'example.test', records: [{ ...soa, ttl: 10 }] });
  assert.equal(lookup(short, 'absent.example.test', RR_TYPE.A).authority[0].ttl, 10);
});

test('an external alias returns the authoritative CNAME without a server error', () => {
  const alias: ZoneRecord = { name: 'x.example.test', ttl: 60, data: { kind: 'CNAME', target: 'other.test' } };
  const result = lookup(new Zone({ origin: 'example.test', records: [soa, alias] }), alias.name, RR_TYPE.A);
  assert.equal(result.rcode, RCODE.NOERROR);
  assert.equal(result.aa, true);
  assert.deepEqual(result.answers, [alias]);
});
