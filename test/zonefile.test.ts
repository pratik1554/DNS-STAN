import test from 'node:test';
import assert from 'node:assert/strict';
import { parseZoneFile } from '../src/store/zonefile.ts';
import { Zone } from '../src/store/zone.ts';
import { writeRdata } from '../src/dns/rdata.ts';
import { Writer } from '../src/dns/writer.ts';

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

test('fixed-size record types reject fields beyond their RDATA', () => {
  assert.throws(() => parseZoneFile('@ A 192.0.2.1 garbage', 'example.test'), /extra fields for A/);
  assert.throws(() => parseZoneFile('@ MX 10 mail garbage', 'example.test'), /extra fields for MX/);
});

test('TXT numeric escapes produce exact octets and quotation spans parenthesized lines', () => {
  const text = '@ TXT ( "code\\255 and\nmore" "hello\\032world" )';
  const { records } = parseZoneFile(text, 'example.test');
  const writer = new Writer();
  writeRdata(writer, records[0].data);
  const first = Buffer.concat([Buffer.from('code'), Buffer.from([255]), Buffer.from(' and\nmore')]);
  const second = Buffer.from('hello world');
  assert.deepEqual(writer.toBuffer(), Buffer.concat([
    Buffer.from([first.length]), first, Buffer.from([second.length]), second,
  ]));
  assert.throws(() => parseZoneFile('@ TXT "\\256"', 'example.test'), /invalid numeric TXT escape/);
});

test('origin directives scope relative names without changing the zone apex', () => {
  const parsed = parseZoneFile(
    '@ IN A 192.0.2.1\n$ORIGIN sub.example.test.\nwww IN A 192.0.2.2\n$ORIGIN other.test.',
    'Example.Test.',
  );
  const zone = new Zone(parsed);
  assert.equal(zone.origin, 'example.test');
  assert.equal(zone.get('example.test').some((record) => record.data.kind === 'A'), true);
  assert.equal(zone.get('www.sub.example.test').length, 1);
  const other = parseZoneFile('$ORIGIN other.test.\n@ IN A 192.0.2.1', 'example.test');
  assert.throws(() => new Zone(other), /outside zone example.test/);
});

test('invalid TTLs, DNS names, and multiple apex SOAs are rejected at load time', () => {
  assert.throws(() => parseZoneFile('$TTL 9999999w', 'example.test'), /TTL out of range/);
  assert.throws(() => parseZoneFile('@ 4294967298 IN A 192.0.2.1', 'example.test'), /TTL out of range/);
  assert.throws(() => parseZoneFile('@ SOA ns admin 1 3600 600 86400 2147483648', 'example.test'), /SOA minimum out of range/);
  assert.throws(() => parseZoneFile('x'.repeat(64) + ' IN A 192.0.2.1', 'example.test'), /invalid label length/);
  const tooLong = Array(4).fill('x'.repeat(63)).join('.');
  assert.throws(() => parseZoneFile('@ IN NS ' + tooLong + '.', 'example.test'), /name too long/);

  const soa = '@ SOA ns admin 1 3600 600 86400 300';
  assert.throws(() => new Zone(parseZoneFile(soa + '\n' + soa, 'example.test')), /multiple SOA/);
  assert.throws(() => new Zone(parseZoneFile('sub SOA ns admin 1 3600 600 86400 300', 'example.test')), /SOA record must be at the zone apex/);
});
