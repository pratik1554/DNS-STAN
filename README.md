# dns-from-scratch

An authoritative DNS server written from scratch in TypeScript on Node.js built-ins. No DNS library is used for the wire format: the header, names (including compression), questions, resource records and EDNS OPT pseudo-records are all encoded and decoded by hand in `src/dns/`.

## Screenshots

The web UI (port `1054`): type a name, pick a record type, and see exactly what the server answers.

![DNS Playground UI: status cards, query form (domain, type, transport) and preset query chips](docs/ui-overview.jpg)

An MX lookup for `mail.example.test` — the answer, its EDNS extra record, recent lookups, and the searchable zone browser:

![MX answer for mail.example.test (NOERROR, priority 10) with recent lookups and the zone record table](docs/ui-mx-answer.jpg)

## Features

- **UDP and TCP** on the same address/port (TCP with two-byte length framing).
- **Wire format from scratch**: name compression on output, pointer-loop-safe decoding on input.
- **EDNS(0)**: OPT parsing, payload-size negotiation, `BADVERS` for unsupported versions.
- **Truncation**: `TC=1` with RRset-granular truncation when a UDP answer does not fit.
- **Records**: `A`, `AAAA`, `CNAME`, `NS`, `MX`, `TXT`, `SOA`, `SRV`.
- **Correct authoritative semantics**: `NXDOMAIN`, `NODATA` (with SOA in authority), `REFUSED` outside the zone, CNAME chasing with loop detection, wildcards, empty non-terminals, and delegation referrals with glue.
- **Zone files**: an RFC 1035 master-file subset (`$ORIGIN`, `$TTL`, `@`, parentheses, comments, quoted TXT, owner inheritance) and hot reload.
- **Optional forwarding** for out-of-zone names (stub resolver), configured with `upstreams`.
- **Web UI** (`src/ui/server.ts`) on port `1054`: status cards, a live query tester (UDP/TCP, EDNS on/off — decoded header flags + answers/authority/additional), preset queries, a searchable zone-record browser, and query history.
- **Hardened**: every parse path is bounds-checked; pointer loops, label bombs and truncated packets become `FORMERR`, never a crash.

## Quick start

Requires Node.js 22.6+ (Node runs the TypeScript directly via type stripping; this project was built on Node 26).

```powershell
npm install        # optional: only for type checking / editor types
npm start          # or: node src/index.ts
```

The server listens on `127.0.0.1:1053` by default, serving `zones/example.test.zone`.

Query it from another terminal:

```powershell
node --input-type=module -e "import dns from 'node:dns'; const r = new dns.promises.Resolver(); r.setServers(['127.0.0.1:1053']); console.log(await r.resolve4('www.example.test'));"
# [ '127.0.0.1' ]
```

`dig` works too when installed: `dig @127.0.0.1 -p 1053 www.example.test A`.

Open the web UI at <http://127.0.0.1:1054> to query the server interactively and browse its zones.

## Configuration (`dns.config.json`)

```json
{
  "listen": { "address": "127.0.0.1", "port": 1053 },
  "ui": { "address": "127.0.0.1", "port": 1054, "enabled": true, "allowedHosts": [] },
  "zones": [{ "origin": "example.test", "file": "zones/example.test.zone" }],
  "upstreams": [{ "address": "1.1.1.1", "port": 53 }],
  "recursionAllowedClients": [],
  "logLevel": "info"
}
```

All fields are optional. Upstream addresses must be IPv4 or IPv6 literals. An out-of-zone query is forwarded only when `upstreams` are configured, the client requests recursion (`RD=1`), and its source address is allowed. Loopback clients are allowed by default. Use `recursionAllowedClients` to add exact IP addresses for trusted clients on a private network. Other clients receive `REFUSED` for out-of-zone queries and can still query local zones.

The forwarder queries the upstream over UDP first. A truncated reply tells a UDP client to retry over TCP. For a TCP client, the forwarder can retry the upstream over TCP to return the full answer. Replies use the client's original transaction ID.

The UI only accepts loopback `Host` names (`127.0.0.1`, `localhost`, `::1`) plus its own bind address. If you expose it on a LAN address or all interfaces (`0.0.0.0`), add the exact name clients use to `ui.allowedHosts` — this is what blocks DNS-rebinding attacks that would otherwise let a malicious website drive your local resolver.

## Running on a VPS (Linux, systemd)

Ready-to-copy files live in `deploy/`: `dns-from-scratch.service` and `dns.config.vps.json`.

```bash
# 1. Node 22.6+ (24 LTS or newer recommended; type stripping must be on by default)
node --version

# 2. Copy the project and create an unprivileged user
sudo mkdir -p /opt/dns-from-scratch
sudo cp -r . /opt/dns-from-scratch
sudo useradd --system --no-create-home --shell /usr/sbin/nologin dns
sudo chown -R dns:dns /opt/dns-from-scratch

# 3. Use the VPS example config and install the unit
cd /opt/dns-from-scratch
cp deploy/dns.config.vps.json dns.config.json
sudo cp deploy/dns-from-scratch.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dns-from-scratch
journalctl -u dns-from-scratch -f
```

Open the firewall for DNS:

