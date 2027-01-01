import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeQuery, encodeResponse } from '../src/dns/message.ts';
import { exchangeDatagram } from '../src/server/datagram.ts';
import { DnsHandler } from '../src/server/handler.ts';
import { exchangeTcp } from '../src/server/tcp-client.ts';
import { startTcpServer } from '../src/server/tcp.ts';
import { startUdpServer } from '../src/server/udp.ts';
import { watchZone } from '../src/server/zone-watch.ts';
import { createLogger } from '../src/util/log.ts';

const logger = createLogger('error');
const loopback = '127.0.0.1';
const listen = { address: loopback, port: 0 };
const question = { name: 'www.example.test', type: 1, cls: 1 };
const query = encodeQuery(question.name, question.type);
const answer = encodeResponse({ id: 0x1234, rd: true, aa: true, question });

for (const transport of ['udp', 'tcp'] as const) {
  test(transport + ' shutdown waits for an accepted query', { timeout: 3000 }, async (t) => {
    const serverHandler = new DnsHandler({ zones: [], logger });
    let handling!: () => void;
    const accepted = new Promise<void>((done) => { handling = done; });
    let release!: () => void;
    const pending = new Promise<void>((done) => { release = done; });
    t.mock.method(serverHandler, 'handle', async () => {
      handling();
      await pending;
      return answer;
    });
    const server = await (
      transport === 'udp' ? startUdpServer(serverHandler, listen, logger) : startTcpServer(serverHandler, listen, logger)
    );
    t.after(async () => {
      release();
      await server.drainAndClose();
    });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const exchange = transport === 'udp' ? exchangeDatagram : exchangeTcp;
    const reply = exchange(loopback, address.port, query, 2000);
    await Promise.race([accepted, reply]);
    const shutdown = server.drainAndClose();
    release();
    assert.deepEqual(await reply, answer);
    await shutdown;
  });
}

test('a TCP peer that ends without responding fails the query immediately', { timeout: 1500 }, async (t) => {
  const server = net.createServer((socket) => socket.once('data', () => socket.end()));
  t.after(() => server.close());
  server.listen(0, loopback);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  await assert.rejects(exchangeTcp(loopback, address.port, query, 2500), /peer closed/);
});

test('a zone watcher handles consecutive atomic file replacements', { timeout: 4500 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dns-stan-watch-'));
  const file = join(directory, 'live.zone');
  const staged = join(directory, 'staged.zone');
  await writeFile(file, 'www A 192.0.2.1\n');
  let nextReload: (address: string | undefined) => void = () => {};
  const stop = watchZone(file, 'example.test', (zone) => {
    const record = zone.get(question.name)[0];
    nextReload(record?.data.kind === 'A' ? record.data.address : undefined);
  }, logger);
  t.after(async () => {
    stop();
    await rm(staged, { force: true });
    await rm(file, { force: true });
    await rmdir(directory);
  });
  for (const address of ['192.0.2.2', '192.0.2.3']) {
    const reloaded = new Promise<string | undefined>((done) => { nextReload = done; });
    await writeFile(staged, 'www A ' + address + '\n');
    await rename(staged, file);
    assert.equal(await reloaded, address);
  }
});
