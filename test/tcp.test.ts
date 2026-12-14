import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { DnsHandler } from '../src/server/handler.ts';
import { startTcpServer } from '../src/server/tcp.ts';
import { loadZone } from '../src/store/loader.ts';
import { encodeQuery, readHeader } from '../src/dns/message.ts';
import { Reader } from '../src/dns/reader.ts';
import { createLogger } from '../src/util/log.ts';
import { RR_TYPE } from '../src/dns/constants.ts';

const logger = createLogger('error');
let server: net.Server;
let port: number;

before(async () => {
  const handler = new DnsHandler({
    zones: [loadZone('example.test', 'zones/example.test.zone')],
    logger,
  });
  server = await startTcpServer(handler, { address: '127.0.0.1', port: 0 }, logger);
  port = (server.address() as { port: number }).port;
});

after(() => {
  server.close();
});

function frame(message: Buffer): Buffer {
  const framed = Buffer.alloc(2 + message.length);
  framed.writeUInt16BE(message.length, 0);
  message.copy(framed, 2);
  return framed;
}

/** Collect exactly `count` framed responses from a socket. */
function collectResponses(socket: net.Socket, count: number): Promise<Buffer[]> {
  return new Promise((resolve, reject) => {
    const responses: Buffer[] = [];
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => reject(new Error('tcp responses timed out')), 2000);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2 && buffer.length >= 2 + buffer.readUInt16BE(0)) {
        const length = buffer.readUInt16BE(0);
        responses.push(buffer.subarray(2, 2 + length));
        buffer = buffer.subarray(2 + length);
        if (responses.length === count) {
          clearTimeout(timer);
          socket.end();
          resolve(responses);
          return;
        }
      }
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

test('fragmented TCP query is reassembled (no recursive re-drain)', async () => {
  const socket = net.connect(port, '127.0.0.1');
  const framed = frame(encodeQuery('www.example.test', RR_TYPE.A, { id: 31 }));
  const responsesPromise = collectResponses(socket, 1);
  // Split inside the length prefix and inside the message body.
  socket.write(framed.subarray(0, 1));
  await new Promise((resolve) => setTimeout(resolve, 30));
  socket.write(framed.subarray(1, 7));
  await new Promise((resolve) => setTimeout(resolve, 30));
  socket.write(framed.subarray(7));
  const [response] = await responsesPromise;
  const header = readHeader(new Reader(response));
  assert.equal(header.id, 31);
  assert.equal(header.ancount, 1);
});

test('two queries pipelined on one TCP connection both answer', async () => {
  const socket = net.connect(port, '127.0.0.1');
  const responsesPromise = collectResponses(socket, 2);
  socket.write(
    Buffer.concat([
      frame(encodeQuery('www.example.test', RR_TYPE.A, { id: 41 })),
      frame(encodeQuery('alias.example.test', RR_TYPE.A, { id: 42 })),
    ]),
  );
  const responses = await responsesPromise;
  assert.equal(readHeader(new Reader(responses[0])).ancount, 1);
  assert.equal(readHeader(new Reader(responses[1])).ancount, 2); // CNAME + A
});

test('TCP pauses processing on backpressure and resumes on drain', async (t) => {
  let writes = 0;
  let pausedBeforeDrain = false;
  let writesBeforeDrain = 0;
  server.prependOnceListener('connection', (peer) => {
    const write = peer.write.bind(peer);
    t.mock.method(peer, 'write', (data: Buffer) => {
      writes += 1;
      const accepted = write(data);
      if (writes > 1) return accepted;
      setImmediate(() => {
        pausedBeforeDrain = peer.isPaused();
        writesBeforeDrain = writes;
        peer.emit('drain');
      });
      return false;
    });
  });

  const socket = net.connect(port, '127.0.0.1');
  const responsesPromise = collectResponses(socket, 2);
  const query = frame(encodeQuery('www.example.test', RR_TYPE.A));
  socket.write(Buffer.concat([query, query]));
  try {
    assert.equal((await responsesPromise).length, 2);
    assert.equal(pausedBeforeDrain, true);
    assert.equal(writesBeforeDrain, 1);
  } finally {
    socket.destroy();
  }
});

test('a slow consumer cannot grow the TCP buffer past the cap', async () => {
  // A deliberately slow handler keeps the first frame in flight while more
  // data arrives, which is the condition the buffer cap defends against.
  const slowHandler = {
    handle: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return null;
    },
  } as unknown as DnsHandler;
  const slowServer = await startTcpServer(slowHandler, { address: '127.0.0.1', port: 0 }, logger);
  const slowPort = (slowServer.address() as { port: number }).port;

  try {
    const socket = net.connect(slowPort, '127.0.0.1');
    const closed = new Promise<boolean>((resolve) => {
      socket.on('close', () => resolve(true));
      socket.on('error', () => resolve(true));
      setTimeout(() => resolve(false), 2000);
    });
    socket.on('connect', () => {
      // Claim a 65535-byte message, then keep sending so a second message
      // forms while the first is still being handled.
      socket.write(Buffer.from([0xff, 0xff]));
      socket.write(Buffer.alloc(256 * 1024, 0x41));
    });
    assert.equal(await closed, true);
  } finally {
    slowServer.close();
  }
});