```bash
sudo ufw allow 1053/udp
sudo ufw allow 1053/tcp
```

Check DNS from your machine with `dig @YOUR_VPS_IP -p 1053 www.example.test A`.

The UI has no login and listens on the VPS loopback address. Use an SSH tunnel from your machine to access it:

```bash
ssh -N -L 127.0.0.1:1054:127.0.0.1:1054 YOUR_USER@YOUR_VPS_IP
```

Keep the tunnel open and visit <http://127.0.0.1:1054> in your browser. If you installed an older example config, set `ui.address` to `127.0.0.1`, remove any public firewall rule for port 1054, and restart the service.

Notes for this test deployment:

- **Use port 53 instead of 1053** if you want standard DNS behavior: set `"port": 53` and uncomment `AmbientCapabilities=CAP_NET_BIND_SERVICE` in the unit (then `ufw allow 53`).
- **Leave `upstreams` unset on public authoritative deployments.** If you use forwarding on a private network, restrict access at the network boundary as well as with `recursionAllowedClients`. A source IP allowlist relies on the network blocking spoofed traffic.
- Zone files keep hot-reloading on Linux (`fs.watch`/inotify); no restart needed after edits.

## Zone files

```zone
$ORIGIN example.test.
$TTL 300
@    IN SOA  ns1.example.test. hostmaster.example.test. (
             2026121301 3600 600 86400 300 )
@    IN NS   ns1.example.test.
www  IN A    127.0.0.1
www  IN AAAA 2001:db8::1
alias IN CNAME www.example.test.
```

The configured zone origin sets the apex. A `$ORIGIN` directive inside the file sets the base for subsequent relative names. On reload, the server parses and validates the replacement before swapping it in.

## Architecture

```text
src/
  dns/       constants, bounds-checked Reader, compressing Writer, names,
             RDATA codecs, message parse/encode
  store/     Zone model + validation, authoritative lookup, zone-file parser, loader
  server/    UDP/TCP listeners, query handler, truncation-aware responder
  resolver/  forwarding stub resolver
  index.ts   config, startup, hot reload, shutdown
test/        unit, golden-fixture, e2e (Node's c-ares as an independent client), fuzz
```

## Tests

```powershell
npm test           # node --test test/
npm run typecheck  # tsc --noEmit
```

The suite covers the codec, the full rcode matrix, EDNS, truncation, TCP, zone files, forwarding, and seeded fuzz tests (40k hostile packets must never crash the parser).

## Design notes

- **Question echo preserves label bytes and case**, including escaped dots and backslashes. Matching folds ASCII letters.
- **Compression pointers must point backwards** and are limited to 128 jumps and 255 bytes of expanded name, which makes loops impossible by construction.
- **A query with `QR=1` is dropped silently** to avoid response loops between servers.
- **Negative answers carry the SOA** so resolvers can cache them correctly.
- **AXFR/IXFR are refused**, `CHAOS` class queries are refused, and unknown opcodes get `NOTIMP`.

## Security notes

The defaults are deliberately local-only (`127.0.0.1` for both listeners). There is no authentication on the UI, so do not expose it to the public internet. If you change the bind address, keep it on a trusted network.

Hardening that is built in and covered by tests:

- **DNS rebinding**: the UI validates the `Host` header against loopback names plus its bind address and `ui.allowedHosts`. An attacker domain that rebinds to `127.0.0.1` is rejected even though its `Origin` matches its `Host`.
- **CSRF / cross-origin**: query POSTs require `application/json` (no form-style simple requests) and an `Origin`, when present, must match the request `Host`.
- **XSS**: the page has a per-response nonce-based CSP (`default-src 'none'`, no inline handlers), and every dynamic value is HTML-escaped before insertion.
- **Bounded HTTP input**: request bodies are capped at 16 KiB (413), JSON errors are 400s, and there is no CORS preflight surface.
- **Bounded DNS input**: the parser checks buffer bounds, compression pointers, and name lengths. The test suite includes 40,000 fuzzed packets.
- **UDP traffic**: authoritative and forwarded replies respect the client's payload limit, capped at 1232 bytes. The server admits up to 100 queries per second per source address (burst of 200) and 1,000 per second overall (burst of 2,000), with at most 256 queries in flight. It drops excess datagrams.
- **TCP traffic**: at most 64 concurrent connections, a 10 s idle timeout, a 30 s absolute lifetime, and a 128 KiB receive buffer cap. A connection pauses until queued responses drain when the socket applies backpressure.
- **Spoofed upstream answers**: the forwarder uses a per-query random ID, a connected UDP socket (OS drops packets from other sources), and validates ID, QR, question name, type, and class before accepting a reply.
- **Information exposure**: AXFR/IXFR are refused, CHAOS class queries are refused, and the UI history is capped at 50 entries in memory.

The server does not support DNSSEC or TSIG. Public UDP DNS still relies on source address filtering at the network boundary to reduce reflection risk. The UI is designed for local debugging.

## Limitations / next steps

- No DNSSEC, TSIG, dynamic updates or zone transfers.
- The forwarder does not cache upstream answers yet.
- Internationalized names must use their ASCII IDN labels. The zone file reader supports escaped label octets.

## License

MIT — see [LICENSE](LICENSE).
