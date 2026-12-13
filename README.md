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
  "logLevel": "info"
}
```

All fields are optional. Without `upstreams`, out-of-zone queries are answered `REFUSED`; with them, they are forwarded (UDP, retried over TCP on truncation) and the response is relayed with the client's original ID.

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

# 3. Configure: edit the IP/domain in allowedHosts, then install the unit
cd /opt/dns-from-scratch
cp deploy/dns.config.vps.json dns.config.json   # edit allowedHosts if your IP/domain changes
sudo cp deploy/dns-from-scratch.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dns-from-scratch
journalctl -u dns-from-scratch -f
```

Open the firewall for DNS (and the UI, since this test setup exposes it):

```bash
sudo ufw allow 1053/udp
sudo ufw allow 1053/tcp
sudo ufw allow 1054/tcp
```

Then:

- UI: `http://YOUR_VPS_IP:1054` (the IP/domain must be in `ui.allowedHosts`, otherwise you get 403 by design)
- DNS: `dig @YOUR_VPS_IP -p 1053 www.example.test A` from your machine

Notes for this test deployment:

- **The UI has no login.** Anyone who can reach port 1054 can drive your resolver. Prefer `sudo ufw allow 1054/tcp from YOUR_HOME_IP` over opening it to the world, and close it again when testing is done.
- **Use port 53 instead of 1053** if you want standard DNS behavior: set `"port": 53` and uncomment `AmbientCapabilities=CAP_NET_BIND_SERVICE` in the unit (then `ufw allow 53`).
- **Do not enable `upstreams` while the DNS port is public** unless you have restricted it with a firewall; otherwise the VPS becomes an open recursive resolver that can be abused for DNS amplification. Without upstreams, out-of-zone queries are simply `REFUSED`.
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

Zone files are watched and reloaded atomically: a new zone is parsed and validated first, and only swapped in if it is valid.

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

- **Question echo is byte-exact in case**, but matching is ASCII case-insensitive.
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
- **Bounded DNS input**: the parser is fully bounds-checked with compression-pointer and name-length limits; 40k fuzzed packets must never crash it. Responses are capped at the EDNS payload size (1232 bytes), so ANY queries have low amplification factors.
- **TCP abuse**: at most 64 concurrent connections, a 10 s idle timeout, a 30 s absolute lifetime (slowloris), and a 128 KiB receive-buffer cap.
- **Spoofed upstream answers**: the forwarder uses a per-query random ID, a connected UDP socket (OS drops packets from other sources), and validates ID, QR, question name, type, and class before accepting a reply.
- **Information exposure**: AXFR/IXFR are refused, CHAOS class queries are refused, and the UI history is capped at 50 entries in memory.

Limits worth knowing: no DNSSEC, no TSIG, no rate limiting (UDP DNS can be spoofed/reflected — deploy behind BCP38-compliant networking if exposed publicly), and the UI is a local debugging tool rather than a multi-user service.

## Limitations / next steps

- No DNSSEC, TSIG, dynamic updates or zone transfers.
- The forwarder does not cache upstream answers yet.
- Names are handled as dot-joined ASCII labels (no escaped-label round-tripping).

## License

MIT — see [LICENSE](LICENSE).
