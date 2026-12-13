import test from 'node:test';
import assert from 'node:assert/strict';
import { parseZoneFile } from '../src/store/zonefile.ts';
import { Zone } from '../src/store/zone.ts';

const sample = `
$ORIGIN example.test.
$TTL 1h
@ IN SOA ns1 hostmaster (
  1 3600 600 86400 300 )
@ IN NS ns1
www 300 IN A 192.0.2.1
    AAAA 2001:db8::5
txt IN TXT "hello world" "second"
mail IN MX 10 mail
_sip._tcp IN SRV 1 2 5060 sip
alias IN CNAME www
`;

test('parses directives, relative names, multiline SOA and quoted TXT', () => {
  const parsed = parseZoneFile(sample);
  assert.equal(parsed.origin, 'example.test');

  const byName = (name: string) => parsed.records.filter((record) => record.name === name);

  const soa = byName('example.test').find((record) => record.data.kind === 'SOA');
  assert.ok(soa);
  assert.equal(soa.ttl, 3600); // $TTL 1h
  if (soa.data.kind === 'SOA') {
    assert.equal(soa.data.mname, 'ns1.example.test');
    assert.equal(soa.data.rname, 'hostmaster.example.test');
    assert.equal(soa.data.serial, 1);
    assert.equal(soa.data.minimum, 300);
  }

  const www = byName('www.example.test');
  assert.equal(www.length, 2);
  const a = www.find((record) => record.data.kind === 'A');
  assert.equal(a?.ttl, 300);
  const aaaa = www.find((record) => record.data.kind === 'AAAA');
  assert.equal(aaaa?.ttl, 3600); // inherited $TTL, owner inherited from previous line

  const txt = byName('txt.example.test')[0];
  assert.deepEqual(txt.data, { kind: 'TXT', strings: ['hello world', 'second'] });

  const mx = byName('mail.example.test').find((record) => record.data.kind === 'MX');
  assert.deepEqual(mx?.data, { kind: 'MX', preference: 10, exchange: 'mail.example.test' });

  const srv = byName('_sip._tcp.example.test')[0];
  assert.deepEqual(srv.data, {
    kind: 'SRV',
    priority: 1,
    weight: 2,
    port: 5060,
    target: 'sip.example.test',
  });

  const alias = byName('alias.example.test')[0];
  assert.deepEqual(alias.data, { kind: 'CNAME', target: 'www.example.test' });
});

test('parsed zone builds a valid Zone', () => {
  const parsed = parseZoneFile(sample);
  const zone = new Zone({ origin: parsed.origin, records: parsed.records });
  assert.equal(zone.origin, 'example.test');
  assert.equal(zone.soa.data.kind, 'SOA');
});

test('comments and blank lines are ignored', () => {
  const parsed = parseZoneFile(`
; leading comment
$ORIGIN example.test.
@ 60 IN A 192.0.2.1 ; trailing comment
  `);
  assert.equal(parsed.records.length, 1);
});

test('unsupported record types are rejected', () => {
  assert.throws(() => parseZoneFile('$ORIGIN example.test.\n@ IN PTR foo.'), /unsupported record type/);
});

test('invalid addresses are rejected', () => {
  assert.throws(() => parseZoneFile('$ORIGIN example.test.\n@ IN A 999.1.1.1'), /invalid IPv4/);
  assert.throws(() => parseZoneFile('$ORIGIN example.test.\n@ IN AAAA not-an-ip'), /invalid IPv6/);
});
